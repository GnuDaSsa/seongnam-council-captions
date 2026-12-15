const assert=require('node:assert/strict'), f=require('../dist/minutes-format.js');
const cues=[
 {id:'a',start:0,end:4,observedAt:'2026-11-25T04:00:00Z',text:'예, 예. 2027년 사업입니다.',rawText:'예, 예. 2027년 사업입니다.',flags:[]},
 {id:'b',start:0,end:8,observedAt:'2026-11-25T04:00:00Z',text:'[인식 구간 오류]',rawText:'예, 예. 2027년 사업입니다.',flags:['segment_review']},
 {id:'c',start:10,end:16,observedAt:'2026-11-25T04:00:20Z',text:'[인식 구간 오류]',rawText:'정상 원문입니다.',flags:['segment_review']},
 {id:'d',start:20,end:25,observedAt:'2026-11-25T04:00:30Z',text:'반복'.repeat(80),rawText:'반복'.repeat(80),flags:['segment_review','repetition']}
];
const meeting={title:'시험',source:'https://example.org',agenda:[]}, archive={cues,gaps:[{start:'2026-11-25T04:00:10Z',end:'2026-11-25T04:00:15Z'}]};
const read=f.initial, meta=()=>({}), coverage='범위 확인';
const out=f.lines({meeting,archive,read,meta,coverage,bad:f.bad,initial:f.initial}).join('\n');
assert.equal((out.match(/2027년 사업입니다/g)||[]).length,1);
assert.ok(out.includes('예, 예. 2027년')); assert.ok(out.includes('정상 원문입니다.')); assert.ok(!out.includes('반복'.repeat(80)));
assert.ok(out.indexOf('2027년 사업') < out.indexOf('수집 중단') && out.indexOf('수집 중단') < out.indexOf('정상 원문'));
assert.ok(!out.includes('기록 ID:')); assert.ok(out.includes('시간 불확실'));
assert.equal(f.tidy('네. 네. 3건 정연화'), '네. 네. 3건 정연화');
assert.equal(f.isDuplicate(cues[1],cues,true,f.bad),false);
console.log('PASS: exact overlap only, gap placement, uncertain source retained, severe repetition blocked, names/numbers/acknowledgements preserved');
const make = (id, start, end, text) => ({id,start,end,text,rawText:text,flags:[],observedAt:new Date(Date.parse('2026-11-25T04:00:00Z') + start*1000).toISOString()});
const chunks=[make('x',0,2,'2027년 사업을'),make('y',2.5,4,'추진합니다.'),make('z',4.5,5,'네.')];
const signed=()=>({speaker:'담당자'});
const build=(list, extra=[], getMeta=signed, getText=f.initial)=>f.lines({meeting,archive:{cues:list,gaps:extra},read:getText,meta:getMeta,coverage,bad:f.bad,initial:f.initial}).join('\n');
const joined=build(chunks);
assert.match(joined,/2027년 사업을 추진합니다\./);
assert.equal((joined.match(/○담당자/g)||[]).length,2,'acknowledgement remains independent');
assert.equal((build(chunks,[],()=>({})).match(/○발언자 미확인/g)||[]).length,3);
assert.equal((build(chunks,[{start:'2026-11-25T04:00:02Z',end:'2026-11-25T04:00:03Z'}]).match(/○담당자/g)||[]).length,3);
assert.equal((build(chunks,[],c=>({speaker:'담당자',kind:c.id==='y'?'질의':'일반 발언'})).match(/○담당자/g)||[]).length,3);
const edited=build(chunks,[],signed,c=>c.id==='x'?'첫 발언\n둘째 발언':f.initial(c));
assert.match(edited,/첫 발언\n둘째 발언/);
assert.equal((edited.match(/○담당자/g)||[]).length,3);
assert.equal(f.tidy('첫 발언\n둘째 발언'),'첫 발언\n둘째 발언');
console.log('PASS: confirmed speaker only, fragment joining excludes gaps/classification/acknowledgements; manual line breaks retained');

const speaker = {name:'김건우',role:'의원',method:'호명 단서',confidence:'medium'};
const utterance = '수집 시각: 원문 & <검토 필요>는 발언 내용입니다.';
const speech = [
  {...make('one',0,1,utterance),speaker},
  {...make('dupe',0,1,utterance),speaker},
  {...make('two',1,2,'두 번째 발언.'),speaker},
  {...make('three',2,3,'세 번째 발언.'),speaker},
  {...make('four',3,4,'네 번째 발언.'),speaker},
  make('skip',4,5,'[음성 재확인 필요]'),
  make('five',5,6,'네.'),
  make('empty',6,7,'   '),
  {...make('six',7,8,'불량'),rejected:true},
  {...make('draft',8,9,'이전 발언'),stage:'draft'},
  {...make('seven',9,10,'네.'),speaker:{name:'담당자',role:'과장'},speakerConfirmed:true},
  {...make('eight',10,11,'확인했습니다.'),speaker:{name:'직원',role:'과장'}},
  {...make('mixed',11,12,'네? 예.'),speaker,flags:['mixed_speaker']},
  {...make('erased',12,13,'사용자가 비운 내용'),speaker},
  {...make('nine',13,14,'마칩니다.'),speaker}
];
const speechRows = f.speechRows({
  archive:{cues:speech,gaps:[{start:make('',1.4).observedAt,end:make('',1.9).observedAt}],
    nameplates:[{sceneCut:true,capturedAt:make('',3).observedAt},{capturedAt:make('',11).observedAt}]},
  edit:cue=>cue.id==='six' ? {text:'직접 복원한 내용입니다.',speaker:'직접 확인'} : cue.id==='erased' ? {text:''} : {},
  include:cue=>cue.stage!=='draft',
  normalize:who=>who?.role==='과장' ? {roleOnly:true,role:'과장'} : who
});
assert.deepEqual(speechRows[0],{speaker:'김건우 의원',text:utterance,start:0,end:1,observedAt:speech[0].observedAt,breakBefore:false});
assert.deepEqual(speechRows.map(row=>row.speaker),['김건우 의원','김건우 의원','김건우 의원','김건우 의원','발언자 미확인','직접 확인','담당자 과장','과장','발언자 미확인','김건우 의원']);
assert.deepEqual(speechRows.map(row=>row.breakBefore),[false,true,true,true,true,true,true,false,false,true]);
assert.equal(speechRows[5].text,'직접 복원한 내용입니다.');
assert.deepEqual(f.speechRows({archive,read}).map(row=>row.text),[cues[0].text,cues[2].rawText]);
assert.equal(f.speechRows({archive,read,edit:cue=>cue.id==='b'?{text:'직접 수정한 발언'}:{}})[1].text,'직접 수정한 발언');
console.log('PASS: HWPX speech preserves literal content and edits, separates cuts, gaps, omitted rows and excludes duplicate or rejected text');
