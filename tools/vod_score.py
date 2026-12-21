"""Grade frozen offline predictions. Never use the meeting transcript for inference."""
import argparse
import hashlib
import json
from pathlib import Path
from vod_benchmark import evaluate, label, read


def grade(folder, gold, file):
    raw = []
    for clip in sorted(folder.glob('[0-9]*-*.json')):
        item = read(clip)
        raw.extend(dict(clip=clip.stem, meetingId=item['meetingId'], start=c['start'],
                        text=c['text']) for c in item['cues'])
    predictions = read(file)
    if isinstance(predictions,dict):
        predictions = predictions['predictions']
    if [(c['clip'],c['start']) for c in raw] != [(p['clip'],p['start']) for p in predictions]:
        raise ValueError('Frozen output must match every interval in order')
    labeled = label(raw,read(gold))
    metrics = evaluate(labeled,predictions)
    metrics['sha256'] = hashlib.sha256(file.read_bytes()).hexdigest()
    if metrics.get('chars'):
        metrics.update(rawCER=metrics.get('rawErrors',0)/metrics['chars'],
                       filteredCER=metrics.get('filteredErrors',0)/metrics['chars'])
    return metrics


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    for name in ('folder','gold','predictions'):
        parser.add_argument(name,type=Path)
    args = parser.parse_args()
    print(json.dumps(grade(args.folder, args.gold, args.predictions), indent=2))
