import {createHash,randomUUID} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {mkdir, readFile,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {handleCaptionReports} from '../worker/reports.mjs';

const publicSite='https://seongnam-council-desk.gnudas0923.chatgpt.site';
const revision='2d67713f236afa48a18992566e7647f6ca848e13';
const weightHashes={
  'encoder_model_quantized.onnx':'969f5ac12974340386bf7a02ea6626003e5e2dee396ffc6ab0eec282bf55ba06',
  'decoder_model_merged_quantized.onnx':'fcfc6100dc7339e7507e10f8b274350be7c4f8d8b575f0293f94cc0e156d6d24'
};
const verified=new Map();
export const browserModelPrefix='/preview-models/'+revision+'/Xenova/whisper-small/';
export const browserModelDirectory=path.join(process.env.LOCALAPPDATA || homedir(),'SeongnamCouncilDesk','preview-models',revision);
const modelFiles=new Set(['config.json','generation_config.json','preprocessor_config.json','tokenizer.json',
  'tokenizer_config.json',...Object.keys(weightHashes).map(name=>'onnx/'+name)]);
export function pinnedModelUrl(relative) {
  return modelFiles.has(relative) ? 'https://huggingface.co/Xenova/whisper-small/resolve/'+revision+'/'+relative : null;
}
export async function cachedWeight(relative) {
  const name=relative.startsWith('onnx/') && relative.slice(5);
  if (!Object.hasOwn(weightHashes,name)) return null;
  const file=path.join(browserModelDirectory,name);
  try {
    const {mtimeMs}=await stat(file);
    if (verified.get(name)?.mtimeMs!==mtimeMs) {
      const digest=createHash('sha256');
      for await (const block of createReadStream(file)) digest.update(block);
      verified.set(name,{mtimeMs,valid:digest.digest('hex')===weightHashes[name]});
    }
    return verified.get(name).valid ? name : null;
  } catch (err) { if (err.code==='ENOENT') return null; throw err; }
}
const liveReads=new Set(['/api/live/schedule','/api/live/captions','/api/live/minutes','/api/live/nameplates',
  '/data/live-meetings.json','/api/archive/catalog']);

export async function createLivePreview(root) {
  const directory=path.join(process.env.LOCALAPPDATA || homedir(),'SeongnamCouncilDesk','preview');
  await mkdir(directory,{recursive:true});
  const db=new DatabaseSync(path.join(directory,'reports.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, value TEXT NOT NULL, etag TEXT NOT NULL)');
  const lookup=db.prepare('SELECT value, etag FROM records WHERE key=?');
  const insert=db.prepare('INSERT OR IGNORE INTO records(key,value,etag) VALUES(?,?,?)');
  const update=db.prepare('UPDATE records SET value=?,etag=? WHERE key=? AND etag=?');
  // The same report validation and receipt logic as the site, backed only by this PC.
  const env={CAPTION_REPORT_DIGEST_KEY:randomUUID(),BUCKET:{
    async get(key) {
      const row=lookup.get(key);
      return row && {etag:row.etag,json:async()=>JSON.parse(row.value)};
    },
    async put(key,value,{onlyIf}) {
      const etag=randomUUID();
      if (onlyIf instanceof Headers && onlyIf.get('If-None-Match')==='*') {
        return insert.run(key,value,etag).changes ? {etag} : null;
      }
      if (onlyIf?.etagMatches) return update.run(value,etag,key,onlyIf.etagMatches).changes ? {etag} : null;
      throw Error('Unsupported local storage operation');
    }
  }};
  return async function preview(req,url) {
    if (url.pathname==='/api/reports' && req.method==='POST') {
      const reportUrl=new URL(url.pathname+url.search,'http://'+req.headers.host);
      const result=await handleCaptionReports(new Request(reportUrl,{
        method:'POST',headers:req.headers,body:req,duplex:'half'
      }),env);
      if (!result.ok) return result;
      return Response.json({...await result.json(),localPreview:true},{status:result.status});
    }
    if (!['GET','HEAD'].includes(req.method)) return new Response('Method not allowed',{status:405});
    if (url.pathname==='/' || url.pathname==='/index.html') {
      const html=await readFile(path.join(root,'index.html'),'utf8');
      return new Response(html.replace('<head>','<head><meta name="council-live-preview" content="local-reports">')
        .replace('<title>','<title>로컬 테스트 · '),{headers:{'Content-Type':'text/html; charset=utf-8'}});
    }
    if (!liveReads.has(url.pathname) && !/^\/api\/archive\/meetings\/[1-9]\d{0,11}$/.test(url.pathname)) return null;
    try {
      const upstream=await fetch(publicSite+url.pathname+url.search,{method:req.method,redirect:'error',
        signal:AbortSignal.timeout(15000),headers:{'User-Agent':'SeongnamCouncilLocalPreview/1.0'}});
      // fetch decodes compressed bodies. Forward just the media type, with a fresh local response.
      return new Response(upstream.body,{status:upstream.status,
        headers:{'Content-Type':upstream.headers.get('Content-Type') || 'application/json'}});
    } catch {
      return new Response('Unable to reach the public council feed',{status:502});
    }
  };
}
