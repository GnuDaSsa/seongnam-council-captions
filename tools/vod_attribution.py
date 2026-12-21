"""Reconcile official turn boundaries, anonymous local clusters and visible names."""
from difflib import SequenceMatcher
import re

from vod_match import _normalize, _ACK
from vod_plate import directory
from vod_speaker_context import recover, _compatible


def _fragment(row, left, right, turns, roster):
    """Report only a phrase, never label the whole mixed interval."""
    if left is None or right is None or not 0 <= right-left <= 8:
        return []
    fragments = []
    for clause in re.split(r'[.?!。]+', row['text']):
        phrase = _normalize(clause)
        if len(phrase) < 5 or _ACK.fullmatch(phrase):
            continue
        hits = []
        for t in turns[left:right+1]:
            if t.get('name') not in roster or not _compatible(row, t):
                continue
            m = SequenceMatcher(None, phrase, _normalize(t['text']), autojunk=False).find_longest_match()
            if m.size >= max(5, len(phrase)*.8):
                hits.append(t)
        if len(hits) == 1:
            t = hits[0]
            fragments.append(dict(text=clause.strip(), name=t['name'], role=t['role'],
                                  turnId=t['id'], reference=t['text']))
    return fragments


def _edge(i, rows, turns, left, right, names):
    """Only use original anchors; match a short exact continuation or chair handoff."""
    row = rows[i]
    text = _normalize(row['text'])
    if (row.get('candidate') or row['reason'] not in ('short', 'ambiguous', 'no_match')
            or len(text) < 2 or _ACK.fullmatch(text) or row['speaker'] in ('미확인', '', None)):
        return
    for anchor in (right, left):
        if anchor is None or abs(anchor-i) > 3:
            continue
        a, b = sorted([anchor, i])
        run = rows[a:b+1]
        if any(c['speaker'] != row['speaker'] or not c['text'] or _ACK.fullmatch(_normalize(c['text']))
               or c['reason'] in ('mixed','time_conflict','overlap') for c in run):
            continue
        if any(not 0 <= y['start']-x['end'] <= 4.5 for x,y in zip(run,run[1:])):
            continue
        idx = rows[anchor]['minute_index']
        t = turns[idx]
        if t['name'] not in names or not _compatible(row,t):
            continue
        ref = _normalize(t['text'])
        anchor_text = _normalize(rows[anchor]['text'])
        # Require an exact boundary with the neighboring phrase, even for a two-syllable cue.
        if abs(anchor-i) == 1 and len(anchor_text) >= 8:
            phrase = text + anchor_text[:7] if i < anchor else anchor_text[-7:] + text
            if ref.count(phrase) == 1:
                return idx, '같은 음성군에서 회의록의 앞뒤 문구가 끊김 없이 연결됨'
        if left is None or right is None or anchor != right:
            continue
        prev = rows[left]['minute_index']
        if not 1 <= idx-prev <= 2 or '위원장' not in t['role']:
            continue
        if idx-prev == 2:
            inter = turns[idx-1]
            if (inter['name'] == t['name'] and _compatible(row,inter) and len(text) >= 5
                    and text == _normalize(inter['text'])):
                return idx-1, '앞뒤 회의록 사이의 유일한 발언과 위원장 음성군 일치'
        if idx-prev == 1:
            # A chair can address two different people without changing speaker.
            group = rows[left+1:right+1]
            if len(group) > 5 or any(x['speaker'] != row['speaker'] for x in group):
                continue
            spoken = ''.join(_normalize(c['text']) for c in group)
            match = SequenceMatcher(None, spoken, ref, autojunk=False)
            if (len(spoken) >= 24 and match.ratio() >= .87
                    and any(text[k:k+3] in ref for k in range(len(text)-2))):
                return idx, '위원장 호명과 진행 문구를 한 음성군으로 묶어 회의록 대조'


def attribute(rows, ref, observations):
    turns = ref['turns']
    roster, members = directory(ref)
    plates = [p for p in observations if p.get('meetingId') == str(ref['meetingId'])
              and p.get('name') in members]
    result = recover(rows, turns, roster, plates)
    groups = {}
    for r in rows:
        if r.get('candidate'):
            groups.setdefault(r['speaker'],set()).add(turns[r['minute_index']]['name'])
    indices = [i for i,r in enumerate(rows) if r.get('candidate')]
    pos = 0
    for i,r in enumerate(result):
        while pos < len(indices) and indices[pos] < i:
            pos += 1
        left = indices[pos-1] if pos else None
        right = indices[pos] if pos < len(indices) else None
        if not r.get('candidate'):
            group = groups.get(r['speaker'],set())
            hit = _edge(i, rows, turns, left, right, group & roster) if len(group)==1 else None
            if hit:
                idx, evidence = hit
                t = turns[idx]
                r.update(candidate=t['role']+' '+t['name'], minute_index=idx, turnId=t['id'],
                         reference=t['text'], reason='context', evidence=evidence)
            elif left is not None and right is not None and r['reason'] in ('weak','overlap','short'):
                phrases = _fragment(r, rows[left]['minute_index'], rows[right]['minute_index'], turns, roster)
                if phrases:
                    r['phrases'] = phrases
        if r.get('candidate'):
            r.pop('context',None)
            name = turns[r['minute_index']]['name']
            idx = r['minute_index']
            if idx and r['reason']=='context' and turns[idx-1]['name']==name:
                prev = turns[idx-1]
                prefix = _normalize(prev['text'])
                if len(prefix)>=5 and _normalize(r['text']).startswith(prefix) and _compatible(r,prev):
                    r['reference'] = prev['text']+' '+r['reference']
                    r['turnId'] = prev['id']+' · '+r['turnId']
            r['directory'] = '출석위원 명부' if name in members else '해당 회의 발언자 목록'
        visible = [p for p in plates if r['start'] <= p['seconds'] < r['end']]
        if visible:
            r['visible'] = visible
            if r.get('candidate') and all(p['name'] == name for p in visible):
                r['plateMatch'] = True
    return result
