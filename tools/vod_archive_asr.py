"""Run resumable Korean VOD transcription on a Linux worker."""
import datetime as dt
import math
import re
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

from shared_stt import PROMPT, quality_decision
from vod_archive import CAST, edition, json_bytes, read_index, write_changed

MODEL = 'Systran/faster-whisper-large-v3'
REVISION = 'edaa852ec7e145841d8ffdb056a99866b5f0a478'
FORMAT = 1
CHUNK_SECONDS = 1800
CONTEXT_SECONDS = 2
PLAYLIST = re.compile(re.escape(CAST) + r':4443/vod/_definst_/mp4:A\d{4}/[A-Za-z0-9_-]+\.mp4/playlist\.m3u8')


def model_once():
    from faster_whisper import WhisperModel
    from huggingface_hub import snapshot_download

    path = snapshot_download(repo_id=MODEL, revision=REVISION, allow_patterns=[
        'config.json', 'model.bin', 'preprocessor_config.json', 'tokenizer.json', 'vocabulary.json',
    ])
    return WhisperModel(path, device='cpu', compute_type='int8', cpu_threads=4, num_workers=1, local_files_only=True)


def clip(playlist, start, end, duration, path):
    if not PLAYLIST.fullmatch(playlist):
        raise ValueError('The source must be an official council HLS VOD')
    padding_start = max(0, start - CONTEXT_SECONDS)
    padding_end = min(duration, end + CONTEXT_SECONDS)
    requested = padding_end - padding_start
    subprocess.run([
        'ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror',
        '-rw_timeout', '18000000', '-protocol_whitelist', 'https,tls,tcp,crypto',
        '-ss', str(padding_start), '-i', playlist, '-t', str(requested),
        '-map', '0:a:0', '-af', 'aresample=16000:async=0', '-ac', '1', '-ar', '16000',
        '-c:a', 'pcm_s16le', str(path),
    ], check=True, timeout=360)
    with wave.open(str(path), 'rb') as source:
        decoded = source.getnframes() / source.getframerate()
    tolerance = 1.1 if padding_end == duration else 0.2
    if abs(decoded - requested) > tolerance:
        raise ValueError(f'Incomplete source audio: {decoded:.2f}s of {requested:.2f}s')
    return padding_start, decoded


def decode_chunk(model, meeting, start, end, download=clip):
    with tempfile.TemporaryDirectory(prefix='council-vod-') as tmp:
        wav = Path(tmp) / 'source.wav'
        anchor, decoded = download(meeting['playlist'], start, end, meeting['durationSeconds'], wav)
        segments, _ = model.transcribe(
            str(wav), language='ko', beam_size=5, temperature=0.0, vad_filter=True,
            vad_parameters={'min_silence_duration_ms': 500, 'speech_pad_ms': 300},
            condition_on_previous_text=True, word_timestamps=True,
            initial_prompt=PROMPT + ' ' + meeting['body'],
        )
        cues = []
        for segment in segments:
            raw, text, flags = quality_decision(segment)
            cue_start, cue_end = anchor + segment.start, anchor + segment.end
            if (not raw or not math.isfinite(cue_start) or not math.isfinite(cue_end)
                    or not 0 <= segment.start < segment.end <= decoded + 0.3):
                continue
            # Keep the cue for only one core window. Context around a cut is decoded
            # by both windows to retain neighbouring speech without duplicate records.
            if not start <= (cue_start + cue_end) / 2 < end:
                continue
            cues.append(dict(id=f'{meeting["id"]}-{start}-{len(cues)+1}',
                             start=round(cue_start, 3), end=round(min(anchor + decoded, cue_end), 3),
                             rawText=raw, text=text, flags=flags))
        return {'start': start, 'end': end, 'decodedEnd': min(end, round(anchor + decoded, 3)), 'cues': cues}


def duration_text(value):
    hours, minutes = divmod(math.floor(value), 3600)
    minutes, seconds = divmod(minutes, 60)
    return f'{hours:02}:{minutes:02}:{seconds:02}'


def asr_document(meeting, chunks):
    latest = 0
    cues = []
    for chunk in chunks:
        if chunk['start'] != latest or not latest < chunk['end'] <= meeting['durationSeconds']:
            raise ValueError('Transcription checkpoints do not tile the published VOD')
        latest = chunk['end']
        cues.extend(chunk['cues'])
    if not cues:
        return None
    end = chunks[-1]['decodedEnd']
    rounded_full = latest == meeting['durationSeconds']
    scope = '전체 영상 음성을 자동 전사에 사용' if rounded_full else '영상 일부 음성을 자동 전사에 사용'
    extra = ' · ' + duration_text(end) + '까지'
    return dict(status='automatic' if rounded_full else 'partial',
                heading='영상 음성 자동 전사 회의록 초안 · 미검토',
                coverage=f'{scope} · 00:00:00부터{extra}',
                source=meeting['officialPage'],
                notes=['영상 음성 전사  Whisper large-v3 (한국어)',
                       '표시 시각은 원본 재생 위치입니다.',
                       '발언자 후보와 검토 표시가 있는 구간은 원음을 확인해야 합니다.'],
                cues=cues)


def checkpoint(state, row):
    data = read_index(state / 'progress' / f'{row["id"]}.json', {})
    identity = {'format': FORMAT, 'revision': REVISION, 'playlist': row.get('playlist'),
                'durationSeconds': row['durationSeconds']}
    if any(data.get(key) != value for key, value in identity.items()):
        return {**identity, 'lastAttempt': '', 'chunks': []}
    return data


def retain_partial(row, document):
    return (row.get('status') == 'partial' and document['status'] == 'partial'
            and row.get('coverage', '').startswith(('생중계 자막', '공식 영상회의록')))


def transcribe_pending(state, meetings, limit, create_model=model_once, decoder=decode_chunk):
    if sys.platform != 'linux':
        raise RuntimeError('Batch decoding is enabled only on Linux workers')
    processing = {}
    model = None
    for row in meetings.values():
        if row['status'] in {'pending', 'partial'} and row.get('playlist'):
            processing[row['id']] = checkpoint(state, row)

    def priority(video_id):
        row, progress = meetings[video_id], processing[video_id]
        # A meeting given time in a previous job cannot starve an earlier waiting VOD.
        return (progress['lastAttempt'], row['status'] != 'pending', row['date'], int(video_id))

    remaining = limit
    for video_id in sorted(processing, key=priority):
        if not remaining:
            break
        meeting, job = meetings[video_id], processing[video_id]
        chunks = job['chunks']
        start = chunks[-1]['end'] if chunks else 0
        duration = meeting['durationSeconds']
        progress_file = state / 'progress' / f'{video_id}.json'
        if start < duration:
            job['lastAttempt'] = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds')
            if model is None:
                model = create_model()
            while remaining and start < duration:
                end = min(duration, start + CHUNK_SECONDS)
                remaining -= 1
                try:
                    chunks.append(decoder(model, meeting, start, end))
                except (OSError, ValueError, subprocess.SubprocessError) as exc:
                    print(f'VOD {video_id} {start}–{end}s: {exc}')
                    break
                write_changed(progress_file, json_bytes(job))
                start = end
            write_changed(progress_file, json_bytes(job))
        document = asr_document(meeting, chunks) if chunks else None
        if document and not retain_partial(meeting, document):
            meetings[video_id] = edition(state, meeting, document, meeting)
