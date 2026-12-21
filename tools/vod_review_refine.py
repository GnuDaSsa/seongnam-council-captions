"""Conservative offline review of already aligned VOD and official turns."""
import re
import unicodedata


def _norm(text):
    return ''.join(c for c in unicodedata.normalize('NFKC', str(text or '')).casefold() if c.isalnum())


def _name(value):
    value = str(value or '').strip()
    return value.split()[-1] if value else ''


def _unsafe(row):
    return (str(row.get('speaker', '')).strip().lower() in ('', '\ubbf8\ud655\uc778', 'unknown')
            or row.get('reason') in ('overlap', 'silence') or row.get('mixed') or row.get('overlap')
            or not _norm(row.get('text')))


def refine(cues, turns, voice):
    """Return names only; official turns are used for offline review, never gold."""
    if len(cues) != len(voice):
        raise ValueError('cues and voice lengths differ')
    result = [(_name(c.get('candidate')) or _name(v.get('candidate'))) if not _unsafe(c) else ''
              for c, v in zip(cues, voice)]

    def anchor(i):
        c = cues[i]
        idx = c.get('minute_index')
        if (not isinstance(idx, int) or isinstance(idx, bool) or not 0 <= idx < len(turns)
                or not c.get('candidate') or _unsafe(c)):
            return None
        if _name(c['candidate']) != _name(turns[idx].get('name')) or not turns[idx].get('name'):
            return None
        return idx

    for i in range(1, len(cues)-1):
        row = cues[i]
        if row.get('candidate') or _unsafe(row):
            continue
        left, right = cues[i-1], cues[i+1]
        if any(left.get(k) != row.get(k) or right.get(k) != row.get(k)
               for k in ('meetingId', 'clip') if k in row):
            continue
        a, b = anchor(i-1), anchor(i+1)
        if a is None or b is None or not (a < b <= a + 5):
            continue
        try:
            if not (0 <= float(row['start'])-float(left['end']) <= 5 and
                    0 <= float(right['start'])-float(row['end']) <= 5):
                continue
        except (KeyError, ValueError, TypeError):
            continue
        text = _norm(row.get('text'))
        if not 4 <= len(text) <= 30:
            continue
        matches = [j for j in range(a+1, b) if text in _norm(turns[j].get('text'))]
        if len(matches) != 1:
            continue
        name = _name(turns[matches[0]].get('name'))
        # Do not override independently inferred acoustic identity on conflict.
        acoustic = _name(voice[i].get('candidate'))
        if name and (not acoustic or acoustic == name):
            result[i] = name
    return result
