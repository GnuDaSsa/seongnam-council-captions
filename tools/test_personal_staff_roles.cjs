const assert = require('node:assert/strict');
const {test} = require('node:test');
const {attribute} = require('../dist/live-speaker.js');
const {observation} = require('../dist/live-nameplate-ocr.js');

const meeting = {id:'2878',title:'경제환경위원회',members:['서은경','김옥수'],staffRoster:[]};
const clock = seconds => new Date(Date.parse('2026-12-07T02:26:36Z')+seconds*1000).toISOString();
function cue(id,text,start,end,flags=[]) {
  return {id,text,rawText:text,start,end,flags,observedAt:clock(start),capture:'player'};
}
function plate(seconds,roles=['실장'],split=true) {
  return {capturedAt:clock(seconds),matchedMembers:[],boundary:true,roles,split,hasMember:split,personalPlate:true};
}
const question = cue('q','실장님, 이게 주로 해외 전시의 참여 예산인가요?',0,5);
const reply = cue('a','네, 말씀하신 전시 예산은 저희가 따로 편성했습니다.',5.25,11);
const specific = result => result?.role === '실장';

test('labels the aligned reply with a role, leaving the addressed question with a separate label',()=>{
  const result = attribute(meeting,[question,reply],[plate(8)],[]);
  assert.deepEqual([result.q.name,result.q.role],['','질의자']);
  assert.deepEqual([result.a.name,result.a.role],['','실장']);
  assert.deepEqual(result.a.evidence,['q','a']);
});

test('a directly addressed confirmation ending in 죠 requires a question mark and a matching plate',()=>{
  const call = ending => cue('q','실장님, 이 사업은 올해 마무리되죠'+ending,0,5);
  const answer = cue('a','네, 저희가 올해 말까지 사업을 마무리하겠습니다.',5.25,11);
  for (const punctuation of ['?','？']) {
    const result = attribute(meeting,[call(punctuation),answer],[plate(8)]);
    assert.deepEqual([result.q?.name,result.q?.role],['','질의자']);
    assert.deepEqual([result.a?.name,result.a?.role,result.a?.evidence],['','실장',['q','a']]);
  }
  for (const punctuation of ['', '.']) {
    assert.equal(specific(attribute(meeting,[call(punctuation),answer],[plate(8)]).a),false);
  }
  assert.equal(specific(attribute(meeting,[call('?'),answer],[plate(7),plate(9,['국장'])]).a),false);
});

test('exact OCR office names are role-only with the 김선임 split plate',()=>{
  const body = {...meeting,members:[...meeting.members,'김선임']};
  const read = (seconds,...texts) => {
    const frame=observation(body,texts.map(text=>({text,confidence:93})),true,clock(seconds));
    return {...frame,personalPlate:true,boundary:true,visibleMembers:frame.matchedMembers,
      matchedMembers:[],hasMember:frame.matchedMembers.length>0};
  };
  const ask = office => cue('q',office+'님, 이 사업은 올해 마무리되죠?',0,5);
  const answer = cue('a','네, 저희가 올해 말까지 사업을 마무리하겠습니다.',5.25,11);
  for (const role of ['소통관','공보관','감사관','재난안전관']) {
    const frame = read(8,'김 선 임',role);
    assert.deepEqual(frame.visibleMembers,['김선임']);
    assert.deepEqual(frame.roles,[role]);
    const result = attribute(body,[ask(role),answer],[frame]);
    assert.deepEqual([result.q?.name,result.q?.role],['','질의자']);
    assert.deepEqual([result.a?.name,result.a?.role,result.a?.evidence],['',role,['q','a']]);
  }
  const asked = ask('소통관');
  const exact = read(8,'김 선 임','소 통관');
  for (const frames of [
    [read(3,'김선임','소통관')],
    [read(8,'김선임','공보관')],
    [read(8,'김선임','소통관','감사관')],
    [exact,read(9,'김선임','공보관')],
    [read(8,'김선임')]
  ]) assert.notEqual(attribute(body,[asked,answer],frames).a?.role,'소통관');
  const mixed = cue('a','올해 마무리되죠? 네, 저희가 올해 말까지 마무리하겠습니다.',5.25,11);
  assert.notEqual(attribute(body,[asked,mixed],[exact]).a?.role,'소통관');
  const otherAddress = cue('a','네, 공보관님 말씀하신 대로 마무리하겠습니다.',5.25,11);
  assert.notEqual(attribute(body,[asked,otherAddress],[exact]).a?.role,'소통관');
  assert.notEqual(attribute(body,[ask('행정관'),answer],[{...exact,roles:['행정관']}]).a?.role,'행정관');
});

test('supports a full office title read from the plate or spoken as an address',()=>{
  const full = cue('q','교통기획과장님, 이 사업은 내년까지 이어집니까?',0,5);
  const generic = cue('q','과장님, 이 사업은 내년까지 이어집니까?',0,5);
  for (const [q,role] of [[full,'과장'],[generic,'교통기획과장']]) {
    const result = attribute(meeting,[q,reply],[plate(8,[role])],[]);
    assert.deepEqual([result.a.name,result.a.role],['','교통기획과장']);
  }
  const mismatched = attribute(meeting,[full,reply],[plate(8,['교통정책과장'])],[]);
  assert.notEqual(mismatched.a?.role,'교통기획과장');
});

test('keeps the specific role off cues with late, conflicting or interrupted visual evidence',()=>{
  for (const observations of [
    [plate(3)], [plate(22)], [plate(8,['국장'])],
    [plate(8,['실장','국장'])], [plate(7),plate(9,['국장'])],
    [plate(8),{...plate(5.1,[]),interrupted:true}],
    [{...plate(8),personalPlate:false}]
  ]) {
    const output = attribute(meeting,[question,reply],observations,[]);
    assert.equal(specific(output.a),false,JSON.stringify(observations));
  }
  const gaps = [{start:clock(5),end:clock(6),reason:'interrupted'}];
  assert.equal(specific(attribute(meeting,[question,reply],[plate(8)],gaps).a),false);
});

test('keeps a title off mixed, nonanswer, overlapping and low-confidence speech',()=>{
  const thirdPerson = cue('q','실장님이 말씀하셨는데 이건 어디에 쓰는 건가요?',0,5);
  const multiple = cue('q','실장님과 국장님, 같은 예산을 쓰는 건가요?',0,5);
  for (const q of [thirdPerson,multiple]) {
    assert.equal(specific(attribute(meeting,[q,reply],[plate(8)],[]).a),false);
  }
  for (const a of [
    cue('a','네, 사업을 진행했나요? 네, 아직 계획 중입니다.',5.25,11),
    cue('a','네, 실장님. 다시 질의하겠습니다.',5.25,11),
    cue('a','네, 저희가 확정했습니다.',4.5,11),
    cue('a',reply.text,5.25,11,['low_confidence'])
  ]) {
    assert.equal(specific(attribute(meeting,[question,a],[plate(8)],[]).a),false,a.text);
  }
});

test('can use a single visible role for a first-person reply while a split role needs independent evidence',()=>{
  const answer = cue('a','네, 저희가 올해 예산에 따로 반영했습니다.',1,10);
  const single = attribute(meeting,[answer],[plate(5,['실장'],false)],[]);
  assert.deepEqual([single.a.name,single.a.role],['','실장']);
  const split = attribute(meeting,[answer],[plate(5)],[]);
  assert.equal(specific(split.a),false);
});
