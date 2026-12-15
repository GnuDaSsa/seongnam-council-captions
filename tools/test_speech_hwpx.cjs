'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const window={};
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