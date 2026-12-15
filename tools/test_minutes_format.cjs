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

const office={name:'담당자',role:'과장'};
const roleOnly=who=>who===office ? {roleOnly:true,role:'과장'} : who;
function protectedRow(override={},info={},options={}){
  const sample={...make('protection',0,3,'가름하겠습니다.'),speaker,...override};
  return f.speechRows({archive:{cues:[sample]},edit:()=>info,normalize:roleOnly,...options})[0];
}
for(const [cue,info,keepText,keepSpeaker] of [
  [{},{},false,false],
  [{rawText:'원래 인식한 내용'}, {},false,false],
  [{},{text:'직접 고친 발언입니다.'},true,false],
  [{},{speaker:'직접 지정'},false,true],
  [{},{kind:'의결',confirmed:true},true,false],
  [{},{kind:'자료 제출 요청',confirmed:false},false,false],
  [{speaker:office,speakerConfirmed:true},{},false,true],
  [{speaker:{...office,confirmed:true},flags:['mixed']},{},false,true],
  [{source:'minutes_aligned',speaker:'위원장'}, {},true,true],
  [{source:'minutes_aligned',speaker:null},{},true,false],
  [{},{text:'직접 고친 발언입니다.',speaker:'과장'},true,true]
]){
  const r=protectedRow(cue,info);
  assert.equal(r.preserveText,keepText || undefined,JSON.stringify([cue,info]));
  assert.equal(r.preserveSpeaker,keepSpeaker || undefined,JSON.stringify([cue,info]));
}
assert.equal(protectedRow({speaker:{...office,confirmed:true},flags:['mixed']}).speaker,'담당자 과장');
assert.equal(protectedRow({source:'minutes_aligned',flags:['repetition']},{},{read:f.initial}).text,'가름하겠습니다.');
assert.equal(protectedRow({flags:['repetition']},{kind:'의결',confirmed:true},{read:f.initial}).text,'가름하겠습니다.');
assert.equal(protectedRow({flags:['repetition']},{speaker:'의원'}),undefined);
assert.equal(protectedRow({},{kind:'의결',confirmed:true},{include:()=>false}),undefined);
assert.equal(protectedRow({},{text:''}),undefined);
for(const [method,keep] of [
  ['지속된 단독 명패와 위원회 심사·예산 질의 문맥 일치 (추정)',true],
  ['지속된 분할 화면 의원 명패와 구체적인 사업 질의·직후 답변 대조 (추정)',true],
  ['위원장 호명 기반 질의 턴 · 질의 표현 일치 · 명패 일치 (원음 확인 필요)',true],
  ['명패 시각 대응 관측과 의원이름 일치 (단일 화면, 수동 확인 필요)',true],
  ['영상 명패 직접 대조',true],
  ['단독 화면 명패·DB 대조 기반 질의 턴 · 턴 연속 질의 (원음 확인 필요)',false],
  ['명패 시각 대응 관측과 의원이름 불일치 (단일 화면, 수동 확인 필요)',false],
  ['위원장 호명 기반 질의 턴',false],['명패 없음',false]
]){
  const s={...speaker,method};
  const row=protectedRow({speaker:s});
  assert.equal(row.preserveSpeaker,keep || undefined,method);
  assert.equal(row.preserveText,undefined);
  assert.equal(protectedRow({speaker:{...s,roleOnly:true}}).preserveSpeaker,undefined);
  assert.equal(protectedRow({speaker:s},{},{candidate:()=>null}).preserveSpeaker,undefined);
}
console.log('PASS: explicit text, official records, speaker approvals and direct visual evidence are protected independently');

// Exercise the standalone archive fallback in memory, without opening or creating files.
const portable={exports:{}};
const builder=require.resolve('./build_caption_archive.cjs');
require('node:vm').runInNewContext(require('node:fs').readFileSync(builder,'utf8'),{
  module:portable,__dirname,require:name=>name==='node:fs' ? {existsSync:()=>false} : require(name)
});
for (const {archiveSpeechRows} of [portable.exports,require(builder)]) {
  const list=[
    {...make('r1',0,1,'첫 번째'),speaker:office},
    {...make('r2',1,2,'공식 기록'),source:'minutes_aligned',speaker:'위원장',flags:['repetition']},
    {...make('r3',2,3,'직책 확인'),speakerConfirmed:true,speaker:office,flags:['mixed']},
    {...make('r4',3,4,'질의합니다.'),speaker:{...speaker,method:'단독 화면 명패·DB 대조 기반 질의 턴 · 질의 표현 일치'}},
    {...make('r5',4,5,'질의합니다.'),speaker:{...speaker,method:'명패 시각 대응 관측과 의원이름 불일치'}},
    {...make('r6',5,6,'생략합니다.'),speaker,flags:['repetition']}
  ];
  const rows=archiveSpeechRows({minutes:{cues:list},mixedCues:new Set()});
  assert.deepEqual(Array.from(rows,r=>[r.speaker,!!r.preserveText,!!r.preserveSpeaker]),[
    ['과장',false,false],['위원장',true,true],['담당자 과장',false,true],
    ['김건우 의원',false,true],['김건우 의원',false,false]
  ]);
}
console.log('PASS: archive and standalone exports honor official text and direct speaker proof');
const same={...make('first',1,3,'같은 구간입니다.'),speaker};
const overlap=f.speechRows({archive:{cues:[same,{...same,id:'again',source:'minutes_aligned'}]}});
assert.equal(overlap.length,1);
assert.ok(overlap[0].preserveText && overlap[0].preserveSpeaker);
assert.equal(f.speechRows({archive:{cues:[same,{...same,id:'manual'}]},edit:cue=>cue.id==='manual'?{text:same.text}:{}}).length,2);
