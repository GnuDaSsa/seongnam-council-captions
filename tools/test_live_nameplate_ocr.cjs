const assert = require('node:assert/strict');
const {test} = require('node:test');
const {observation,splitBorder} = require('../dist/live-nameplate-ocr.js');

const meeting = {members:['김선임','정연화'],staffRoster:[{role:'소통 담당관'}]};
const capturedAt = '2026-12-07T02:00:00.000Z';
const reading = (text,confidence=90) => ({text,confidence});
const inspect = (readings,split=false) => observation(meeting,readings,split,capturedAt);

test('normalizes Korean plates and requires a complete official name',()=>{
  assert.deepEqual(inspect([reading('김 선 임'),reading('김선임 의원'),reading('김선일'),reading('김선임입니다')]),
    {capturedAt,matchedMembers:['김선임'],roles:[],split:false,usable:true});
  assert.deepEqual(inspect([reading('김선일'),reading('김선임입니다'),reading('김 선 임',34)]).matchedMembers,[]);
  assert.equal(inspect([reading('김 선 임',60)]).usable,false);
});

test('competing plates and split screens are visual evidence only',()=>{
  assert.deepEqual(inspect([reading('김 선 임'),reading('소 통관'),reading('소통 담당관')],true),
    {capturedAt,matchedMembers:['김선임'],roles:['소통관','소통담당관'],split:true,usable:false});
  assert.equal(inspect([reading('김선임')],true).usable,false);
  assert.equal(inspect([reading('김선임'),reading('정연화')]).usable,false);
  assert.equal(inspect([reading('김선임'),reading('소통관')]).usable,false);
});

test('recovers a single ambiguous vowel from a unique DB candidate at OCR confidence 55',()=>{
  const roster={members:['서은경','정봉규','조우현','김옥수']};
  for (const [heard,name] of [
    ['서운경','서은경'],['정봉구','정봉규'],['서원경','서은경'],['조우헌','조우현']
  ]) {
    const inspect = confidence => observation(roster,[reading(heard,confidence)],false,capturedAt);
    assert.deepEqual(inspect(49).matchedMembers,[]);
    assert.deepEqual(inspect(55).matchedMembers,[name]);
    assert.equal(inspect(55).usable,false);
    assert.equal(inspect(67).usable,false);
    assert.equal(inspect(68).usable,true);
  }
});

test('accepts only known council labels around a complete exact or fuzzy name',()=>{
  const roster={members:['서은경','김옥수']};
  for (const text of [
    '서은경 의원','의원 서은경','경제환경위원회 서은경','성남시의회서은경',
    '성남시의회 경제환경위원회 서운경 의원','서은경 경제환경위원회'
  ]) {
    assert.deepEqual(observation(roster,[reading(text)],false,capturedAt).matchedMembers,['서은경'],text);
  }
  for (const text of ['새로운 서은경 의원','서은경 의원입니다','위원회에서 서은경 의원']) {
    assert.deepEqual(observation(roster,[reading(text)],false,capturedAt).matchedMembers,[],text);
  }
});

test('rejects unrelated, tied and competing visual matches for attribution',()=>{
  const roster={members:['서은경','서온경','조우현','김옥수']};
  for (const text of ['조희원','서운경']) {
    const result=observation(roster,[reading(text)],false,capturedAt);
    assert.deepEqual(result.matchedMembers,[],text);
    assert.equal(result.usable,false,text);
  }
  const separate=observation(roster,[reading('서은경'),reading('김옥수')],false,capturedAt);
  assert.equal(separate.usable,false);
  assert.deepEqual(separate.matchedMembers,['서은경','김옥수']);
  const merged=reading('의원 서은경 의원 김옥수');
  assert.deepEqual(observation(roster,[merged],false,capturedAt).matchedMembers,[]);
  assert.equal(observation(roster,[merged,reading('서은경')],false,capturedAt).usable,false);
  const staff={members:['서은경'],staffRoster:[{role:'과장',name:'서운경'}]};
  assert.deepEqual(observation(staff,[reading('서운경')],false,capturedAt).matchedMembers,[]);
});

test('accepts a short office label on a witness plate without inventing a person',()=>{
  const frame = observation({members:['서은경','안광환'],staffRoster:[]},
    [reading('서 은 경',89),reading('실 장',92),reading('실 창',91)],true,capturedAt);
  assert.deepEqual(frame,{capturedAt,matchedMembers:['서은경'],roles:['실장'],split:true,usable:false});
});

test('reads a complete office label without a staff-name list only with sufficient confidence',()=>{
  assert.deepEqual(inspect([reading('교통 기획 과장',90),reading('다른 과장',70)]).roles,['교통기획과장']);
});

test('checks for a continuous bright separator with adjacent contrast',()=>{
  function context(line, background) {
    return {getImageData(_x,_y,width,height) {
      const data = new Uint8ClampedArray(width*height*4);
      for (let i=0;i<width*height;i++) {
        const light = i%width === 5 ? line : background;
        data.set([light,light,light,255],i*4);
      }
      return {data};
    }};
  }
  assert.equal(splitBorder(context(242,90),855,481),true);
  assert.equal(splitBorder(context(242,242),855,481),false);
  assert.equal(splitBorder(context(90,90),855,481),false);
});
