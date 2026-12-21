"""Calibrate on past recordings, freeze predictions before scoring the next clip."""
import argparse
import hashlib
import json
from pathlib import Path

from vod_benchmark import evaluate, examples, inputs, label, read, train
from vod_train import predict_refined


def calibrate(base, calibration):
    model = train(base)
    trials = []
    for floor in (.8,.7,.6,.5):
        for margin in (.12,.20):
            out = predict_refined(model, inputs(calibration), floor=floor, margin=margin)
            counts = evaluate(calibration,out)
            utility = counts.get('correct',0)-4*counts.get('wrong',0)-2*counts.get('unsupported',0)
            trials.append(dict(floor=floor,margin=margin,utility=utility,counts=counts))
    return max(trials,key=lambda x:(x['utility'],x['floor'],x['margin'])), trials


def separate(left,right):
    for a in left:
        if any(a['meetingId']==b['meetingId'] and (a['clip']==b['clip'] or
               (a['start']<b['end'] and a['end']>b['start'])) for b in right):
            raise ValueError('Training and validation clips must be disjoint')


def freeze(base, calibration, trial, path):
    separate(base,calibration)
    separate(base+calibration,trial)
    selected, trials = calibrate(base,calibration)
    model=train(base+calibration)
    out=predict_refined(model,inputs(trial),floor=selected['floor'],margin=selected['margin'])
    payload=dict(grid=trials,selected=selected,
                 predictions=[dict(clip=r['clip'],start=r['start'],**p)
                              for r,p in zip(trial,out,strict=True)])
    with path.open('x',encoding='utf8') as f:
        json.dump(payload,f,ensure_ascii=False,indent=2)
    print('selected',selected)
    print('sha256',hashlib.sha256(path.read_bytes()).hexdigest())


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('dev','emb','trial','predictions'):
        p.add_argument('--'+key,type=Path,required=True)
    p.add_argument('--calibrate',nargs=2,action='append',required=True,type=Path,metavar=('DIR','GOLD'))
    args=p.parse_args()
    base=label(examples(args.dev,args.emb),read(Path(__file__).resolve().parents[1]/'evaluation/vod-gold-v1.json'))
    calibration=[]
    for folder,gold in args.calibrate:
        part=label(examples(folder,args.emb),read(gold))
        separate(calibration,part)
        calibration.extend(part)
    freeze(base,calibration,examples(args.trial,args.emb),args.predictions)
