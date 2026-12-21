"""Conservative, clip-local candidate recovery from original transcript anchors."""

from collections import defaultdict
from difflib import SequenceMatcher

from vod_match import _ACK, _normalize


def _blocks(text, ref):
    return SequenceMatcher(None, text, ref, autojunk=False).get_matching_blocks()[:-1]


def _compatible(row, turn):
    return ((turn.get("start") is None or row["end"] > turn["start"]) and
            (turn.get("end") is None or row["start"] < turn["end"]))


def _eligible(row):
    text = _normalize(row["text"])
    return (row["speaker"] not in ("", "미확인", None)
            and row["end"] > row["start"] and len(text) >= 3
            and not _ACK.fullmatch(text)
            and row["reason"] not in {"time_conflict", "silence", "overlap", "mixed",
                                      "acknowledgement", "missing_speaker"})


def _near(rows, i, step, anchors):
    prev = rows[i]
    for j in range(i + step, i + 5 * step, step):
        if not 0 <= j < len(rows):
            break
        row = rows[j]
        gap = row["start"] - prev["end"] if step == 1 else prev["start"] - row["end"]
        if not 0 <= gap <= 2:
            break
        prev = row
        if row["reason"] == "silence" and row["end"] - row["start"] < .5:
            continue
        if row["speaker"] != rows[i]["speaker"] or not _eligible(row):
            break
        if j in anchors:
            return j
        if row.get("candidate"):
            break
    return None


def recover(rows, turns, roster, plates):
    """Never use newly inferred candidates as anchors or transfer IDs across clips."""
    output = [dict(r) for r in rows]
    anchors = {}
    names = defaultdict(set)
    supported = set()
    for i, row in enumerate(rows):
        idx = row.get("minute_index")
        if (idx is None or not row.get("candidate") or not _eligible(row)
                or row["reason"] not in {"exact", "approximate", "adjacent_exact"}):
            continue
        turn = turns[idx]
        name = turn.get("name")
        if not name or not _compatible(row, turn):
            continue
        key = row["speaker"]
        names[key].add(name)
        if name in roster and row["candidate"].split()[-1] == name:
            anchors[i] = idx
            if any(p["name"] == name and row["start"] - .25 <= p["seconds"] < row["end"] + .25
                   for p in plates):
                supported.add((key, idx))

    refs = [_normalize(t["text"]) for t in turns]
    for i, row in enumerate(rows):
        key = row["speaker"]
        if row.get("candidate") or not _eligible(row) or len(names[key]) != 1:
            continue
        name = next(iter(names[key]))
        left, right = (_near(rows, i, step, anchors) for step in (-1, 1))
        if left is None and right is None:
            continue
        lo = anchors[left] if left is not None else max(0, anchors[right] - 2)
        hi = anchors[right] if right is not None else min(len(turns) - 1, lo + 2)
        if hi - lo > 3:
            continue
        text = _normalize(row["text"])
        matches = []
        for idx in range(lo, hi + 1):
            if turns[idx].get("name") != name or not _compatible(row, turns[idx]):
                continue
            ref = refs[idx]
            # Keep only the passage between the two original anchors.
            start, end = 0, len(ref)
            for anchor in (left, right):
                if anchor is None or anchors[anchor] != idx:
                    continue
                blocks = _blocks(_normalize(rows[anchor]["text"]), ref)
                if blocks:
                    main = max(blocks, key=lambda block: block.size)
                    if anchor == left:
                        start = main.b + main.size
                    else:
                        end = main.b
            part = ref[start:end]
            if left is None:
                part = part[-(len(text) + 70):]
            elif right is None:
                part = part[:len(text) + 70]
            blocks = _blocks(text, part)
            longest = max((b.size for b in blocks), default=0)
            coverage = sum(b.size for b in blocks) / len(text)
            both = left is not None and right is not None and lo == hi
            if both and longest >= 3 and coverage >= .4:
                matches.append(idx)
            elif longest >= 4 and coverage >= .6:
                matches.append(idx)
        if len(matches) != 1:
            continue
        idx = matches[0]
        # A distinct phrase from another nearby speaker suggests a mixed cue.
        if any(turns[k].get("name") != name and
               any(b.size >= 5 and text[b.a:b.a+b.size] not in refs[idx]
                   for b in _blocks(text, refs[k]))
               for k in range(max(0, idx-2), min(len(turns), idx+3))):
            continue
        turn = turns[idx]
        evidence = ("같은 음성군의 앞뒤 발언과 회의록 한 문단에서 문구 일치"
                    if left is not None and right is not None and lo == hi
                    else "같은 음성군의 인접 발언과 회의록 일부 문구 일치")
        if (key, idx) in supported:
            evidence += " · 대조된 발언 시각의 명패와 이름 일치"
        output[i].update(candidate=" ".join(filter(None, (turn.get("role"), name))),
                         turnId=turn["id"], reference=turn["text"], minute_index=idx,
                         reason="context", evidence=evidence)
    return output
