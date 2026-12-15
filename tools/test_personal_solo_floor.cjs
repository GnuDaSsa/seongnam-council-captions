'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {attribute,summarizeTurnState}=require('../dist/live-speaker.js');
const meeting={title:'예산결산특별위원회',staffLabelsOnly:true,members:['남가람','민나래']};
const time=t=>new Date(Date.parse('2026-12-15T03:00:00Z')+Math.round(t*1000)).toISOString();
const cue=(id,start,end,text,extra={})=>({id,start,end,text,rawText:text,flags:[],capture:'player',observedAt:time(start),...extra});
const plate=(t,name='남가람',more={})=>({capturedAt:time(t),personalPlate:true,usable:true,split:false,boundary:false,
  matchedMembers:[name],visibleMembers:[name],hasMember:true,roles:[],...more});
const cut=t=>({capturedAt:time(t),personalPlate:true,interrupted:true,boundary:true,sceneCut:true});
const shots=Array.from({length:22},(_,i)=>plate(.2+i*5.2));
const request='오후 회의에 앞서 의사 진행 발언을 요청했습니다.';
const opinion='본 의원은 주민을 대표해 이 안건에 대한 반대 의견을 말씀드리겠습니다.';
const discussion='오전 회의에서 심사한 예산에 대해서는 찬반 의견이 충분히 오갔습니다.';
const reference='존경하는 민나래 의원님의 삭감 요청 발언만 있었습니다.';
const narration='발언을 요청했음에도 위원장님께서는 위원장 권한으로 발언권을 차단하시고 회의를 마쳤습니다.';
const read=(rows,plates=shots,gaps=[],m=meeting)=>attribute(m,rows,plates,gaps);

test('two reliable solo sightings and a personal request after a cut identify only the new speech',()=>{
  const rows=[cue('before',0,10,'민나래 의원입니다.'),cue('short',10,16,'위원장님'),
    cue('start',16,28,request+' 발언 기회를 주셔서 감사합니다. 다만 오늘 심사에서는')];
  const observations=[plate(1,'민나래'),cut(10),cut(10.3),plate(15,'남가람',{matchedMembers:[],usable:false,boundary:true}),
    plate(20.2),plate(25.4)];
  const out=read(rows,observations);
  assert.equal(out.before.name,'민나래'); assert.equal(out.short,undefined);
  assert.deepEqual([out.start?.name,out.start?.role,out.start?.confidence],['남가람','의원','low']);
  assert.deepEqual(out.start?.evidence,['start']);
  assert.equal(summarizeTurnState(meeting,rows,observations).member,'');
});

test('a sustained legislative speech may refer to another member and describe the chair without giving them the floor',()=>{
  const rows=[cue('first',0,6.5,request),cue('body',6.5,16,discussion),cue('other',16,21.5,reference),
    cue('opinion',21.5,36,opinion),cue('chair',36,51,narration),
    cue('account',51,67,'그 결과 회의에서 해당 안건을 설명할 담당 부서 과장조차 이석한 상황입니다.'),
    cue('appeal',67,82,'위원장님, 그리고 동료 위원 여러분. 우리가 심사하는 것은 시민의 소중한 예산입니다.'),
    cue('rule',82,99,'의회의 규칙은 공정한 찬반 토론을 보장하기 위한 것입니다.')];
  const out=read(rows);
  for(const {id} of rows) assert.equal(out[id]?.name,'남가람',id);
  assert.ok(!read(rows,[]).chair,'a third-person account of denied floor access is not a chair command');
  assert.ok(!read([cue('x',0,11,reference)]).x?.name,'a reference alone is not a speech anchor');
  assert.equal(read([cue('x',0,12,'지금부터 발언권을 드리겠습니다.')]).x?.role,'의사진행자');
});

test('a camera alone, a quoted request, a staff report or a chair granting permission cannot establish a member',()=>{
  for(const text of [discussion,reference,'민나래 의원님이 의사진행 발언을 요청했습니다.',
    '의사진행 발언을 요청했습니다, 라고 의원님이 말씀하셨습니다.','“의사진행 발언을 요청했습니다.”라고 들었습니다.',
    '의사진행 발언을 하시겠어요? 예. 발언권을 드리겠습니다.','위원장으로서 의사 진행 발언을 요청했습니다.',
    '저희 부서에서는 의사진행 발언을 요청했습니다.','저는 지역경제과장입니다. 의사진행 발언을 요청했습니다.',
    '위원장님께서 의사진행 발언을 하라고 말씀하셨습니다.','성남시의회 예산결산특별위원회','회의가 길어졌습니다.']) {
    assert.ok(!read([cue('x',0,14,text)]).x?.name,text);
  }
});

test('weak, inconsistent or interrupted plate proof cannot start or continue a speech',()=>{
  const rows=[cue('x',0,12,request),cue('y',12,25,discussion),cue('z',25,39,discussion)];
  for (const obs of [[],[plate(1)],[plate(1),plate(1.1)],[plate(1),plate(10)],
    [plate(1),plate(6,'민나래'),plate(11)],shots.map(p=>({...p,split:true})),
    shots.map(p=>({...p,roles:['과장']})),shots.map(p=>({...p,usable:false,boundary:true})),
    shots.map(p=>({...p,matchedMembers:['민나래']})),[...shots,cut(6)], [...shots,plate(6,'남가람',{interrupted:true})]]) {
    assert.ok(!read(rows,obs).x?.name);
  }
  for (const obs of [[...shots,cut(12)], [...shots,cut(16)], [...shots,plate(15,'민나래')],
    [...shots,plate(15,'남가람',{interrupted:true})], [...shots,plate(15,'남가람',{split:true})],
    [...shots,plate(15,'남가람',{visibleMembers:[],matchedMembers:[],usable:false})],
    shots.filter(p=>Date.parse(p.capturedAt)<Date.parse(time(12)))]) {
    const out=read(rows,obs);
    assert.equal(out.x?.name,'남가람');
    assert.ok(!out.y?.name && !out.z?.name);
  }
  assert.ok(!read(rows,shots,[{start:time(15),end:time(16)}]).z?.name);
  const paused=[rows[0],cue('y',13,25,discussion)];
  for (const between of [plate(12.5,'민나래'),plate(12.5,'남가람',{split:true}),plate(12.5,'남가람',{boundary:true})]) {
    assert.ok(!read(paused,[...shots,between]).y?.name,'a conflicting observation during a short pause ends the speech');
  }
  for (const extra of [{capture:'tab'},{flags:['mixed']},{flags:['low_confidence']},{rejected:true},
    {speakerConfirmed:true},{source:'minutes_aligned'},{rawText:'다른 내용'}]) {
    assert.ok(!read([{...rows[0],...extra}]).x?.name,JSON.stringify(extra));
  }
  for (const m of [{...meeting,members:[]},{...meeting,members:['남가람','남가람']},{...meeting,staffLabelsOnly:false},
    {...meeting,staffRoster:[{name:'남가람'}]}]) assert.ok(!read(rows,shots,[],m).x?.name);
  const statement=cue('opinion',0,12,opinion);
  assert.ok(!read([statement,rows[1]],[plate(4)]).opinion?.name);
  const browser=shots.map(({usable,...row})=>row);
  assert.equal(read(rows,browser).x?.name,'남가람','the player sends matched names and an explicit non-boundary');
  assert.ok(!read([statement,rows[1]],browser.slice(0,3)).y?.name,'an opinion cannot seed a blind Q&A carry-over');
});

test('a handoff, a new speaker, a reply or a non-legislative sentence stops the speech',()=>{
  for(const text of ['민나래 위원님 질의해 주시기 바랍니다.','민나래 의원입니다.','다음은 질의하실 위원님 계십니까?',
    '이제 민나래 의원님의 의견을 듣도록 하겠습니다.','다음은 민나래 의원님의 발언을 듣겠습니다.',
    '계속해서 회의를 진행하겠습니다.','이 안건에 관해 설명드리겠습니다.',
    '저희가 회의에서 논의한 안건을 검토하고 있습니다.','지역경제과장 홍하늘입니다.','네, 맞습니다.',
    '예산안 심사를 마치겠습니다.','집행부에서는 이 안건에 대해 답변드리겠습니다.',
    '회의에서 발언한 내용이 맞습니까? 네, 맞습니다.','오늘은 날씨가 맑고 아침 기온이 좋았습니다.']) {
    const rows=[cue('x',0,12,request),cue('other',12,25,text),cue('after',25,39,discussion)];
    const out=read(rows);
    assert.notEqual(out.other?.name,'남가람',text);
    assert.notEqual(out.after?.name,'남가람',text);
  }
});

test('a split-screen committee member can close a personal budget recommendation without opening a new turn',()=>{
  const lead='위원장님, 저희 상임위원회에서 세부 사업을 심사했고 또';
  const close='계수 조정 때 우리 위원장님께서 이 부분을 고려해 주셨으면 좋겠다는 생각을 합니다. 이상입니다.';
  const split=shots.map(p=>({...p,split:true,usable:false,boundary:true,matchedMembers:[]}));
  const rows=(last=close,prior=lead)=>[cue('a',0,9.5,prior),cue('b',9.5,20.9,last,{flags:['name']}),
    cue('next',20.9,26.5,'네, 다음 예산 자료는 55쪽입니다.')];
  for (const text of [close,'개수조정 때 의원님들이 논의한 내용을 위원장님이 참조하셨으면 좋겠다고 생각합니다. 이상입니다.']) {
    const out=read(rows(text),split);
    assert.equal(out.b?.name,'남가람',text);
    assert.equal(out.b?.confidence,'low');
    assert.deepEqual(out.b?.evidence,['a','b']);
    assert.ok(!out.a?.name && !out.next?.name);
  }
  for (const obs of [[],split.slice(2),split.slice(0,3),shots,[...split,cut(9.5)],
    [...split,plate(6,'민나래',{split:true})],[...split,plate(13,'남가람',{split:true,roles:['과장']})]]) {
    assert.ok(!read(rows(),obs).b?.name);
  }
  for (const text of [close.replace('이상입니다.',''),close.replace('계수 조정','회의'),
    '계수 조정을 시작하겠습니다. 이상입니다.', '위원장으로서 '+close,'민나래 위원님, '+close,
    '계수조정을 시작하겠습니다. '+close,'이상입니다. 네. '+close,'저희가 '+close,
    '저희 부서의 답변입니다. '+close,'의원님께서 말씀하신 대로 '+close,close+' 다음 위원님 질의하십시오.']) {
    assert.ok(!read(rows(text),split).b?.name,text);
  }
  assert.ok(!read(rows(close,'일반회계 사업비에 관해 설명드리겠습니다.'),split).b?.name);
  assert.ok(!read(rows(),split,[{start:time(8),end:time(9)}]).b?.name);
  for (const i of [0,1]) {
    const mixed=rows();
    mixed[i].flags=['mixed_speaker'];
    assert.ok(!read(mixed,split).b?.name);
  }
});
