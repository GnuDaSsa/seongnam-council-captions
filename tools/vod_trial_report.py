"""Local inspection of saved trials; no speech vectors or media are exported."""
from pathlib import Path
from html import escape
import sys
from vod_benchmark import label, read, evaluate


def page(work):
    cards=[]
    gold_dir=Path(__file__).resolve().parents[1]/'evaluation'
    for n, file, title in [(4,'frozen4','최종 미사용 구간'),(3,'recheck3','명패 오류 수정 후 재검사'),
                           (3,'final-blind','명패 오류 수정 전'),(2,'blind-trial2','짧은 문답 시험'),
                           (1,'blind-v4','문맥 교정 후 재검사'),(1,'blind-v2','첫 시험')]:
        rows=[]
        for src in sorted((work/f'trial{n}').glob('*.json')):
            item=read(src)
            rows.extend(dict(clip=src.stem,meetingId=item['meetingId'],start=c['start'],
                             text=c['text']) for c in item['cues'])
        truth=label(rows,read(gold_dir/f'vod-gold-trial{n}.json'))
        pred=read(work/(file+'.json'))
        pred=pred['predictions'] if isinstance(pred,dict) else pred
        score=evaluate(truth,pred)
        lines=[]
        for r,p in zip(truth,pred,strict=True):
            assert (r['clip'],r['start'])==(p['clip'],p['start'])
            status=('정답' if r['gold']==p['candidate'] else '오답' if p['candidate'] else '보류') if r['gold'] else ('근거 부족' if p['candidate'] else '채점 제외')
            t=int(r['start'])
            raw=escape(r['text'] or '전사 없음')
            corrected='<br>교정 → '+escape(p['text']) if r['text']!=p['text'] else ''
            lines.append(f"""<tr class="{'good' if status in ('정답','채점 제외') else 'bad'}">
            <td><a target="_blank" rel="noopener" href="https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5483&amp;position={t}">{t//60:02}:{t%60:02}</a></td>
            <td>{status}</td><td>{escape(p['candidate'] or '—')}</td><td>{escape(r['gold'] or '—')}</td>
            <td>{raw}{corrected}</td><td>{escape(r['reference'] or '—')}</td></tr>""")
        cards.append(f"""<details {'open' if n==4 else ''}><summary>{title}　·　{score.get('correct',0)}/{score['single']} 정답</summary>
        <p>전체 {score['total']}건　·　채점 제외 구간의 이름 표시 {score.get('unsupported',0)}건　·　문자 오류 {score.get('rawErrors',0)} → {score.get('filteredErrors',0)} / {score['chars']}자</p>
        <div><table><thead><tr><th>영상</th><th>판정</th><th>예측</th><th>회의록</th><th>전사와 교정</th><th>대조 구절</th></tr></thead>
        <tbody>{''.join(lines)}</tbody></table></div></details>""")
    cv=read(work/'cv-all.json')['total']
    return f"""<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>성남시의회 발언자 검증</title><style>
    body{{font:16px/1.65 'Malgun Gothic',sans-serif;background:#f2f6f9;color:#163047;margin:auto;padding:3%;max-width:1340px}}
    details,header{{background:white;padding:20px;margin:16px auto;border-radius:16px}}header{{background:#113750;color:white}}
    summary{{cursor:pointer;font-weight:bold;font-size:19px}}div{{overflow:auto}}table{{border-collapse:collapse;min-width:950px;width:100%}}
    td,th{{vertical-align:top;padding:10px;text-align:left;border-top:1px solid #d8e3e8}}th{{background:#e3f3ef}}
    td:nth-child(-n+4){{white-space:nowrap}}td:nth-child(5),td:last-child{{width:34%}}.bad{{background:#fff4e4}}a{{color:#006556}}
    body.only .good{{display:none}}h1{{line-height:1.3}}</style>
    <header>성남시의회　/　2026. 12. 21.<h1>발언자 매칭과 자막 교정</h1>
    전체 개발 자료 교차검증　{cv['correct']}/{cv['single']} 정답 ({cv['accuracy']:.1%})　·　목표 95%
    <br>한 번에 한 파일을 제외해 채점했습니다. 아래 경제환경위 실험은 수정 전후가 겹쳐 합산하지 않습니다.</header>
    <p>회의록에서 화자가 한 명으로 확인된 구간은 보류도 오답에 포함합니다. 정답이 불분명한 구간에 이름을 붙이면 근거 부족으로 표시합니다. 시각을 누르면 원본 영상이 열립니다.</p>
    <label><input type="checkbox" onchange="document.body.classList.toggle('only',this.checked)"> 오답·보류·근거 부족만</label>
    {''.join(cards)}</html>"""


if __name__=='__main__':
    Path(sys.argv[2]).write_text(page(Path(sys.argv[1])),encoding='utf8')
