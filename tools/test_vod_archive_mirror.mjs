import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createSite} from '../worker/captions.mjs';
import {createVodArchiveMirror, validateVodArchiveCatalog} from '../worker/vod-archive-mirror.mjs';

const origin='https://preview.example';
const upstream='https://raw.githubusercontent.com/GnuDaSsa/seongnam-council-captions/caption-quality-log/vod-archive/';
const baseTime='2026-11-26T01:00:00Z';
const txt=Buffer.from('공식 자막\n','utf8');
const hwpx=Buffer.from('PK\u0003\u0004test','utf8');
const filename=(bytes,ext)=>'5554-'+createHash('sha256').update(bytes).digest('hex')+'.'+ext;
const txtName=filename(txt,'txt'), hwpxName=filename(hwpx,'hwpx');
const route=(name)=>'/data/vod-archive/'+name;

function catalog(updatedAt=baseTime,title='본회의') {
  return {schemaVersion:1,launchDate:'2026-11-25',updatedAt,sourceUrl:'https://cast.sncouncil.go.kr/vod/simple_vod_list.jsp',
    meetings:[{id:'5554',date:'2026-11-25',title,body:'본회의',status:'official',
      officialPage:'https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5554',
      playlist:'https://cast.sncouncil.go.kr:4443/vod/_definst_/meeting/playlist.m3u8',
      files:{txt:route(txtName),hwpx:route(hwpxName)}}]};
}
const request=(path='/api/vod/archive',method='GET')=>new Request(origin+path,{method});

test('validates catalog dates, identity and immutable paths as a whole',()=>{
  assert.equal(validateVodArchiveCatalog(catalog())?.meetings[0].playlist,catalog().meetings[0].playlist);
  assert.ok(validateVodArchiveCatalog(catalog('2026-11-26T01:00:00.123Z')));
  assert.equal(validateVodArchiveCatalog(catalog('2026-02-30T01:00:00Z')),null);
  for (const fields of [{schemaVersion:'1'},{launchDate:'2026-11-24'},{sourceUrl:'https://example.org'}])
    assert.equal(validateVodArchiveCatalog({...catalog(),...fields}),null);
  for (const fields of [{status:'pending'},{date:'2026-11-24'},{id:'5553'},{files:{txt:route('5554.txt')}},
    {files:{txt:route(hwpxName)}},{officialPage:'https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5554&pk_vod_no=5553'}]) {
    const value=catalog();
    Object.assign(value.meetings[0],fields);
    assert.equal(validateVodArchiveCatalog(value),null);
  }
});

test('validates and preserves separately downloadable capture documents',()=>{
  const catalogWithCaptures=catalog();
  const row=catalogWithCaptures.meetings[0];
  row.captureFiles={txt:route(filename(Buffer.from('공유 자막 초안'),'txt'))};
  row.captureCoverage='방송 중 수집한 자막 초안';
  const validated=validateVodArchiveCatalog(catalogWithCaptures).meetings[0];
  assert.deepEqual(validated.files,row.files);
  assert.deepEqual(validated.captureFiles,row.captureFiles);
  assert.equal(validated.captureCoverage,row.captureCoverage);
  row.captureFiles.txt=row.captureFiles.txt.replace('/5554-', '/5553-');
  assert.equal(validateVodArchiveCatalog(catalogWithCaptures),null);
});

test('fetches only from the fixed mirror, coalesces, keeps newest and backs off errors',async()=>{
  let time=Date.parse(baseTime), remote=catalog('2026-11-26T02:00:00Z','원격'), calls=0;
  const mirror=createVodArchiveMirror({clock:()=>time,readSeed:async()=>catalog(),fetchRemote:async (url, options)=>{
    calls++;
    assert.equal(url,upstream+'catalog.json');
    assert.equal(options.redirect,'error');
    return Response.json(remote);
  }});
  const site=createSite({assets:{},meetings:[],vodArchiveMirror:mirror});
  const fetch=(method='GET')=>site.fetch(request('/api/vod/archive',method),{});
  const [first,second]=await Promise.all([fetch(),fetch()]);
  assert.equal((await first.json()).meetings[0].title,'원격');
  assert.equal((await second.json()).meetings[0].title,'원격');
  assert.equal(calls,1);
  const head=await fetch('HEAD');
  assert.equal(head.status,200);
  assert.equal(await head.text(),'');
  assert.equal((await fetch('POST')).status,405);
  assert.equal((await site.fetch(request('/api/vod/archive?url=https://example.org'),{})).status,400);
  time+=60_001;
  remote=catalog('2026-11-26T00:00:00Z','이전');
  assert.equal((await (await fetch()).json()).meetings[0].title,'원격');
  remote={...catalog('2026-11-26T03:00:00Z'),sourceUrl:'https://example.org'};
  time+=60_001;
  assert.equal((await (await fetch()).json()).meetings[0].title,'원격');
  time+=60_001;
  await fetch();
  assert.equal(calls,3);
  time+=300_000;
  remote=catalog('2026-11-26T03:00:00Z','복구');
  assert.equal((await (await fetch()).json()).meetings[0].title,'복구');
  assert.equal(calls,4);
});

test('falls back to a bundled snapshot on fetch timeout or over-limit catalog',async()=>{
  const timeout=createVodArchiveMirror({readSeed:async()=>catalog(),catalogTimeout:5,
    fetchRemote:async (_url,{signal})=>new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))});
  const tooLarge=createVodArchiveMirror({readSeed:async()=>catalog(),fetchRemote:async()=>
    new Response('{}',{headers:{'Content-Length':String(2*1024*1024+1)}})});
  for (const mirror of [timeout,tooLarge]) {
    const response=await mirror(request());
    assert.equal(response.status,200);
    assert.equal((await response.json()).updatedAt,baseTime);
  }
  const noSnapshot=createVodArchiveMirror({fetchRemote:async()=>new Response(null,{status:404})});
  assert.equal((await noSnapshot(request())).status,503);
});

test('rejects a newer snapshot that drops known meetings and permits an initially empty archive',async()=>{
  let time=Date.parse(baseTime);
  const newer=catalog('2026-11-26T02:30:00Z');
  const added={...newer.meetings[0],id:'5555',status:'pending',files:{},
    officialPage:'https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5555'};
  let remote={...newer,meetings:[added]};
  const handler=createVodArchiveMirror({clock:()=>time,readSeed:async()=>catalog(),fetchRemote:async()=>Response.json(remote)});
  assert.deepEqual((await (await handler(request())).json()).meetings.map(row=>row.id),['5554']);
  time+=300_001;
  remote.meetings=[...newer.meetings,added];
  assert.deepEqual((await (await handler(request())).json()).meetings.map(row=>row.id),['5554','5555']);
  const empty=createVodArchiveMirror({fetchRemote:async()=>Response.json({...newer,meetings:[]})});
  assert.deepEqual((await (await empty(request())).json()).meetings,[]);
});

test('serves local immutable bytes first and requires the full remote digest on GET and HEAD',async()=>{
  let calls=[], remote=hwpx;
  const mirror=createVodArchiveMirror({readLocalFile:async name=>name===txtName ? txt : null,
    fetchRemote:async url=>{calls.push(url); return new Response(remote);}});
  const local=await mirror(request(route(txtName)));
  assert.equal(local.headers.get('Content-Type'),'text/plain; charset=utf-8');
  assert.match(local.headers.get('Cache-Control'),/immutable/);
  assert.deepEqual(Buffer.from(await local.arrayBuffer()),txt);
  assert.deepEqual(calls,[]);
  const head=await mirror(request(route(hwpxName),'HEAD'));
  assert.equal(head.status,200);
  assert.equal(head.headers.get('Content-Type'),'application/hwp+zip');
  assert.equal(head.headers.get('Content-Disposition'),'attachment');
  assert.equal(head.headers.get('Content-Length'),String(hwpx.length));
  assert.equal(await head.text(),'');
  assert.deepEqual(calls,[upstream+'files/'+hwpxName]);
  remote=Buffer.from('unexpected bytes');
  for (const method of ['GET','HEAD']) assert.equal((await mirror(request(route(hwpxName),method))).status,502);
  assert.equal((await mirror(request(route('5554-ABCDEF.txt')))).status,404);
  assert.equal((await mirror(request(route(hwpxName),'PUT'))).status,405);
  assert.equal(calls.length,3);
});

test('packaged Sites server serves the same validated seed and hashes as the working assets',async t=>{
  let source;
  try { source=JSON.parse(await readFile(new URL('../dist/data/vod-archive.json',import.meta.url),'utf8')); }
  catch(error) { if (error.code==='ENOENT') return t.skip('No generated archive seed'); throw error; }
  const oldFetch=globalThis.fetch;
  globalThis.fetch=async url=>{
    assert.equal(url,upstream+'catalog.json');
    return new Response(null,{status:404});
  };
  try {
    const {default:bundle}=await import('../dist/server/index.js');
    const response=await bundle.fetch(request(),{});
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),validateVodArchiveCatalog(source));
    const latest=source.meetings.find(row=>row.files?.hwpx);
    if (latest) {
      const fileUrl=latest.files.hwpx;
      const artifact=await bundle.fetch(request(fileUrl),{});
      assert.equal(artifact.status,200);
      assert.deepEqual(Buffer.from(await artifact.arrayBuffer()),
        await readFile(new URL('../dist'+fileUrl,import.meta.url)));
    }
  } finally { globalThis.fetch=oldFetch; }
});
