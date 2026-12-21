"""Read visible member names, never a voice identity, from local VOD frames."""
import base64
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent


def directory(ref):
    records = json.loads((HERE.parent/'dist/data/vod-rosters.json').read_text(encoding='utf8'))
    members = set()
    for item in records['snapshots']:
        if item.get('sourceUrl') == ref['sourceUrl'] and item.get('basis') == 'official-final-minutes-attendance':
            members.update(item['members'])
    # Committee attendance omits presenting councillors and staff.
    roles = {}
    for t in ref['turns']:
        if t.get('name') and t.get('role'):
            roles.setdefault(t['name'], set()).add(t['role'])
    names = {name for name, positions in roles.items()
             if len(positions) == 1 and (name in members or
                not positions.intersection({'위원장','위원','부위원장','위원장대리'}))}
    return names, members


def observe(image, mid, seconds, members):
    if len(members) < 2 or not shutil.which('powershell.exe'):
        return None
    roster = base64.b64encode(json.dumps(sorted(members), ensure_ascii=False).encode()).decode()
    cmd = ['powershell.exe','-NoProfile','-NonInteractive','-File',str(HERE/'video_nameplate_ocr.ps1'),
           '-ImagePath',str(image.resolve()),'-MembersBase64',roster,'-VideoSeconds',str(seconds),
           '-VideoUrl','https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no='+str(mid),
           '-IncludeLowerCrops']
    result = subprocess.run(cmd, capture_output=True, timeout=18, check=True)
    item = json.loads(result.stdout.decode('utf-8-sig'))
    if item.get('candidate') in members and item.get('matchedMembers') == [item['candidate']]:
        return dict(seconds=seconds, name=item['candidate'], method='Windows OCR', meetingId=str(mid))
    return None


def scan(path, mid, members, rows, file_start):
    if path.suffix.lower() not in ('.mp4','.ts','.mkv','.webm') or not rows:
        return [], 'no_video'
    if os.name != 'nt' or not shutil.which('ffmpeg') or len(members) < 2:
        return [], 'unavailable'
    # Cover each voice cluster and unresolved speech first. Each query is file-only.
    seen, times = set(), []
    for r in sorted(rows, key=lambda c: bool(c.get('candidate'))):
        t = round((r['start']+r['end'])/2, 2)
        if r['text'] and (r['speaker'] not in seen or not r.get('candidate')) and all(abs(t-s)>2 for s in times):
            times.append(t)
            seen.add(r['speaker'])
        if len(times) == 18:
            break
    plates, errors = [], 0
    with tempfile.TemporaryDirectory() as folder:
        image = Path(folder)/'frame.jpg'
        for t in times:
            try:
                relative = t - file_start
                # Decode the lead-in when transport streams start between keyframes.
                seek = ['-ss', str(relative-12)] if relative > 12 else []
                result = subprocess.run(['ffmpeg','-nostdin','-v','error','-protocol_whitelist','file',
                    *seek,'-i',str(path.resolve()),'-ss',str(min(relative, 12)),'-frames:v','1','-f','image2pipe',
                    '-vcodec','mjpeg','pipe:1'], capture_output=True, timeout=18, check=True)
                if not result.stdout:
                    errors += 1
                    continue
                image.write_bytes(result.stdout)
                plate = observe(image, mid, t, members)
                if plate:
                    plates.append(plate)
            except (OSError, subprocess.SubprocessError, ValueError):
                errors += 1
    return plates, 'partial' if errors else 'scanned'
