"""Align excerpts inside a narrow interval of the same official transcript."""
import re
from difflib import SequenceMatcher
from vod_match import _normalize
from vod_train import _clean


def canonical(text):
    s=re.sub(r'(?<!\w)(\w{2,})\s+\1(?=[ .?!]|$)',r'\1',_clean(text))
    return _normalize(s).replace('의원님','위원님')


def anchors(rows, i, step):
    row = rows[i]
    for j in range(i+step, len(rows) if step>0 else -1, step):
        other = rows[j]
        if abs(other['start']-row['start'])>35 or abs(i-j)>16:
            break
        if any(row.get(k)!=other.get(k) for k in ('clip','meetingId')):
            break
        if other.get('candidate') and other.get('minute_index') is not None:
            return j
    return None


def _valid(row,turn):
    return (turn.get('start') is None or turn.get('end') is None or
            (row['start']<turn['end'] and row['end']>turn['start']))


def _mixed(text, refs, span, turns):
    # Distinct substantial phrases separated by a third speaker must be reviewed,
    # even if the first speaker resumes in the same ASR segment.
    hits=[]
    for k in span:
        m=SequenceMatcher(None,text,refs[k],autojunk=False).find_longest_match()
        if m.size>=5:
            hits.append((k,m.a,m.a+m.size))
    return any(a<b and any(turns[k].get("name")!=turns[a].get("name") for k in range(a+1,b+1)) and y<=z and text[x:y] not in refs[b] and text[z:w] not in refs[a]
               for a,x,y in hits for b,z,w in hits)


def align(rows,turns):
    refs=[canonical(t['text']) for t in turns]
    evidence=[]
    for i,c in enumerate(rows):
        txt=canonical(c['text'])
        left,right=anchors(rows,i,-1),anchors(rows,i,1)
        idx=c.get('minute_index')
        lo=rows[left]['minute_index'] if left is not None else idx
        hi=rows[right]['minute_index'] if right is not None else idx
        if lo is None and hi is not None:
            lo=max(0,hi-3)
        if hi is None and lo is not None:
            hi=min(len(turns)-1,lo+4)
        hit=None
        risk=False
        if lo is not None and lo<=hi<=lo+14 and hi<len(refs) and txt:
            span=range(lo,hi+1)
            if len(txt)>=8 and (not c.get('candidate') or c.get('reason')=='context'):
                risk=_mixed(txt,refs,span,turns)
                risk |= bool(re.search(r'[.?]\s*(?:네네|예예)[.]\s*\S',c['text']))
            if not risk and len(txt)>=4 and not c.get('candidate') and c.get('reason')!='time_conflict':
                hits=[k for k in span if txt in refs[k] and _valid(c,turns[k])]
                if len(hits)==1:
                    hit=hits[0]
                elif not hits and len(txt)>=6:
                    scores=[]
                    for k in span:
                        blocks=SequenceMatcher(None,txt,refs[k],autojunk=False).get_matching_blocks()[:-1]
                        if not blocks or not _valid(c,turns[k]):
                            continue
                        size=blocks[-1].b+blocks[-1].size-blocks[0].b
                        score=sum(x.size for x in blocks)/max(len(txt),size)
                        if max(x.size for x in blocks)>=4:
                            scores.append((score,k))
                    scores.sort(reverse=True)
                    if scores and scores[0][0]>=.78 and (len(scores)==1 or scores[0][0]-scores[1][0]>.15):
                        hit=scores[0][1]
                if hit is None and left is not None and right is not None and hi-lo<=3:
                    # A fragment of an exact short reply may be unique between its neighbours.
                    inner=[k for k in range(lo+1,hi) if refs[k]==txt and _valid(c,turns[k])]
                    if len(inner)==1 and all(not refs[k].startswith(txt) for k in (lo,hi)):
                        hit=inner[0]
            if hit is None and not risk and not c.get('candidate') and c.get('reason')!='time_conflict':
                # Join split words to an adjacent reference only when the combined
                # sequence is distinctive, including mid-word segmentation.
                for step in (-1,1):
                    j=i+step
                    if not 0<=j<len(rows):
                        continue
                    other=rows[j]
                    if any(c.get(k)!=other.get(k) for k in ('clip','meetingId')):
                        continue
                    if abs((other['end']-c['start']) if step==-1 else (c['end']-other['start']))>1.5:
                        continue
                    adj=canonical(other['text'])
                    if len(adj)<3 or len(txt)+len(adj)<7:
                        continue
                    joined=adj[-5:]+txt if step==-1 else txt+adj[:5]
                    hits=[k for k in span if joined in refs[k] and _valid(c,turns[k])]
                    if len(hits)==1 and (len(txt)>=3 or c.get('speaker')==other.get('speaker')
                                        or other.get('reason')=='overlap'):
                        hit=hits[0]
                        break
                if left is not None and hit is None and hi-lo<=2 and rows[left]['speaker']==c['speaker']:
                    # An invitation naming the next councillor belongs to the chair.
                    if (turns[lo].get('role')=='위원장' and txt.endswith('위원님') and
                            len(txt)>=5 and refs[lo].endswith(txt[-4:]) and right is not None
                            and turns[hi]['name'][-1:]==txt[-4] and _valid(c,turns[lo])):
                        hit=lo
                if left is not None and right is not None and txt in ('네','예') and hi-lo<=3:
                    replies=[k for k in span if refs[k] in ('네','예') and _valid(c,turns[k])]
                    if len(replies)==1 and right-left<=3:
                        hit=replies[0]
        evidence.append((hit,risk))
    return evidence


def reconcile(rows, turns, voice):
    from vod_review_refine import refine
    proposed=refine(rows,turns,voice)
    decisions=align(rows,turns)
    out=[]
    for i,(c,(hit,risk),name) in enumerate(zip(rows,decisions,proposed,strict=True)):
        s=canonical(c['text'])
        source='text' if c.get('candidate') else 'voice'
        phrase=None
        if risk or (c.get('phrases') and len(re.findall(r'[.?!]',c['text']))>=2) or c.get('reason') in ('time_conflict','silence','mixed') or not s:
            name=''
        elif c.get('reason')=='overlap' or c['speaker']=='미확인':
            name=''
            if (hit is not None and s not in ('그다음에','다음에','그러면','그런데')
                    and not (len(s)>2 and s.endswith(('네','예')) and s not in canonical(turns[hit]['text']))):
                phrase=hit
        elif hit is not None and not c.get('candidate'):
            matched=turns[hit].get('name')
            if matched and (not name or name==matched):
                name,source=matched,'passage'
        elif not c.get('candidate') and (s in ('그러면','그런데') or len(s)<3 or c.get('phrases') or
             (c.get('reason')=='weak' and len(re.findall(r'[.?!]',c['text']))>=2)):
            name=''
        # Sub-second fragments have no independent CAM++ vector. A nearby
        # change to another cluster can make a group vote unreliable.
        if (name and source=='voice' and c['end']-c['start']<.7
                and i and rows[i-1]['speaker'] not in ('미확인', c['speaker'])):
            prior=proposed[i-1]
            if prior and prior!=name:
                name=''
        if name and not c.get('candidate') and not voice[i].get('candidate') and hit is None:
            name=''
        out.append(dict(candidate=name or '', source=source if name else 'pending',
                        passage=hit if name and source=='passage' else None, phrase=phrase, mixed=risk))
    return out
