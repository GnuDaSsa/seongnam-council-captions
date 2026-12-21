"""Local VOD review. No writes to official minutes or shared subtitles."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
from urllib.parse import urlsplit
import wave

from vod_match import match_turns
from vod_passage import reconcile
from vod_caption_filter import suggest
from vod_plate import directory, scan
from vod_attribution import attribute
from vod_review_html import render, catalog

DATA = Path(__file__).resolve().parents[1] / 'dist' / 'data'
RATE = 16000
UNKNOWN = '미확인'


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def reference(mid):
    if not re.fullmatch(r'[0-9]+', mid):
        raise ValueError('Invalid meeting ID')
    ref = read(DATA / 'vod-transcripts' / (mid + '.json'))
    url = urlsplit(ref['sourceUrl'])
    if (str(ref['meetingId']) != mid or not ref['turns'] or url.scheme != 'https'
            or url.hostname not in {'sncouncil.go.kr', 'www.sncouncil.go.kr', 'cast.sncouncil.go.kr'}):
        raise ValueError('Invalid minutes source')
    meetings = read(DATA / 'vod-index.json')['meetings'] + read(DATA / 'vod-catalog.json')['meetings']
    meeting = next(m for m in meetings if str(m['id']) == mid)
    return meeting, ref


def regions(turns, duration):
    """Keep all voiced time including overlap. Never transcribe a mixed region twice."""
    events = {}
    for i, (a, b, who) in enumerate(turns):
        a, b = max(0, a), min(duration, b)
        if a < b:
            events.setdefault(a, []).append((i, who))
            events.setdefault(b, []).append((i, None))
    active, runs = {}, []
    last = 0
    for t in sorted(events):
        if active:
            labels = set(active.values())
            who = next(iter(labels)) if len(labels) == 1 else UNKNOWN
            if runs and runs[-1][2] == who and last - runs[-1][1] <= .35:
                runs[-1][1] = t
            else:
                runs.append([last, t, who])
        for i, label in events[t]:
            if label is None:
                active.pop(i)
            else:
                active[i] = label
        last = t
    return runs


def split_run(pcm, start, end):
    import numpy as np
    a, b = round(start * RATE), round(end * RATE)
    while b - a > 23 * RATE:
        cut = min(range(a + 15 * RATE, a + 22 * RATE, 320),
                  key=lambda t: float(np.mean(pcm[t-800:t+800] ** 2)))
        yield a, cut
        a = cut
    if b > a:
        yield a, b


def load_diarizer(seg, emb):
    import sherpa_onnx as s
    cfg = s.OfflineSpeakerDiarizationConfig(
        segmentation=s.OfflineSpeakerSegmentationModelConfig(
            pyannote=s.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(seg))),
        embedding=s.SpeakerEmbeddingExtractorConfig(model=str(emb), num_threads=1),
        clustering=s.FastClusteringConfig(num_clusters=-1, threshold=.5),
        min_duration_on=.2, min_duration_off=.25)
    if not cfg.validate():
        raise ValueError('Invalid diarization models')
    return s.OfflineSpeakerDiarization(cfg)


def decode(path):
    import av
    import numpy as np
    formats = {'.wav': 'wav', '.mp4': 'mov', '.m4a': 'mov', '.ts': 'mpegts',
               '.mp3': 'mp3', '.mkv': 'matroska', '.webm': 'matroska'}
    parts, count = [], 0
    with path.open('rb') as stream, av.open(stream, format=formats[path.suffix.lower()],
            options={'enable_drefs':'0', 'use_absolute_path':'0', 'protocol_whitelist':'pipe'}) as source:
        convert = av.AudioResampler(format='flt', layout='mono', rate=RATE)
        for frame in source.decode(audio=0):
            for out in convert.resample(frame):
                samples = out.to_ndarray().reshape(-1)
                parts.append(samples)
                count += len(samples)
                if count >= RATE * 600:
                    joined = np.concatenate(parts)
                    yield joined[:RATE*600]
                    parts = [joined[RATE*600:].copy()]
                    count -= RATE * 600
                    del joined
        parts.extend(out.to_ndarray().reshape(-1) for out in convert.resample(None))
    if parts and sum(map(len, parts)):
        yield np.concatenate(parts)


def run_audio(pcm, offset, diarizer, processor, model):
    import torch
    segments = diarizer.process(pcm).sort_by_start_time()
    aliases = {}
    turns = [(t.start, t.end, aliases.setdefault(t.speaker, f'S{len(aliases)+1}')) for t in segments]
    cues = []
    for start, end, who in regions(turns, len(pcm) / RATE):
        for a, b in split_run(pcm, start, end):
            text = ''
            if b - a >= .35 * RATE:
                with torch.inference_mode():
                    inputs = processor.apply_transcription_request(
                        pcm[a:b], language='ko', transcript_mode='verbatim')
                    ids = model.generate(**inputs)
                    text = processor.decode(ids, skip_special_tokens=True,
                                            audio_chunk_index=inputs['audio_chunk_index'])[0].strip()
            cues.append(dict(start=round(offset+a/RATE, 3), end=round(offset+b/RATE, 3),
                             speaker=who, text=text))
    return cues


def compare(cues, ref, observations=None):
    minutes = [dict(t, speaker=' '.join(filter(None, [t.get('role'), t.get('name')]))
                    if t.get('name') else '') for t in ref['turns']]
    usable = [dict(c, text='' if c['speaker'] == UNKNOWN else c['text']) for c in cues]
    matched = iter(match_turns(usable, minutes))
    rows = []
    for cue in cues:
        row = next(matched)
        if cue['speaker'] == UNKNOWN or not cue['text']:
            row = dict(cue, candidate='', minute_index=None, score=0,
                       reason='overlap' if cue['speaker'] == UNKNOWN else 'silence')
        idx = row['minute_index']
        row.update(turnId='', reference='')
        if idx is not None:
            t = ref['turns'][idx]
            row.update(turnId=t['id'], reference=t['text'])
        rows.append(row)
    if observations is not None:
        rows = attribute(rows, ref, observations)
    anchors = [(i, r['minute_index']) for i, r in enumerate(rows) if r['candidate']]
    for (i, first), (j, last) in zip(anchors, anchors[1:]):
        if j > i + 1 and 1 < last - first <= 8:
            rows[i+1]['context'] = [t['id'] + ' · ' + (t.get('name') or '') + ' · ' + t['text'] for t in ref['turns'][first+1:last]]
    return rows


def reviewed_captions(raw, ref, plates, predictions=None):
    rows = compare(raw,ref,plates)
    if predictions is None:
        predictions = reconcile(rows,ref['turns'],[dict(candidate='') for _ in rows])
    for row,pred in zip(rows,predictions,strict=True):
        if 'start' in pred and (row['start'] != pred['start'] or row['text'] != pred['raw']):
            raise ValueError('Review input mismatch')
        row['corrected'] = pred.get('text',suggest(row['text']))
        if pred['mixed']:
            row.update(candidate='',reason='mixed',minute_index=None,reference='',turnId='',
                       evidence='서로 다른 발언이 포함될 수 있어 이름 보류', score=0)
            row.pop('plateMatch',None)
        elif pred['source']=='passage':
            idx=pred['passage']
            t=ref['turns'][idx]
            row.update(candidate=' '.join(filter(None,[t.get('role'),t['name']])),minute_index=idx,
                       reason='passage',turnId=t['id'],reference=t['text'],score=0,
                       evidence='근처 회의록의 발언 순서와 문구 대조')
            row.pop('context',None)
            row.pop('phrases',None)
        elif pred['source']=='voice':
            row.update(candidate=pred['candidate'],reason='voice',score=0,
                       evidence='다른 녹화에서 학습한 음성 또는 자기소개·호명으로 추정')
        elif pred['phrase'] is not None:
            t=ref['turns'][pred['phrase']]
            row.update(phrases=[dict(text=row['text'],role=t.get('role',''),name=t['name'],
                                     reference=t['text'],turnId=t['id'])])
        elif not pred['candidate']:
            row.pop('phrases',None)
    return rows


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for key in ('model', 'seg', 'emb', 'out'):
        p.add_argument('--'+key, required=True, type=Path)
    p.add_argument('--clip', nargs=3, action='append', required=True, metavar=('VOD_ID','OFFSET','FILE'))
    args = p.parse_args()
    import numpy as np
    import torch
    from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor
    torch.set_num_threads(3)
    torch.manual_seed(0)
    diarizer = load_diarizer(args.seg, args.emb)
    processor = AutoProcessor.from_pretrained(args.model, local_files_only=True)
    model = AutoModelForSpeechSeq2Seq.from_pretrained(
        args.model, local_files_only=True, dtype=torch.float32).eval()
    args.out.mkdir(parents=True, exist_ok=True)
    if (args.out/'index.html').exists():
        raise FileExistsError('Choose a new output folder')
    pages = []
    for mid, seconds, path in args.clip:
        meeting, ref = reference(mid)
        offset = float(seconds)
        if not math.isfinite(offset) or offset < 0:
            p.error('Invalid VOD offset')
        with Path(path).open('rb') as stream:
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        file_start = offset
        seen = False
        for pcm in decode(Path(path)):
            if not np.isfinite(pcm).all():
                raise ValueError('Invalid samples')
            seen = True
            prefix = f'{mid}-{round(offset, 3):.3f}'.rstrip('0').rstrip('.')
            audio = args.out / (prefix+'.wav')
            result = args.out / (prefix+'.json')
            if audio.exists() or result.exists() or (args.out / (prefix+'.html')).exists():
                raise FileExistsError(prefix)
            raw = run_audio(pcm, offset, diarizer, processor, model) if len(pcm) >= RATE else []
            plates, status = scan(Path(path), mid, directory(ref)[1], compare(raw, ref), file_start)
            data = dict(plates=plates, plateStatus=status, meetingId=mid, title=meeting['title'], date=meeting['date'], offset=offset,
                        sourceUrl=ref['sourceUrl'], duration=len(pcm)/RATE, cues=reviewed_captions(raw, ref, plates),
                        mediaHash=digest, sourceHash=hashlib.sha256(
                            (DATA/'vod-transcripts'/(mid+'.json')).read_bytes()).hexdigest())
            with wave.open(str(audio), 'wb') as f:
                f.setparams((1, 2, RATE, 0, 'NONE', ''))
                f.writeframes(np.rint(np.clip(pcm * 32768, -32768, 32767)).astype('<i2').tobytes())
            publish_review(result, data)
            pages.append((result.stem, data))
            (args.out/'index.html').write_text(catalog(pages), encoding='utf8')
            print(prefix, len(raw), sum(bool(c['candidate']) for c in data['cues']), flush=True)
            offset += len(pcm)/RATE
        if not seen:
            raise ValueError('No audio')


def publish_review(result, data):
    result.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf8')
    result.with_suffix('.html').write_text(render(data, result.stem+'.wav'), encoding='utf8')


if __name__ == '__main__':
    main()
