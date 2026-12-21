"""Replay all labelled clips. This is a development diagnostic, not a fresh test."""
import argparse
import json
from pathlib import Path
from vod_benchmark import evaluate, examples, inputs, label, read, train
from vod_round import separate
from vod_cohere import compare, reference
from vod_train import predict_refined


def crosscheck(rows):
    predictions=[]
    ordered=[]
    assisted=[]
    details=[]
    for clip in sorted({r['clip'] for r in rows}):
        fit=[r for r in rows if r['clip']!=clip]
        test=[r for r in rows if r['clip']==clip]
        separate(fit,test)
        out=predict_refined(train(fit),inputs(test),floor=.5,margin=.2)
        details.append(dict(clip=clip,**evaluate(test,out)))
        predictions.extend(out)
        ref=reference(test[0]['meetingId'])[1]
        cues=[{k:r[k] for k in ('start','end','speaker','text')} for r in test]
        reviewed=compare(cues,ref,[])
        for r,pred in zip(reviewed,out,strict=True):
            speaker=r['candidate'].split()[-1] if r['candidate'] else pred['candidate']
            assisted.append(dict(candidate=speaker,text=pred['text']))
        ordered.extend(test)
    return dict(total=evaluate(ordered,predictions),review=evaluate(ordered,assisted),clips=details)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--emb',type=Path,required=True)
    parser.add_argument('--dev',type=Path,required=True)
    parser.add_argument('--work',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    rows=[]
    for part in ['v1','trial1','trial2','trial3','trial4']:
        folder=args.dev if part=='v1' else args.work/part
        gold=Path(__file__).resolve().parents[1]/'evaluation'/('vod-gold-'+part+'.json')
        rows.extend(label(examples(folder,args.emb),read(gold)))
    report=crosscheck(rows)
    print(report['total'])
    with args.output.open('x',encoding='utf8') as f:
        json.dump(report,f,ensure_ascii=False,indent=2)
