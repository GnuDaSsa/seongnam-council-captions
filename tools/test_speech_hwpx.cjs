'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const window={CouncilKoreanCorrections:require('../dist/korean-corrections.js'),
  CouncilLiveSpeaker:require('../dist/live-speaker.js')};
vm.runInNewContext(fs.readFileSync(require.resolve('../dist/exports.js'),'utf8'),
  {window,Blob,atob,TextEncoder,TextDecoder});
const {minutesHwpx,minutesText,vtt}=window.CouncilExports;

async function inspect(doc) {
  const blob=minutesHwpx(doc);
  assert.equal(blob.type,'application/hwp+zip');
  const data=Buffer.from(await blob.arrayBuffer()),files=new Map();
  for (let p=0;data.readUInt32LE(p)===0x04034b50;) {
    assert.equal(data.readUInt16LE(p+8),0);
    const len=data.readUInt32LE(p+18),n=data.readUInt16LE(p+26),extra=data.readUInt16LE(p+28);
    const name=data.toString('utf8',p+30,p+30+n);
    p+=30+n+extra;
    files.set(name,data.toString('utf8',p,p+len));
    p+=len;
  }
  assert.deepEqual([...files][0],['mimetype','application/hwp+zip']);
  return {body:files.get('Contents/section0.xml'),head:files.get('Contents/header.xml'),preview:files.get('Preview/PrvText.txt')};
}
const row=(speaker,text,start,end=start+4,extras={})=>({speaker,text,start,end,...extras});
test('HWPX contains only ordered speakers and speech; TXT and VTT keep their own views',async()=>{
  const doc={
    title:'중계 제목',minutesLines:['기존 TXT','이전 상세 내역'],
    segments:[{speaker:'일반 기록',text:'일반 자막',start:0,end:2}],
    speechRows:[row('김건우 의원','과장님, <신청 & 절차>는',0),row('김건우 의원','어떻게 됩니까?',4),
      row('과장','접수 후 안내드립니다.',8),row('김건우 의원','수집 시각: 원문도 보존합니까?',12)]
  };
  const before=JSON.stringify(doc),{body,head,preview}=await inspect(doc);
  assert.equal(JSON.stringify(doc),before);
  assert.equal(preview,'김건우 의원\t과장님, <신청 & 절차>는 어떻게 됩니까?\n과장\t접수 후 안내드립니다.\n김건우 의원\t수집 시각: 원문도 보존합니까?');
  assert.doesNotMatch(body,/중계 제목|기존 TXT|상세 내역|일반 자막|00:00/);
  assert.match(body,/&lt;신청 &amp; 절차&gt;는 어떻게 됩니까\?/u);
  assert.equal((body.match(/<hp:secPr /g)||[]).length,1);
  assert.equal((body.match(/<hp:tab /g)||[]).length,3);
  assert.equal((body.match(/김건우 의원/g)||[]).length,2);
  assert.match(head,/<hc:intent value="-\d+"/);
  for(const attr of ['charPr','paraPr']) {
    const used=Array.from(body.matchAll(new RegExp(attr+'IDRef="(\\d+)"','gu')),m=>m[1]);
    assert.ok(used.length>0);
    for (const id of new Set(used)) assert.ok(head.includes('<hh:'+attr+' id="'+id+'"'));
  }
  assert.equal(minutesText(doc),'기존 TXT\n이전 상세 내역');
  assert.match(vtt(doc),/일반 자막/);
});
test('unknown speakers, gaps, scene changes, reverse time and skipped cues never merge',async()=>{
  const speechRows=[row('과장','첫째.',0),row('과장','둘째.',4,8,{breakBefore:true}),
    row('과장','셋째.',24),row('과장','넷째.',6),row('과장','',10),row('과장','다섯째.',14),
    row('','본문 1',18),row('','본문 2',22),row('국장','감사합니다.',26,30,{observedAt:'2026-12-15T01:00:26Z'}),
    row('국장','다음입니다.',30,34,{observedAt:'2026-12-15T02:00:30Z'})];
  const result=await inspect({speechRows});
  assert.equal(result.preview.split('\n').length,9);
  assert.equal(result.preview.match(/발언자 미확인/g).length,2);
  assert.equal(result.preview.match(/과장/g).length,5);
  assert.equal(result.preview.match(/국장/g).length,2);
});
test('manual speaker, multi-line body, special characters and extended speech survive',async()=>{
  const body='예산 집행 계획을 말씀해 주시기 바랍니다. '.repeat(80).trim();
  const result=await inspect({segments:[row('직접 확인한 발언자 <가>','인식 원문: 이 내용도 발언입니다.\n'+body,0)]});
  assert.equal(result.preview,'직접 확인한 발언자 <가>\t인식 원문: 이 내용도 발언입니다.\n'+body);
  assert.match(result.body,/직접 확인한 발언자 &lt;가&gt;/);
  assert.equal((result.body.match(/말씀해 주시기 바랍니다/g)||[]).length,80);
  assert.ok((result.body.match(/<hp:p /g)||[]).length>2);
  const empty=await inspect({speechRows:[],minutesLines:['기타 자료']});
  assert.equal(empty.preview,'');
  assert.doesNotMatch(empty.body,/기타 자료/);
  assert.match(empty.body,/<hp:secPr /);
});

test('the shared archive builder uses spoken rows for HWPX without running a publisher',async()=>{
  const {archiveSpeechRows}=require('./build_caption_archive.cjs');
  const speakers=[{name:'조우현',role:'의원'},{name:'김가나',role:'미래산업과장'},{name:'이가나',role:'의원'}];
  const cues=speakers.map((speaker,i)=>({speaker,id:'c'+i,start:i*4,end:i*4+4,flags:[],text:'실제 발언 '+i,observedAt:new Date(1750100000000+i*4000).toISOString()}));
  const speechRows=archiveSpeechRows({minutes:{cues,gaps:[]},mixedCues:new Set(['c2'])});
  const doc=await inspect({minutesLines:['기록 c1'],speechRows});
  assert.equal(doc.preview,'조우현 의원\t실제 발언 0\n과장\t실제 발언 1\n발언자 미확인\t실제 발언 2');
  assert.doesNotMatch(doc.body,/기록 c1|김가나|이가나|미래산업과장/);
});
test('speech export suppresses isolated decoding prompts, stage markers and corrupted numeric loops only in automatic speech',async()=>{
  const speaker='과장';
  const lines=['첫 설명입니다.','의원, 위원장, 예산, 제3회 추가경정예산, 제3회의 발언입니다.',
    '다음 설명입니다.','제3회의 발언입니다.', '의장, 의원, 위원장, 성남시, 예산, 조례, 집행부.',
    '[박수]','(음악)','[SILENCE]','---','�', '1'+',000'.repeat(40),'기업'.repeat(7),'0몬 PT'];
  const source=lines.map((text,i)=>row(speaker,text,i*11,i*11+11));
  const original=JSON.stringify(source);
  const clean=await inspect({speechRows:source,minutesLines:['원문']});
  assert.equal(clean.preview,'과장\t첫 설명입니다.\n과장\t다음 설명입니다.');
  assert.doesNotMatch(clean.body,/위원장|음악|박수|SILENCE|기업기업|,000,000|�/u);
  assert.equal(JSON.stringify(source),original);
  const manual=await inspect({speechRows:source.map(r=>({...r,preserveText:true,breakBefore:true}))});
  assert.equal(manual.preview,lines.map(t=>speaker+'\t'+t).join('\n'));
  assert.equal((await inspect({segments:source.map(r=>({...r,breakBefore:true}))})).preview,manual.preview);
});
test('a prompt interrupted by real content, an edit, a speaker change, a cut or a time gap is not a glossary run',async()=>{
  const who='발언자 미확인', kept=['의원,','제3회','의원,'];
  const rows=kept.map((text,i)=>row(who,text,6*i,6*i+6));
  const noise=await inspect({speechRows:[...rows,row(who,'제3회 추가경정예산을 편성했습니다.',18)]});
  assert.equal(noise.preview,who+'\t제3회 추가경정예산을 편성했습니다.');
  for(const delta of [{breakBefore:true},{speaker:'질의자'},{text:'제3회 본회의입니다.'},{preserveText:true},{start:60,end:66}]) {
    const r=rows.map((item,i)=>i===1?{...item,...delta}:item);
    const doc=await inspect({speechRows:r});
    assert.equal(doc.preview.split('\n').length,3,JSON.stringify(delta));
  }
});
test('real responses, financial evidence, dissent, quotations, names and votes survive repetition',async()=>{
  const keep=['제3회 추가경정예산안','네.','예.','예.','없습니다.','반대합니다.','10억, 10억.','1,000,000,000원',
    '4명?','정부가','이는','의원','제3회','(박수) 본 안건을 처리하겠습니다.', '위원장, 의원, 예산을 논의했습니다.',
    '0원 PT','12억씩 세 건입니다. 12억씩 세 건입니다.', '제안에 반대하겠습니다. 제안에 반대하겠습니다.',
    '“지역경제에 기여합니다. 지역경제에 기여합니다.”', '정말로 그렇습니다. 정말로 그렇습니다.',
    '김가나 의원님, 김가나 의원님.', '담당 의원, 의원, 의원, 의원.', '찬성 9명, 반대 4명으로 가결되었습니다.'];
  const doc=await inspect({speechRows:keep.map((s,i)=>row('',s,i*3,i*3+3,{breakBefore:true}))});
  assert.equal(doc.preview,keep.map(s=>'발언자 미확인\t'+s).join('\n'));
});
test('an automatic loop is reduced in place; new information and boundaries are retained',async()=>{
  const formula='이 내용은 담당 부서에서 확인했습니다.';
  const key='관련 부서에서 자료를 제출하겠습니다.';
  const source=[row('국장','첫째입니다. '+formula+' '+formula+' 둘째입니다.',0),
    row('과장',key,4),row('과장',key,8),row('과장',key,12),row('과장',key,16),
    row('과장','확인 후 알려 드리겠습니다.',20),row('과장',key,24,28,{breakBefore:true}),
    row('과장',key,28,32,{preserveText:true}),row('국장',key,32)];
  const doc=await inspect({speechRows:source});
  assert.equal(doc.preview.split(formula).length-1,1);
  assert.equal(doc.preview.split(key).length-1,4);
  assert.match(doc.preview,/첫째입니다\. 이 내용은 담당 부서에서 확인했습니다\. 둘째입니다\./u);
  assert.match(doc.preview,/제출하겠습니다\.\n과장\t확인 후/u);
});

test('keep real quantities, procedural repeats, quotations and short answers even in a long automatic interval', async()=>{
  const keep=['0표 AI','0세 CT','0인 AI','0톤 CO','0주 AI','0몬 PT가 맞습니까?', '0점 PT', '정부가', '이는',
    '한 명 '.repeat(6).trim(),'동의'.repeat(6),'정회'.repeat(6),
    ...['세 명이 더 필요하다고 했습니다.','여러분 전원 동의하십니까?','열두 시에 속개하겠습니다.',
      '이의 있으신 분 계십니까?', '원안대로 처리하겠습니다.','집행하지 않겠습니다.'].map(s=>s+' '+s),
    '“정말로 용정률은 300% 맞습니까?”','《의원, 위원장, 예산, 제3회 추가경정예산, 제3회의 발언입니다.》',
    '원안이 아닙니다. - 300만 원입니다.'];
  const clean=await inspect({title:'예산결산특별위원회',speechRows:keep.map((text,i)=>row('',text,16*i,16*i+16,{breakBefore:true}))});
  assert.equal(clean.preview,keep.map(s=>'발언자 미확인\t'+s).join('\n'));
});
test('only clear isolated prompt fragments at confirmed boundaries and dangling dash placeholders',async()=>{
  const source=['이는','제3회의 발언입니다.','의원, 위원장, 예산, 제3회 추가경정예산, 제3회의 발언입니다.',
    '앞부분입니다. - - - 계속하겠습니다.','이는','다음 안건입니다.'].map((s,i)=>row('',s,i*16,i*16+16));
  const {prepareSpeechRows}=window.CouncilExports;
  const editable=r=>prepareSpeechRows({speechRows:r}).map(v=>v.text);
  assert.deepEqual(Array.from(editable(source)),['','','','앞부분입니다. 계속하겠습니다.','이는','다음 안건입니다.']);
  for(const first of [{preserveText:true},{end:1},{speaker:'의장'}])assert.equal(editable([{...source[0],...first},...source.slice(1)])[0],'이는');
  assert.equal(editable([source[0],{...source[1],breakBefore:true},...source.slice(2)])[0],'이는');
});
test('dated transcript timestamps distinguish sustained loops from unrelated identical speech',()=>{
  const text='관련 부서와 충분히 검토하겠습니다.';
  const rows=[1,6,11,16].map(captureSecond=>({text,speaker:'의원',captureSecond,breakBefore:true}));
  const kept=items=>window.CouncilExports.prepareSpeechRows({speechRows:items}).filter(r=>r.text).length;
  assert.equal(kept(rows),1);
  assert.equal(kept(rows.map((r,i)=>({...r,captureGap:i===2}))),4);
  assert.equal(kept(rows.map((r,i)=>({...r,captureSecond:r.captureSecond+(i>=2?20:0)}))),4);
});

test('a sustained rotating decoder loop is trimmed only across uninterrupted automatic fragments',()=>{
  const a='외부 기관의 검증을 거친 다음', b=a.split(' ');
  const lines=['사업비 100만 원을 외부 기관의 검증을 거친',...[4,0,2,3].map(offset=>[...b,...b,...b].slice(offset,offset+9).join(' ')),'의견을 듣겠습니다.'];
  const rows=lines.map((text,i)=>({text,speaker:'과장',start:5*i,end:5*i+5}));
  const result=items=>Array.from(window.CouncilExports.prepareSpeechRows({speechRows:items}),r=>r.text);
  assert.deepEqual(result(rows),[lines[0],'다음','','','','의견을 듣겠습니다.']);
  for(const delta of [{text:'전체 위원들이 동의하셨습니다.'},{text:'사업비는 1억 원입니다.'},{speaker:'국장'},
    {preserveText:true},{preserveSpeaker:true},{captureGap:true,breakBefore:true},{start:33,end:38}]){
    const revision=rows.map((r,i)=>i===3?{...r,...delta}:r);
    assert.deepEqual(result(revision),revision.map(r=>r.text));
  }
  const speech='외부 기관에서 매년 사업을 진행하고 있습니다.';
  const case2=lines.map((_,i)=>({speaker:'국장',text:speech,start:5*i,end:i*5+5,breakBefore:true}));
  assert.deepEqual(result(case2),case2.map(r=>r.text));
});
