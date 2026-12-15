// One council HLS segment or two adjacent segments with a known packet boundary.
export function extractLiveAudio(input, splitAt=0) {
  const check = ok => { if (!ok) throw new Error('Invalid live audio segment'); };
  check(input instanceof Uint8Array && input.length > 0 && input.length <= 8 * 1024 * 1024 && input.length % 188 === 0);
  check(Number.isInteger(splitAt) && splitAt>=0 && splitAt<input.length && splitAt%188===0);
  let boundary, secondPTS, needSecond=false, verified=false;
  const data = new Uint8Array(Math.min(input.length, 1024 * 1024));
  let pid, counter, remaining = 0, used = 0, videoPTS, audioPTS;
  function pts(packet) {
    if (packet.length < 14 || !(packet[7] & 128) || packet[8] < 5 ||
        !(packet[9] & packet[11] & packet[13] & 1)) return null;
    return (packet[9] & 14) * 2 ** 29 + packet[10] * 2 ** 22 + (packet[11] & 254) * 16384 +
      packet[12] * 128 + (packet[13] >> 1);
  }

  // Select the MPEG audio PES stream by stream_id. Validate its continuity and
  // declared lengths before stitching together ADTS frames crossing packets.
  for (let i = 0; i < input.length; i += 188) {
    if (splitAt && i===splitAt) {
      // Some muxers start their continuity counter over with every complete
      // HLS segment. Only accept that at an exact PES and AAC frame boundary,
      // and independently verify the audio PTS against the decoded sample count.
      check(remaining<=0 && used>0 && audioPTS!=null);
      boundary=used;
      needSecond=true;
      counter=undefined;
    }
    const flags = input[i + 1], control = input[i + 3], id = ((flags & 31) << 8) | input[i + 2];
    check(input[i] === 0x47 && !(flags & 128) && (control & 48));
    if (!(control & 16) || (!(flags & 64) && id !== pid)) continue;
    const pos = i + 4 + ((control & 32) ? 1 + input[i + 4] : 0);
    check(pos < i + 188);
    let payload = input.subarray(pos, i + 188);
    if (flags & 64) {
      const pes = payload.length >= 9 && payload[0] === 0 && payload[1] === 0 && payload[2] === 1;
      if (!pes || (payload[3] & 224) !== 192) {
        check(id !== pid);
        if (pes && (payload[3] & 240) === 224 && videoPTS === undefined) videoPTS = pts(payload);
        continue;
      }
      check(remaining <= 0 && (pid === undefined || pid === id) && (payload[6] & 192) === 128);
      if (pid === undefined) audioPTS = pts(payload);
      if (needSecond) {
        secondPTS=pts(payload);
        check(secondPTS!=null);
        needSecond=false;
      }
      pid = id;
      const length = payload[4] * 256 + payload[5], header = 9 + payload[8];
      check(header <= payload.length && (!length || length + 6 > header));
      remaining = length ? length + 6 - header : -1;
      payload = payload.subarray(header);
    }
    check(!needSecond && !(control & 192) && (counter === undefined || (control & 15) === ((counter + 1) & 15)));
    counter = control & 15;
    if (remaining !== -1) {
      check(payload.length <= remaining);
      remaining -= payload.length;
    }
    check(used + payload.length <= data.length);
    data.set(payload, used);
    used += payload.length;
  }
  check(used && remaining <= 0);

  const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const sizes = [];
  let sampleRate, channels, config, bytes = 0;
  for (let i = 0; i < used;) {
    check(i + 7 <= used && data[i] === 255 && (data[i + 1] & 246) === 240 &&
      data[i + 2] >> 6 === 1 && !(data[i + 6] & 3)); // AAC-LC, one raw block
    const freq = (data[i + 2] >> 2) & 15, count = ((data[i + 2] & 1) << 2) | (data[i + 3] >> 6);
    const header = (data[i + 1] & 1) ? 7 : 9;
    const length = ((data[i + 3] & 3) << 11) | (data[i + 4] << 3) | (data[i + 5] >> 5);
    check(length > header && i + length <= used && rates[freq] <= 65535 && (count === 1 || count === 2));
    if (!i) {
      sampleRate = rates[freq];
      channels = count;
      config = (2 << 11) | (freq << 7) | (count << 3);
    }
    check(sampleRate === rates[freq] && channels === count);
    if (i===boundary) {
      const delta=secondPTS-audioPTS;
      const elapsed=(delta-Math.round(delta/2**33)*2**33)/90000;
      check(elapsed>0 && Math.abs(elapsed-sizes.length*1024/sampleRate)<.09);
      verified=true;
    }
    sizes.push(length - header);
    check(sizes.length * 1024 <= sampleRate * 12);
    data.copyWithin(bytes, i + header, i + length);
    bytes += length - header;
    i += length;
  }

  check(!splitAt || verified);
  const ticks = sizes.length * 1024, duration = ticks / sampleRate;
  const delta = audioPTS == null || videoPTS == null ? 0 : audioPTS - videoPTS;
  const seconds = (delta - Math.round(delta / 2 ** 33) * 2 ** 33) / 90000;
  const offset = Math.abs(seconds) <= duration ? seconds : 0;

  // Non-fragmented MPEG-4, one audio track and one chunk of raw AAC samples.
  const u16 = n => Uint8Array.of(n >> 8, n);
  const u32 = (...values) => {
    const view = new DataView(new ArrayBuffer(values.length * 4));
    values.forEach((v, i) => view.setUint32(i * 4, v));
    return new Uint8Array(view.buffer);
  };
  const join = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let pos = 0;
    for (const part of parts) { out.set(part, pos); pos += part.length; }
    return out;
  };
  const ascii = s => Uint8Array.from(s, c => c.charCodeAt(0));
  const box = (tag, ...parts) => join(u32(8 + parts.reduce((n, p) => n + p.length, 0)), ascii(tag), ...parts);
  const full = (tag, ...parts) => box(tag, u32(0), ...parts);
  const ftyp = box('ftyp', ascii('M4A '), u32(512), ascii('M4A isomiso2mp41'));
  const matrix = u32(65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000);
  const clock = u32(0, 0, sampleRate, ticks);
  const mvhd = full('mvhd', clock, u32(65536, 0x01000000, 0, 0), matrix, u32(0, 0, 0, 0, 0, 0, 2));
  const tkhd = box('tkhd', u32(7, 0, 0, 1, 0, ticks, 0, 0, 0, 0x01000000), matrix, u32(0, 0));
  const mdhd = full('mdhd', clock, u32(0x55c40000));
  const hdlr = full('hdlr', u32(0), ascii('soun'), u32(0, 0, 0), ascii('SoundHandler\0'));
  const dinf = box('dinf', full('dref', u32(1), box('url ', u32(1))));
  const bitrate = Math.round(bytes * 8 / duration);
  const esds = full('esds', [3, 25, 0, 1, 0, 4, 17, 64, 21, 0, 32, 0],
    u32(bitrate, bitrate), [5, 2], u16(config), [6, 1, 2]);
  const mp4a = box('mp4a', u32(0, 1, 0, 0), u16(channels), u16(16), u32(0, sampleRate * 65536), esds);
  const tables = [full('stsd', u32(1), mp4a), full('stts', u32(1, sizes.length, 1024)),
    full('stsc', u32(1, 1, sizes.length, 1)), full('stsz', u32(0, sizes.length, ...sizes))];
  function movie(chunkOffset) {
    const stbl = box('stbl', ...tables, full('stco', u32(1, chunkOffset)));
    const minf = box('minf', full('smhd', u32(0)), dinf, stbl);
    return box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, minf)));
  }
  // Put the index first so a decoder can read the audio on a non-seekable pipe.
  const moov = movie(ftyp.length + movie(0).length + 8);
  return {audio: join(ftyp, moov, box('mdat', data.subarray(0, bytes))), duration, offset, sampleRate, channels};
}
