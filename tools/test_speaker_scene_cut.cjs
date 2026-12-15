const test = require('node:test');
const assert = require('node:assert/strict');
const {attribute, summarizeTurnState} = require('../dist/live-speaker.js');

// Constructed camera changes. The roster identifies test inputs, not recorded speakers.
const meeting = {title:'예산결산특별위원회',members:['이군수','안극수','김건우']};
const time = t=>new Date(Date.parse('2026-12-15T00:30:00Z')+t*1000).toISOString();
const ask = '국장님, 사업비 산출 근거가 무엇인가요?';
const cue = (id,start,text=ask)=>({id,start,end:start+8,text,rawText:text,flags:[],capture:'player',observedAt:time(start)});
const plate = (at,name,split=false)=>({
  personalPlate:true,capturedAt:time(at),split,visibleMembers:name?[name]:[],matchedMembers:name&&!split?[name]:[],
  roles:split?['국장']:[],hasMember:!!name,boundary:split||!name,
});
const cut = at=>({...plate(at),interrupted:true,sceneCut:true});
const call = cue('call',0,'이군수 의원님 질의해 주십시오.');
const intro = cue('intro',0,'이군수 의원입니다.');
const first = cue('first',8);
const second = cue('second',16);

test('a cut at a cue start keeps previous speech and ends chair, self-introduction and plate turns',()=>{
  for (const seed of [[call,first],[intro,first],[first]]) {
    const rows=[...seed,second,cue('reply',24,'네, 저희가 챙겨 보겠습니다.')];
    const seen=[plate(9,'이군수'),cut(16),plate(17)];
    const result=attribute(meeting,rows,seen);
    assert.equal(result.first?.name,'이군수');
    assert.ok(!result.second?.name);
    assert.ok(!result.reply?.name);
    assert.equal(summarizeTurnState(meeting,seed,seen).member,'');
    assert.equal(summarizeTurnState(meeting,rows,seen).member,'');
  }
});

test('a new single plate or self-introduction can identify the new speaker from the first new cue',()=>{
  const rows=[call,first,second];
  const seen=[cut(16),plate(16,'안극수'),plate(9,'이군수'),cut(16)];
  const result=attribute(meeting,rows,seen);
  assert.equal(result.first?.name,'이군수');
  assert.equal(result.second?.name,'안극수');
  assert.deepEqual(result.second.evidence,['second']);
  assert.equal(summarizeTurnState(meeting,rows,seen).member,'안극수');
  const spoken=attribute(meeting,[call,first,cue('second',16,'안극수 의원입니다.'),cue('q',24)],[cut(16)]);
  assert.equal(spoken.second?.name,'안극수');
  assert.equal(spoken.q?.name,'안극수');
});

test('a mixed cue crossing a cut cannot supply a name to itself or the next cue',()=>{
  for (const text of [ask,'이군수 의원입니다.','이군수 의원님 질의해 주십시오.']) {
    const rows=[call,first,cue('mixed',16,text),cue('q',24)];
    const result=attribute(meeting,rows,[plate(9,'이군수'),cut(20),plate(21)]);
    assert.equal(result.first?.name,'이군수');
    assert.equal(result.mixed,undefined);
    assert.ok(!result.q?.name);
  }
});

test('split plate sightings start again after each cut and cannot identify an answer',()=>{
  const seen=[plate(9,'이군수'),plate(12,'안극수',true),cut(16),plate(22,'안극수',true)];
  assert.ok(!attribute(meeting,[second],seen).second?.name);
  const result=attribute(meeting,[call,first,second,cue('q',32),cue('a',40,'네, 저희가 검토하겠습니다.')],
    [cut(40),...seen,plate(34,'안극수',true),plate(41,'안극수')]);
  assert.equal(result.q?.name,'안극수');
  assert.ok(!result.a?.name);
});

test('mixed manual and official captions are left to their authoritative sources',()=>{
  for (const override of [{speakerConfirmed:true,speaker:{name:'안극수',role:'의원'}},
    {source:'minutes_aligned',speaker:'안극수 의원'}]) {
    const protectedCue=Object.freeze({...second,...override});
    const result=attribute(meeting,[call,first,protectedCue,cue('q',24)],[cut(17)]);
    assert.equal(result.second,undefined);
    assert.ok(!result.q?.name);
    assert.equal(protectedCue.speaker,override.speaker);
  }
});

test('continuous personal questions cannot renew an old name without new evidence',()=>{
  for (const seed of [call,intro]) {
    const rows=[seed,...Array.from({length:10},(_,i)=>cue('q'+i,8*(i+1)))];
    const seen=[plate(9,'이군수')];
    const result=attribute(meeting,rows,seen);
    assert.equal(result.q0?.name,'이군수');
    assert.ok(!result.q9?.name);
    assert.equal(summarizeTurnState(meeting,rows,seen).member,'');
    assert.equal(attribute(meeting,rows,[...seen,plate(81,'안극수')]).q9?.name,'안극수');
  }
});

test('missing cuts cannot bridge a wall-clock pause or a different plate, and a fresh plate can renew an identity',()=>{
  const jumped={...first,observedAt:time(85)};
  assert.ok(!attribute(meeting,[call,jumped]).first?.name);
  const different={...plate(17,'김건우',true),roles:['부위원장','과장']};
  for (const seed of [call,intro]) {
    const rows=[seed,first,second,cue('third',24)];
    const result=attribute(meeting,rows,[plate(9,'이군수'),different]);
    assert.equal(result.first?.name,'이군수');
    assert.ok(!result.second?.name);
    assert.ok(!result.third?.name);
    const held=attribute(meeting,[...rows,cue('fourth',32),cue('fifth',40),cue('sixth',48)],[plate(33,'이군수')]);
    assert.equal(held.sixth?.name,'이군수');
  }
});

test('a long report keeps its office, but needs fresh evidence to retain a staff name',()=>{
  const subject={...meeting,staffRoster:[{name:'한가름',role:'지역경제과장'}]};
  const intro=cue('r2',8,'지역경제과장 한가름입니다.');
  const rows=[cue('r1',0,'지역경제과장님 나오셔서 제안 설명을 해 주시기 바랍니다.'),intro,
    ...Array.from({length:10},(_,i)=>cue('p'+i,(i+2)*8,'주요 사업의 추진 상황을 설명드리겠습니다.'))];
  const result=attribute(subject,rows);
  assert.equal(result.p0?.name,'한가름');
  assert.equal(result.p9?.name,'');
  assert.equal(result.p9?.role,'지역경제과장');
  assert.equal(summarizeTurnState(subject,rows).officialName,'');
  rows[9]=cue('renew',72,intro.text);
  assert.equal(attribute(subject,rows).p9?.name,'한가름');
});

test('a vice chair in a split shot needs a sustained plate and a direct question to the same officer',()=>{
  const question='과장님, 내년에도 이 사업을 계속 진행하실 건가요?';
  const samples=(roles)=>[17,23,29].map(t=>({...plate(t,'김건우',true),roles}));
  const seen=samples(['과장','부위원장']);
  const run=(text,plates=seen)=>attribute(meeting,[call,first,cue('q',24,text),cue('a',32,'네, 저희가 추진하고 있습니다.')],
    [plate(9,'이군수'),cut(16),...plates]);
  for (const roles of [['과장','부위원장'],['부위원장','미래산업과장'],['위원','과장']]) {
    const result=run(question,samples(roles));
    assert.equal(result.q?.name,'김건우');
    assert.equal(result.q?.confidence,'low');
    assert.ok(!result.a?.name);
  }
  for (const roles of [['과장','위원장'],['과장','부의장'],['국장','부위원장'],['부위원장'],['부위원장','과장','국장']]) {
    assert.ok(!run(question,samples(roles)).q?.name,JSON.stringify(roles));
  }
  assert.ok(!run(question,seen.slice(1)).q?.name);
  for (const text of ['내년에도 이 사업을 계속 진행하실 건가요?', '김건우 부위원장님 질의해 주십시오.',
    '과장님, 김건우 부위원장께서는 이 일정을 알고 계신가요?', '과장님, 이 안건에 이의가 없으십니까?',
    '과장님, 대리 진행을 맡아도 되는 건가요?', '과장님, 설명해 주십시오.', '네, 저희가 계속 진행하고 있습니다.']) {
    assert.ok(!run(text).q?.name,text);
  }
});
