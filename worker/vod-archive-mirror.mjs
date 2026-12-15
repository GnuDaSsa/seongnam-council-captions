const vodArchiveBase = 'https://raw.githubusercontent.com/GnuDaSsa/seongnam-council-captions/caption-quality-log/vod-archive/';
const vodArchiveFiles = '/data/vod-archive/';
const vodArchiveLaunch = '2026-11-25';
const vodArchiveId = /^[1-9]\d{0,7}$/;
const vodArchiveFilename = /^([1-9]\d{0,7})-([a-f0-9]{64})\.(txt|hwpx)$/;
const vodArchiveStatuses = new Set(['official', 'automatic', 'partial', 'pending']);
const vodArchiveTypes = {txt:'text/plain; charset=utf-8', hwpx:'application/hwp+zip'};
const vodArchiveCatalogLimit = 2 * 1024 * 1024;
const vodArchiveFileLimit = 16 * 1024 * 1024;
const vodArchiveHeaders = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'};

function vodArchiveError(method,status,message,extraHeaders={}) {
  return new Response(method==='HEAD' ? null : message,{status,headers:{...vodArchiveHeaders,...extraHeaders}});
}

function vodArchiveUrl(value, hosts, allowedPort='') {
  if (typeof value!=='string' || value.length>2500) return null;
  try {
    const url=new URL(value);
    return url.protocol==='https:' && (!url.port || url.port===allowedPort) && !url.username && !url.password &&
      hosts.includes(url.hostname) ? url : null;
  } catch { return null; }
}

function vodArchiveDate(value) {
  return typeof value==='string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
}

function vodArchiveDocumentFiles(value,id,status) {
  if (value===undefined) return {};
  if (!value || typeof value!=='object' || Array.isArray(value)) return null;
  const files={};
  for (const [type,path] of Object.entries(value)) {
    const match=typeof path==='string' && path.startsWith(vodArchiveFiles) &&
      vodArchiveFilename.exec(path.slice(vodArchiveFiles.length));
    if (status==='pending' || match?.[1]!==id || match?.[3]!==type) return null;
    files[type]=path;
  }
  return files;
}

export function validateVodArchiveCatalog(data) {
  const changed=data?.updatedAt;
  if (data?.schemaVersion!==1 || data.launchDate!==vodArchiveLaunch ||
      typeof changed!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(changed) ||
      !Number.isFinite(Date.parse(changed)) || new Date(changed).toISOString()!==(changed.includes('.') ? changed : changed.replace('Z','.000Z')) ||
      !Array.isArray(data.meetings) || data.meetings.length>5000) return null;
  const source=vodArchiveUrl(data.sourceUrl,['cast.sncouncil.go.kr']);
  if (!source) return null;
  const ids=new Set(), meetings=[];
  for (const row of data.meetings) {
    const id=String(row?.id ?? '');
    const page=vodArchiveUrl(row?.officialPage,['cast.sncouncil.go.kr']);
    if (!vodArchiveId.test(id) || ids.has(id) || !vodArchiveDate(row.date) || row.date<vodArchiveLaunch ||
        typeof row.title!=='string' || !row.title.trim() || row.title.length>300 ||
        typeof row.body!=='string' || row.body.length>200 || !vodArchiveStatuses.has(row.status) ||
        !page || page.pathname!=='/vod/vod_view.jsp' || page.searchParams.getAll('pk_vod_no').length!==1 ||
        page.searchParams.get('pk_vod_no')!==id) return null;
    ids.add(id);
    const files=vodArchiveDocumentFiles(row.files,id,row.status);
    const captures=vodArchiveDocumentFiles(row.captureFiles,id,row.status);
    if (!files || !captures) return null;
    const meeting={id,date:row.date,title:row.title,body:row.body,officialPage:page.href,status:row.status,files};
    if (row.captureFiles!==undefined) meeting.captureFiles=captures;
    for (const key of ['label','coverage','captureCoverage']) {
      if (typeof row[key]==='string' && row[key].length<=1500) meeting[key]=row[key];
    }
    const playlist=vodArchiveUrl(row.playlist,['cast.sncouncil.go.kr'],'4443');
    if (playlist) meeting.playlist=playlist.href;
    const minutes=vodArchiveUrl(row.minutesUrl,['www.sncouncil.go.kr','sncouncil.go.kr','cast.sncouncil.go.kr']);
    if (minutes) meeting.minutesUrl=minutes.href;
    meetings.push(meeting);
  }
  return {schemaVersion:1,launchDate:vodArchiveLaunch,updatedAt:changed,sourceUrl:source.href,meetings};
}

async function readVodMirrorBytes(response, limit) {
  if (!response.body || Number(response.headers.get('Content-Length'))>limit) {
    await response.body?.cancel();
    throw Error('Archive response exceeds limit');
  }
  const reader=response.body.getReader();
  const parts=[];
  let size=0;
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    size+=value.byteLength;
    if (size>limit) { await reader.cancel(); throw Error('Archive response exceeds limit'); }
    parts.push(value);
  }
  const bytes=new Uint8Array(size);
  let offset=0;
  for (const part of parts) { bytes.set(part,offset); offset+=part.byteLength; }
  return bytes;
}

export function createVodArchiveMirror({readSeed=async()=>null, readLocalFile=async()=>null, fetchRemote=fetch,
  clock=Date.now, catalogTimeout=2000, fileTimeout=8000} = {}) {
  let latest, pending, nextCheck=0;
  const update=valid=>{
    if (!valid) return false;
    if (latest && Date.parse(valid.updatedAt)<=Date.parse(latest.updatedAt)) return true;
    const ids=new Set(valid.meetings.map(meeting=>meeting.id));
    if (latest?.meetings.some(meeting=>!ids.has(meeting.id))) return false;
    latest=valid;
    return true;
  };
  async function download(name, limit, timeout) {
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeout);
    try {
      const result=await fetchRemote(vodArchiveBase+name,{signal:controller.signal,redirect:'error'});
      if (result.status===404) { await result.body?.cancel(); return null; }
      if (!result.ok) { await result.body?.cancel(); throw Error('Archive mirror unavailable'); }
      return await readVodMirrorBytes(result,limit);
    } finally { clearTimeout(timer); }
  }
  async function refresh() {
    try { update(validateVodArchiveCatalog(await readSeed())); } catch {}
    try {
      const bytes=await download('catalog.json',vodArchiveCatalogLimit,catalogTimeout);
      const data=bytes && validateVodArchiveCatalog(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
      if (!update(data)) throw Error('Invalid mirrored catalog');
      nextCheck=clock()+60_000;
    } catch {
      nextCheck=clock()+300_000;
    }
  }
  async function file(name, match, method) {
    const [, , hash,ext]=match;
    let bytes=await readLocalFile(name,vodArchiveFileLimit).catch(()=>null);
    if (!bytes) {
      try { bytes=await download('files/'+name,vodArchiveFileLimit,fileTimeout); }
      catch { return vodArchiveError(method,503,'Archive file unavailable'); }
    }
    if (!bytes) return vodArchiveError(method,404,'Archive file not found');
    if (bytes.byteLength>vodArchiveFileLimit) return vodArchiveError(method,502,'Archive file exceeds limit');
    const digest=await crypto.subtle.digest('SHA-256',bytes);
    const hex=Array.from(new Uint8Array(digest),value=>value.toString(16).padStart(2,'0')).join('');
    if (hex!==hash) return vodArchiveError(method,502,'Archive file digest mismatch');
    return new Response(method==='HEAD' ? null : bytes,{headers:{...vodArchiveHeaders,
      'Cache-Control':'public, max-age=31536000, immutable','Content-Type':vodArchiveTypes[ext],
      'Content-Length':String(bytes.byteLength),'Content-Disposition':'attachment'}});
  }
  return async request=>{
    const url=new URL(request.url);
    const method=request.method;
    if (method!=='GET' && method!=='HEAD') return vodArchiveError(method,405,'Read only',{Allow:'GET, HEAD'});
    if (url.search) return vodArchiveError(method,400,'Invalid archive request');
    if (url.pathname==='/api/vod/archive') {
      if (clock()>=nextCheck) {
        pending ??= refresh().finally(()=>{pending=null;});
        await pending;
      }
      if (!latest) return vodArchiveError(method,503,'Archive catalog unavailable');
      return new Response(method==='HEAD' ? null : JSON.stringify(latest),
        {headers:{...vodArchiveHeaders,'Content-Type':'application/json; charset=utf-8'}});
    }
    const name=url.pathname.slice(vodArchiveFiles.length);
    const match=url.pathname.startsWith(vodArchiveFiles) && vodArchiveFilename.exec(name);
    return match ? file(name,match,method) : vodArchiveError(method,404,'Archive file not found');
  };
}
