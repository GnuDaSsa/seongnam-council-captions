'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {attribute,captionSpeaker}=require('../dist/live-speaker.js');
const meeting={title:'예산결산특별위원회',staffLabelsOnly:true,members:['남가람','민나래']};
const at=s=>new Date(Date.parse('2026-12-15T06:13:25Z')+Math.round(1000*s)).toISOString();
const cue=(id,start,end,text,extra={})=>({id,start,end,text,rawText:text,flags:[],capture:'player',observedAt:at(start),...extra});
const plate=(t,roles=['과장'],names=[])=>({capturedAt:at(t),personalPlate:true,split:true,boundary:true,usable:false,
  matchedMembers:[],visibleMembers:names,hasMember:!!names.length,roles});
const cut=t=>({capturedAt:at(t),personalPlate:true,sceneCut:true,interrupted:true,boundary:true});
const plates=Array.from({length:16},(_,i)=>plate(.1+5.2*i));
const rows=[cue('unrelated',0,5,'회의가 길어져서.'),cue('cost',5,11,'5,200만 원이 날아갔어요.'),
  cue('ask',11,19,'이것을 어떻게 생각하세요. 5,200만 원의 예산이 들어갔어.'),
  cue('loss',19,25,'그런데 다 사라졌어. 현장에 남은 게 하나도 없어.'),
  cue('again',25,30,'어떻게 생각해?'),cue('reply',30,41,'저희가 문제를 확인해서 보완하겠습니다.'),
  cue('followup',41,48,'그러면 다음부터는 어떻게 하실 겁니까?')];
const run=(input=rows,obs=plates,gaps=[],m=meeting)=>attribute(m,input,obs,gaps);
const get=r=>r?.name||r?.role||'';

test('a budget challenge links the previous loss, a short follow-up, the answer and renewed questioning',()=>{
  for(const obs of [plates,[],plates.map(p=>({...p,visibleMembers:['남'],hasMember:true}))]) {
    const out=run(rows,obs);
    assert.ok(!out.unrelated);
    for(const id of ['cost','ask','loss','again','followup']) {
      assert.equal(get(out[id]),'질의자',id);
      assert.equal(out[id].basis,'discussion-question');
    }
    assert.equal(get(out.reply),obs.length?'과장':'답변자');
    assert.equal(out.reply.basis,'discussion-answer');
    assert.equal(captionSpeaker(out.reply).basis,'discussion-answer');
    assert.ok(!out.reply.name);
  }
});

test('a consistent rank can label the reply, but an ambiguous or changing office cannot',()=>{
  for (const obs of [plates.map(p=>({...p,roles:['과장','국장']})),plates.map((p,i)=>i===7?{...p,roles:['팀장']}:p),
    plates.map(p=>({...p,roles:[]})),plates.map(p=>({...p,roles:['과장','위원장']}))]) {
    assert.equal(get(run(rows,obs).reply),'답변자');
  }
  const noTitle=run([...rows.slice(0,5),cue('short',30,35,'네, 그렇습니다.')]);
  assert.notEqual(get(noTitle.short),'과장');
  assert.ok(!noTitle.short?.name);
});

test('an actual self-introduction establishes identity within the argument but never lends a name to the answer',()=>{
  const speech=[cue('intro',0,5,'남가람 의원입니다.'),...rows.slice(1)];
  const out=run(speech);
  assert.equal(out.cost?.name,'남가람');
  assert.equal(out.ask?.name,'남가람');
  assert.equal(out.loss?.name,'남가람');
  assert.ok(!out.reply?.name);
  for (const obs of [[...plates,cut(5)], [...plates,{...cut(5),sceneCut:false}],
    [...plates,plate(6,['과장'],['민나래'])]]) {
    assert.notEqual(run(speech,obs).ask?.name,'남가람');
  }
});

test('loss without a question, a lone opinion prompt and an unrelated continuation are insufficient',()=>{
  assert.ok(!run(rows.slice(0,2)).cost);
  assert.ok(!run([rows[4]]).again);
  const neutral=cue('neutral',19,25,'그런데 아침에는 날씨가 맑았어요.');
  const out=run([...rows.slice(0,3),neutral,rows[4]]);
  assert.notEqual(out.neutral?.basis,'discussion-question');
  assert.notEqual(out.again?.basis,'discussion-question');
  for (const text of ['다른 위원님 질의하시겠습니까?', '예산을 왜 낭비했냐고 말씀하셨습니다.',
    '예산이 사라졌는데 어떻게 생각하세요? 네, 저희가 조치하겠습니다.',
    '제가 세입 예산을 보고드리겠습니다.', '예산이 얼마나 들었을까요? 네, 그렇습니다.']) {
    const out=run([rows[1],cue('x',11,19,text)]);
    assert.notEqual(out.x?.basis,'discussion-question',text);
    assert.notEqual(out.cost?.basis,'discussion-question',text);
  }
});

test('a boundary, protected row, mixed speech or capture gap ends retrospective linking',()=>{
  for(const extra of [{flags:['mixed']},{flags:['mixed_speaker']},{rejected:true},{speakerConfirmed:true},
    {speaker:{confirmed:true}},{source:'minutes_aligned'},{rawText:'편집 전 원문'},{capture:'tab'},{stage:'draft'}]) {
    const out=run([rows[1],{...rows[2],...extra}]);
    assert.notEqual(out.cost?.basis,'discussion-question',JSON.stringify(extra));
    assert.notEqual(out.ask?.basis,'discussion-question');
  }
  assert.notEqual(run(rows,[...plates,cut(11)]).cost?.basis,'discussion-question');
  assert.notEqual(run(rows,plates,[{start:at(10.7),end:at(11.3)}]).cost?.basis,'discussion-question');
  assert.notEqual(run(rows,[...plates,cut(30)]).reply?.basis,'discussion-answer');
  assert.notEqual(run(rows,plates,[],{...meeting,staffLabelsOnly:false}).cost?.basis,'discussion-question');
});

test('a question about responsibility and an interrupted challenge maintain only the question role',()=>{
  const input=[cue('lead',0,5,'지난번 이 행사의 주최는 어디에서 합니까?'),
    cue('ack',5,5.8,'네, 네.'),cue('topic',5.8,12,'지금 그 주민 축제에 들어간 예산을 보면'),
    cue('detail',12,19,'운영비가 4천만 원인데 비가 오면'),
    cue('challenge',19,25,'행사를 이렇게 준비해 놓고 몽땅 잃어버리는 게 맞습니까?'),
    cue('critique',25,30,'그런데 행사 안내문도 남지 않았잖아요.'),
    cue('other',30,36,'우선 다음 페이지를 보겠습니다.')];
  const visible=plates.map(p=>({...p,roles:[]}));
  const out=run(input,visible);
  for(const id of ['lead','topic','detail','challenge','critique']) assert.equal(get(out[id]),'질의자',id);
  assert.equal(get(out.ack),'답변자');
  assert.ok(!out.other);
  assert.notEqual(run(input,[...visible,cut(19)]).detail?.basis,'discussion-question');
  assert.notEqual(run(input.slice(2,4),visible).detail?.basis,'discussion-question');
});

test('a formal explanation and an executive response cannot be retroactively labeled as the next questioner',()=>{
  for(const text of ['저희는 사업 지연에 대해 책임을 지고 검토하겠습니다.',
    '장기적인 경제적 손실은 재산 피해로 볼 수 있다고 봅니다.',
    '부서에서 사업비 낭비를 막기 위해 추진하고 있습니다.']) {
    const output=run([cue('before',0,8,text),cue('after',8,15,'시장 지원금에 대해서는 어떻게 생각하세요?')]);
    assert.notEqual(output.before?.basis,'discussion-question',text);
  }
});

test('the hearing role can span an unfinished sentence but not a quoted instruction or a formal promise',()=>{
  const speech=[cue('lead',0,7,'행사 안내와 무대 설치를 하고'),
    cue('cost',7,18,'시설 임대에 4천만 원이 들어갑니다. 누구를 위한 행사인지 모르겠어요.'),
    cue('point',18,26,'이런 예산은 차라리 안 하는 게 낫죠. 그 의장님이 축사를 하신 날도 그랬어요.'),
    cue('doubt',26,31,'아, 이게 뭐예요.'),cue('link',31,37,'그럼에도 불구하고 예산을 또'),
    cue('report',37,48,'제가 맡은 사업의 예산을 검토하고 건의하겠습니다.')];
  const out=run(speech);
  for (const id of ['lead','cost','point','doubt','link']) assert.equal(get(out[id]),'질의자',id);
  assert.ok(!out.report?.name);
  assert.notEqual(get(out.report),'질의자');
  assert.ok(!run([speech[2],speech[3]]).doubt?.name);
});
