const assert = require('node:assert/strict');
const {test} = require('node:test');
const {attribute} = require('../dist/live-speaker.js');

const meeting = {id:'2878',title:'경제환경위원회',members:['서은경','김옥수'],staffRoster:[]};
const clock = seconds => new Date(Date.parse('2026-12-07T02:26:36Z')+seconds*1000).toISOString();
function cue(id,text,start,end,flags=[]) {
  return {id,text,rawText:text,start,end,flags,observedAt:clock(start),capture:'player'};
}
function plate(seconds,visibleMembers=['서은경'],roles=['실장']) {
  return {capturedAt:clock(seconds),matchedMembers:[],boundary:true,roles,split:true,
    visibleMembers,hasMember:visibleMembers.length>0,personalPlate:true};
}
const question = cue('q','실장님, 이게 주로 해외 전시의 참여 예산인가요?',0,5);
const reply = cue('a','네, 말씀하신 전시 예산은 저희가 따로 편성했습니다.',5.25,11);

test('the same two plates and office-specific answer connect the member to the earlier question only',()=>{
  const observations = [plate(2),plate(8)];
  const pending = attribute(meeting,[question],observations,[]);
  assert.equal(pending.q?.name || '','');
  const result = attribute(meeting,[question,reply],observations,[]);
  assert.deepEqual([result.q.name,result.q.role],['서은경','의원']);
  assert.deepEqual(result.q.evidence,['q','a']);
  assert.deepEqual([result.a.name,result.a.role],['','실장']);
});

test('2878 at 16:03 recovers a member question from a sustained split-screen nameplate alone',()=>{
  const cues = [
    cue('question','10년 동안 그 공간을 쓰게 해주는 것만으로도?',12,16),
    cue('hesitation','음...',16,17),
    cue('answer','-컨텐츠 선호 부장이 이항구입니다...',17,22)
  ];
  const observations = [4,14,20].map(seconds=>plate(seconds,['서은경'],[]));
  assert.notEqual(attribute(meeting,cues,observations.slice(1)).question?.name,'서은경');

  const result = attribute(meeting,cues,observations);
  assert.equal(result.question?.name,'서은경');
  assert.equal(result.hesitation,undefined);
  assert.deepEqual([result.answer?.name,result.answer?.role,result.answer?.confidence],['','부장','medium']);

  // No plate falls inside this cue, so its name can only come from sustained history.
  const laterQuestion = cue('question',cues[0].text,15,18);
  assert.equal(attribute(meeting,[laterQuestion],observations).question?.name,'서은경');
  for (const recentObservations of [
    observations.map(row=>({...row,split:false})),
    [{...observations[0],split:false},...observations.slice(1)]
  ]) {
    assert.notEqual(attribute(meeting,[laterQuestion],recentObservations).question?.name,'서은경');
  }
});

test('audio-only backlog gaps do not break continuous 10s+ split-screen nameplate attribution, while camera cutaway does',()=>{
  const cues = [
    cue('p1','연구용역을 하겠다고 지금 본예산에 넣은 거예요. 그런데 성남시 방위산업의 현 주소라고 해야 되나?',0,15),
    cue('p2','요즘 애들이 지금 어떤 로봇들이 나왔는지 더 잘 알지 않겠어요?',195,203),
    cue('p6','로봇 지원해 준 건가요?',270,275)
  ];
  const observations = [
    plate(1,['서은경'],['과장']),
    plate(8,['서은경'],['과장']),
    plate(14,['서은경'],['과장']),
    plate(180,['서은경'],['과장']),
    plate(186,['서은경'],['과장']),
    plate(192,['서은경'],['과장']),
    plate(197,['서은경'],['과장']),
    {capturedAt:clock(204),matchedMembers:[],boundary:true,roles:[],split:false,visibleMembers:[],hasMember:false,personalPlate:true},
    plate(256,['서은경'],['과장']),
    plate(266,['서은경'],['과장']),
    {capturedAt:clock(268),matchedMembers:[],boundary:true,roles:[],split:false,visibleMembers:[],hasMember:false,personalPlate:true}
  ];
  const gaps = [
    {start:clock(14.9),end:clock(23),reason:'backlog'},
    {start:clock(180),end:clock(194.9),reason:'backlog'}
  ];
  const result = attribute(meeting,cues,observations,gaps);
  assert.equal(result.p1?.name,'서은경');
  assert.equal(result.p2?.name,'서은경');
  assert.equal(result.p6?.name || '','');
});

test('never labels chair remarks as the prior split-screen member or a member continuation as 과장',()=>{
  const cues = [
    cue('q1','과장님, 이 예산이 1억이나 늘어난 이유가 뭔가요?',12,18),
    cue('q2','작년에도 똑같은 사업이 있었는데 예산서 42쪽을 보면 인건비가 절반을 넘습니다.',19,25),
    cue('q3','저희가 심의할 때 꼭 확인해야 되는 부분이고요. 예, 알겠습니다.',26,32),
    cue('c1','서은경 위원님, 시간 관계상 간단히 정리해 주시기 바랍니다.',33,38),
    cue('c2','또 다른 질의 없으십니까?',39,43),
    cue('c3','과장님, 그 부분은 추후 자료로 제출해 주시기 바랍니다.',44,50)
  ];
  const observations = [
    plate(2,['서은경'],['과장']),
    plate(8,['서은경'],['과장']),
    plate(14,['서은경'],['과장']),
    plate(20,['서은경'],['과장']),
    plate(26,['서은경'],['과장']),
    {capturedAt:clock(34),matchedMembers:[],boundary:true,roles:[],split:false,visibleMembers:[],hasMember:false,personalPlate:true},
    {capturedAt:clock(45),matchedMembers:['안광환'],boundary:true,roles:['위원장'],split:false,visibleMembers:['안광환'],hasMember:true,personalPlate:true}
  ];
  const result = attribute(meeting,cues,observations,[]);
  assert.equal(result.q1?.name,'서은경');
  assert.notEqual(result.q2?.role,'과장');
  assert.notEqual(result.q3?.role,'과장');
  assert.notEqual(result.c1?.name,'서은경');
  assert.equal(result.c1?.role,'의사진행자');
  assert.notEqual(result.c2?.name,'서은경');
  assert.equal(result.c2?.role,'의사진행자');
  assert.notEqual(result.c3?.name,'서은경');
});

test('a current or later nameplate cannot name an earlier cue with no matching frame of its own',()=>{
  for (const samples of [[plate(8)],[plate(2),plate(22)],[plate(2),plate(28)]]) {
    const result = attribute(meeting,[question,reply],samples,[]);
    assert.equal(result.q?.name || '','');
  }
});

test('rejects ambiguous frames, changes of participants, and interrupted dialogue',()=>{
  const interruption = {...plate(5.1,[],[]),interrupted:true};
  for (const samples of [
    [plate(2,['김옥수']),plate(8)],
    [plate(2,['서은경','김옥수']),plate(8)],
    [plate(2),plate(3,['김옥수']),plate(8)],
    [plate(2,undefined,['국장']),plate(8)],
    [plate(2),interruption,plate(8)],
    [plate(2,['김선임']),plate(8,['김선임'])],
    [plate(2),{...plate(8),personalPlate:false}]
  ]) {
    assert.equal(attribute(meeting,[question,reply],samples,[]).q?.name || '','');
  }
  assert.equal(attribute(meeting,[question,reply],[plate(2),plate(8)],[{start:clock(5),end:clock(6)}]).q?.name || '','');
});

test('does not use an office being addressed or quoted as proof of the named questioner',()=>{
  const ambiguous = [
    cue('q','실장님, 김옥수 의원님이 물으신 예산인가요?',0,5),
    cue('q','실장님, 이 예산이 맞나요? 네, 그렇습니다.',0,5),
    cue('q','실장님, 답변해 주십시오.',0,5),
    cue('q','실장님이 하신 말씀은 이 예산 얘기인가요?',0,5),
    cue('q',question.text,0,5,['low_confidence'])
  ];
  for (const item of ambiguous) {
    assert.equal(attribute(meeting,[item,reply],[plate(2),plate(8)],[]).q?.name || '','',item.text);
  }
});

test('a self-introduction and the matching official nameplate can resolve a misheard syllable',()=>{
  const intro = cue('intro','저는 서원경 의원입니다.',0,5,['name']);
  const identify = samples => attribute(meeting,[intro],samples,[]).intro?.name || '';
  assert.equal(identify([plate(2)]),'서은경');
  assert.equal(identify([plate(2,['김옥수'])]),'');
  assert.equal(identify([plate(2),plate(3,['김옥수'])]),'');
  assert.equal(identify([plate(9)]),'');
});

test('handles the recorded 2853 introduction recognition with an aligned nameplate',()=>{
  // The words come from the 11/25 replay fixture. The plate time is a test input.
  const intro = cue('4372','초장님 서원경 의원입니다.',0,3,['name']);
  assert.equal(attribute({...meeting,id:'2853'},[intro],[plate(2)],[])['4372']?.name,'서은경');
});
