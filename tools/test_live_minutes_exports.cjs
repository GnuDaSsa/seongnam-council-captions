const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const output = require('../dist/exports.js');
const {archiveLines,loadExporter} = require('./build_caption_archive.cjs');

function hwpxEntries(bytes) {
  const files = new Map();
  let pos = 0;
  while (bytes.readUInt32LE(pos) === 0x04034b50) {
    const nameLength = bytes.readUInt16LE(pos+26);
    const start = pos+30+nameLength+bytes.readUInt16LE(pos+28);
    const end = start+bytes.readUInt32LE(pos+18);
    files.set(bytes.toString('utf8',pos+30,pos+30+nameLength),bytes.toString('utf8',start,end));
    pos=end;
  }
  return files;
}

test('clock-labels use an absolute observation, including local midnight and browser millisecond timestamps',()=>{
  assert.equal(output.liveTime('2026-11-26T03:19:13.987Z'),'12:19:13');
  assert.equal(output.liveTime(Date.parse('2026-11-25T15:00:00Z')),'00:00:00');
  assert.equal(output.liveTime('2026-11-26T00:00:01+09:00'),'00:00:01');
  for (const absent of [null,undefined,'',NaN,'02:02:39','2026-11-26T12:19:13','2026-11-26']) {
    assert.equal(output.liveTime(absent),'시각 미확인');
  }
});

test('live TXT and each HWPX paragraph render the same single lines; VOD retains playback time',async()=>{
  const cue={id:'15',start:7359,end:7362,observedAt:'2026-11-26T03:19:13Z',
    text:'네, 알겠습니다.\n 적극적으로 대응하도록 하겠습니다.', speaker:'발언자 미확인',status:'AI 전사 · 미검토'};
  const m={timeBasis:'observedAt',segments:[cue,{...cue,observedAt:null,text:'편집한\r\n발언',confirmedSpeaker:'김 위원'}]};
  const lines=['[12:19:13] 네, 알겠습니다. 적극적으로 대응하도록 하겠습니다.','[시각 미확인] 김 위원: 편집한 발언'];
  const txt=output.minutesText(m);
  assert.deepEqual(txt.split('발언 기록\n')[1].split('\n'),lines);
  const files=hwpxEntries(Buffer.from(await output.minutesHwpx(m).arrayBuffer()));
  assert.equal(files.get('Preview/PrvText.txt'),txt);
  const paragraphs=Array.from(files.get('Contents/section0.xml').matchAll(/<hp:t>([^<]*)<\/hp:t>/g),m=>m[1]);
  assert.deepEqual(paragraphs.slice(-2),lines);
  assert.match(output.vtt(m),/02:02:39\.000 --> 02:02:42\.000/);
  assert.match(output.minutesText({segments:[cue]}),/\[02:02:39 ~ 02:02:42\]/);
});

test('archive builder uses the same lines without publishing any files',()=>{
  const at='2026-11-26T03:19:13.456Z';
  const record={minutes:{cues:[{observedAt:at,start:7359,end:7362,text:'첫 줄\n둘째 줄',rawText:'원문',flags:['number']}],gaps:[]},
    metadata:{firstCapturedAt:at,lastCapturedAt:at,snapshotAt:at,cueCount:1,gapCount:0}};
  const api=loadExporter();
  const lines=archiveLines(record,api.liveLine);
  assert.deepEqual(lines.slice(lines.indexOf('발언 기록 · 한국시간')+1),['[12:19:13] 첫 줄 둘째 줄']);
});

test('archive download buttons honor staff edits for the requested meeting and suppress unconfirmed labels',async()=>{
  const at='2026-11-26T03:19:13Z';
  const meeting={id:'2857',title:'경제환경위원회',scheduledAt:at,lastCapturedAt:at,status:'ended'};
  const cues=[{id:'a',observedAt:at,start:7359,end:7362,text:'이전 전사',flags:['name']},
    {id:'b',observedAt:null,text:'자원수란과 소관팀장을 소개합니다.',flags:[],speaker:{name:'추정 후보'}}];
  const storage=new Map([['council-live-minutes:2857:a','편집한\n발언'],['council-live-minutes:2857:a:meta','{"speaker":"김 위원"}'],
    ['council-live-minutes:2858:b','다른 회의 편집']]);
  const nodes=new Map();let captured;
  const document={getElementById(id) {if (!nodes.has(id)) nodes.set(id,{addEventListener(k,fn){this[k]=fn;}});return nodes.get(id);},
    addEventListener(){},createElement:()=>({click(){},remove(){}}),body:{append(){}}};
  const context={window:{CouncilExports:output,CouncilMinutesFormat:require('../dist/minutes-format.js')},document,
    localStorage:{getItem:key=>storage.get(key)??null},fetch:async()=>({ok:true,json:async()=>({meeting,minutes:{cues}})}),
    Blob,URL:{createObjectURL(blob){captured=blob;return 'blob:test';}},setTimeout(){}};
  for (const file of ['live-minutes','archive-library']) vm.runInNewContext(fs.readFileSync(require.resolve('../dist/'+file+'.js'),'utf8'),context);
  for (const kind of ['txt','hwpx']) {
    const button={dataset:{archiveId:'2857',archiveKind:kind}};
    await nodes.get('archive-library-list').click({target:{closest:()=>button}});
    const content=kind==='txt' ? await captured.text() : hwpxEntries(Buffer.from(await captured.arrayBuffer())).get('Preview/PrvText.txt');
    assert.deepEqual(content.split('발언 기록 · 한국시간\n')[1].split('\n'),[
      '[12:19:13] 김 위원: 편집한 발언','[시각 미확인] 자원순환과 소관팀장을 소개합니다.'
    ]);
  }
  assert.equal(cues[1].text, '자원수란과 소관팀장을 소개합니다.');
});
