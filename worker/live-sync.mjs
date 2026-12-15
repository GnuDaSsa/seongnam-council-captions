// The browser may choose only a published sequence number, never a media URL or audio.
export function createLiveSync({extractLiveAudio, fetcher=fetch, clock=Date.now}) {
  const cache = new Map();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  const limit = 8 * 1024 * 1024;
  const respond = (body, status=200) => new Response(JSON.stringify(body), {status, headers:{
    'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'
  }});
  class Failure extends Error {
    constructor(status) { super(); this.status = status; }
  }
  function requireValid(value, status=502) {
    if (!value) throw new Failure(status);
  }
  function config(env) {
    const origin = env?.COUNCIL_WHISPER_ORIGIN, token = env?.COUNCIL_WHISPER_TOKEN;
    if (typeof origin !== 'string' || typeof token !== 'string' || !/^[\x21-\x7e]{1,4096}$/.test(token)) return null;
    try {
      const url = new URL(origin);
      if (url.protocol === 'https:' && (origin === url.origin || origin === url.origin + '/')) {
        return {origin:url.origin, token};
      }
    } catch {}
    return null;
  }
  async function bounded(message, max, status=502) {
    requireValid(message.body && Number(message.headers.get('Content-Length')) <= max, status);
    const reader = message.body.getReader(), chunks = [];
    let size = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > max) {
          reader.cancel().catch(() => {});
          throw new Failure(status);
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const bytes = new Uint8Array(size);
    let pos = 0;
    for (const chunk of chunks) { bytes.set(chunk, pos); pos += chunk.length; }
    return bytes;
  }
  async function timed(ms, operation) {
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([operation(controller.signal), new Promise((_, reject) => {
        timer = setTimeout(() => { controller.abort(); reject(new Failure(504)); }, ms);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function read(url, max, signal, options={}) {
    requireValid(!signal.aborted, 504);
    const response = await fetcher(url, {...options, signal, redirect:'error'});
    requireValid(response.status === 200 && !response.redirected, response.status === 429 ? 503 : 502);
    return bounded(response, max);
  }
  async function playlist(url, signal) {
    const text = decoder.decode(await read(url, 65536, signal));
    const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    requireValid(lines.shift() === '#EXTM3U');
    return lines;
  }
  async function audio(playlistUrl, sn, count, signal) {
    const base = playlistUrl.slice(0, -'playlist.m3u8'.length);
    const master = (await playlist(playlistUrl, signal)).filter(s => !s.startsWith('#'));
    const child = /^chunklist_(w\d{1,16})\.m3u8$/.exec(master[0]);
    requireValid(master.length === 1 && child);
    const lines = await playlist(base + child[0], signal);
    const seq = lines.filter(s => s.startsWith('#EXT-X-MEDIA-SEQUENCE:'));
    requireValid(seq.length === 1 && /^#EXT-X-MEDIA-SEQUENCE:\d{1,12}$/.test(seq[0]));
    const first = Number(seq[0].split(':')[1]), names = [];
    for (const line of lines) {
      requireValid(!/^#EXT-X-(?:KEY|BYTERANGE|MAP|DISCONTINUITY$|ENDLIST|GAP|SKIP)/.test(line));
      if (line.startsWith('#')) continue;
      requireValid(line === 'media_' + child[1] + '_' + (first + names.length) + '.ts');
      names.push(line);
    }
    requireValid(sn >= first && sn + count <= first + names.length && sn >= first + names.length - 6, 409);
    const parts = await Promise.all(names.slice(sn - first, sn - first + count).map(name => read(base + name, limit, signal)));
    const size = parts.reduce((n, part) => n + part.length, 0);
    requireValid(size <= limit && parts.every(part => part.length > 0));
    const joined = new Uint8Array(size);
    joined.set(parts[0]);
    if (count === 2) joined.set(parts[1], parts[0].length);
    const clip = extractLiveAudio(joined,count===2 ? parts[0].length : 0);
    requireValid(clip.audio instanceof Uint8Array && clip.audio.length && clip.audio.length <= 1048576 &&
      Number.isFinite(clip.duration) && clip.duration > 0 && clip.duration <= 12.5);
    return clip;
  }
  async function infer(settings, url, sn, count) {
    const clip = await timed(6000, signal => audio(url, sn, count, signal));
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', clip.audio));
    const digest = Array.from(hash, n => n.toString(16).padStart(2, '0')).join('');
    const output = await timed(12000, signal => read(settings.origin + '/transcribe', 65536, signal, {
      method:'POST', body:clip.audio, headers:{'Content-Type':'audio/mp4', Authorization:'Bearer ' + settings.token}
    }));
    const data = JSON.parse(decoder.decode(output));
    requireValid(data?.version === 1 && Number.isFinite(data.duration) && data.duration > 0 && data.duration <= 12.5 &&
      Math.abs(data.duration - clip.duration) <= 0.08 && Array.isArray(data.cues) && data.cues.length <= 100);
    let last = 0;
    const cues = data.cues.map(({start, end, text, rawText, flags}) => {
      requireValid(Number.isFinite(start) && Number.isFinite(end) && start >= last && start < end && end <= data.duration &&
        [text, rawText].every(s => typeof s === 'string' && s.trim() && s.length <= 2000) &&
        Array.isArray(flags) && flags.length <= 12 && flags.every(s => typeof s === 'string' && /^[a-z_]{1,64}$/.test(s)));
      last = start;
      return {start, end, text, rawText, flags};
    });
    return {version:1, duration:data.duration, cues, digest};
  }

  return async (request, env, meeting) => {
    try {
      const settings = config(env), query = new URL(request.url).searchParams, now = clock();
      const id = query.get('meetingId'), url = meeting?.playlist;
      const ready = settings && /^[1-9]\d{0,11}$/.test(id) && query.getAll('meetingId').length === 1 &&
        meeting?.id === id && (!meeting.provider || meeting.provider === 'hls') &&
        Date.parse(meeting.scheduledAt) <= now && now < Date.parse(meeting.endsAt) &&
        /^https:\/\/cast\.sncouncil\.go\.kr:4443\/live\/ch\d{1,5}\.sdp\/playlist\.m3u8$/.test(url);
      if (request.method === 'GET') return respond(ready ? {ready:true, model:'whisper-small', version:1} : {ready:false});
      requireValid(request.method === 'POST', 405);
      requireValid(settings, 503);
      requireValid(ready, 403);
      requireValid([...query].length === 3 && /^(0|[1-9]\d{0,11})$/.test(query.get('sn')) &&
        /^[12]$/.test(query.get('count')), 400);
      const body = await timed(2000, () => bounded(request, 64, 400));
      requireValid(/^\s*\{\s*\}\s*$/.test(decoder.decode(body)), 400);
      const sn = Number(query.get('sn')), count = Number(query.get('count'));
      const key = [settings.origin, id, url, sn, count].join('|');
      for (const [k, item] of cache) if (item.expires <= now) cache.delete(k);
      let item = cache.get(key);
      if (!item) {
        requireValid(cache.size < 24, 429);
        item = {expires:Infinity, result:infer(settings, url, sn, count)};
        cache.set(key, item);
        item.result.then(() => { item.expires = clock() + 10000; }, () => cache.delete(key));
      }
      return respond(await item.result);
    } catch (error) {
      return respond({ready:false}, error instanceof Failure ? error.status : 502);
    }
  };
}
