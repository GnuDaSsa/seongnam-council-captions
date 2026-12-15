'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {attribute,summarizeTurnState}=require('../dist/live-speaker.js');
const meeting={title:'예산결산특별위원회',staffLabelsOnly:true,members:['남가람','민나래']};
const at=t=>new Date(Date.parse('2026-12-15T05:00:00Z')+Math.round(t*1000)).toISOString();
const cue=(id,start,end,text,extra={})=>({id,start,end,text,rawText:text,capture:'player',observedAt:at(start),flags:[],...extra});
const plate=(t,name='남가람',roles=['과장'])=>({personalPlate:true,capturedAt:at(t),split:true,boundary:true,usable:false,
  matchedMembers:[],visibleMembers:name?[name]:[],hasMember:!!name,roles});
const cut=t=>({personalPlate:true,capturedAt:at(t),interrupted:true,sceneCut:true,boundary:true});
const direct=[cue('a',0,5,'사업 평가를 하는 이유가 무엇일까요?'),
  cue('b',5,20,'어떤 절차가 필요하죠? 왜 별도로 하는 거죠? 사업자 선정에 필요한 조치죠.'),
  cue('c',20,35,'선정 기준에 동의하시죠? 과장님도 말씀해 주십시오. 이 사업의 대상은 누구입니까?')];
const regular=Array.from({length:7},(_,i)=>plate(.2+5.2*i));
const late=[plate(2,''),plate(6,''),plate(11),plate(17),plate(23,''),plate(30)];
const run=(obs,rows=direct,gaps=[],m=meeting)=>attribute(m,rows,obs,gaps);

test('an adjacent business question can use repeated split observations arriving after its end',()=>{
  for (const obs of [regular,regular.map(p=>({...p,roles:[]})),regular.slice(1)]) {
    const out=run(obs);
    assert.equal(out.a?.name,'남가람');
    assert.equal(out.a?.confidence,'low');
    assert.equal(out.b?.name,'남가람');
    assert.equal(out.c?.name,'남가람');
  }
  assert.ok(!run(regular.map(p=>({...p,roles:[]})),direct.slice(0,1)).a?.name);
});

test('two distinct matching office and member frames suffice for a short concrete question, with no open-ended carry',()=>{
  const single=[direct[0]],two=[plate(.15),plate(5.35)];
  assert.ok(!run(two.slice(0,1),single).a?.name);
  const out=run(two,single);
  assert.equal(out.a?.name,'남가람');
  assert.equal(out.a?.basis,'split-plate-question');
  assert.doesNotMatch(out.a?.method,/10초/);
  assert.equal(summarizeTurnState(meeting,single,two).member,'');
  assert.ok(!run(two,single,[{start:at(5.1),end:at(5.25)}]).a?.name,'a late reading cannot cross a capture gap');
  for(const obs of [[plate(.15),plate(.35)],[plate(.15),plate(5.35,'민나래')],
    [two[0],{...two[1],matchedMembers:['민나래']}],
    [plate(.15),plate(5.35,'남가람',['국장'])],[plate(.15),plate(5.35,'남가람',[])],
    [plate(.15),plate(7.5)],[...two,cut(5.1)],[...two,cut(2)]]) {
    assert.ok(!run(obs,single).a?.name);
  }
  for (const text of ['그렇습니다. 그 사업은 뭘까요?','사업 대상자는 별도로 안내하겠습니다.','그런 절차가 있습니다.']) {
    assert.ok(!run(two,[...single,cue('reply',5,16,text)]).reply?.name);
  }
});

test('late OCR with one missed reading between matching sides recovers this run only',()=>{
  const rows=[...direct,cue('d',35,46,'저희가 사업 공모를 준비하고 있습니다.')];
  for(const obs of [late,late.map((p,i)=>i===4?plate(23,'',[]):p)]) {
    const out=run(obs,rows);
    for (const c of direct) assert.equal(out[c.id]?.name,'남가람',c.id);
    assert.ok(!out.d?.name);
    assert.equal(summarizeTurnState(meeting,rows,obs).member,'');
  }
  for(const obs of [[],late.slice(0,5),late.slice(2),[plate(11)],late.map(p=>({...p,split:false})),
    [...late,cut(5)],[...late,cut(16)],[...late,cut(20)],[...late,cut(27)],
    [...late,plate(22,'민나래')],[...late,plate(25,'')],[...late,plate(19,'',['국장'])],
    late.map((p,i)=>i===4?{...p,split:false}:p),late.map((p,i)=>i===4?{...p,hasMember:true}:p),
    late.map((p,i)=>i===2?{...p,visibleMembers:['남가람','민나래']}:p)]) {
    assert.ok(!run(obs).a?.name);
  }
  assert.ok(!run(late,direct,[{start:at(8),end:at(9)}]).a?.name);
  for(const m of [{...meeting,members:[]},{...meeting,members:['남가람','남가람']},{...meeting,staffRoster:[{name:'남가람'}]}]) {
    assert.ok(!run(late,direct,[],m).a?.name);
  }
});

test('the first question cannot borrow a plate from another turn or from a later answer',()=>{
  for(const text of ['네, 맞습니다. 저희가 공고를 했습니다.','그렇습니다. 사업자는 어디입니까?',
    '추가로 질의하실 위원님 계십니까?', '민나래 위원님 질의해 주십시오.', '이번에 달라진 내용입니다.',
    '사업자가 누구죠? 네, 저희가 선정했습니다.', '과장님 말씀은 “왜 평가합니까?”라는 뜻입니까?']) {
    const out=run(late,[direct[0],cue('b',5,20,text),direct[2]]);
    assert.ok(!out.a?.name,text);
  }
  for(const extra of [{speakerConfirmed:true},{speaker:{confirmed:true}},{source:'minutes_aligned'}, {flags:['mixed']},
    {flags:['mixed_speaker']},{capture:'tab'},{stage:'draft'},{rawText:'원문 변경'}]) {
    assert.ok(!run(late,[direct[0],{...direct[1],...extra},direct[2]]).a?.name);
  }
  for(const text of ['그렇죠?', '답변해 주시겠습니까?', '사업자 선정이 왜 늦었을까요? 네, 맞습니다.',
    '위원장님이 사업 제안서를 평가한 이유는 무엇입니까?', '저희가 평가하겠다는 설명을 드렸죠?']) {
    assert.ok(!run(regular,[cue('a',0,5,text),...direct.slice(1)]).a?.name,text);
  }
});

test('a directly addressed calculation question can end with a full stop, but a vague rejoinder is not a new question',()=>{
  const ask='그런데 과장님은 어떤 통계 자료를 보셨는지, 그 수치를 어떻게 계산하셨어요. 금액을 어떻게 정하셨어요.';
  const short=cue('ask',0,10,ask),reply=cue('reply',10,16,'부서에서 조사하잖아요.');
  const out=run(regular,[short,reply]);
  assert.equal(out.ask?.name,'남가람');
  assert.equal(out.ask?.basis,'split-plate-question');
  assert.ok(!out.reply?.name);
  assert.ok(!run(regular,[reply]).reply?.name);
  for (const text of [ask.replace('과장님','국장님'),ask.replace('과장님은',''), '과장님은 통계가 필요하다고 말씀하셨어요.',
    '과장님께서 통계는 어떻게 계산하셨어요, 라고 여쭤봤습니다.', '네, 맞습니다. '+ask]) {
    assert.ok(!run(regular,[cue('ask',0,10,text)]).ask?.name,text);
  }
  assert.ok(!run(regular.map(p=>({...p,roles:[]})),[short]).ask?.name);
});

test('an established split name never licenses an indirect survey, answer, mixed restart or new introduction',()=>{
  assert.ok(!run(regular.slice(0,4)).c?.name,'a vanished plate cannot supply another long question');
  for (const text of ['지난번에 주민들에게 물어봤어요. 이 사업이 왜 필요할까요? 어떤 방법이 좋을까요?',
    '누구요? 어떤 분이 그러세요? 그러면... 제가 따로 의견을 드렸습니다.',
    '그렇습니다. 그 사업은 뭘까요?', '안녕하십니까? 민나래 의원입니다.', '우리 쪽에서 살펴보잖아요.']) {
    const out=run(regular,[direct[0],direct[1],cue('other',20,35,text)]);
    assert.notEqual(out.other?.name,'남가람',text);
  }
});
