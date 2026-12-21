"""Render review pages from frozen results. No changes to the source recording."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import wave
from vod_cohere import RATE, decode, read, reference, reviewed_captions, publish_review, catalog
from vod_compare_round import scores


def export(work, dev, run, out):
    import numpy as np
    out.mkdir(exist_ok=False)
    pages=[]
    summary={}
    for group,parts in [('development',['v1','trial1','trial2','trial3','trial4']),('new',['trial5'])]:
        gold=[]
        predictions=read(run/(group+'.json'))
        by_clip=defaultdict(list)
        for row in predictions:
            by_clip[row['clip']].append(row)
        for part in parts:
            folder=dev if part=='v1' else work/part
            gold.extend(read(Path(__file__).resolve().parents[1]/'evaluation'/('vod-gold-'+part+'.json')))
            for file in sorted(folder.glob('[0-9]*-*.json')):
                d=read(file)
                meeting,ref=reference(d['meetingId'])
                raw=[{k:c[k] for k in ('text','speaker','start','end')} for c in d['cues']]
                rows=reviewed_captions(raw,ref,d.get('plates',[]),by_clip[file.stem])
                for r,p in zip(rows,by_clip[file.stem],strict=True):
                    if (r['candidate'].split() or [''])[-1]!=p['candidate']:
                        raise ValueError('Output name mismatch')
                audio=next(f for f in (file.with_suffix('.wav'),file.with_suffix('.ts')) if f.exists())
                pcm=next(decode(audio))
                with wave.open(str(out/file.with_suffix('.wav').name),'wb') as wav:
                    wav.setparams((1,2,RATE,0,'NONE',''))
                    wav.writeframes(np.rint(np.clip(pcm*32768,-32768,32767)).astype('<i2').tobytes())
                d.update(title=meeting['title'],date=meeting['date'],sourceUrl=ref['sourceUrl'],
                         cues=rows,mediaHash=hashlib.sha256(audio.read_bytes()).hexdigest())
                publish_review(out/file.name,d)
                pages.append((file.stem,d))
        summary[group]=scores(gold,predictions)
    html=catalog(sorted(pages,key=lambda pair:(pair[1]['meetingId'],pair[1]['offset'])))
    (out/'index.html').write_text(html,encoding='utf8')
    (out/'scores.json').write_bytes((json.dumps(summary,indent=2)+'\n').encode())


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for key in ['work','dev','run','out']:
        parser.add_argument('--'+key,type=Path,required=True)
    export(**vars(parser.parse_args()))
