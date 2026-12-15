const test=require('node:test');
const assert=require('node:assert/strict');
const {attribute}=require('../dist/live-speaker.js');
const meeting={title:'예산결산특별위원회',members:['남가람','민나래'],staffLabelsOnly:true};
const clock=t=>new Date(Date.parse('2026-12-15T01:30:00Z')+t*1000).toISOString();
const cue=(id,start,end,text)=>({id,start,end,text,rawText:text,flags:[],observedAt:clock(start),capture:'player'});
const plate=(t,name='남가람',roles=['부위원장','과장'])=>({
  capturedAt:clock(t),matchedMembers:roles.length?[]:[name],visibleMembers:[name],roles,hasMember:true,
  split:!!roles.length,personalPlate:true,usable:!roles.length,boundary:!!roles.length
});
const cut=t=>({personalPlate:true,interrupted:true,boundary:true,sceneCut:true,capturedAt:clock(t)});
const split=[1,6.2,11.4,16.6,21.8,27,32.2,37.4,42.6].map(t=>plate(t));
const lead=cue('intro',12,22,'교통편을 늘려야 합니다. 국장님, 마을버스 이용자가 늘어날 수 있도록');
const ask=cue('q',22,25,'배차를 확대할 계획이 있으십니까?');
const answer=cue('a',25,34,'저희가 신규 노선을 준비하고 있습니다. 별도 인력도.');
const more=cue('more',34,44,'운영 지침도 저희가 검토하고 있습니다. 적용할 수 있도록.');
const rows=[lead,ask,answer,more];
const read=(input=rows,observations=split,gaps=[])=>attribute(meeting,input,observations,gaps);

test('a split business question and a separate strong reply do not identify the officer by a contradictory title',()=>{
  const result=read();
  for(const id of ['intro','q']) {
    assert.deepEqual([result[id]?.name,result[id]?.role,result[id]?.confidence],['남가람','의원','low']);
    assert.notEqual(result[id].evidence.includes('a'),false);
  }
  for(const id of ['a','more']) assert.deepEqual([result[id]?.name,result[id]?.role],['','답변자']);
  const matching=read(rows,split.map(r=>({...r,roles:['부위원장','국장']})));
  for(const id of ['a','more']) assert.deepEqual([matching[id]?.name,matching[id]?.role],['','국장']);
  assert.ok(!read([lead,ask]).q?.name);
});

test('joint question and answer, answer followed by a challenge, and an unidentified insert stay unassigned',()=>{
  for(const text of [
    ask.text+' '+answer.text,
    '저희도 준비하고 있습니다. 모두 집행했다고 설명하시는 거죠. 다음 질문입니다.',
    '계획이 있으십니까? 네, 가능합니다.',
  ]) {
    const result=read([lead,cue('mix',22,34,text),more]);
    assert.equal(result.mix,undefined,text);
    assert.ok(!result.more?.name);
  }
});

test('no real name from a chair, conflicting people, weak timing, gaps, quoted or procedural questions',()=>{
  const changed=updates=>split.map((r,i)=>i===4?{...r,...updates}:r);
  for(const observations of [
    split.slice(4),[...split,cut(24)],changed({visibleMembers:['민나래']}),
    changed({visibleMembers:meeting.members}),changed({roles:['위원장','과장']}),
    changed({roles:['부위원장','국장','과장']}),changed({interrupted:true})
  ]) {
    const result=read(rows,observations);
    assert.ok(!result.intro?.name && !result.q?.name);
  }
  for(const text of ['다음 예산안 질의하실 위원님 계십니까?', '민나래 의원님도 예산을 심사하십니까?',
    '이의가 없으십니까?', '“배차 계획이 있습니까?”라고 물었습니다.', '다음 사업의 설명을 해 주시겠습니까?']) {
    const result=read([lead,cue('q',22,25,text),answer]);
    assert.ok(!result.intro?.name && !result.q?.name,text);
  }
  assert.ok(!read(rows,split,[{start:clock(22),end:clock(23)}]).q?.name);
});

test('a new sustained solo plate can support a member discussing committee review without a question mark',()=>{
  const observed=[plate(4,'민나래',[]),cut(10),...[10.2,15.4,20.6,25.8,31,36.2,41.4,46.6].map(t=>plate(t,'남가람',[]))];
  const discussion=[
    cue('overlap',4,10.01,'민나래 의원입니다.'),
    cue('first',10.01,23,'상임위원회에서 예산을 심사한 자료를 가지고'),
    cue('second',23,38,'우리가 여기서 추가로 결정하는 건데 예산 심사를 어떻게 해야 하는 건지'),
    cue('third',38,50,'해당 상임위원회에서 어떤 점이 부족했는지')
  ];
  const result=read(discussion,observed);
  assert.equal(result.overlap,undefined);
  for(const id of ['first','second','third']) assert.deepEqual([result[id]?.name,result[id]?.confidence],['남가람','low']);
  for(const text of [
    '저희가 상임위원회의 예산 심사를 준비하고 있습니다.','이제 예산 심사를 시작하겠습니다.',
    '민나래 위원님, 예산 심사를 시작해 주십시오.','회의에서 자료를 준비하고 있습니다.',
    '상임위 심사를 하셨나요? 저희가 심사를 진행하고 있습니다.'
  ]) assert.ok(!read([cue('x',10.01,23,text)],observed).x?.name,text);
  assert.ok(!read([discussion[1]],observed.slice(0,4)).first?.name);
  assert.ok(!read([discussion[1]],[...observed,cut(16)]).first?.name);
});

test('a quantified budget comparison supports the immediate request to brief the members, not the answer or a closing report',()=>{
  const seen=[1,6.2,11.4,16.6,21.8,27].map(t=>plate(t,'민나래',[]));
  const list=[cue('change',0,15,'작년보다 운영 지원금이 2억 원 감액됐어요.'),
    cue('request',15,25,'의원님들을 위해서 구체적으로 프리핑 좀 해 주시죠.'),
    cue('reply',25,34,'저희가 이번에는 예산을 편성하지 못했습니다.')];
  const result=read(list,[...seen,cut(26),plate(26.5,'민나래',['과장'])]);
  assert.equal(result.change?.name,'민나래');
  assert.equal(result.request?.name,'민나래');
  assert.equal(result.reply,undefined);
  assert.ok(!read(list.slice(1),seen).request?.name);
  for(const ending of ['이상 제안 설명을 마치겠습니다. 감사합니다.','이상으로 보고를 마치겠습니다 감사합니다.']) {
    const close=cue('closing',0,12,'제안대로 의결하여 주실 것을 요청드립니다. '+ending);
    assert.equal(read([close],seen).closing,undefined);
    const called=cue('call',0,8,'지역경제과장님 나오셔서 제안 설명을 해 주시기 바랍니다.');
    const closing=cue('closing',8,16,ending);
    assert.equal(read([called,closing],[]).closing?.role,'과장');
  }
});

test('an early camera cut permits only a corroborated budget response rank, never a member name',()=>{
  const question=cue('q',0,12,'과장님, 사업비가 줄어든 이유를 설명해 주세요.');
  const reply=cue('a',12,28,'저희가 사업 일정을 조정하느라 본예산에 반영을 못했습니다. 다음 추경에 편성할 예정입니다.');
  const before=[0.1,5.3,10.5].map(t=>plate(t,'남가람',[]));
  const after=[13.8,19,24.2].map(t=>plate(t,'남가람',['과장']));
  const shot=[...before,cut(13.6),...after];
  const result=read([question,reply],shot);
  assert.equal(result.q?.name,'남가람');
  assert.deepEqual([result.a?.name,result.a?.role,result.a?.roleOnly],['','과장',true]);
  assert.deepEqual(result.a?.evidence,[]);
  assert.ok(!read([question,reply,cue('after',28,33,'다른 의견입니다.')],shot).after?.name);
  for(const observations of [
    [...before,cut(13.601),...after], [...shot,cut(27)], [...before,cut(13),...after.slice(1)],
    [...before,cut(13),...after.map(row=>({...row,roles:['국장']}))],
    [...before,cut(13),...after.map(row=>({...row,visibleMembers:['민나래']}))],
    [...before,cut(13),...after.map(row=>({...row,roles:['위원장','과장']}))],
    [...shot,{...plate(19.5),interrupted:true}], [...shot,plate(20,'남가람',['국장'])]
  ]) assert.equal(read([question,reply],observations).a,undefined,JSON.stringify(observations));
  for(const text of [
    '금액을 검토해 보겠습니다.', '저희가 예산안을 올렸습니다. 반영하셨습니까?',
    '저희가 본예산에 반영을 못했습니다. 민나래 의원님 말씀하십시오.',
    '의원님, 저희가 예산을 집행했습니다.', '저희가 예산을 집행했습니다. 과장님 설명해 주세요.',
    '금액을 다시 확인하셨습니까? 저희가 예산에 반영하지 못했습니다.'
  ]) assert.equal(read([question,cue('a',12,28,text)],shot).a,undefined,text);
  assert.equal(read([reply],shot).a,undefined);
  assert.equal(read([question,reply],shot,[{start:clock(13.8),end:clock(14)}]).a,undefined);
  assert.equal(read([question,{...reply,speakerConfirmed:true}],shot).a,undefined);
  assert.equal(read([question,{...reply,flags:['overlap']}],shot).a,undefined);
});

test('the questioner can request a detailed follow-up report without a question mark, without naming the preceding speaker',()=>{
  const observed=[0.2,5.4,10.6,15.8,21,26.2,31.4,36.6].map((t,i)=>
    plate(t,'민나래',i===6?['소통관']:['부위원장','소통관']));
  const before=cue('before',10,21.3,'행사 방식은 담당자들이 해마다 다르게 운영해 오셨습니다.');
  const prior='저도 그 점 때문에 지리를 드린 거고요.';
  const request='해마다 어떤 방식으로 상담 행사를 열었는지 따로 정리해서 보고 부탁드리겠습니다.';
  const sample=text=>({...cue('follow',21.3,37.3,text),flags:['name']});
  const raw=sample(prior+' '+request);
  const corrected=sample(raw.text.replace('지리를','질의를'));
  const gap=[{start:clock(10),end:clock(21.3),reason:'recognition'}];
  for(const input of [raw,corrected,{...corrected,rawText:raw.text},
    sample('제가 앞서 질의를 드린 겁니다. 연도별 사업비 집행 내역을 자료로 제출해 주십시오.')]) {
    const out=read([before,input],observed);
    assert.deepEqual([out.follow?.name,out.follow?.confidence,out.follow?.role],['민나래','low','의원']);
    assert.deepEqual(out.follow?.evidence,['follow']);
    assert.equal(out.before,undefined);
    assert.equal(read([input],observed,gap).follow?.name,'민나래');
  }
  for(const text of [
    prior,request,'저도 그렇게 알고 있습니다. '+request,prior+' 보고 부탁드리겠습니다.',
    '저도 지리를 잘 압니다. '+request, '제가 행사 자료를 드린 거고요. '+request,
    '저도 동료가 질의를 드린 거고요. '+request,prior+' 다음 질문을 진행하겠습니다. '+request,
    prior+' 제가 업무를 담당하고 있습니다. '+request,prior+' 소통관께서 설명하셨습니다. '+request,
    '아까 동료 위원이 질의를 드린 거고요. '+request, '저도 다른 의원이 질의를 드린 거고요. '+request,
    '“저도 그 점 때문에 질의를 드린 거고요.” '+request,prior+' 위원장께서 '+request,
    prior+' 소통관님 답변하세요. '+request,prior+' 저희가 직접 운영했습니다. '+request,
    prior+' 제가 답변을 드리겠습니다. '+request,prior+' 회의를 진행하겠습니다. '+request,
    prior+' '+request+' 네, 검토하겠습니다.',prior+' '+request+'라고 말씀하셨습니다.',
    prior+' -예, 알겠습니다. -그럼 '+request,prior+' 질의하실 위원님 계십니까? '+request
  ]) assert.ok(!read([sample(text)],observed).follow?.name,text);
  const noBadge=observed.map(r=>({...r,roles:['소통관']}));
  assert.ok(!read([sample('제가 질의를 드린 거고요.')],noBadge).follow?.name);
  assert.equal(read([raw],noBadge).follow?.name,'민나래');
  for(const change of [{roles:['국장']},{roles:['부위원장','소통관','과장']},{roles:['위원장','소통관']},
    {visibleMembers:meeting.members},{visibleMembers:['남가람']},{interrupted:true},{split:false}]) {
    const shifted=observed.map((r,i)=>i===6?{...r,...change}:r);
    assert.ok(!read([raw],shifted).follow?.name);
  }
  assert.equal(read([raw],[...observed,cut(26)]).follow,undefined);
  assert.ok(!read([raw],observed.slice(-2)).follow?.name);
  assert.ok(!read([{...raw,text:raw.text.replace('행사','행사와 사업')}],observed).follow?.name);
});
