"""Review-only alignment of chronological VOD cues to one meeting's official turns."""

from collections import defaultdict
from difflib import SequenceMatcher
import re
import unicodedata


_ACK = re.compile(r"(?:예|네|아|어|음|그렇습니다|맞습니다|알겠습니다|감사합니다|잘알겠습니다|그렇죠|그럼요)+")


def _normalize(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


def _grams(text):
    for pos in range(len(text) - 2):
        yield pos, text[pos:pos + 3]


class _Index:
    def __init__(self, minutes):
        self.rows = [_normalize(row["text"]) for row in minutes]
        self.postings = defaultdict(list)
        for index, text in enumerate(self.rows):
            for pos, gram in _grams(text):
                self.postings[gram].append((index, pos))

    def search(self, query, exact=False):
        # Every exact hit contains even the rarest trigram. Bound the fuzzy
        # search for common formulae instead of silently trimming tied hits.
        anchors = sorted((len(self.postings[g]), p, g) for p, g in _grams(query)
                         if g in self.postings)
        if not anchors:
            return None, 0, "no_match"
        if anchors[0][0] > 64:
            return None, 0, "ambiguous"
        size = len(query)
        windows = set()
        for count, p, gram in anchors[:1 if exact else 6]:
            if count > 64:
                break
            for index, pos in self.postings[gram]:
                windows.add((index, pos - p))

        hits = {}
        margin = min(20, max(2, size // 6))
        for index, offset in sorted(windows):
            row = self.rows[index]
            if offset >= 0 and row.startswith(query, offset):
                hits[index, offset, offset + size] = 1.0
            elif not exact:
                left = max(0, offset - margin)
                part = row[left:offset + size + margin]
                blocks = SequenceMatcher(None, query, part, autojunk=False).get_matching_blocks()[:-1]
                if not blocks:
                    continue
                start = left + blocks[0].b
                end = left + blocks[-1].b + blocks[-1].size
                score = sum(b.size for b in blocks) / max(size, end - start)
                hits[index, start, end] = score

        if not hits:
            return None, 0, "no_match"
        best = max(hits, key=hits.get)
        score = hits[best]
        if score < .86:
            return None, score, "weak"
        for (index, start, end), other in hits.items():
            # Several anchors may describe the same passage.
            if other >= score - .1 and (index != best[0] or abs(start - best[1]) > margin
                                        or (other == score == 1 and start != best[1])):
                return None, score, "ambiguous"
        return best, score, "exact" if score == 1 else "approximate"


def match_turns(cues, minutes):
    """Return candidates only. Scores measure text overlap, not identity probability."""
    index = _Index(minutes)
    texts = [_normalize(cue["text"]) for cue in cues]
    cursor = (0, 0)
    results = []
    for i, (cue, text) in enumerate(zip(cues, texts)):
        hit, score, reason = None, 0, "short"
        if _ACK.fullmatch(text):
            reason = "acknowledgement"
        elif len(text) >= 10:
            hit, score, reason = index.search(text)
        elif len(text) >= 5 and cue.get("speaker") not in (None, "", "미확인"):
            # A short fragment needs its own unique match plus contiguous
            # corroboration. Never inherit a name merely from a cluster ID.
            hit, score, reason = index.search(text, exact=True)
            if hit:
                row, start, end = hit
                confirmed = False
                for j in (i - 1, i + 1):
                    if not 0 <= j < len(cues) or cues[j]["speaker"] != cue["speaker"]:
                        continue
                    gap = cues[max(i, j)]["start"] - cues[min(i, j)]["end"]
                    neighbor = texts[j]
                    if not 0 <= gap <= 1.5 or len(neighbor) < 5 or _ACK.fullmatch(neighbor):
                        continue
                    offset = start - len(neighbor) if j < i else end
                    if offset >= 0 and index.rows[row].startswith(neighbor, offset):
                        confirmed = True
                        break
                if confirmed:
                    reason = "adjacent_exact"
                else:
                    hit, reason = None, "short"
        if hit:
            turn = minutes[hit[0]]
            if (turn.get('start') is not None and turn.get('end') is not None and
                    (cue['end'] <= turn['start'] or cue['start'] >= turn['end'])):
                hit, reason = None, 'time_conflict'
        if hit and hit[:2] < cursor:
            # The cut can repeat a few syllables of the previous long sentence.
            if (hit[0] == cursor[0] and cursor[1] - hit[1] <= 5 and hit[2] > cursor[1]
                    and i and results[-1]['minute_index'] == hit[0]
                    and cue["speaker"] == cues[i-1]["speaker"] and cue["speaker"] != "미확인"
                    and min(len(texts[i-1]), len(text)) >= 40
                    and min(results[-1]['score'], score) >= .95
                    and 0 <= cue['start']-cues[i-1]['end'] < 1):
                reason = 'boundary'
            else:
                hit, reason = None, "out_of_order"
        name = (minutes[hit[0]].get("speaker") or "").strip() if hit else ""
        if hit and name in ("", "미확인"):
            hit, name, reason = None, "", "missing_speaker"
        if hit:
            cursor = (hit[0], hit[2])
        results.append(dict(cue, minute_index=hit[0] if hit else None, candidate=name,
                            score=round(score, 4), reason=reason))
    return results
