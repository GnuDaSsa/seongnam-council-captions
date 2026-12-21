"""Offline review of Cohere and pyannote JSON from the same audio time origin."""

import argparse
import json
import math
from pathlib import Path

UNKNOWN = "미확인"


def intervals(data, key, label):
    rows = data[key]
    if not isinstance(rows, list):
        raise ValueError(f"{key} must be a list")
    for row in rows:
        start, end, text = row["start"], row["end"], row[label]
        if not all(type(t) in (int, float) and math.isfinite(t) for t in (start, end)):
            raise ValueError(f"Invalid {key} timestamp")
        if start < 0 or end < start or not isinstance(text, str) or not text.strip():
            raise ValueError(f"Invalid {key} interval or label")
        yield start, end, text


def align(transcript, diarization):
    """Preserve transcript order. Speaker aliases are local to this pair of files."""
    turns = sorted(intervals(diarization, "speaker_diarization", "speaker"), key=lambda t: t[0])
    words = list(intervals(transcript, "words", "word"))
    result = [None] * len(words)
    aliases = {}
    active = []
    pos = 0
    for index, (start, end, word) in sorted(enumerate(words), key=lambda item: item[1][0]):
        while pos < len(turns) and turns[pos][0] < end:
            active.append(turns[pos])
            pos += 1
        active = [turn for turn in active if turn[1] > start]
        # Merge duplicate coverage without counting it twice. A word touching
        # two different speakers is ambiguous, even at a clean turn boundary.
        labels = set()
        covered = 0.0
        cursor = start
        for left, right, label in active:
            left, right = max(left, start), min(right, end)
            if right > left:
                labels.add(label)
                covered += max(0, right - max(cursor, left))
                cursor = max(cursor, right)
        speaker = UNKNOWN
        threshold = (end - start) * 0.6
        if len(labels) == 1 and (covered >= threshold or math.isclose(covered, threshold)):
            speaker = aliases.setdefault(labels.pop(), f"S{len(aliases) + 1}")
        result[index] = dict(word=word, start=start, end=end, speaker=speaker)
    return {"words": result}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("transcript", type=Path)
    parser.add_argument("diarization", type=Path)
    args = parser.parse_args()
    print(json.dumps(align(json.loads(args.transcript.read_text(encoding="utf-8-sig")),
                           json.loads(args.diarization.read_text(encoding="utf-8-sig"))),
                     ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
