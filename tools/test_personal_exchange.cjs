'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {attribute,summarizeTurnState}=require('../dist/live-speaker.js');
const meeting={title:'예산결산특별위원회',staffLabelsOnly:true,members:['남가람','민나래']};
const at=s=>new Date(Date.parse('2026-12-15T07:13:00Z')+Math.round(1000*s)).toISOString();
const cue=(id,start,end,text,extra={})=>({id,start,end,text,rawText:text,flags:[],capture:'player',observedAt:at(start),...extra});
const plate=(s,who='남가람',roles=['과장'])=>({capturedAt:at(s),personalPlate:true,split:true,boundary:true,
  usable:false,matchedMembers:[],visibleMembers:who?[who]:[],hasMember:!!who,roles});
const cut=s=>({capturedAt:at(s),personalPlate:true,sceneCut:true,interrupted:true,boundary:true});
const ask=cue('q',0,4,'이 부분을 어떻게 생각하세요?');
const answer=cue('a',4,9,'저희가 검토해서 반영하겠습니다.');
const views=[plate(.15),plate(5.35)];
const read=(rows=[ask,answer],shots=views,gaps=[],m=meeting)=>attribute(m,rows,shots,gaps);

test('separate short turns can jointly corroborate a questioner and a single executive rank',()=>{
  assert.ok(!read([ask]).q?.name);
  const out=read();
  assert.equal(out.q?.name,'남가람');
  assert.equal(out.q?.basis,'split-plate-question');
  assert.deepEqual(out.q.evidence,['q','a']);
  assert.equal(out.a?.role,'과장');
  assert.ok(!out.a?.name);
  assert.equal(out.a?.basis,'discussion-answer');
  assert.equal(summarizeTurnState(meeting,[ask,answer],views).member,'');
  const both=read([ask,answer],views.map((p,i)=>({...p,roles:i?['국장','과장']:['과장','국장']})));
  assert.equal(both.q?.name,'남가람');
  assert.equal(both.a?.role,'답변자');
  assert.ok(!both.a?.name);
});

test('the role can identify a member on consistent plates without an interrogative punctuation mark',()=>{
  const q=cue('q',0,9,'이번 사업의 예산 낭비 문제는 어떻게 생각해.');
  for(const roles of [['과장'],['국장','과장']]) {
    const out=read([q],views.map(p=>({...p,roles})));
    assert.equal(out.q?.name,'남가람');
  }
  assert.equal(read([q],[]).q?.role,'질의자');
  assert.ok(!read([q],views.slice(0,1)).q?.name);
  assert.ok(!read([cue('q',0,9,'예산은 매년 이렇게 들어갑니다.')]).q?.name);
});

test('only matching views with genuine responses support an exchange',()=>{
  for(const obs of [[],[views[0]],[views[1]],[plate(.2),plate(.4)], [views[0],plate(5.35,'민나래')],
    [views[0],plate(5.35,'')],[views[0],plate(5.35,'남가람',['국장'])],
    [views[0],{...views[1],split:false}], [views[0],{...views[1],visibleMembers:['민나래','남가람']}],
    [...views,cut(4)], [...views,cut(3)], [...views,{...cut(5),sceneCut:false}],
    views.map(p=>({...p,roles:['위원장','과장']})),views.map(p=>({...p,roles:[]}))]) {
    assert.ok(!read([ask,answer],obs).q?.name,JSON.stringify(obs));
  }
  assert.ok(!read([ask,answer],views,[{start:at(3.95),end:at(4.05)}]).q?.name);
  for(const m of [{...meeting,members:[]},{...meeting,members:['남가람','남가람']},
    {...meeting,staffRoster:[{name:'남가람'}]},{...meeting,staffLabelsOnly:false}]) assert.ok(!read([ask,answer],views,[],m).q?.name);
  for (const text of ['네.','네, 네.','예, 맞습니다.','어떻게 하겠습니까?','제 생각은 이렇습니다.',
    '이해되시죠? 네, 저희가 검토하겠습니다.','저희가 그렇게 하겠습니다. 다음 위원님 질의해 주십시오.']) {
    assert.ok(!read([ask,cue('a',4,9,text)]).q?.name,text);
  }
});

test('no proof crosses a quotation, handoff, edited, official, untrusted or manually confirmed row',()=>{
  for (const text of ['의견이 있으십니까?', '민나래 의원님 의견을 말씀해 주십시오.',
    '이 부분을 어떻게 생각하냐고 물어봤어요.', '“어떻게 생각하세요?”라고 하셨습니다.',
    '그 부분이 궁금하죠? 네, 저희가 반영하겠습니다.', '의원님, 이 내용이 맞으십니까?']) {
    assert.ok(!read([cue('q',0,4,text),answer]).q?.name,text);
  }
  for(const extra of [{speakerConfirmed:true},{source:'minutes_aligned'},{speaker:{confirmed:true}},
    {rawText:'직접 수정'}, {flags:['mixed']},{flags:['mixed_speaker']},{rejected:true},{stage:'draft'},{capture:'tab'}]) {
    assert.ok(!read([{...ask,...extra},answer]).q?.name,JSON.stringify(extra));
    assert.ok(!read([ask,{...answer,...extra}]).q?.name,JSON.stringify(extra));
  }
});

test('a general interrogative ending alone may be the executive seeking clarification',()=>{
  for (const text of ['벌써 정해진 건가요?', '관련 부서에서 보낸 것이 있습니까?',
    '사업에 따른 조사를 말씀하시는 건가요?', '다시 말씀해 주시겠습니까?', '제가 질문을 드린 겁니다.']) {
    assert.ok(!read([cue('q',0,9,text)]).q?.name,text);
  }
});

test('a very short question may be bracketed by two readings but never across a cut',()=>{
  const rows=[cue('q',0,3,'이 부분을 어떻게 생각하세요?'),cue('a',3,7,'저희가 확인해서 처리하겠습니다.')];
  const shots=[plate(-1.5),plate(3.7)];
  assert.equal(read(rows,shots).q?.name,'남가람');
  assert.ok(!read(rows,[...shots,cut(-.5)]).q?.name);
});

const review=[cue('cost',0,10,'올해 지원 예산은 합계 28억 원이 넘어요.'),
  cue('inspect',10,15,'제가 이 자료를 비교해 보면서'),
  cue('judgement',15,25,'산출한 금액이 맞아요. 잘못 계산하면 큰일이겠죠.')];
const discrepancy=[cue('estimate',0,14,'이번 공사비 내역을 보면 전체 사업비는 71억 원입니다.'),
  cue('difference',14,28,'그 차액 8억 원이 어디로 갔는지 모르겠어요.'),
  cue('argument',28,42,'저는 사업을 얼마나 제대로 추진하고 있는지를 말씀드리는 겁니다.')];
const panel=Array.from({length:9},(_,i)=>plate(.15+5.2*i));
const pieces=[cue('a',0,6,'전체 예산은 42억 원이에요. 별도 회계 통장'),
  cue('b',6,10,'잔액과 원금을 더하면 그렇습니다.'),
  cue('c',10,17,'그래서 제가 자료를 대조하면서 애를 많이'),
  cue('d',17,18,'썼거든요.'),cue('e',18,20,'그런데 이상하게도 차...'),
  cue('f',20,25,'서로 금액이 맞지 않아서 납득하기 어렵습니다.')];
test('short fragments supply review context without naming uncertain or unrelated speech',()=>{
  const out=read(pieces,panel);
  for (const id of ['a','b','c','d','f']) {
    assert.equal(out[id]?.name,'남가람',id);
    assert.equal(out[id].basis,'continuous-plate-opinion');
    assert.deepEqual(out[id].evidence,pieces.map(p=>p.id));
  }
  assert.ok(!out.e?.name);
  const low=pieces.map((p,i)=>[0,2].includes(i)?{...p,flags:['low_confidence']}:p);
  const guarded=read(low,panel);
  assert.ok(!guarded.a?.name && !guarded.c?.name && !guarded.d?.name);
  assert.equal(guarded.f?.name,'남가람');
  const weak=(id,s,e,t)=>cue(id,s,e,t,{flags:['low_confidence']});
  const short=[weak('g',0,4,'무려 42억이 넘어요.'),weak('h',4,6,'현재 보유한 원금...'),
    cue('i',6,10,'통장 잔액과 기금 전체를 더하�'),weak('j',10,16,'제가 자료를 보면서 분석하느라 저도'),
    cue('k',16,19,'저희도 애를 많이 썼거든요.'),cue('l',19,20,'그런데 이상하게도'),pieces.at(-1)];
  const final=read(short,panel);
  assert.deepEqual(short.filter(p=>final[p.id]?.name).map(p=>p.id),['f']);
});
test('a clipped syllable after a connective may get a full stop at the audio boundary',()=>{
  const withBridge=text=>read(pieces.map(p=>p.id==='e'?cue('e',18,20,text):p),panel);
  for(const text of ['그런데 이상하게도 차.', '하지만 전혀 다르게 계。']) {
    const out=withBridge(text);
    assert.equal(out.f?.name,'남가람',text);
    assert.ok(!out.e?.name);
  }
  for (const text of ['그런데 검토했습니다.', '그래서요.', '그런데 맞아요.', '그런데 그렇게요.', '그런데 제가요.', '하지만 그건 아니죠.']) {
    assert.ok(!withBridge(text).f?.name,text);
  }
});
test('fragmented review cannot cross a response, uncertain handoff, stale view or confirmed row',()=>{
  for (const text of ['맞습니다.','네, 바로 검토하겠습니다.','저희도 사업을 추진했습니다.',
    '다른 의원님 질의해 주십시오.','민나래 의원 말씀입니다.','거기 누구 계세요? 네.','오늘 인사드립니다.']) {
    const out=read(pieces.map(p=>p.id==='d'?cue('d',17,18,text):p),panel);
    assert.ok(!out.f?.name,text);
  }
  for (const text of ['전체 예산은 42억 원으로 계상했습니다.', '올해 시설비로 42억 원을 집행했습니다.',
    '이 사업은 42억 원을 신청한 상태입니다.', '저희 쪽에서 42억을 지급합니다.']) {
    const out=read(pieces.map(p=>p.id==='a'?cue('a',0,6,text):p),panel);
    assert.ok(!out.a?.name && !out.f?.name,text);
  }
  for(const extras of [{speakerConfirmed:true},{speaker:{confirmed:true}},{source:'minutes_aligned'},
    {flags:['mixed_speaker']},{flags:['severe_uncertainty']},{flags:['audio_gap']}]) {
    assert.ok(!read(pieces.map(p=>p.id==='d'?{...p,...extras}:p),panel).f?.name);
  }
  for(const views of [[...panel,cut(17.5)],[...panel,plate(19,'민나래')],[...panel,plate(14,'남가람',['국장'])],
    panel.slice(0,2),[...panel,{...cut(11),sceneCut:false}]]) assert.ok(!read(pieces,views).f?.name);
  assert.ok(!read(pieces,panel,[{start:at(15),end:at(16)}]).f?.name);
});
test('evidence, a personal review and a critical assessment can identify the same short uninterrupted discussion',()=>{
  for(const rows of [review,discrepancy]) {
    for(const views of [panel,panel.map(p=>({...p,roles:['국장','과장']})),[cut(.04),...panel]]) {
      const out=read(rows,views);
      for(const row of rows) {
        assert.equal(out[row.id]?.name,'남가람',row.id);
        assert.equal(out[row.id]?.basis,'continuous-plate-opinion');
      }
    }
  }
});
test('a factual report, isolated amounts, another member, gaps, changed titles, or a real switch break the review',()=>{
  for(const views of [[...panel,cut(2)],[...panel,cut(.2)],panel.slice(1,3),
    [...panel,plate(12,'민나래')],[...panel,plate(9,'남가람',['국장'])],[...panel,{...cut(12),sceneCut:false}],
    panel.map(p=>({...p,roles:['위원장','과장']})),panel.slice(0,2)]) {
    assert.notEqual(read(review,views).cost?.basis,'continuous-plate-opinion');
  }
  for(const text of ['저희가 이 자료를 검토했고요.','제가 이 자료를 제출하겠습니다.','직원들이 내용을 설명해 왔습니다.',
    '다른 의원님 발언하십시오.', '말씀하신 내용입니다.','네, 맞습니다.']) {
    const out=read([review[0],cue('inspect',10,15,text),review[2]],panel);
    assert.notEqual(out.cost?.basis,'continuous-plate-opinion',text);
  }
  assert.ok(!read([review[0]],panel).cost?.name);
  assert.notEqual(read(review,panel,[{start:at(9.9),end:at(10.1)}]).cost?.basis,'continuous-plate-opinion');
  const mixed=cue('mixed',25,35,'얼마입니까? 네, 이렇게 편성했습니다.');
  assert.ok(!read([...review,mixed],panel).mixed?.name);
});

const opening=cue('open',0,5,'네, 관장님 안녕하세요. 처음 보는 예산이 있어서 궁금해서 확인하겠습니다.');
const brief=cue('brief',5,21,'네.');
const explanation=cue('purpose',21,37,'주민 시설을 개선하는 사업입니다. 기존엔 일부 주민만 사용할 수 있지 않았습니까. 그런데 다른 연령층이라든지');
const delivery=cue('plan',37,53,'이런 분들도 함께 이용할 수 있도록 계획을 세워서 내년에 시행하려고 하는 겁니다.');
const turns=[opening,brief,explanation,delivery];
const viewsLong=Array.from({length:11},(_,i)=>plate(.15+i*5.2));

test('a direct inquiry addressed to the other officer identifies the member from the first complete pair',()=>{
  for(const text of [opening.text,'과장님, 이 사업의 산출 근거가 궁금해 여쭤보겠습니다.',
    '예, 과장님. 지원 기준과 관련해서 한 가지 질문드리겠습니다.']) {
    const out=read([cue('open',0,5,text)],viewsLong.slice(0,1));
    assert.equal(out.open?.name,'남가람',text);
    assert.equal(out.open?.basis,'split-plate-question');
  }
  const out=read(turns,viewsLong);
  assert.equal(out.open?.name,'남가람');
  assert.ok(!out.brief);
  for(const id of ['purpose','plan']) {
    assert.equal(out[id]?.role,'과장',id);
    assert.ok(!out[id].name);
    assert.equal(out[id].basis,'discussion-answer');
  }
  const punctuated=cue('purpose',21,37,explanation.text.replace('않았습니까.','않았습니까?'));
  const changed=read([opening,brief,punctuated,delivery],viewsLong);
  for (const id of ['purpose','plan']) assert.equal(changed[id]?.role,'과장');
});

test('a greeting, vague undertaking, second officer or a reply alone cannot establish this exchange',()=>{
  for(const text of ['네, 과장님 안녕하세요.', '과장님, 해당 사업은 저희가 확인하겠습니다.',
    '의원님, 예산에 대해 확인하겠습니다.', '과장님이 예산을 확인하겠다고 하셨습니다.',
    '궁금한 예산이 있는데 확인하겠습니다.', '국장님, 예산이 궁금해서 확인하겠습니다.']) {
    assert.ok(!read([cue('open',0,5,text)],[viewsLong[0]]).open?.name,text);
  }
  for (const obs of [[],[plate(.1,'남가람',[])],[plate(.1,'남가람',['국장','과장'])],
    [plate(.1,'남가람',['위원장'])],[plate(.1),plate(2,'민나래')],[plate(.1),cut(3)]]) {
    assert.ok(!read([opening],obs).open?.name);
  }
  for (const obs of [[...viewsLong,cut(21)],[...viewsLong,plate(24,'민나래')],viewsLong.slice(0,1)]) {
    const out=read(turns,obs);
    assert.ok(!out.purpose?.name && !out.plan?.name);
    assert.notEqual(out.purpose?.basis,'discussion-answer');
  }
  const changed=cue('plan',37,53,'사업의 근거가 무엇입니까? 네, 검토하겠습니다.');
  assert.ok(!read([...turns.slice(0,3),changed],viewsLong).plan?.name);
});
