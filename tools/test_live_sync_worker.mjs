import assert from 'node:assert/strict';
import test from 'node:test';
import {createLiveSync} from '../worker/live-sync.mjs';

const now = Date.parse('2026-12-15T05:00:00Z');
const base = 'https://cast.sncouncil.go.kr:4443/live/ch1.sdp/';
const meeting = {id:'777', provider:'hls', scheduledAt:new Date(now - 1000).toISOString(),
  endsAt:new Date(now + 60000).toISOString(), playlist:base + 'playlist.m3u8'};
const env = {COUNCIL_WHISPER_ORIGIN:'https://approved.example', COUNCIL_WHISPER_TOKEN:'test-only'};
const root = 'https://desk.example/api/live/sync?meetingId=777';
const query = '&sn=5693&count=2';
const post = (params=query, body='{}') => new Request(root + params,
  {method:'POST', headers:{'Content-Type':'application/json'}, body});
const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=600000\nchunklist_w123.m3u8\n';
const list = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:5693\n#EXTINF:5,\nmedia_w123_5693.ts\n#EXTINF:5,\nmedia_w123_5694.ts';
const cue = {start:0, end:1.25, text:'질의합니다.', rawText:'질의합니다.', flags:[]};
const valid = {version:1, duration:10, cues:[cue]};

function fixture({playlist=list, index=master, result=valid, status=200}={}) {
  const calls = [], inputs = [];
  let time = now;
  const handler = createLiveSync({
    clock:() => time,
    extractLiveAudio(data) {
      inputs.push([...data]);
      return {audio:Uint8Array.of(97,98,99),duration:data.length * 5, offset:0};
    },
    async fetcher(url, options) {
      calls.push({url, options});
      if (url === env.COUNCIL_WHISPER_ORIGIN + '/transcribe') {
        return new Response(JSON.stringify(result), {status});
      }
      const data = {'playlist.m3u8':index, 'chunklist_w123.m3u8':playlist,
        'media_w123_5693.ts':Uint8Array.of(3), 'media_w123_5694.ts':Uint8Array.of(4)};
      return new Response(data[url.slice(base.length)] || 'bad');
    }
  });
  return {handler, calls, inputs, advance:ms => {time += ms;}};
}

test('disabled without both settings or a current official meeting, no probes', async () => {
  const {handler, calls} = fixture();
  for (const settings of [{}, {...env, COUNCIL_WHISPER_TOKEN:''},
    ...['http://remote.example','https://remote.example/a','https://user@remote.example',
        'https://remote.example?q=1'].map(COUNCIL_WHISPER_ORIGIN => ({...env, COUNCIL_WHISPER_ORIGIN}))]) {
    assert.deepEqual(await (await handler(new Request(root), settings, meeting)).json(), {ready:false});
    assert.ok((await handler(post(), settings, meeting)).status >= 400);
  }
  const health = await handler(new Request(root), env, meeting);
  assert.deepEqual(await health.json(), {ready:true, version:1, model:'whisper-small'});
  for (const invalid of [null, {...meeting, id:'1'}, {...meeting, scheduledAt:'bad'},
    {...meeting, endsAt:new Date(now - 1).toISOString()}, {...meeting, playlist:base + '../playlist.m3u8'},
    {...meeting, playlist:'https://other.example:4443/live/ch1.sdp/playlist.m3u8'}]) {
    assert.ok((await handler(post(), env, invalid)).status >= 400);
  }
  assert.equal(calls.length, 0);
});

test('two listed fragments in order, one deduplicated call, no credential forwarding to the council', async () => {
  const {handler, calls, inputs, advance} = fixture({result:{...valid, private:'omit'}});
  const invoke = () => handler(post(), env, meeting);
  const responses = await Promise.all([invoke(), invoke()]);
  responses.push(await invoke());
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), {...valid,
      digest:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'});
  }
  assert.deepEqual(inputs, [[3,4]]);
  assert.deepEqual(calls.map(x => x.url), ['playlist.m3u8','chunklist_w123.m3u8',
    'media_w123_5693.ts','media_w123_5694.ts'].map(name => base + name).concat('https://approved.example/transcribe'));
  for (const {options} of calls) {
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
  }
  for (const {options} of calls.slice(0,4)) assert.equal(new Headers(options.headers).has('Authorization'), false);
  const last = calls.at(-1).options;
  assert.equal(new Headers(last.headers).get('Authorization'), 'Bearer test-only');
  assert.equal(new Headers(last.headers).get('Content-Type'), 'audio/mp4');
  assert.deepEqual([...last.body], [97,98,99]);
  advance(30000);
  assert.equal((await invoke()).status, 200);
  assert.equal(inputs.length, 2);
});

test('one segment allowed, missing, extra parameters, URL and audio inputs denied', async () => {
  const {handler, calls, inputs} = fixture({result:{...valid, duration:5}});
  for (const req of [post(query, '{"url":"https://elsewhere"}'), post(query, 'audio'), post(query, 'x'.repeat(128)),
    post('&sn=-1&count=1'), post('&sn=5693&count=3'), post(query + '&sn=5694'), post(query + '&url=file')]) {
    assert.ok((await handler(req, env, meeting)).status >= 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await handler(post('&sn=5694&count=1'), env, meeting)).status, 200);
  assert.deepEqual(inputs, [[4]]);
  assert.ok((await handler(post('&sn=5694&count=2'), env, meeting)).status >= 400);
  assert.ok((await handler(post('&sn=5692&count=1'), env, meeting)).status >= 400);
  assert.equal(inputs.length, 1);
});

test('reject forged links, sequence mismatches, discontinuities and oversized playlists before fetching media', async () => {
  for (const config of [{index:master.replace('chunklist_', 'https://other/child_')},
    {playlist:list.replace('media_w123_5693', '../media_w123_5693')},
    {playlist:list.replace('media_w123_5694', 'media_w123_5695')},
    {playlist:list.replace('media_w123_5694', '#EXT-X-DISCONTINUITY\nmedia_w123_5694')},
    {playlist:list + '\n#EXT-X-ENDLIST'}, {playlist:'#'.repeat(100000)}]) {
    const {handler, calls} = fixture(config);
    assert.ok((await handler(post(), env, meeting)).status >= 400);
    assert.ok(calls.every(x => [base + 'playlist.m3u8', base + 'chunklist_w123.m3u8'].includes(x.url)));
  }
});

test('do not expose or cache bad upstream results', async () => {
  for (const config of [{status:302}, {status:500, result:env}, {result:{...valid, duration:11}},
    {result:{...valid, cues:[{...cue, end:11}]}}, {result:{...valid, cues:[{...cue, text:1}]}},
    {result:{...valid, cues:[{...cue, flags:[{}]}]}}]) {
    const {handler, inputs} = fixture(config);
    for (let i=0;i<2;i++) {
      const response = await handler(post(), env, meeting);
      assert.ok(response.status >= 500);
      assert.doesNotMatch(await response.text(), /approved\.example|test-only/);
    }
    assert.equal(inputs.length, 2);
  }
});
