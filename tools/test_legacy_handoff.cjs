'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {guardSpeakerRows}=require('../dist/live-speaker.js');
const members=['김가나','박다라','송마바','장사아'];
const a='김가나 의원', b='박다라 위원', unknown='발언자 미확인', chair='의사진행자';
const row=(speaker,text,more={})=>Object.freeze({speaker,text,...more});
const guard=(rows,names=members)=>guardSpeakerRows(Object.freeze(rows),Object.freeze(names));
const labels=rows=>guard(rows).map(r=>r.speaker);
const intro=row(a,'안녕하십니까? 김가나 의원입니다.');

test('an explicit direction inside mixed captions suppresses only incompatible automatic names and never invents a replacement',()=>{
  const mixed=row(a,'네, 박 다 라 의원, 의원, 지리하십시오. 네, 예산부터 질의드리도록 하겠습니다.',{id:27,raw:'보존',preserveText:true});
  const rows=[intro,mixed,row(unknown,'과장님.'),row(a,'어떤 사업입니까?'),row('과장','저희가 추진하고 있습니다.'),
    row(a,'그 내용은 자료로 주세요.'),row(chair,'다음, 김가나 의원님 질의하시겠습니까?'),row(a,'네. 확인하겠습니다.')];
  const out=guard(rows);
  assert.deepEqual(out.map(r=>r.speaker),[a,unknown,unknown,unknown,'과장',unknown,chair,a]);
  assert.deepEqual(out[1],{...mixed,speaker:unknown});
  assert.equal(mixed.speaker,a);
  assert.deepEqual(guard(out),out);
});

test('direct calls clear an old automatic label across replies; repeated stale labels do not prove a new turn',()=>{
  for(const call of ['박다라 의원님, 질의해 주십시오.','예, 박다라 위원님 질의하시기 바랍니다.',
    '다음은 박다라 의원님 나오셔서 발언해 주시기 바랍니다.','이어서 박다라 위원님, 먼저 질의하십시오.',
    '다음, 박다라 의원님 질의하시겠습니까?','질의하실 위원님 계십니까? 예, 박다라 위원님 질의하여 주시기 바랍니다.']){
    const many=Array.from({length:25},(_,i)=>row(a,'구체적인 내용을 확인해 주시죠.',{start:10+i*12,end:22+i*12}));
    assert.deepEqual(labels([intro,row(chair,call),...many]),[a,chair,...many.map(()=>unknown)],call);
  }
  assert.deepEqual(labels([row(unknown,'박다라 의원님 질의해 주시기 바랍니다.'),row(a,'자료가 있습니까?')]),[unknown,unknown]);
  assert.deepEqual(labels([intro,row(chair,'김가나 의원님 계속 질의해 주시죠.'),row(a,'그러면 다음 질문입니다.')]),[a,chair,a]);
});

test('a mention, quotation, indirect comment, or another person raising a hand does not take the floor',()=>{
  for(const text of ['박다라 의원님 질문하신대요.','박다라 위원님 먼저 손을 드셨어요.',
    '박다라 의원님 먼저 하시겠대.','박다라 의원님 먼저 하라고 하시죠.',
    '박다라 의원님 질의하신 내용도 포함되어 있습니까?','박다라 의원님의 질의에 대해서는 확인했습니까?',
    '박다라 의원님께서 질의하시겠습니까, 라고 물었습니다.','“박다라 의원님 질의해 주시기 바랍니다.”라고 들었습니다.',
    '회의 때 말씀하셨습니다. “박다라 의원님 질의하십시오.”','박다라 의원입니다라고 말했습니다.',
    '그분이 박다라 의원입니다.','박다라 의원님은 내가 질문하라고 하시죠.','공하늘 의원님 질의해 주십시오.']) {
    assert.deepEqual(labels([intro,row(a,text),row(a,'제가 이어서 설명드리겠습니다.')]),[a,a,a],text);
  }
  const same=[intro,row(chair,'박다라 위원님 질의하십시오.'),row(a,'이어서 확인하겠습니다.')];
  assert.deepEqual(guard(same,[...members,'박다라']).map(r=>r.speaker),[a,chair,a]);
});

test('indirect selection requires a nearby explicit closing; a renewed invitation or reintroduction releases only its own name',()=>{
  const testRows=[intro,row(a,'수고하셨습니다. 송마바 의원님 먼저 하라고 하시죠.'),row(a,'두 번째 질의입니다.'),
    row(unknown,'이상입니다.'),row(a,'장사아 의원님 먼저 하시겠대.'),row(a,'예산 계획은요?'),
    row(chair,'다음, 김가나 의원님 질의하시겠습니까?'),row(a,'자료 좀 주세요.')];
  assert.deepEqual(labels(testRows),[a,unknown,unknown,unknown,unknown,unknown,chair,a]);
  assert.deepEqual(labels([intro,row(a,'이상입니다.'),row(a,'박다라 의원님 먼저 하시겠대.'),row(a,'예산 내역은요?')]),[a,a,unknown,unknown]);
  assert.deepEqual(labels([row(unknown,'이상입니다.'),row(unknown,'박다라 의원님 먼저 하시겠대.'),row(a,'예산 내역은요?')]),
    [unknown,unknown,a],'no earlier name means there is no residual label to guard against');
  assert.deepEqual(labels([intro,row(a,'박다라 위원님 질의하십시오.'),row(unknown,'이상입니다.'),
    row(unknown,'김가나 의원님 먼저 하시겠대.'),row(a,'사업 계획을 보고 있습니다.')]),
    [a,unknown,unknown,unknown,unknown],'an indirect suggestion does not re-confirm an earlier name');
  assert.deepEqual(labels([intro,row(a,'안녕하십니까. 박다라 위원입니다.'),row(a,'자료를 보고 말씀드립니다.'),
    row(a,'김가나 의원입니다.'),row(a,'먼저 질문합니다.')]),[a,unknown,unknown,a,a]);
});

test('direct confirmation, a fresh verified plate and official labels are immutable even when text disagrees',()=>{
  const rows=[intro,row(b,'질의하겠습니다.',{preserveSpeaker:true}),row(a,'계약 내용은요?'),
    row(a,'검토한 자료입니다.',{preserveSpeaker:true}),row(a,'신청 절차는요?'),
    row(chair,'박다라 위원님 질의하십시오.'),row(a,'공식 기록.',{source:'minutes_aligned'}),row(a,'그렇습니까?')];
  assert.deepEqual(labels(rows),[a,b,unknown,a,a,chair,a,a]);
  assert.deepEqual(labels([intro,row(a,'박다라 의원님 질의해 주십시오.',{preserveSpeaker:true}),row(a,'예, 질의하겠습니다.')]),[a,a,unknown]);
  assert.deepEqual(labels([intro,row(unknown,'박다라 위원입니다.'),row(a,'안녕하십니까?'),row(b,'다음 질문입니다.')]),[a,unknown,unknown,b]);
});

test('context is local to the meeting, stops on resets and long gaps, and does not alter anonymous or nonmember labels',()=>{
  const call=row(chair,'박다라 위원님 질의해 주십시오.',{start:10,end:14,observedAt:'2026-12-15T01:00:10Z'});
  for(const more of [{resetSpeakerContext:true},{start:98,end:101},{observedAt:'2026-12-15T01:03:00Z'}]) {
    assert.deepEqual(labels([intro,call,row(a,'새 기록입니다.',more)]),[a,chair,a]);
  }
  assert.deepEqual(labels([intro,call,row('김가나 위원장','이어서 진행합니다.'),row('질의자','자료 있습니까?')]),[a,chair,'김가나 위원장','질의자']);
  assert.deepEqual(labels([row(a,'별개 회의입니다.')]),[a]);
});

test('if recognition already followed the chair’s direction, a previous proposer can respond to the new speaker',()=>{
  const speech=[intro,row(chair,'박다라 위원님 질의해 주시기 바랍니다.'),row(b,'이 안건에 대해 말씀해 주실 수 있습니까?'),
    row(a,'제가 제안자로서 답변드리겠습니다.'),row(b,'다른 의견도 있습니까?'),row(a,'추가로 말씀드리겠습니다.')];
  assert.deepEqual(labels(speech),speech.map(r=>r.speaker));
  const mislabeled=[intro,row(a,speech[1].text),...speech.slice(2)];
  assert.deepEqual(labels(mislabeled),[a,unknown,b,a,b,a],'only the chair line was mislabeled');
});

test('unidentified questions and answers cannot revive a repeatedly contradicted name on their own',()=>{
  const gaps=length=>Array.from({length},(_,i)=>row(i%2===0 ? unknown : '과장',i%2===0 ? '검토하셨습니까?' : '확인했습니다.'));
  const initial=[intro,row(a,'박다라 위원님 질의해 주시기 바랍니다.'),...gaps(4),row(a,'이 계획은 언제 수립됐습니까?'),
    ...gaps(1),row(a,'구체적인 설명을 부탁드립니다.'),...gaps(4),row(a,'계약 세부 내역도요.'),...gaps(9)];
  for (const clocked of [false,true]) {
    const rows=[...initial,row(a,'이 사업도 마찬가지인가요?'),...gaps(4),row(a,'그렇다면 다시 확인해 주세요.')]
      .map((r,i)=>clocked ? {...r,start:i*8,end:i*8+8} : r);
    assert.deepEqual(labels(rows).filter(who=>who===a),[a]);
  }
  for(const resume of [row(a,'다시 제가 말씀드립니다.',{preserveSpeaker:true}),row(a,'다시 연결했습니다.',{resetSpeakerContext:true}),
    row(a,'안녕하십니까? 김가나 의원입니다.')]) assert.equal(labels([...initial,resume]).at(-1),a);
  assert.equal(labels([...initial,row(chair,'다음, 김가나 의원님 질의하시겠습니까?'),row(a,'자료 한번 보세요.')]).at(-1),a);
  assert.equal(labels([...initial,row(b,'앞서 논의한 건입니다.'),row(a,'제가 추가 설명하겠습니다.')]).at(-1),a);
  assert.equal(labels([intro,row(a,'박다라 의원님 질의하십시오.'),...gaps(10),row(a,'추가 설명입니다.')]).at(-1),a,
    'one isolated error does not establish repeated stale attribution');
});
