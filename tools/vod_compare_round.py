"""Freeze offline transcript-assisted comparisons without opening the target labels."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from vod_benchmark import examples, read, label, inputs, train, evaluate
from vod_round import separate
from vod_cohere import compare, reference
from vod_train import predict_refined
from vod_passage import reconcile
from vod_caption_filter import suggest


def predict_clip(test, voice):
    assert len({r['clip'] for r in test})==1
    ref=reference(test[0]['meetingId'])[1]
    cues=[{k:r[k] for k in ('start','end','speaker','text')} for r in test]
    reviewed=compare(cues,ref,[])
    results=reconcile(reviewed,ref['turns'],voice)
    rows=[]
    for r,c,v,x in zip(test,reviewed,voice,results,strict=True):
        previous=c['candidate'].split()[-1] if c['candidate'] else v['candidate']
        phrase=ref['turns'][x['phrase']] if x['phrase'] is not None else {}
        rows.append(dict(x,clip=r['clip'],start=r['start'],end=r['end'],
                         text=suggest(v['text']),raw=r['text'],previous=previous,
                         phraseName=phrase.get('name',''),phraseId=phrase.get('id','')))
    return rows


def replay(dev,work,emb,target):
    base=[]
    for part in ['v1','trial1','trial2','trial3','trial4']:
        folder=dev if part=='v1' else work/part
        gold=Path(__file__).resolve().parents[1]/'evaluation'/('vod-gold-'+part+'.json')
        base.extend(label(examples(folder,emb),read(gold)))
    trial=examples(target,emb)
    separate(base,trial)
    for dataset in [base,trial]:
        results=[]
        for clip in sorted({r['clip'] for r in dataset}):
            fit=[r for r in base if r['clip']!=clip]
            test=[r for r in dataset if r['clip']==clip]
            separate(fit,test)
            prediction=predict_refined(train(fit),inputs(test),floor=.5,margin=.2)
            results.extend(predict_clip(inputs(test),prediction))
        yield results


def scores(gold,results):
    raw=[dict(clip=r['clip'],meetingId=r['clip'].split('-')[0],start=r['start'],text=r['raw']) for r in results]
    truth=label(raw,gold)
    return {k:evaluate(truth,[dict(p,candidate=p[key] or (p['phraseName'] if k=='phrasesIncluded' else ''))
                              for p in results])
            for k,key in [('before','previous'),('whole','candidate'),('phrasesIncluded','candidate')]}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ('dev','emb','work','target','out'):
        parser.add_argument('--'+key,type=Path,required=True)
    args=parser.parse_args()
    args.out.mkdir(exist_ok=False)
    for name,rows in zip(['development','new'],replay(args.dev,args.work,args.emb,args.target),strict=True):
        file=args.out/(name+'.json')
        file.write_bytes(json.dumps(rows,ensure_ascii=False,indent=2).encode())
        print(name,len(rows),sha256(file.read_bytes()).hexdigest(),flush=True)
