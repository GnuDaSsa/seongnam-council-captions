"""Standalone Korean VOD review page. Audio stays beside the generated HTML."""

from html import escape
import math
from urllib.parse import quote, urlsplit


_REASONS = {
    "passage": "인접 구절 대조", "mixed": "복수 발언 가능성", "voice": "음성·문맥 추정",
    "boundary": "직전 구간과 단어 경계 중복", "context": "음성군·회의록 대조",
    "exact": "문구 일치", "approximate": "유사 문구", "adjacent_exact": "앞뒤 문구 일치",
    "ambiguous": "비슷한 대목이 여럿", "weak": "문구 차이 큼", "short": "짧은 구간",
    "acknowledgement": "짧은 맞장구", "missing_speaker": "회의록 화자 없음",
    "out_of_order": "발언 순서 불일치", "no_match": "대조 구절 없음",
    "overlap": "겹쳐 말함", "time_conflict": "발언 시각 충돌", "silence": "전사 없음",
}


def _time(seconds):
    minutes, sec = divmod(int(seconds), 60)
    return f"{minutes // 60:02}:{minutes % 60:02}:{sec:02}"


def _link(url, label):
    if urlsplit(url).scheme not in ("http", "https") or not urlsplit(url).hostname:
        return ""
    return f'<a href="{escape(url)}" target="_blank" rel="noopener noreferrer">{escape(label)} ↗</a>'


def _row(cue, offset, vod):
    start, end = float(cue["start"]), float(cue["end"])
    if not (0 <= start <= end < math.inf):
        raise ValueError("Invalid cue times")
    begin, finish = max(0, start - offset), max(0, end - offset)
    name = cue.get("candidate") or ""
    speaker = cue.get("speaker") or "미확인"
    reason = _REASONS.get(cue.get("reason"), "검토 필요")
    score = float(cue.get("score") or 0)
    similarity = f" · 문구 유사도 {score:.0%}" if 0 < score <= 1 else ""
    if cue.get('reason') == 'context':
        similarity = ''
    note = escape(cue.get('evidence') or '')
    if cue.get('directory'):
        note += ' · ' + escape(cue['directory'])
    for p in cue.get('visible', []):
        note += '<br>' + _link(vod + str(int(p['seconds'])), '화면 명패 ' + p['name'])
        note += ' · 후보 일치' if cue.get('plateMatch') else ' · 발언자와 별도 확인'
    if cue.get('phrases'):
        name = '구절만 대조'
    missing = bool(cue.get('phrases')) or not name or speaker == "미확인"
    reference = escape(cue.get("reference") or "대조할 발언을 특정하지 못했습니다.")
    if cue.get('phrases'):
        reference = '<br>'.join(escape(f"‘{q['text']}’ → {q['role']} {q['name']} · {q['turnId']}") +
            '<br>' + escape(q['reference']) for q in cue['phrases'])
    if cue.get('context'):
        reference += '<details><summary>앞뒤 일치 구간 사이의 회의록 보기</summary>' + '<br>'.join(
            escape(t) for t in cue['context']) + '</details>'
    turn = escape(cue.get("turnId") or "")
    correction = ''
    if cue.get('corrected') and cue['corrected']!=cue['text']:
        correction = '<small>교정 제안</small><p>'+escape(cue['corrected'])+'</p>'
    return f"""
    <article class="{'pending' if missing else ''}" data-from="{begin}" data-to="{finish}">
      <div class="timing">
        <button type="button" {'disabled' if finish <= begin else ''} aria-label="{_time(start)} 구간 재생">▶ {_time(start)}</button>
        <small>{end - start:.1f}초</small>
        {_link(vod + str(int(start)), "원본 영상")}
      </div>
      <div><small>음성 전사 <b>음성군 {escape(speaker)}</b></small><p>{escape(cue["text"])}</p>{correction}</div>
      <div><small>회의록 대조 <b>후보 {escape(name or '미확인')}</b></small>
        <p>{reference}</p><small>{escape(reason)}{similarity}　{turn}</small><br><small>{note}</small></div>
    </article>"""


def render(data, audio_name):
    """Return HTML. Cue times use original video seconds, WAV starts at offset."""
    filename = str(audio_name).replace("\\", "/").split("/")[-1]
    if filename in ("", ".", ".."):
        raise ValueError("Expected a local audio filename")
    offset = float(data["offset"])
    if not 0 <= offset < math.inf:
        raise ValueError("Invalid audio offset")
    meeting = quote(str(data["meetingId"]), safe="")
    vod = f"https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no={meeting}&position="
    title = escape(data["title"])
    rows = "".join(_row(cue, offset, vod) for cue in data["cues"])
    totals = sum(bool(c.get('candidate')) for c in data['cues'])
    extra = sum(bool(c.get('phrases')) for c in data['cues'])
    status = {'no_video':'음성 파일 · 명패 영상 없음', 'scanned':'명패 판독 완료',
              'partial':'일부 화면만 판독', 'unavailable':'명패 판독 불가',
              'sampled':'공식 영상 표본 대조'}.get(data.get('plateStatus'), '')
    return f"""<!doctype html>
<html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title} · 발언 대조</title><style>{_STYLE}</style>
<body><main>
<header><a href="./index.html">← 전체 목록</a><div>성남시의회　/　발언 대조　·　{escape(str(data['date']))}</div>
<h1>{title}</h1>
<p>이름 후보 {totals}건　·　구절만 대조 {extra}건　·　{status}</p>
{_link(data.get('sourceUrl') or '', '회의록 출처')}　{_link(vod + str(int(offset)), '영상 시작 위치')}
<p>행을 누르면 해당 구간만 재생됩니다. 음성군은 이 녹음 안에서만 쓰는 구분이며, 이름은 발언 후보입니다. 명패는 화면에 보인 사람을 나타냅니다.</p>
</header>
<section>
<div class="player"><strong id="now">녹음 시작　{_time(offset)}</strong>
<audio controls preload="metadata" src="./{quote(filename, safe='')}"></audio></div>
<div class="filters">
<input type="search" aria-label="발언 검색" placeholder="전사, 회의록, 이름 검색">
<label><input type="checkbox"> 구절만 대조·미확인</label><span id="count" aria-live="polite"></span>
</div>
</section>
{rows}<p id="empty" hidden>조건에 맞는 발언이 없습니다.</p>
</main><script>{_SCRIPT}</script></body></html>"""


_STYLE = """
*{box-sizing:border-box}body{margin:0;background:#f3f6f9;color:#172c40;font:16px/1.68 'Malgun Gothic',sans-serif}
main{max-width:1220px;margin:auto;padding:20px}header{padding:22px 6px 12px;color:#43596e;font-size:14px}
header div,strong{font-weight:700;color:#00675f}h1{margin:6px 0 9px;color:#102f45;line-height:1.35}
a{color:#006962;text-underline-offset:4px}section,article{background:white;border:1px solid #dde5eb;border-radius:14px;padding:18px}
section{position:sticky;top:0;z-index:1;box-shadow:0 5px 16px #102f4510}
.player,.filters,.timing{display:flex;gap:14px;align-items:center;flex-wrap:wrap;font-size:14px}
audio{flex:1;min-width:180px;height:40px}.filters{margin-top:10px}input[type=search]{flex:1;min-width:140px;border:1px solid #b6c6d2;border-radius:9px;padding:10px;font:inherit}
input{accent-color:#00675f}article{display:grid;grid-template-columns:138px 1fr 1fr;gap:22px;margin:12px 0;cursor:pointer;overflow-wrap:anywhere}
article[hidden]{display:none}article:hover{border-color:#7daca8}article.active{outline:2px solid #00776d;background:#f5fffc}
.timing{flex-direction:column;align-items:flex-start;gap:5px}
button{border:0;border-radius:8px;background:#123d54;color:white;font:bold 15px monospace;padding:10px 12px;cursor:pointer}
button:disabled{opacity:.5}small,#count{font-size:13px;color:#54687a}b{display:inline-block;margin-left:6px;padding:2px 8px;border-radius:6px;background:#e6f5f1;color:#005c54}
.pending b{background:#fff3dd;color:#85520a}p{margin:9px 0;white-space:pre-wrap}#empty{text-align:center;padding:40px}
@media(max-width:760px){main{padding:9px}article{grid-template-columns:1fr;gap:10px}.timing{flex-direction:row;gap:12px}h1{font-size:22px}section{padding:10px}.player,.filters{gap:6px}audio{min-width:100%}}
"""

_SCRIPT = """
const audio=document.querySelector('audio'), now=document.querySelector('#now');
const rows=Array.from(document.querySelectorAll('article'));
const search=document.querySelector('[type=search]'), pending=document.querySelector('[type=checkbox]');
let active=null, limit=null, timer;
function stop(){
  audio.pause(); clearInterval(timer); limit=null;
  if(active)active.classList.remove('active');
  active=null;
}
function check(){
  if(limit!==null && audio.currentTime>=limit)stop();
}
audio.addEventListener('timeupdate',check);
audio.addEventListener('ended',stop);
audio.addEventListener('pause',()=>clearInterval(timer));
audio.addEventListener('play',()=>{clearInterval(timer);if(limit!==null)timer=setInterval(check,25);});
function unavailable(){now.textContent='같은 폴더의 녹음 파일을 확인하세요.';}
audio.addEventListener('error',unavailable);
if(audio.error)unavailable();
for(const row of rows){
  row.addEventListener('click',async event=>{
    if(event.target.closest('a,details')||row.querySelector('button').disabled)return;
    stop();
    const begin=Number(row.dataset.from);
    if(begin>=audio.duration){now.textContent='녹음 범위 밖입니다.';return;}
    active=row; row.classList.add('active'); limit=Number(row.dataset.to);
    now.textContent='영상 위치　'+row.querySelector('button').textContent.slice(2);
    try{audio.currentTime=begin;await audio.play();}
    catch(error){if(active===row && error.name!=='AbortError'){stop();unavailable();}}
  });
}
function filter(){
  const q=search.value.trim().toLowerCase();
  let shown=0;
  for(const row of rows){
    row.hidden=(pending.checked&&!row.classList.contains('pending'))||!row.textContent.toLowerCase().includes(q);
    if(!row.hidden)shown++;else if(row===active)stop();
  }
  document.querySelector('#count').textContent=shown+' / '+rows.length+'건';
  document.querySelector('#empty').hidden=shown!==0;
}
search.addEventListener('input',filter);
pending.addEventListener('change',filter);
filter();
"""


def catalog(pages):
    items = []
    for stem, data in pages:
        counts = len(data['cues'])
        partial = sum(bool(r.get('phrases')) for r in data['cues'])
        matched = sum(bool(r['candidate']) for r in data['cues'])
        items.append(f'''<a class="item" href="{quote(stem, safe='')}.html">
        <small>{escape(data['date'])}　·　VOD {escape(data['meetingId'])}</small>
        <h2>{escape(data['title'])}</h2>
        <strong>{_time(data['offset'])} – {_time(data['offset'] + data['duration'])}</strong>
        <p>음성 {counts}구간　·　이름 후보 {matched}　·　구절만 {partial}　·　미확인 {counts-matched-partial}</p>
        녹음과 회의록 대조하기 →</a>''')
    return f'''<!doctype html><html lang="ko"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>성남시의회 | 녹음과 회의록 대조</title><style>{_STYLE}
    .cards{{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,320px),1fr));gap:16px}}
    .item{{display:block;background:white;padding:22px;border:1px solid #c8d8dd;border-radius:16px;text-decoration:none}}
    .item:hover{{border-color:#006962}}.item p,.item h2{{color:#1a3541}}.item h2{{font-size:20px}}
    </style><main><header>성남시의회　/　다시보기
    <h1>녹음과 회의록 대조</h1>
    <p>구간을 선택해 원음과 전사, 회의록을 비교하세요. 같은 음성군과 회의록, 명부로 이름 후보를 찾았습니다.</p>
    </header><div class="cards">{''.join(items)}</div></main></html>'''
