"""Loopback-only Korean Whisper Small inference for a single in-memory AAC clip."""
import argparse
import hmac
import io
import json
import math
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ORIGIN = 'https://seongnam-council-desk.gnudas0923.chatgpt.site'
MAX_BYTES = 1024 * 1024
RATE = 16000
MAX_SAMPLES = 200000  # 12.5 seconds
HOSTS = ('127.0.0.1', 'localhost')


def load_model():
    root = Path(os.getenv('LOCALAPPDATA') or Path.home() / '.local' / 'share')
    default = root / 'SeongnamCouncilDesk' / 'models' / 'faster-whisper-small'
    path = Path(os.getenv('COUNCIL_WHISPER_MODEL') or default)
    if not path.is_dir():
        raise FileNotFoundError('Local Whisper Small model directory not found')
    from faster_whisper import WhisperModel
    return WhisperModel(str(path), device='cpu', compute_type='int8', cpu_threads=3,
                        num_workers=1, local_files_only=True)


def decode_audio(data):
    if not 12 <= len(data) <= MAX_BYTES or data[4:8] != b'ftyp':
        raise ValueError('Invalid MP4')
    import av
    import numpy as np
    # Force the MOV demuxer and disallow external media references.
    options = {'enable_drefs': '0', 'use_absolute_path': '0', 'protocol_whitelist': 'pipe'}
    with av.open(io.BytesIO(data), mode='r', format='mov', options=options) as source:
        if len(source.streams) != 1 or source.streams[0].type != 'audio':
            raise ValueError('Expected one audio stream')
        codec = source.streams[0].codec_context
        if codec.name != 'aac' or codec.channels not in (1, 2) or not 7350 <= codec.sample_rate <= 64000:
            raise ValueError('Unsupported audio format')
        resampler = av.AudioResampler(format='flt', layout='mono', rate=RATE)
        parts, count = [], 0

        def collect(frame):
            nonlocal count
            for out in resampler.resample(frame):
                count += out.samples
                if count > MAX_SAMPLES:
                    raise ValueError('Audio too long')
                parts.append(out.to_ndarray().reshape(-1))

        for frame in source.decode(audio=0):
            collect(frame)
        collect(None)
    if not count:
        raise ValueError('Empty audio')
    pcm = np.concatenate(parts)
    if len(pcm) != count or not np.isfinite(pcm).all():
        raise ValueError('Invalid audio samples')
    return pcm


def transcribe(model, pcm):
    import numpy as np
    if __package__:
        from .shared_stt import quality_decision
    else:
        from shared_stt import quality_decision
    if not len(pcm) or np.max(np.abs(pcm)) < 0.001:
        return []
    duration = len(pcm) / RATE
    # A generic council prompt was echoed as fabricated speech in short
    # budget clips. Post-processing can use meeting vocabulary after ASR.
    segments, _ = model.transcribe(
        pcm, language='ko', beam_size=2, temperature=0.0,
        # Token boundaries can fall in the middle of a Korean syllable.
        # A tight 32-token limit truncated short but fast speech on the floor.
        condition_on_previous_text=False, max_new_tokens=min(176, max(88, round(duration * 17))),
        vad_filter=True, vad_parameters={'min_silence_duration_ms': 400, 'speech_pad_ms': 250})
    result = []
    for seg in segments:
        raw, text, flags = quality_decision(seg)
        if '\ufffd' in text:
            text = text.replace('\ufffd', '').strip()
            if 'low_confidence' not in flags:
                flags.append('low_confidence')
        compact = re.sub(r'[\W_]+', '', raw)
        if (not compact or len(raw) > 2000
                or {'repetition', 'severe_uncertainty'}.intersection(flags)
                or getattr(seg, 'no_speech_prob', 0) > 0.85
                or re.search(r'(.)\1{6,}', compact)
                or re.fullmatch(r'(?:시청해(?:주셔서|주셔서대단히)감사합니다|구독과좋아요(?:부탁드립니다)?|자막제공.*)', compact)):
            continue
        start, end = float(seg.start), float(seg.end)
        if not math.isfinite(start) or not math.isfinite(end) or start < 0 or end > duration + 1:
            continue
        start, end = round(start, 3), min(duration, round(end, 3))
        if end <= start or (result and (start < result[-1]['start'] or
                            (raw == result[-1]['rawText'] and start < result[-1]['end']))):
            continue
        result.append(dict(start=start, end=end, text=text, rawText=raw, flags=flags))
    return result


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def reply(self, status, body=None):
        payload = json.dumps(body, ensure_ascii=False, allow_nan=False).encode() if body is not None else b''
        self.close_connection = True
        self.send_response(status)
        self.send_header('Connection', 'close')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Vary', 'Origin')
        if self.headers.get_all('Origin') == [ORIGIN]:
            self.send_header('Access-Control-Allow-Origin', ORIGIN)
            if status == 204:
                self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
                self.send_header('Access-Control-Allow-Private-Network', 'true')
                self.send_header('Access-Control-Max-Age', '600')
        if status == 401:
            self.send_header('WWW-Authenticate', 'Bearer')
        if status == 429:
            self.send_header('Retry-After', '1')
        if status != 204:
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        if payload:
            self.wfile.write(payload)

    def dispatch(self):
        port = self.server.server_port
        hosts = [f'{name}:{port}' for name in HOSTS] + (list(HOSTS) if port == 80 else [])
        origins = self.headers.get_all('Origin', [])
        if (self.client_address[0] != '127.0.0.1' or len(self.headers.get_all('Host', [])) != 1
                or self.headers['Host'].lower() not in hosts or (origins and origins != [ORIGIN])):
            return self.reply(403)
        method = {'/health': 'GET', '/transcribe': 'POST'}.get(self.path)
        if not method:
            return self.reply(404)
        if self.command == 'OPTIONS':
            if not origins or self.headers.get('Access-Control-Request-Method', method) != method:
                return self.reply(403)
            return self.reply(204)
        token = self.server.token
        if token and (len(self.headers.get_all('Authorization', [])) != 1 or not hmac.compare_digest(
                self.headers['Authorization'].encode(), ('Bearer ' + token).encode())):
            return self.reply(401)
        if self.command != method:
            return self.reply(405)
        if method == 'GET':
            return self.reply(200, {'ready': True, 'model': 'whisper-small', 'version': 1})
        if 'Transfer-Encoding' in self.headers or 'Content-Encoding' in self.headers:
            return self.reply(400)
        if len(self.headers.get_all('Content-Type', [])) != 1 or self.headers.get_content_type() != 'audio/mp4':
            return self.reply(415)
        lengths = self.headers.get_all('Content-Length', [])
        if not lengths:
            return self.reply(411)
        if len(lengths) != 1 or not re.fullmatch(r'[0-9]{1,10}', lengths[0]):
            return self.reply(400)
        length = int(lengths[0])
        if not 0 < length <= MAX_BYTES:
            return self.reply(413 if length else 400)
        if not self.server.slots.acquire(blocking=False):
            return self.reply(429)
        try:
            try:
                data = self.rfile.read(length)
            except TimeoutError:
                return self.reply(408)
            if len(data) != length:
                return self.reply(400)
            try:
                pcm = decode_audio(data)
            except (ValueError, OSError, EOFError):
                return self.reply(422)
            # One other local tab may be using the model for a few seconds.
            # Keep inference serial and stay within the 11 s client deadline.
            if not self.server.busy.acquire(timeout=4):
                return self.reply(429)
            try:
                cues = transcribe(self.server.model, pcm)
            except Exception:
                return self.reply(503)
            finally:
                self.server.busy.release()
        finally:
            self.server.slots.release()
        return self.reply(200, {'version': 1, 'duration': len(pcm) / RATE, 'cues': cues})

    do_GET = do_POST = do_OPTIONS = dispatch


class LocalServer(ThreadingHTTPServer):
    def __init__(self, host, port, model):
        if host not in HOSTS:
            raise ValueError('Loopback host required')
        self.model = model
        self.token = os.getenv('COUNCIL_WHISPER_TOKEN', '')
        self.busy = threading.Lock()
        self.slots = threading.BoundedSemaphore(2)
        super().__init__(('127.0.0.1', port), Handler)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', choices=HOSTS, default='127.0.0.1')
    parser.add_argument('--port', type=int, default=4197)
    args = parser.parse_args()
    with LocalServer(args.host, args.port, load_model()) as server:
        server.serve_forever()


if __name__ == '__main__':
    main()
