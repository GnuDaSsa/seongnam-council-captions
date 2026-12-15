"""Pure in-memory requests and synthetic PCM. No listening sockets or model files."""
import io
import json
import os
import sys
import threading
import unittest
from contextlib import nullcontext
from types import SimpleNamespace as NS
from unittest.mock import Mock, patch

if __package__:
    from . import whisper_sync_server as svc
else:
    import whisper_sync_server as svc


class Request:
    def __init__(self, data):
        self.data = io.BytesIO(data)
        self.response = bytearray()

    def settimeout(self, seconds):
        pass

    def makefile(self, *args):
        return self.data

    def sendall(self, data):
        self.response.extend(data)


class Requests(unittest.TestCase):
    def setUp(self):
        self.server = NS(server_port=4197, model=Mock(), token='', busy=threading.Lock(), slots=threading.BoundedSemaphore(2))

    def call(self, route='GET /health', *, host='127.0.0.1:4197', origin=svc.ORIGIN,
             headers=(), body=b'', client='127.0.0.1'):
        lines = [route + ' HTTP/1.1', 'Host: ' + host, *headers]
        if origin is not None:
            lines.append('Origin: ' + origin)
        req = Request(('\r\n'.join(lines) + '\r\n\r\n').encode() + body)
        svc.Handler(req, (client, 4321), self.server)
        head, raw = bytes(req.response).split(b'\r\n\r\n', 1)
        return int(head.split()[1]), head.decode(), json.loads(raw) if raw else None

    def test_health_and_access(self):
        status, head, result = self.call(host='localhost:4197')
        self.assertEqual(status, 200)
        self.assertEqual(result, {'model': 'whisper-small', 'ready': True, 'version': 1})
        self.assertIn('Access-Control-Allow-Origin: ' + svc.ORIGIN, head)
        self.assertEqual(self.call(origin=None)[0], 200)
        for kw in [dict(host='evil.example:4197'), dict(host='localhost:8197'),
                   dict(client='203.0.113.1', origin=None), dict(origin='null'),
                   dict(origin=svc.ORIGIN + '.other'), dict(headers=['Host: localhost:4197']),
                   dict(headers=['Origin: ' + svc.ORIGIN])]:
            self.assertEqual(self.call(**kw)[0], 403)
        self.assertEqual(self.call('GET /else')[0], 404)

    def test_token_and_preflight(self):
        self.server.token = 'secret'
        self.assertEqual(self.call()[0], 401)
        self.assertEqual(self.call(headers=['Authorization: Bearer secret'])[0], 200)
        self.assertEqual(self.call('POST /transcribe', headers=['Authorization: Bearer other'])[0], 401)
        headers = ['Access-Control-Request-Method: POST', 'Access-Control-Request-Private-Network: true',
                   'Access-Control-Request-Headers: content-type, authorization']
        status, head, _ = self.call('OPTIONS /transcribe', headers=headers)
        self.assertEqual(status, 204)
        self.assertIn('Access-Control-Allow-Private-Network: true', head)
        self.assertEqual(self.call('OPTIONS /transcribe', headers=headers, origin=None)[0], 403)
        self.assertEqual(self.call('OPTIONS /transcribe', headers=headers, origin='https://other')[0], 403)

    def test_invalid_payload_and_busy(self):
        mime = 'Content-Type: audio/mp4'
        length = 'Content-Length: 1'
        for fields, expected in [([mime], 411), ([mime, length, length], 400),
                                 ([mime, 'Content-Length: 1048577'], 413), ([length], 415),
                                 ([mime, length, 'Transfer-Encoding: chunked'], 400),
                                 ([mime, 'Content-Length: 4'], 400), ([mime, length], 422)]:
            self.assertEqual(self.call('POST /transcribe', headers=fields, body=b'x')[0], expected)
        with self.server.slots, self.server.slots:
            self.assertEqual(self.call('POST /transcribe', headers=[mime, length], body=b'x')[0], 429)
        self.server.model.transcribe.assert_not_called()

    def test_one_waiting_tab_without_parallel_inference(self):
        entered, finish = threading.Event(), threading.Event()
        replies = []
        def run():
            replies.append(self.call('POST /transcribe', headers=['Content-Type: audio/mp4',
                                'Content-Length: 1'], body=b'x')[0])
        def infer(*args):
            self.assertTrue(self.server.busy.locked())
            entered.set()
            self.assertTrue(finish.wait(2))
            return []
        second_read = threading.Event()
        def decode(_):
            if entered.is_set():
                second_read.set()
            return [0.0] * 16000
        with patch.object(svc, 'decode_audio', side_effect=decode), patch.object(svc, 'transcribe', side_effect=infer) as calls:
            a = threading.Thread(target=run)
            b = threading.Thread(target=run)
            a.start()
            try:
                self.assertTrue(entered.wait(1))
                b.start()
                self.assertTrue(second_read.wait(1))
                self.assertEqual(calls.call_count, 1)
                run()
                self.assertEqual(replies, [429])
            finally:
                finish.set()
                a.join(2)
                if b.ident is not None:
                    b.join(2)
            self.assertEqual(sorted(replies), [200, 200, 429])
            self.assertEqual(calls.call_count, 2)
            self.assertFalse(self.server.busy.locked())

    def test_busy_timeout_releases_slot(self):
        self.server.busy=Mock()
        self.server.busy.acquire.return_value=False
        with patch.object(svc,'decode_audio',return_value=[0.0] * 16000):
            self.assertEqual(self.call('POST /transcribe', headers=['Content-Type: audio/mp4',
                                'Content-Length: 1'], body=b'x')[0],429)
        self.server.busy.acquire.assert_called_once_with(timeout=4)
        self.server.busy.release.assert_not_called()
        with self.server.slots:
            self.assertTrue(self.server.slots.acquire(blocking=False))
            self.server.slots.release()

    def test_post_in_memory(self):
        with patch.object(svc, 'decode_audio', return_value=[0.0] * 16000), \
                patch.object(svc, 'transcribe', return_value=[]) as inference:
            status, _, result = self.call('POST /transcribe', headers=[
                'Content-Type: audio/mp4', 'Content-Length: 1'], body=b'x')
        self.assertEqual(status, 200)
        self.assertEqual(result, {'version': 1, 'duration': 1, 'cues': []})
        inference.assert_called_once()


class Inference(unittest.TestCase):
    def test_filter_and_timing(self):
        def seg(text, start=0, end=1, **kw):
            return NS(text=text, start=start, end=end, **kw)
        model = Mock()
        model.transcribe.return_value = ([seg(' 시정 방향을 묻겠습니다. '), seg('시정 방향을 묻겠습니다.'),
            seg('시청해 주셔서 감사합니다.'), seg('반복 문장' * 6), seg('음성 없음', no_speech_prob=0.99),
            seg('시간 오류', float('nan')), seg('끝입니다.', 1.25, 2.2)], None)
        with patch.dict(sys.modules, {'numpy': NS(max=max, abs=lambda x: list(map(abs, x)))}):
            self.assertEqual(svc.transcribe(model, [0] * 32000), [])
            model.transcribe.assert_not_called()
            result = svc.transcribe(model, [-0.1] * 32000)
        self.assertEqual(result, [
            {'start': 0, 'end': 1, 'text': '시정 방향을 묻겠습니다.', 'rawText': '시정 방향을 묻겠습니다.', 'flags': []},
            {'start': 1.25, 'end': 2, 'text': '끝입니다.', 'rawText': '끝입니다.', 'flags': []}])
        options = model.transcribe.call_args.kwargs
        self.assertEqual(options['language'], 'ko')
        self.assertNotIn('initial_prompt', options)
        self.assertGreaterEqual(options['max_new_tokens'], 80)
        self.assertTrue(options['vad_filter'])
        self.assertIn(options['beam_size'], (1, 2))

    def test_incomplete_syllable_is_flagged_and_preserved_in_raw_only(self):
        model = Mock()
        model.transcribe.return_value = ([NS(text='예탁 원금을 합치\ufffd', start=0, end=1)], None)
        with patch.dict(sys.modules, {'numpy': NS(max=max, abs=lambda x: list(map(abs, x)))}):
            row = svc.transcribe(model, [0.1] * 16000)[0]
        self.assertEqual(row['text'], '예탁 원금을 합치')
        self.assertIn('low_confidence', row['flags'])
        self.assertTrue(row['rawText'].endswith('\ufffd'))

    def test_bounded_resampling(self):
        stream = NS(type='audio', codec_context=NS(name='aac', channels=2, sample_rate=44100))
        container = NS(streams=[stream], decode=lambda **kw: iter([object()]))
        frame = NS(samples=320, to_ndarray=lambda: NS(reshape=lambda n: [0] * frame.samples))
        av = NS(open=Mock(return_value=nullcontext(container)), AudioResampler=Mock(
            return_value=NS(resample=lambda f: [frame] if f else [])))
        np = NS(concatenate=lambda rows: rows[0], isfinite=lambda x: NS(all=lambda: True))
        with patch.dict(sys.modules, {'av': av, 'numpy': np}):
            data = b'\x00\x00\x00\x0cftypM4A '
            self.assertEqual(len(svc.decode_audio(data)), 320)
            av.AudioResampler.assert_called_with(format='flt', layout='mono', rate=16000)
            frame.samples = 200001
            with self.assertRaises(ValueError):
                svc.decode_audio(data)
            stream.type = 'video'
            with self.assertRaises(ValueError):
                svc.decode_audio(data)

    def test_local_model_only(self):
        with patch.dict(os.environ, {'COUNCIL_WHISPER_MODEL': 'local-model'}), \
                patch.dict(sys.modules, {'faster_whisper': NS(WhisperModel=Mock())}), \
                patch.object(svc.Path, 'is_dir', return_value=True):
            svc.load_model()
            args, kwargs = sys.modules['faster_whisper'].WhisperModel.call_args
            self.assertEqual(args, ('local-model',))
            self.assertTrue(kwargs['local_files_only'])
            self.assertEqual((kwargs['device'], kwargs['compute_type'], kwargs['num_workers']), ('cpu', 'int8', 1))


if __name__ == '__main__':
    unittest.main()
