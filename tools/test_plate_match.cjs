const assert = require('node:assert/strict');
const test = require('node:test');
const {matchPlate, matchMember, correct} = require('../dist/name-correction.js');

// Constructed OCR errors with the budget committee's same-surname alternatives.
const roster = Object.freeze(['서은경','김건우','김소희','김종환','백진규','선창선',
  '안광환','안극수','이군수','장일남','장정현','조우현']);

test('plate matching tolerates one misread syllable with a clear jamo margin',()=>{
  for (const [read,name] of [
    ['김 건 우','김건우'], ['김건욱','김건우'], ['김것우','김건우'], ['김컨우','김건우'],
    ['김거우','김건우'], ['깅건우','김건우'], ['장정혁','장정현'], ['이규수','이군수'],
    ['이균수','이군수'], ['이근수','이군수'], ['이글수','이군수'], ['안광황','안광환'], ['조우헌','조우현'],
    ['서운경','서은경'], ['서원경','서은경']
  ]) {
    assert.equal(matchPlate(read,roster),name,read);
    assert.equal(matchPlate(read,[...roster].reverse().map(name=>({name}))),name,read);
  }
});

test('a tie, small margin, changed family plus given name or unrelated syllable is insufficient',()=>{
  for (const read of ['조희원','박건우','이건우','깅건욱','김길우','이경수','이허수','이규순']) {
    assert.equal(matchPlate(read,roster),'',read);
  }
  const tied=[...roster,'서온경'];
  assert.equal(matchPlate('서운경',tied,{preferredNames:['서은경'],previousSpeaker:'서은경'}),'');
  assert.equal(matchPlate('서은경',tied),'서은경');
  assert.equal(matchPlate('김건욱',[...roster,'김건석']),'');
  assert.equal(matchPlate('김건우',[...roster,'김건우']),'');
});

test('known staff block raw, corrected, ambiguous and partial matches',()=>{
  assert.equal(matchPlate('김건욱',roster,{excludeNames:new Set(['김건욱'])}),'');
  assert.equal(matchPlate('김건욱',roster,{excludeNames:[{name:'김건우'}]}),'');
  assert.equal(matchPlate('김건우',roster,{excludeNames:['김건우']}),'');
  assert.equal(matchPlate('김건욱',roster,{excludeNames:['김건웅']}),'');
  assert.equal(matchPlate('건우',roster,{allowPartial:true,excludeNames:['박건우']}),'');
  assert.equal(matchPlate('김건욱',roster,{excludeNames:new Set(['장미라'])}),'김건우');
});

test('a single dropped syllable is opt-in and requires unique ordered remaining letters',()=>{
  for (const read of ['건우','김건','김우']) {
    assert.equal(matchPlate(read,roster),'');
    assert.equal(matchPlate(read,roster,{allowPartial:true}),'김건우');
  }
  for (const read of ['김','장정','우건','건욱','군수']) {
    assert.equal(matchPlate(read,read==='장정'?[...roster,'장정숙']:roster,{allowPartial:true}),'',read);
  }
  assert.equal(matchPlate('건우',[...roster,'박건우'],{allowPartial:true}),'');
  assert.equal(matchPlate('정민',['정민']),'정민');
  assert.equal(matchPlate('정빈',['정민']),'');
});

test('a plate token cannot be a generic title, phrase, mixed label or untrusted text fragment',()=>{
  for (const read of [null,42,'','우리','위원','위원장','부위원장','과장','성남시','질의','의원님','정회',
    '김건우 의원','김건우입니다','김건우 장정현','김!건우','김건우2','김건우?']) {
    assert.equal(matchPlate(read,[...roster,read],{allowPartial:true}),'',String(read));
  }
  assert.equal(matchPlate('김건우',undefined),'');
  assert.equal(matchPlate('김건우',[]),'');
});

test('nameplates do not change spoken call and sentence correction rules',()=>{
  assert.equal(matchMember('조희원',roster),null);
  assert.equal(matchMember('서운경',[...roster,'서온경'],{preferredNames:['서은경']}),'서은경');
  assert.equal(matchMember('서',roster,{allowSurname:true}),'서은경');
  assert.equal(matchPlate('서',roster,{allowSurname:true}),'');
  assert.equal(correct('다음은 김건욱입니다.',roster).changed,false);
});
