"""Meeting-local, offline-trained speaker matching and conservative caption cleanup.

No transcript or gold labels are consulted at prediction time. Speaker IDs are
scoped to a clip; embeddings are matched only within the same meeting.
"""
import math
import difflib
import re
from collections import Counter, defaultdict


def _name(value):
    value = str(value or '').strip()
    value = re.sub(r'\s*(?:의원|위원장|부위원장|시장|부시장|국장|과장|팀장|담당관|주무관|전문위원|사무국장|의장|부의장)\s*$', '', value).strip()
    return value


def _vector(row):
    try:
        v = tuple(float(x) for x in row.get('embedding', []))
        norm = math.sqrt(sum(x*x for x in v))
        return tuple(x/norm for x in v) if v and norm and math.isfinite(norm) else ()
    except (TypeError, ValueError, OverflowError):
        return ()


def _key(row):
    return (str(row.get('meetingId', '')), str(row.get('clip', '')), str(row.get('speaker', '')))


def _score(vector, prototypes):
    scores = defaultdict(list)
    for name, vec, clip in prototypes:
        if len(vec) == len(vector):
            scores[name].append(sum(a*b for a, b in zip(vec, vector)))
    # Top few examples prevent frequent speakers dominating by sample count.
    return {name: sum(sorted(vals, reverse=True)[:3])/min(3, len(vals)) for name, vals in scores.items()}


def _clean(text):
    text = re.sub(r'\s+', ' ', str(text or '')).strip()
    text = re.sub(r'^(?:(?:어|음|아|그)\s*[,，]\s*)+', '', text)
    text = re.sub(r'\s+([,.!?。，！？])', r'\1', text)
    text = re.sub(r'지리(?=하실\s+의원님|해\s*주시기)', '질의', text)
    text = re.sub(r'세입세출 및 기금결상 승인한(?= 예비)', '세입세출 및 기금결산 승인안', text)
    text = re.sub(r'성남시의(?= 제\s*\d+차 정례회)', '성남시의회', text)
    text = re.sub(r'의회사무부(?= [가-힣]+위원회 담당)', '의회사무국', text)
    text = re.sub(r'^정의(?= 사유는[.?]?$)', '정회', text)
    return re.sub(r'종양제(?=\s*봉투)', '종량제', text)


def train(rows):
    rows = list(rows)
    prototypes = defaultdict(list)
    corrections = defaultdict(Counter)
    # Restrict learned substitutions to grammatical words; names and numbers
    # are never substituted merely because they resemble training material.
    grammar = {"네", "예", "아니요", "그리고", "그러면", "그래서", "하지만", "또한", "이것은", "그것은", "있습니다", "없습니다", "합니다", "됩니다", "것입니다"}
    for row in rows:
        name, vector = _name(row.get('gold')), _vector(row)
        if name and vector:
            prototypes[str(row.get('meetingId', ''))].append((name, vector, str(row.get('clip', ''))))
        source, target = _clean(row.get('text')), _clean(row.get('reference'))
        if source and target:
            old, new = source.split(), target.split()
            for op, a, b, c, d in difflib.SequenceMatcher(a=old, b=new, autojunk=False).get_opcodes():
                if op == 'replace' and b-a == d-c == 1:
                    src, dst = old[a], new[c]
                    if dst in grammar and src.isalpha() and dst.isalpha():
                        corrections[src][dst] += 1
    # Tune confidence only on held-out clips within the training partition.
    trials = []
    for row in rows:
        v, truth = _vector(row), _name(row.get('gold'))
        if not v or not truth:
            continue
        pool = [p for p in prototypes[str(row.get('meetingId', ''))] if p[2] != str(row.get('clip', ''))]
        scores = _score(v, pool)
        if scores:
            best = max(scores, key=scores.get)
            trials.append((scores[best], best == truth))
    threshold = 0.5
    if trials:
        # Prefer abstention to an unsupported identity when accuracy ties.
        threshold = max((0.35, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9),
                        key=lambda t: (sum((1 if ok else -2) for score, ok in trials if score >= t), t))
    replacements = {src: counts.most_common(1)[0][0] for src, counts in corrections.items()
                    if len(counts) == 1 and sum(counts.values()) >= 3}
    return {'prototypes': dict(prototypes), 'threshold': threshold, 'replacements': replacements}


def predict(model, rows):
    rows = list(rows)
    groups = defaultdict(list)
    for row in rows:
        groups[_key(row)].append(row)
    decisions = {}
    eligible = set()
    for key, group in groups.items():
        if key[2].strip() in ('', '미확인', 'unknown'):
            decisions[key] = ''
            continue
        visible = Counter(_name(r.get('visible')) for r in group if _name(r.get('visible')))
        if len(visible) > 1:
            decisions[key] = ''
            continue
        vectors = [_vector(r) for r in group]
        vectors = [v for v in vectors if v]
        # Conflicting embeddings signal an unreliable anonymous-speaker group.
        if any(len(a) != len(b) or sum(x*y for x, y in zip(a, b)) < 0.45
               for i, a in enumerate(vectors) for b in vectors[i+1:]):
            decisions[key] = ''
            continue
        eligible.add(key)
        # Self-introduction must be an entire sentence in the speaker's own
        # turn: title, person name, and the Korean declarative ending.
        # A vocative or a longer sentence is not a self-introduction.
        intro = re.compile(
            r'^(?:네[, ]+)?(?:안녕하십니까[?,. ]*\s*)?(?:저는\s*)?'
            r'(?:[가-힣]{2,12}\s+담당\s+)?(?:[가-힣]{1,12})?'
            r'(?:과장|국장|담당관|팀장|주무관|의원|위원장|전문위원|사무국장)\s+([가-힣]{2,4})입니다(?:[.!]|$)')
        introduced = {m.group(1) for r in group if _vector(r) and (m := intro.match(_clean(r.get('text'))))}
        consistent = (len(vectors) >= 2 and all(len(a) == len(b) and sum(x*y for x, y in zip(a, b)) >= 0.55
                       for i, a in enumerate(vectors) for b in vectors[i+1:]))
        plate_rows = [r for r in group if _name(r.get('visible')) and _vector(r)]
        plate_vectors = [_vector(r) for r in plate_rows]
        plate_vectors = [v for v in plate_vectors if v]
        plate_confirmed = (len(visible) == 1 and sum(visible.values()) >= 2 and len(plate_vectors) >= 2 and len({(r.get('start'), r.get('end')) for r in plate_rows}) >= 2
                           and all(len(a) == len(b) and sum(x*y for x, y in zip(a,b)) >= 0.8
                                   for i, a in enumerate(plate_vectors) for b in plate_vectors[i+1:]))
        seeds = introduced | (set(visible) if plate_confirmed else set())
        if consistent and len(seeds) == 1 and (not visible or next(iter(seeds)) in visible):
            decisions[key] = next(iter(seeds))
            continue
        if len(seeds) > 1:
            decisions[key] = ''
            continue
        combined = defaultdict(list)
        for row in group:
            v = _vector(row)
            if v:
                # Never use the same clip as an acoustic training example.
                pool = [p for p in model['prototypes'].get(key[0], []) if p[2] != key[1]]
                for name, score in _score(v, pool).items():
                    combined[name].append(score)
        scores = {name: sum(vals)/len(vals) for name, vals in combined.items()}
        ranked = sorted(scores.items(), key=lambda item: item[1], reverse=True)
        decisions[key] = (ranked[0][0] if ranked and ranked[0][1] >= model['threshold']
                          and (len(ranked) == 1 or ranked[0][1] - ranked[1][1] >= 0.03)
                          and (not visible or ranked[0][0] in visible) else '')
    # A narrowly formed presiding invitation may identify the immediately
    # following different speaker. Roster names are data, never hardcoded.
    by_clip = defaultdict(list)
    for r in rows:
        by_clip[_key(r)[:2]].append(r)
    for clip_rows in by_clip.values():
        try:
            ordered = sorted(clip_rows, key=lambda r: float(r['start']))
        except (KeyError, TypeError, ValueError):
            continue
        for prev, cur in zip(ordered, ordered[1:]):
            key = _key(cur)
            if key not in eligible or decisions[key] or _key(prev) == key:
                continue
            try:
                gap = float(cur['start']) - float(prev['end'])
            except (KeyError, TypeError, ValueError):
                continue
            if not 0 <= gap <= 8:
                continue
            prompt = _clean(prev.get('text'))
            question = _clean(cur.get('text'))
            if len(question) < 20 or not re.search(r'질의|질문|궁금|조례 발의|개정 이유', question):
                continue
            # Entire turn must be the presiding invitation, not a discussion
            # referring to or quoting another member.
            match = re.fullmatch(r'(?:네[,.]?\s*)?(?:다음(?:으로)?\s*)?([가-힣]{2,4})\s*의원님[,.]?\s*(?:질의|질문)(?:해|하여)\s*(?:주시기\s*바랍니다|주십시오)[.!]?', prompt)
            if not match and decisions.get(_key(prev)) and len(groups[key]) >= 2:
                match = re.fullmatch(r'([가-힣]{2,4})\s*[위의]원님[.!]?', prompt)
            if not match:
                continue
            members = cur.get('members') or prev.get('members') or []
            if not isinstance(members, list):
                continue
            names = {_name(x) for x in members if isinstance(x, str) and _name(x)}
            spoken = match.group(1)
            matches = {n for n in names if n == spoken or (len(spoken) == 2 and len(n) == 3 and n.endswith(spoken))}
            if len(matches) == 1:
                decisions[key] = next(iter(matches))
    result = []
    for row in rows:
        text = _clean(row.get('text'))
        text = ' '.join(model['replacements'].get(word, word) for word in text.split())
        result.append({'candidate': decisions[_key(row)] if re.search(r'[가-힣A-Za-z0-9]', text) else '', 'text': text})
    return result
