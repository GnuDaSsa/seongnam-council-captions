"""Offline speaker and subtitle evaluation with raw-only prediction inputs."""
from collections import Counter
from pathlib import Path
import argparse
import json
import re
import hashlib
from vod_cohere import decode, read, RATE, DATA
from vod_train import train, predict

FIELDS = ('meetingId','clip','start','end','speaker','text','embedding','visible','members')


def inputs(rows):
    return [{k:r[k] for k in FIELDS} for r in rows]


def examples(folder, model):
    from acoustic_tracker import SherpaExtractor
    extractor = SherpaExtractor(model)
    archive=read(DATA/'vod-index.json')['meetings']
    roster=read(DATA/'vod-rosters.json')['snapshots']
    rows = []
    for file in sorted(folder.glob('[0-9]*-*.json')):
        data = read(file)
        links={m.get('minutesUrl') for m in archive if str(m['id'])==data['meetingId']}
        members=sorted({name for item in roster if item.get('sourceUrl') and item['sourceUrl'] in links
                        for name in item['members']})
        media = next(p for p in (file.with_suffix('.wav'),file.with_suffix('.ts')) if p.exists())
        if data.get('mediaHash') and hashlib.sha256(media.read_bytes()).hexdigest()!=data['mediaHash']:
            raise ValueError('media mismatch')
        pcm = next(decode(media))
        for cue in data['cues']:
            a,b = (round((cue[k]-data['offset'])*RATE) for k in ('start','end'))
            if a<0 or b>len(pcm)+8 or a>=b:
                raise ValueError((file.stem,a,b))
            vec = extractor.embed(pcm[a:b]) if b-a >= RATE*.7 else None
            names = {p['name'] for p in data.get('plates',[]) if p['meetingId']==data['meetingId']
                     and cue['start']<=p['seconds']<cue['end']}
            rows.append(dict(members=members,clip=file.stem,meetingId=data['meetingId'],start=cue['start'],end=cue['end'],
                speaker=cue['speaker'],text=cue['text'],visible=next(iter(names)) if len(names)==1 else '',
                embedding=vec.tolist() if vec is not None else []))
    if not rows:
        raise ValueError('No examples')
    return rows


def label(rows, gold):
    keys = {(x['clip'],x['start']):x for x in gold}
    if len(keys)!=len(gold) or len(rows)!=len(keys) or set(keys)!={(r['clip'],r['start']) for r in rows}:
        raise ValueError('Gold coverage must match all input intervals exactly')
    turns = {}
    out = []
    for r in rows:
        mid = r['meetingId']
        if mid not in turns:
            ref=read(DATA/'vod-transcripts'/(mid+'.json'))
            turns[mid]={t['id']:t['name'] for t in ref['turns']}
        g=keys[r['clip'],r['start']]
        names={turns[mid][tid] for tid in g['turnIds']}
        if g['status']=='single' and (len(names)!=1 or not all(names)):
            raise ValueError(g)
        if g['status'] not in {'single','unknown','mixed','empty'}:
            raise ValueError(g)
        out.append(dict(r,gold=next(iter(names)) if g['status']=='single' else '',
                        status=g['status'],reference=g.get('reference','')))
    return out


def distance(a,b):
    prev=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        cur=[i]
        for j,y in enumerate(b,1):
            cur.append(min(cur[-1]+1,prev[j]+1,prev[j-1]+(x!=y)))
        prev=cur
    return prev[-1]


def norm(s):
    return ''.join(x for x in s.casefold() if x.isalnum())


def evaluate(rows, predicted):
    c=Counter()
    for r,p in zip(rows,predicted,strict=True):
        c['total']+=1
        c[r['status']]+=1
        if r['gold']:
            c['correct' if p['candidate']==r['gold'] else 'wrong' if p['candidate'] else 'abstain']+=1
        elif p['candidate']:
            c['unsupported']+=1
        ref=norm(r['reference'])
        if ref:
            c['captionRows']+=1
            c['chars']+=len(ref)
            c['rawErrors']+=distance(norm(r['text']),ref)
            c['filteredErrors']+=distance(norm(p['text']),ref)
        c['numberChanges']+=int(re.findall(r'\d+',r['text'])!=re.findall(r'\d+',p['text']))
    return dict(c, accuracy=round(c['correct']/c['single'],5) if c['single'] else None)


def dev(rows):
    held=[]
    for clip in sorted(set(r['clip'] for r in rows)):
        test=[r for r in rows if r['clip']==clip]
        model=train([r for r in rows if r['clip']!=clip])
        held.extend(zip(test,predict(model,inputs(test)),strict=True))
    return evaluate(*zip(*held))


def run(args):
    labeled=label(examples(args.dev,args.emb),read(args.gold))
    print('development',dev(labeled),flush=True)
    if not args.trial:
        return
    model=train(labeled)
    trial=examples(args.trial,args.emb)
    for a in labeled:
        if any(a['meetingId']==b['meetingId'] and a['start']<b['end'] and a['end']>b['start'] for b in trial):
            raise ValueError('Overlapping training and trial audio')
    predictions=predict(model,inputs(trial))
    frozen=[dict(clip=r['clip'],start=r['start'],**p) for r,p in zip(trial,predictions,strict=True)]
    with args.predictions.open('x',encoding='utf8') as f:
        json.dump(frozen,f,ensure_ascii=False,indent=2)
    print('prediction hash',hashlib.sha256(args.predictions.read_bytes()).hexdigest())
    if args.truth:
        print('trial',evaluate(label(trial,read(args.truth)),predictions))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ['dev','gold','emb','trial','predictions','truth']:
        parser.add_argument('--'+key,type=Path,required=key in ('dev','gold','emb'))
    args=parser.parse_args()
    if args.trial and not args.predictions:
        parser.error('Provide a new --predictions file')
    run(args)
