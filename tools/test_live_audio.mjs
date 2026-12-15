import assert from 'node:assert/strict';
import test from 'node:test';
import {extractLiveAudio} from '../worker/live-audio.mjs';

const silence = [0x21, 0x10, 4, 0x60, 0x8c, 0x1c];
const frame = [0xff, 0xf1, 0x50, 0x80, 1, 0xbf, 0xfc, ...silence];
function packets(id, time, payload) {
  const pts = time == null ? [] : [0x21 | (Math.floor(time / 2 ** 29) & 14), time >>> 22,
    (time >>> 14) | 1, time >>> 7, (time << 1) | 1];
  const length = payload.length + 3 + pts.length;
  const data = [0, 0, 1, id, length >> 8, length, 128, pts.length ? 128 : 0, pts.length, ...pts, ...payload];
  const result = [];
  for (let i = 0; i < data.length; i += 184) {
    const body = data.slice(i, i + 184), extra = 184 - body.length;
    const adaptation = extra ? [extra - 1, ...new Array(extra - 1).fill(0)] : [];
    result.push(0x47, i ? 1 : 65, id, (extra ? 48 : 16) | ((i / 184) & 15), ...adaptation, ...body);
  }
  return result;
}
const stream = (payload, a = 90000, v = 91800) =>
  new Uint8Array([...packets(0xe0, v, [0]), ...packets(0xc0, a, payload)]);

test('AAC samples span TS packets, without ADTS headers in the M4A sample table', () => {
  const {audio, duration, offset, sampleRate, channels} = extractLiveAudio(stream(Array(20).fill(frame).flat()));
  assert.equal(duration, 20 * 1024 / 44100);
  assert.equal(offset, -0.02);
  assert.equal(sampleRate, 44100);
  assert.equal(channels, 2);
  const tags = new TextDecoder('latin1').decode(audio);
  const view = new DataView(audio.buffer, audio.byteOffset, audio.length);
  assert.equal(tags.slice(4, 12), 'ftypM4A ');
  assert.ok(tags.indexOf('moov') < tags.indexOf('mdat'));
  assert.ok(tags.includes('mp4a') && tags.includes('esds'));
  assert.equal(view.getUint32(tags.indexOf('stsz') + 12), 20);
  const pos = view.getUint32(tags.indexOf('stco') + 12);
  assert.equal(pos, tags.indexOf('mdat') + 4);
  assert.deepEqual([...audio.subarray(pos, pos + 120)], Array(20).fill(silence).flat());
});

test('33-bit PTS rollover, missing timestamps and CRC-bearing ADTS', () => {
  const crc = [255, 240, 80, 128, 1, 255, 252, 0, 0, ...silence];
  assert.equal(extractLiveAudio(stream(crc, 900, 2 ** 33 - 900)).offset, 0.02);
  assert.equal(extractLiveAudio(stream(frame, null)).offset, 0);
  assert.equal(extractLiveAudio(stream(frame, 1, null)).offset, 0);
});

test('rejects invalid, truncated, discontinuous, changing and oversized streams', () => {
  const valid = stream(Array(20).fill(frame).flat());
  const gap = valid.slice();
  gap[376 + 3] ^= 1;
  for (const bad of [null, [], new Uint8Array(188), new Uint8Array(9 * 1024 * 1024),
    valid.subarray(0, 188), valid.subarray(0, 376), valid.subarray(1), gap, stream(frame.slice(1)),
    stream(frame.slice(0, -1)), stream([...frame, 255, 241, 76, ...frame.slice(3)]),
    stream([255, 241, 16, ...frame.slice(3)]), stream(Array(520).fill(frame).flat())]) {
    assert.throws(() => extractLiveAudio(bad), /invalid live audio/i);
  }
});

test('a paired HLS input tolerates a counter reset only at the exact boundary with continuous audio PTS',()=>{
  const one=stream(Array(25).fill(frame).flat(),90000,91800);
  const at=90000+Math.round(25*1024*90000/44100);
  const two=stream(Array(20).fill(frame).flat(),at,at+1800);
  const join=second=>new Uint8Array([...one,...second]);
  assert.throws(()=>extractLiveAudio(join(two)));
  assert.equal(extractLiveAudio(join(two),one.length).duration,45*1024/44100);
  assert.throws(()=>extractLiveAudio(join(two),one.length-1));
  assert.throws(()=>extractLiveAudio(join(stream(frame,at+36000)),one.length));
  assert.throws(()=>extractLiveAudio(join(stream(frame,null)),one.length));
  assert.throws(()=>extractLiveAudio(join(one),one.length));
});
