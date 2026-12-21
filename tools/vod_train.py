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
    return re.sub(r'\s+([,.!?。，！？])', r'\1', text)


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
    for key, group in groups.items():
        if key[2].strip() in ('', '\ubbf8\ud655\uc778', 'unknown'):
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
        # Self-introduction must be an entire sentence in the speaker's own
        # turn: title, person name, and the Korean declarative ending.
        # A vocative or a longer sentence is not a self-introduction.
        intro = re.compile(r'^(?:\uc548\ub155\ud558\uc2ed\ub2c8\uae4c[,.]?\s*)?(?:\uc800\ub294\s*)?(?:[\uac00-\ud7a3]{1,12}(?:\uacfc\uc7a5|\uad6d\uc7a5|\ub2f4\ub2f9\uad00|\ud300\uc7a5|\uc8fc\ubb34\uad00|\uc758\uc6d0|\uc704\uc6d0\uc7a5|\uc804\ubb38\uc704\uc6d0|\uc0ac\ubb34\uad6d\uc7a5)|\uacfc\uc7a5|\uad6d\uc7a5|\ub2f4\ub2f9\uad00|\ud300\uc7a5|\uc8fc\ubb34\uad00|\uc758\uc6d0|\uc704\uc6d0\uc7a5)\s+([\uac00-\ud7a3]{2,4})\uc785\ub2c8\ub2e4[.!]?$', re.UNICODE)
        introduced = {m.group(1) for r in group if _vector(r) and (m := intro.fullmatch(_clean(r.get('text'))))}
        consistent = (len(vectors) >= 2 and all(len(a) == len(b) and sum(x*y for x, y in zip(a, b)) >= 0.8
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
    result = []
    for row in rows:
        text = _clean(row.get('text'))
        text = ' '.join(model['replacements'].get(word, word) for word in text.split())
        result.append({'candidate': decisions[_key(row)] if re.search(r'[가-힣A-Za-z0-9]', text) else '', 'text': text})
    return result
