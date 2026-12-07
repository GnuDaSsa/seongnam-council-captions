"""Build the permanent archive from the council's published records and VODs."""
import argparse
import base64
from collections import defaultdict
import datetime as dt
from hashlib import sha256
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile, ZipInfo

from bs4 import BeautifulSoup, NavigableString

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'dist' / 'data'
CAST = 'https://cast.sncouncil.go.kr'
WRITTEN = 'https://www.sncouncil.go.kr'
LIVE = 'https://seongnam-council-desk.gnudas0923.chatgpt.site'
LAUNCH = '2026-11-25'
KST = dt.timezone(dt.timedelta(hours=9))
REGISTRY = CAST + '/vod/simple_vod_list.jsp'
RECORDS = WRITTEN + '/kr/assembly/late.do'
PLAYER = re.compile(r'''\bplayer\(\s*"[^"]+",\s*"mp4:",\s*"(A\d{4})/",\s*"([A-Za-z0-9_-]+\.mp4)",''')
KEY = re.compile(r'/record/recordView\.do\?key=[a-f0-9]+')
FILE = re.compile(r'/data/vod-archive/([1-9]\d{0,7}-[a-f0-9]{64}\.(?:txt|hwpx))')
ROLE = r'위원장대리|위원장|부위원장|의장직무대리|부의장|의장|위원|의원|전문위원|시장|공보관|감사관|담당관|주무관|과장|국장|팀장|단장|실장|소장|관장|원장|이사장|대표이사'
SPEAKER = re.compile(rf'(?:[가-힣·ㆍ ]{{0,30}}(?:{ROLE})(?:직무대리)? [가-힣]{{2,4}}|[가-힣]{{2,4}} ?(?:{ROLE}))')
MAX_PAGES = 250


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get(url, limit=5_000_000):
    address = urlsplit(url)
    if address.scheme != 'https' or address.netloc not in {
        'cast.sncouncil.go.kr', 'www.sncouncil.go.kr', 'seongnam-council-desk.gnudas0923.chatgpt.site',
    }:
        raise ValueError('Expected a fixed council source')
    request = Request(url, headers={'User-Agent': 'SeongnamCouncilArchive/1.0'})
    try:
        with build_opener(NoRedirect).open(request, timeout=18) as response:
            body = response.read(limit + 1)
    except HTTPError:
        raise
    except URLError:
        if address.netloc != 'www.sncouncil.go.kr':
            raise
        # The written archive requires an HTTPS client compatible with its TLS setup.
        try:
            body = subprocess.run(['curl', '--fail', '--silent', '--show-error',
                                   '--proto', '=https', '--max-time', '18', '--max-filesize', str(limit), url],
                                  check=True, capture_output=True, timeout=20).stdout
        except (OSError, subprocess.SubprocessError) as exc:
            raise URLError('Archived minutes are unavailable') from exc
    if len(body) > limit:
        raise ValueError('Official response exceeds archive resource limit')
    return body.decode('utf-8')


def compact(value):
    return re.sub(r'[\s()·]', '', value)


def clean(value):
    return ' '.join(value.split())


def valid_instant(value):
    parsed = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
    if not parsed.tzinfo:
        raise ValueError('Expected timestamp with timezone')
    return parsed


def as_kst(value):
    return valid_instant(value).astimezone(KST).strftime('%H:%M:%S')


def seconds(parts):
    h, m, s = map(int, parts)
    if h > 23 or m > 59 or s > 59:
        raise ValueError('Invalid VOD runtime')
    return 3600 * h + 60 * m + s


def read_registry(html, code, page):
    soup = BeautifulSoup(html, 'html.parser')
    field = soup.select_one('input[name=sch_sub_bunru_no]')
    header = soup.select_one('p.location strong')
    count = soup.select_one('.search_area .flot_L') or soup.select_one('.flot_L')
    summary = re.search(r'총건수\s*:\s*(\d+)건\s*/\s*(\d+)\s*page', count.get_text(' ') if count else '')
    if not field or field.get('value') != code or not header or not summary or int(summary[2]) != page:
        raise ValueError(f'Unexpected registry page for {code}, page {page}')
    body = clean(header.get_text())
    rows = []
    for item in soup.select('ul.onair_list'):
        ids = {m[1] for link in item.select('a.btn_onair') if (m := re.search(r"vod_no:'([1-9]\d{0,7})'", ' '.join(link.get('class', []))))}
        title, info = item.select_one('.onair_title'), item.select_one('.play_infor')
        if len(ids) != 1 or not title or not info:
            raise ValueError(f'Invalid VOD row in {code}, page {page}')
        time = re.search(r'재생시간\s*:\s*(\d{2}):(\d{2}):(\d{2})', info.get_text(' '))
        stamp = re.search(r'등록일\s*:\s*(\d{4}-\d{2}-\d{2})', info.get_text(' '))
        if not time or not stamp:
            raise ValueError(f'Missing duration or publication date in {code}, page {page}')
        rows.append((ids.pop(), clean(title.get_text()), dt.date.fromisoformat(stamp[1]).isoformat(),
                     seconds(time.groups()), body))
    if (not rows and int(summary[1]) > (page - 1) * 10) or len(rows) > 10:
        raise ValueError(f'Incomplete registry response in {code}, page {page}')
    dates = [row[2] for row in rows]
    if dates != sorted(dates, reverse=True):
        raise ValueError(f'Unexpected registry order in {code}, page {page}')
    return rows, int(summary[1])


def source_classes(fetch):
    codes = {'A0001'}
    for name, required in (('standing', {'A0002', 'A0003', 'A0004', 'A0005', 'A0006'}),
                           ('special', {'A0007', 'A0008'})):
        soup = BeautifulSoup(fetch(f'{CAST}/vod/vod_list.jsp?sch_commitee={name}'), 'html.parser')
        found = {match[1] for link in soup.select('a[href]') if (match := re.fullmatch(
            r'vod_list\.jsp\?sch_sub_bunru_no=(A\d{4})', link['href']))}
        if not required.issubset(found) or found.intersection(codes):
            raise ValueError(f'Official {name} committee list is incomplete or invalid')
        codes.update(found)
    return sorted(codes)


def registry(fetch):
    seen = {}
    for code in source_classes(fetch):
        previous = None
        for page in range(1, MAX_PAGES + 1):
            url = REGISTRY + '?' + urlencode({'sch_sub_bunru_no': code, 'pageNo': page})
            rows, total = read_registry(fetch(url), code, page)
            if not rows:
                break
            if previous and rows[0][2] > previous:
                raise ValueError(f'Registry dates run backwards across {code} pages')
            previous = rows[-1][2]
            for video_id, title, added, duration, body in rows:
                if added < LAUNCH:
                    continue
                row = (video_id, title, added, duration, body, code, url)
                if video_id in seen:
                    raise ValueError(f'Duplicate registry ID {video_id}')
                seen[video_id] = row
            if previous < LAUNCH or page * 10 >= total:
                break
        else:
            raise ValueError(f'Registry page limit reached in {code}')
    return seen


def video_url(video_id):
    return f'{CAST}/vod/vod_view.jsp?pk_vod_no={video_id}&position=0'


def read_player(registration, html, today):
    video_id, listed_title, added, duration, body, code, registry_url = registration
    page_ids = re.findall(r"""\bgetTimelineList\(\s*['"]?(\d+)['"]?\s*\)""", html)
    matches = PLAYER.findall(html)
    soup = BeautifulSoup(html, 'html.parser')
    header = soup.select_one('.play_area h3')
    heading = clean(header.get_text()) if header else ''
    date = re.search(r'\[(\d{4})\.(\d{1,2})\.(\d{1,2})(?:\s+[가-힣]+)?\]', heading)
    sessions = [re.match(r'제\s*(\d+)회', clean(tag.get_text())) for tag in soup.select('h3')]
    session = next((m[1] for m in sessions if m), None)
    if (not date or not session or not page_ids or any(vid != video_id for vid in page_ids)):
        raise ValueError(f'Official player identity mismatch for {video_id}')
    day = dt.date(*map(int, date.groups())).isoformat()
    if day < LAUNCH:
        return None, soup
    title = clean(heading[:date.start()] + heading[date.end():])
    if not title or not duration or day > today or compact(title) != compact(listed_title):
        raise ValueError(f'Official player metadata mismatch for {video_id}')
    playlist = None
    if len(matches) == 1 and matches[0][0] == code:
        folder, file = matches[0]
        playlist = f'{CAST}:4443/vod/_definst_/mp4:{folder}/{file}/playlist.m3u8'
    return dict(id=video_id, title=title if compact(body) in compact(title) else body + ' ' + title,
                date=day, body=body, officialPage=video_url(video_id), registryUrl=registry_url,
                registeredOn=added, session=int(session), durationSeconds=duration, playlist=playlist), soup


def stage_text(node, retain_spacing=False):
    for unwanted in node.select('script,style'):
        unwanted.decompose()
    for divider in node.select('br,hr'):
        divider.replace_with('\n')
    for block in node.select('h1,h2,h3,div'):
        block.insert_before('\n')
        block.insert_after('\n')
    return [line.strip() if retain_spacing else clean(line)
            for line in node.get_text().replace('\u00a0', ' ').splitlines() if clean(line)]


def cast_turn_lines(title, text):
    speaker, lines, utterance = '', [], []

    def flush():
        if utterance:
            lines.append(f'[{speaker or "발언자 미확인"}] ' + clean(' '.join(utterance)))
            utterance.clear()

    if title and title.startswith('○') and SPEAKER.fullmatch(clean(title.removeprefix('○'))):
        speaker = clean(title.removeprefix('○'))
    elif title:
        lines.append(title)
    for line in text:
        match = re.fullmatch(r'○\s*(\S.*?)(?:[ \t]{2,}(.*))?', line)
        if match and SPEAKER.fullmatch(clean(match[1])):
            flush()
            speaker = clean(match[1])
            if match[2]:
                utterance.append(match[2])
        elif line.startswith('○'):
            flush()
            speaker = ''
            lines.append(clean(line))
        else:
            utterance.append(line)
    flush()
    return lines


def cast_document(meeting, soup, fetch):
    fields = soup.select('span[id^=contents_view_]')
    if not fields:
        return None
    indices = [field.get('id') for field in fields]
    if indices != [f'contents_view_{index}' for index in range(len(fields))]:
        raise ValueError('Official chapters are missing or out of order')
    try:
        timing = json.loads(fetch(CAST + '/vod/get_timeline_list_json.jsp?vod_no=' + meeting['id']))
    except (URLError, ValueError):
        timing = {}
    starts, ends = timing.get('start_times', []), timing.get('end_times', [])
    positions = [re.search(r"""position:\s*['"](\d+)['"]""", ' '.join(tag.get('class', [])))
                 for tag in soup.select('li.goto_chapter_btn')]
    timed = (timing.get('success') is True and len(starts) == len(ends) == len(fields)
             and all(type(start) is int and type(end) is int and 0 <= start < end <= meeting['durationSeconds'] + 2
                     for start, end in zip(starts, ends))
             and starts == sorted(starts)
             and (not positions or all(positions) and [int(m[1]) for m in positions] == starts))
    lines = []
    included = []
    for index, field in enumerate(fields):
        title = soup.select_one(f'span#contents_title_{index}')
        text = stage_text(field, retain_spacing=True)
        if not text:
            continue
        included.append(index)
        if timed:
            lines.append(f'원본 영상 구간 {starts[index]}~{ends[index]}초')
        lines.extend(cast_turn_lines(' '.join(stage_text(title)) if title else '', text))
        lines.append('')
    if not lines:
        return None
    if timed:
        first, last = starts[included[0]], max(ends[index] for index in included)
        covered_to = 0
        for index in included:
            if starts[index] > covered_to + 2:
                break
            covered_to = max(covered_to, ends[index])
        full = len(included) == len(fields) and covered_to >= meeting['durationSeconds'] - 2
        note = f'게시 범위 {first}~{last}초 · ' + ('장 단위 시각' if full else '영상 전체 발언 대조 범위 미확인')
    else:
        full = False
        note = '장별 시각과 영상 대조 범위 미확인'
    section_title = f'본문이 공개된 {len(included)}/{len(fields)}개 구간'
    return dict(status='official' if full else 'partial', heading='공식 영상회의록 원문', source=meeting['officialPage'],
                minutesUrl=meeting['officialPage'],
                coverage='공식 영상회의록 · ' + section_title + ' · ' + note,
                notes=['발언자와 본문은 의회 공개 자료에 표시된 순서와 표기를 따랐습니다.'], lines=lines)


def record_identity(meeting):
    title = meeting['title']
    audit = re.search(r'행정사무감사\s*\(?\s*제(\d+)일차', title)
    ordinary = re.search(r'제(\d+)차', title)
    if audit:
        parts = ('제' + audit[1] + '일차',)
    elif ordinary:
        parts = ('제' + ordinary[1] + '차',)
        if '개회식' in title:
            parts = ('개회식', *parts)
        if '폐회식' in title:
            parts = (*parts, '폐회식')
    elif title.endswith(('개회식', '폐회식')):
        parts = (title[-3:],)
    else:
        parts = ()
    return [(meeting['date'], meeting['session'], meeting['body'], part) for part in parts]


def written_index(fetch):
    records = defaultdict(list)
    for page in range(1, MAX_PAGES + 1):
        soup = BeautifulSoup(fetch(RECORDS + '?pageNum=' + str(page)), 'html.parser')
        rows = soup.select('tbody tr')
        if not rows:
            raise ValueError('Published minutes table not found')
        oldest = None
        for tr in rows:
            cells = tr.find_all('td', recursive=False)
            if len(cells) < 6:
                continue
            stamp = re.search(r'(\d{4})\.(\d{1,2})\.(\d{1,2})', cells[5].get_text())
            session = re.search(r'제\s*(\d+)회', cells[2].get_text())
            link = next((tag['href'] for tag in cells[4].find_all('a', href=True) if KEY.fullmatch(tag['href'])), None)
            if not stamp or not session or not link:
                raise ValueError('Published minutes table changed')
            day = dt.date(*map(int, stamp.groups())).isoformat()
            oldest = min(oldest or day, day)
            if day < LAUNCH:
                continue
            part = clean(cells[3].get_text()).removeprefix('제')
            if part not in ('개회식', '폐회식'):
                part = '제' + part
            label = clean(cells[4].get_text())
            temporary = label.startswith('[임시]')
            body = label.removeprefix('[임시]').strip()
            records[(day, int(session[1]), body, part)].append((WRITTEN + link, temporary))
        if oldest is None:
            raise ValueError('Published minutes list parsing returned no entries')
        if oldest < LAUNCH or len(rows) < 10:
            return records
    raise ValueError('Published minutes page limit reached')


def written_document(meeting, identities, known, fetch):
    parts = record_identity(meeting)
    if not parts or any(len(identities[key]) != 1 or len(known.get(key, [])) != 1 for key in parts):
        return None
    section_urls, lines, provisional = [], [], False
    for day, session, body, part in parts:
        section_url, temporary = known[(day, session, body, part)][0]
        soup = BeautifulSoup(fetch(section_url), 'html.parser')
        canvas = soup.select_one('#canvas')
        date = dt.date.fromisoformat(day)
        expected = f'제{session}회 {body} {part}({date:%Y.%m.%d.})'
        if (not canvas or not soup.title or clean(soup.title.get_text()).removeprefix('[임시]').strip() != expected
                or not canvas.find('spk')
                or f'일시{date.year}년{date.month}월{date.day}일' not in compact(canvas.get_text()[:800])):
            raise ValueError(f'Written meeting identity differs from official title or header for {meeting["id"]}')
        section_urls.append(section_url)
        provisional |= temporary
        lines.extend([expected, section_url, '', *written_lines(canvas), ''])
    kind = '공식 공개 임시회의록' if provisional else '공식 공개 회의록'
    return dict(status='official', heading=kind, source=section_urls[0], minutesUrl=section_urls[0], lines=lines,
                coverage=kind + ' 본문 · 영상 발언 시각과 동일 수록 범위 미확인',
                notes=['발언자와 본문은 의회 공개 자료에 표시된 순서와 표기를 따랐습니다.'])


def written_lines(canvas):
    # Preserve the published record including proceedings notes and attendance.
    for block in canvas.find_all('spk'):
        labels = [tag for tag in block.find_all('strong', recursive=False)
                  if clean(tag.get_text()).startswith('○')]
        if len(labels) != 1:
            # Keep original text for compound or atypical quoted remarks.
            block.insert_before('\n')
            block.insert_after('\n')
            continue
        label = clean(labels[0].extract().get_text()).removeprefix('○').strip()
        text = ' '.join(stage_text(block))
        block.replace_with(NavigableString(f'\n[{label}] {text}\n'))
    return stage_text(canvas)


def read_index(path, default):
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else default


def shared_document(meeting, association, fetch):
    live_id = association.get('liveMeetingId')
    if (not live_id or not re.fullmatch(r'[1-9]\d{0,7}', live_id) or
            any(association.get(key) != meeting[key] for key in ('id', 'date', 'officialPage', 'playlist'))):
        return None
    source = f'{LIVE}/api/archive/meetings/{live_id}'
    try:
        snapshot = json.loads(fetch(source))
    except HTTPError as exc:
        if exc.code in (404, 410):
            return None
        raise
    meta, minutes = snapshot['meeting'], snapshot['minutes']
    live_page = f'{CAST}/live/flashPlayer.jsp?live_no={live_id}'
    if (meta['id'] != live_id or minutes['meetingId'] != live_id or meta['officialPage'] != live_page
            or valid_instant(meta['scheduledAt']).astimezone(KST).date().isoformat() != meeting['date']
            or meta['title'] != meeting['body'] or compact(meta['label']) not in compact(meeting['title'])):
        raise ValueError('Archived live meeting does not match VOD metadata')
    cues = []
    seen = set()
    for cue in sorted(minutes['cues'], key=lambda row: valid_instant(row['observedAt'])):
        if not cue['id'] or cue['id'] in seen or not cue['text'].strip():
            raise ValueError('Invalid or duplicate live cue')
        seen.add(cue['id'])
        cues.append({key: cue[key] for key in ('id', 'observedAt', 'text', 'rawText', 'flags', 'speaker') if key in cue})
    if not cues:
        return None
    for cue in cues:
        speaker = cue.get('speaker') or {}
        if (not speaker.get('evidence') or not set(speaker['evidence']).issubset(seen)
                or '불일치' in speaker.get('method', '')
                or set(cue.get('flags', ())).intersection({'severe_uncertainty', 'repetition', 'segment_review'})):
            cue.pop('speaker', None)
    gaps = minutes['gaps']
    for gap in gaps:
        if gap.get('end') and valid_instant(gap['end']) < valid_instant(gap['start']):
            raise ValueError('Invalid live capture gap')
        valid_instant(gap['start'])
    first, last = as_kst(cues[0]['observedAt']), as_kst(cues[-1]['observedAt'])
    meeting['liveMeetingId'] = live_id
    return dict(status='partial', heading='공유 자막 회의록 초안 · 일부 구간 · 미검토',
                coverage=f'생중계 자막 {first}~{last} (한국시간) · 기록된 중단 {len(gaps)}건 · 영상 일부',
                source=source, notes=['공식 생중계  ' + live_page,
                                      '표시 시각은 생중계 자막이 관측된 한국시간입니다.',
                                      '발언자 후보와 검토 표시가 있는 구간은 원음을 확인해야 합니다.'],
                cues=cues, gaps=gaps)


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + '\n').encode('utf-8')


def write_changed(target, data):
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        with target.open('xb') as handle:
            handle.write(data)
        return
    except FileExistsError:
        if target.read_bytes() == data:
            return
    if os.name == 'nt':
        raise RuntimeError(f'Use a fresh output directory for initial Windows generation: {target}')
    # Immutable document files are finished and checked before their catalog is replaced.
    with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as handle:
        staged = Path(handle.name)
        handle.write(data)
    try:
        staged.replace(target)
    finally:
        staged.unlink(missing_ok=True)


def deflate_hwpx(raw):
    compact_file = io.BytesIO()
    with ZipFile(io.BytesIO(raw)) as original, ZipFile(compact_file, 'w') as target:
        for item in original.infolist():
            entry = ZipInfo(item.filename)
            entry.compress_type = ZIP_STORED if item.filename == 'mimetype' else ZIP_DEFLATED
            target.writestr(entry, original.read(item))
    return compact_file.getvalue()


def edition(state, meeting, document, previous=None):
    rendered = subprocess.run(
        ['node', str(ROOT / 'tools' / 'export_vod_archive.cjs')], check=True, input=json_bytes(
            dict(meeting=meeting, document=document)), capture_output=True, timeout=90,
    )
    output = json.loads(rendered.stdout)
    result = {}
    for fmt, data in (('txt', output['text'].encode('utf-8')),
                      ('hwpx', deflate_hwpx(base64.b64decode(output['hwpx'], validate=True)))):
        name = f"{meeting['id']}-{sha256(data).hexdigest()}.{fmt}"
        write_changed(state / 'files' / name, data)
        result[fmt] = '/data/vod-archive/' + name
    live_edition = {}
    if previous and previous.get('captureFiles'):
        live_edition = {key: previous[key] for key in ('liveMeetingId', 'captureFiles', 'captureCoverage')}
    elif previous and previous.get('liveMeetingId') and previous.get('coverage', '').startswith('생중계 자막'):
        live_edition = dict(liveMeetingId=previous['liveMeetingId'], captureFiles=previous['files'],
                            captureCoverage=previous['coverage'])
    result_url = document.get('minutesUrl') or (previous or {}).get('minutesUrl')
    return {**meeting, **live_edition, 'status': document['status'], 'coverage': document['coverage'], 'files': result,
            **({'minutesUrl': result_url} if result_url else {})}


def seed_state(state, use_seed=True):
    path = state / 'catalog.json'
    if use_seed and not path.exists() and (DIST / 'vod-archive.json').exists():
        catalog = read_index(DIST / 'vod-archive.json', {})
        copy_assets(catalog, DIST / 'vod-archive', state / 'files')
        write_changed(path, json_bytes(catalog))
    return read_index(path, {'meetings': []})


def copy_assets(catalog, source, destination):
    for meeting in catalog['meetings']:
        if (meeting['status'] == 'pending' and meeting.get('files')
                or meeting['status'] != 'pending' and set(meeting.get('files', {})) != {'txt', 'hwpx'}
                or meeting.get('captureFiles') and set(meeting['captureFiles']) != {'txt', 'hwpx'}):
            raise ValueError('Incomplete document edition')
        for url in (*meeting.get('files', {}).values(), *meeting.get('captureFiles', {}).values()):
            path = FILE.fullmatch(url)
            if not path or path[1].split('-')[0] != meeting['id']:
                raise ValueError('Invalid name in document edition')
            data = (source / path[1]).read_bytes()
            if path[1].split('-')[1].split('.')[0] != sha256(data).hexdigest():
                raise ValueError('Document digest mismatch')
            if destination is not None:
                write_changed(destination / path[1], data)


def save_catalog(state, rows, previous):
    meetings = sorted(rows.values(), key=lambda row: (row['date'], int(row['id'])), reverse=True)
    if meetings == previous['meetings'] and previous.get('schemaVersion') == 1:
        return previous
    stamp = dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')
    catalog = dict(schemaVersion=1, launchDate=LAUNCH, sourceUrl=REGISTRY, updatedAt=stamp, meetings=meetings)
    write_changed(state / 'catalog.json', json_bytes(catalog))
    return catalog


def publish_document(state, meeting, document, previous):
    if document['status'] == 'partial' and document.get('minutesUrl') and previous:
        if previous['status'] in {'automatic', 'official'} or previous.get('liveMeetingId'):
            return {**previous, 'minutesUrl': document['minutesUrl']}
    return edition(state, meeting, document, previous)


def refresh(state, fetch=get, use_seed=True):
    now = dt.datetime.now(KST)
    previous = seed_state(state, use_seed)
    rows = {row['id']: row for row in previous['meetings']}
    aliases = {row['id']: row for row in read_index(DIST / 'vod-index.json', {})['meetings']}
    identities = defaultdict(set)
    checked = {}
    for row in rows.values():
        for key in record_identity(row):
            identities[key].add(row['id'])
    for video_id, registration in registry(fetch).items():
        try:
            html = fetch(video_url(video_id))
            meeting, soup = read_player(registration, html, now.date().isoformat())
        except (URLError, ValueError) as exc:
            print(f'VOD {video_id}: {exc}')
            if video_id not in rows:
                raise
            continue
        if not meeting:
            continue
        checked[video_id] = (meeting, soup)
        for key in record_identity(meeting):
            identities[key].add(video_id)
    try:
        written = written_index(fetch) if checked else {}
    except (URLError, ValueError) as exc:
        print(f'Official written index unavailable: {exc}')
        written = {}
    for video_id, (meeting, soup) in checked.items():
        best = rows.get(video_id)
        if best and (best['playlist'], best['durationSeconds']) != (meeting['playlist'], meeting['durationSeconds']):
            print(f'VOD {video_id}: changed video source invalidated the previous edition')
            best = None
        try:
            document = written_document(meeting, identities, written, fetch)
        except (URLError, ValueError) as exc:
            print(f'VOD {video_id} written document: {exc}')
            document = None
        try:
            if not document and (not best or best['status'] != 'official' or best['minutesUrl'] == meeting['officialPage']):
                document = cast_document(meeting, soup, fetch)
            if not document and (not best or best['status'] == 'pending'):
                document = shared_document(meeting, aliases.get(video_id, {}), fetch)
            if document:
                rows[video_id] = publish_document(state, meeting, document, best)
                continue
        except (URLError, ValueError) as exc:
            print(f'VOD {video_id} document: {exc}')
        rows[video_id] = best or {**meeting, 'status': 'pending', 'coverage': '공식 영상 공개 · 회의록 파일 미제공'}
    return save_catalog(state, rows, previous)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--state', type=Path, required=True, help='Mutable catalog and immutable files directory')
    parser.add_argument('--seed-dist', action='store_true', help='Copy current catalog and files to the Sites source seed')
    parser.add_argument('--fresh', action='store_true', help='Start a new catalog without importing the Sites source seed')
    parser.add_argument('--verify', action='store_true', help='Check local catalog file references and digests without network access')
    parser.add_argument('--asr-chunks', type=int, choices=range(0, 9), default=0, help='Remote batch size in 30-minute chunks')
    parser.add_argument('--asr-only', action='store_true', help='Use an already discovered catalog and only transcribe outstanding videos')
    options = parser.parse_args()
    if options.verify:
        catalog = read_index(options.state / 'catalog.json', None)
        if not catalog or catalog['schemaVersion'] != 1 or catalog['launchDate'] != LAUNCH:
            parser.error('valid existing catalog required')
        copy_assets(catalog, options.state / 'files', None)
        print(f"Verified {len(catalog['meetings'])} archive entries")
        return
    if options.asr_only and not options.asr_chunks:
        parser.error('--asr-only requires a positive --asr-chunks')
    catalog = seed_state(options.state, not options.fresh) if options.asr_only else refresh(options.state, use_seed=not options.fresh)
    if options.asr_chunks:
        from vod_archive_asr import transcribe_pending
        rows = {row['id']: row for row in catalog['meetings']}
        transcribe_pending(options.state, rows, options.asr_chunks)
        catalog = save_catalog(options.state, rows, catalog)
    if options.seed_dist:
        copy_assets(catalog, options.state / 'files', DIST / 'vod-archive')
        write_changed(DIST / 'vod-archive.json', json_bytes(catalog))
    print(f"Archive contains {len(catalog['meetings'])} VODs")


if __name__ == '__main__':
    main()
