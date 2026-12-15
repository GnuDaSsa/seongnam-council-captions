const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
class Element {
  constructor(tagName) { this.tagName=tagName; this.children=[]; this.handlers={}; this.dataset={}; this.scrollHeight=0; this.scrollTop=0; this.clientHeight=0; this.readyState=1; this.srcObject=null; }
  addEventListener(name, fn) {
    const previous=this.handlers[name];
    this.handlers[name]=previous ? (...args)=>{previous(...args); fn(...args);} : fn;
  }
  append(...items) { this.children.push(...items); }
  after(item) { if (item.id) ids.set(item.id,item); }
  replaceChildren(...items) { this.children=items; }
  querySelector() { return this.child ||= new Element(); }
  querySelectorAll(selector) {
    if (!selector.startsWith('button')) return [];
    return this.children.flatMap(child=>child.tagName==='button' ? [child] : child.querySelectorAll?.(selector) || []);
  }
  removeAttribute(key) { delete this[key]; }
  setAttribute(key,value) { this[key]=value; }
  scrollIntoView() { this.scrolled=(this.scrolled || 0)+1; }
  focus() { this.focused=true; }
  pause() {}
  load() {}
  play() { return Promise.resolve(); }
  canPlayType() { return 'maybe'; }
  captureStream() {}
  click() {}
  get allText() { return (this.textContent || '') + this.children.map(x => x.allText).join(''); }
}
const ids = new Map();
const el = id => { if (!ids.has(id)) ids.set(id,new Element()); return ids.get(id); };
const timers = new Map(); let timerId=0;
const calls=[]; const pending=[];
const meeting = (id,title='위원회'+id) => ({id,title,label:'감사',scheduledAt:'2020-01-01T00:00:00Z',endsAt:'2099-01-01T00:00:00Z',provider:'hls',source:'https://example.com',playlist:'https://example.com/a.m3u8',agenda:[]});
let scheduleData = {date:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()),sessionTitle:'session',schedule:'https://cast.sncouncil.go.kr/schedule/live_schedule.jsp',meetings:[meeting('2853','경제환경위원회'),meeting('2852')]};
let scheduleFail = false;
const response = data => ({ok:true,status:200,json:async()=>data});
const feed = (id,text,status='live') => ({meetingId:id,updatedAt:new Date().toISOString(),status,cues:[{id:'x',start:1,end:2,text,rawText:'원문',flags:['number','name']}]});
const location = {href:'https://example.test/?live=invalid'};
const documentEvents = new Map();
const removedIds = new Set(['live-meeting-select','live-caption-source','live-speaker-heading',
  'live-speaker-name','live-speaker-meta','live-speaker-visual','live-speaker-recent','live-nameplate-status',
  'caption-title','capture-stop','player-captions','live-speaker-filter','live-speaker-count','live-report-issues']);
const context = {
  document:{getElementById:id=>removedIds.has(id) ? null : el(id),createElement:tag=>new Element(tag),createTextNode:allText=>({allText}),
    addEventListener:(type,handler)=>documentEvents.set(type,handler),dispatchEvent:event=>documentEvents.get(event.type)?.(event)},
  CustomEvent:class { constructor(type,{detail}) { this.type=type; this.detail=detail; } },
  window:{CouncilTabCapture:{stop(){}},CouncilLiveMinutes:{select(){}}},
  navigator:{mediaDevices:{getDisplayMedia(){}}}, URL, Blob, Date, Intl, AbortController, AbortSignal, console, location,
  history:{replaceState(_a,_b,url){location.href=String(new URL(url,location.href))}},
  fetch(url) {
    calls.push(url);
    if (url.includes('/api/live/schedule')) return Promise.resolve(scheduleFail ? {ok:false,status:503} : response(scheduleData));
    return new Promise((resolve,reject)=>pending.push({url,resolve,reject}));
  },
  setTimeout(fn, delay) { const id=++timerId; timers.set(id,{fn,delay}); return id; },
  clearTimeout(id) { timers.delete(id); },
  CouncilExports:{minutesHwpx(data){context.exported=data; return new Blob(['test']);}}
};
vm.runInNewContext(fs.readFileSync('dist/asr/quality.js','utf8'),context);
context.window.CouncilQuality = context.CouncilQuality;
vm.runInNewContext(fs.readFileSync('dist/name-correction.js','utf8'),context);
vm.runInNewContext(fs.readFileSync('dist/korean-corrections.js','utf8'),context);
const nameEngine = context.window.CouncilNameCorrection;
const nameCalls = [];
context.window.CouncilNameCorrection = {correct(text, members, options) {
  nameCalls.push({text,members:Array.from(members),excludeNames:Array.from(options.excludeNames),preferredNames:Array.from(options.preferredNames)});
  return nameEngine.correct(text,members,options);
}};
context.window.CouncilLiveSpeaker = require('../dist/live-speaker.js');
context.window.CouncilMinutesFormat = require('../dist/minutes-format.js');
const officialVod='https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5403';
const priorSpeech={vodId:'5403',sourceUrl:officialVod,registeredOn:'2026-07-07',position:7229};
const {registeredVodHref}=context.window.CouncilLiveSpeaker;
assert.equal(registeredVodHref(priorSpeech),officialVod+'&position=7229');
assert.equal(registeredVodHref({...priorSpeech,sourceUrl:officialVod+'&position=0',position:71.44}),officialVod+'&position=71');
for (const sourceUrl of ['https://evil.example/vod/vod_view.jsp?pk_vod_no=5403',
  'https://cast.sncouncil.go.kr.evil.example/vod/vod_view.jsp?pk_vod_no=5403',
  officialVod+'&redirect=https://evil.example',officialVod+'&pk_vod_no=5403',officialVod+'#',officialVod+'&']) {
  assert.equal(registeredVodHref({...priorSpeech,sourceUrl}),'');
}
for (const update of [{vodId:'5418'},{position:-1},{position:Infinity},{position:86401},{position:'12'},
  {registeredOn:'2026-02-30'},{registeredOn:undefined}]) {
  assert.equal(registeredVodHref({...priorSpeech,...update}),'');
}
assert.equal(context.CouncilQuality.repeated('-그러니까요.'.repeat(41)),true);
assert.equal(context.CouncilQuality.repeated('이 제품은 '.repeat(80)),true);
assert.equal(context.CouncilQuality.repeated('네 네, 그렇습니다. 네 네, 알겠습니다.'),false);
assert.equal(context.CouncilQuality.repeated('사업은 중요합니다. 사업이 필요한 이유와 사업 추진 방향을 설명하겠습니다.'),false);
vm.runInNewContext(fs.readFileSync('dist/live.js','utf8'),context);
const flush = () => new Promise(resolve=>setImmediate(resolve));
async function settle() { for(let i=0;i<5;i++) await flush(); }
const committeeCards = () => el('live-committee-list').querySelectorAll('button');
const selectedCommittee = () => committeeCards().find(button=>button['aria-current']==='true')?.dataset.meetingId;
function chooseCommittee(id) {
  const card = committeeCards().find(button=>button.dataset.meetingId===id);
  assert.ok(card,'schedule includes committee '+id);
  card.handlers.click({button:0});
  assert.equal(selectedCommittee(),id);
  assert.equal(committeeCards().filter(button=>button['aria-current']==='true').length,1);
}
const recordUrl = () => new URL(el('live-record-link').href,location.href);
function chooseTrack(value) {
  assert.equal(recordUrl().searchParams.get('view'),value==='shared' ? 'shared' : null);
  let intercepted=false;
  el('live-record-link').handlers.click({button:0,preventDefault(){intercepted=true;}});
  assert.equal(intercepted,true);
  assert.equal(new URL(location.href).searchParams.get('view'),value==='shared' ? 'shared' : null);
}
const latestCaptionSpeaker = () => el('live-captions').children.findLast(line=>line.dataset?.liveCue)?.children[1].children[0].textContent;
async function archiveDownload() {
  const who = {name:'직원이름',role:'자원순환과장'};
  const data = {meeting:{...meeting('2895'),status:'ended',lastCapturedAt:'2026-12-15T01:00:00Z'},minutes:{cues:[
    {start:0,end:3,speaker:who,text:'수집 시각: 검토 필요 <안건> & 원문',rawText:'기계 인식 원문',flags:['number']},
    {start:3,end:4,text:'[음성 재확인]'},
    {start:4,end:7,speaker:who,speakerConfirmed:true,text:'두 번째 발언',flags:['low_confidence']},
    {start:7,end:10,speaker:who,text:'세 번째 발언',flags:['mixed']}
  ]}};
  const list = new Element(), downloads = [];
  const page = {document:{getElementById:id=>id==='archive-library-list' ? list : new Element(),
    createElement:()=>Object.assign(new Element(),{remove(){}}),body:new Element(),addEventListener(){}},
    fetch:async()=>response(data),window:{},setTimeout(){},URL:{createObjectURL(){return 'mock';}},Blob,Intl};
  vm.runInNewContext(fs.readFileSync('dist/archive-library.js','utf8'),page);
  Object.assign(page.window,{CouncilLiveSpeaker:require('../dist/live-speaker.js'),
    CouncilMinutesFormat:context.window.CouncilMinutesFormat,CouncilExports:{
      minutesHwpx(model){downloads.push(model); return new Blob(['fake']);},
      minutesText(model){downloads.push(model); return 'TXT';}
    }});
  for (const archiveKind of ['hwpx','txt']) {
    await list.handlers.click({target:{closest:()=>({dataset:{archiveId:'2895',archiveKind}})}});
  }
  const [hwpx,txt] = downloads;
  assert.deepEqual(hwpx.minutesLines,txt.minutesLines);
  assert.match(txt.minutesLines.join('\n'),/기계 인식 원문/);
  assert.ok(!('speechRows' in txt));
  assert.deepEqual(Array.from(hwpx.speechRows,row=>row.speaker),['과장','직원이름 자원순환과장','발언자 미확인']);
  assert.equal(hwpx.speechRows[0].text,data.minutes.cues[0].text);
  assert.equal(hwpx.speechRows[1].breakBefore,true);
}
async function run() {
  await archiveDownload();
  const markup = fs.readFileSync('dist/index.html','utf8');
  for (const id of removedIds) assert.ok(!markup.includes(`id="${id}"`),`${id} is absent from the live UI`);
  assert.match(markup,/<section class="caption-panel" aria-label="실시간 자막">/);
  assert.match(markup,/<button id="capture-start"[^>]*>자막 연결<\/button>/);
  await settle();
  assert.match(pending[0].url,/2853/,'invalid link uses economic committee');
  assert.deepEqual(committeeCards().map(card=>card.dataset.meetingId),['2853','2852']);
  assert.equal(selectedCommittee(),'2853');
  assert.equal(new URL(location.href).searchParams.get('view'),null);
  chooseTrack('shared');
  assert.equal(el('live-today').hidden,false); assert.equal(el('live-today').href,'https://cast.sncouncil.go.kr/schedule/live_schedule.jsp');
  const first=feed('2853','첫 번째');
  first.nameplateStatus={latest:{capturedAt:new Date().toISOString(),matchedMembers:[]},lastMatch:{capturedAt:new Date().toISOString(),matchedMembers:['테스트 의원']}};
  pending.shift().resolve(response(first));
  await settle();
  assert.match(el('live-captions').allText,/첫 번째/);
  assert.doesNotMatch(el('live-captions').allText,/테스트 의원/,'previous nameplate readings are not promoted to cue labels');
  assert.match(el('live-captions').allText,/숫자 확인, 이름 확인/);
  const timer=[...timers.entries()].find(([,t])=>t.delay===3000);
  assert.ok(timer,'next poll scheduled'); timers.delete(timer[0]); timer[1].fn();
  assert.match(pending[0].url,/2853/,'second poll uses selected generation');
  const old=pending.shift();
  chooseCommittee('2852');
  assert.equal(new URL(location.href).searchParams.get('view'),null);
  chooseTrack('shared');
  assert.match(pending[0].url,/2852/);
  const ended = feed('2852','새 회의','ended'); ended.updatedAt='2000-01-01T00:00:00Z';
  ended.nameplateStatus={latest:{capturedAt:new Date(Date.now()-600000).toISOString(),matchedMembers:[]},lastMatch:{capturedAt:new Date(Date.now()-300000).toISOString(),matchedMembers:['과거 의원']}};
  pending.shift().resolve(response(ended));
  await settle();
  assert.doesNotMatch(el('live-captions').allText,/과거 의원/,'historic nameplate remains evidence, not a cue label');
  old.resolve(response(feed('2853','늦은 이전 회의')));
  await settle();
  assert.match(el('live-captions').allText,/새 회의/);
  assert.doesNotMatch(el('live-captions').allText,/늦은 이전 회의/);
  assert.equal(el('caption-status').textContent,'공유 자막 제공 종료');
  el('live-save').onclick();
  assert.match(context.exported.segments[0].text,/검토 필요: 숫자 확인, 이름 확인/);
  assert.match(context.exported.segments[0].text,/인식 원문: 원문/);
  assert.equal(context.exported.segments[0].end,2);
  assert.equal(context.exported.speechRows[0].speaker,'발언자 미확인');
  assert.equal(context.exported.speechRows[0].text,'새 회의');
  const next=[...timers.entries()].find(([,t])=>t.delay===3000); timers.delete(next[0]); next[1].fn();
  const noisy=feed('2852','-그러니까요.'.repeat(41)); noisy.cues[0].rawText=noisy.cues[0].text;
  pending.shift().resolve(response(noisy)); await settle();
  assert.match(el('live-captions').allText,/반복 오류/);
  el('live-save').onclick();
  assert.match(context.exported.segments[0].text,/재확인 필요/);
  assert.doesNotMatch(context.exported.segments[0].text,/그러니까요/);
  assert.equal(context.exported.speechRows.length,0);
  for (const [id,timer] of [...timers.entries()].filter(([,t])=>t.delay===3000)) { timers.delete(id); timer.fn(); }
  const publicCue=require('./garum_public_fixture.json').find(item=>item.meetingId==='2852').text;
  const observed=feed('2852',publicCue); observed.cues[0].rawText=publicCue; observed.cues[0].flags=[];
  pending.shift().resolve(response(observed)); await settle();
  assert.match(el('live-captions').allText,/갈음하겠습니다/);
  assert.match(el('live-captions').allText,/문맥 교정됨/);
  assert.match(el('live-captions').allText,/가름하겠습니다/);
  el('live-save').onclick();
  assert.match(context.exported.segments[0].text,/갈음하겠습니다/);
  assert.match(context.exported.segments[0].text,/인식 원문:.*가름하겠습니다/);
  for (const [id,timer] of [...timers.entries()].filter(([,t])=>t.delay===3000)) { timers.delete(id); timer.fn(); }
  const speakerFeed=feed('2852','발언 내용');
  speakerFeed.cues[0].speaker={name:'정연화',role:'위원',confidence:'low',method:'호명 단서',evidence:['x'],
    registeredVodReference:priorSpeech};
  speakerFeed.cues.push({...speakerFeed.cues[0]});
  pending.shift().resolve(response(speakerFeed)); await settle();
  assert.match(el('live-captions').allText,/정연화 위원 · 추정/);
  location.href='https://example.test/?live=2852&cue=x';
  chooseCommittee('2852');
  assert.equal(new URL(location.href).searchParams.get('cue'),'x');
  assert.equal(el('live-speaker-history').open,true);
  el('live-speaker-history').handlers.toggle();
  for (let i=pending.length-1;i>=0;i--) {
    if (pending[i].url.includes('/api/live/minutes?'))
      pending.splice(i,1)[0].resolve(response({meetingId:'2852',speakerAttributionApplied:true,cues:speakerFeed.cues}));
    else if (pending[i].url.includes('/api/live/nameplates?'))
      pending.splice(i,1)[0].resolve(response({meetingId:'2852',observations:[]}));
  }
  await settle();
  assert.equal((el('live-speaker-history-list').allText.match(/발언자 근거 영상/g)||[]).length,1);
  el('live-speaker-history').open=false;
  el('live-speaker-history').handlers.toggle();
  for (let i=pending.length-1;i>=0;i--) if (/\/api\/live\/(minutes|nameplates)/.test(pending[i].url)) pending.splice(i,1);
  assert.match(el('live-captions').allText,/정연화/);
  assert.match(el('live-captions').allText,/발언자 추정 근거/);
  assert.match(el('live-captions').allText,/호명 단서/);
  assert.equal((el('live-captions').allText.match(/정연화 위원 · 추정/g)||[]).length,1);
  const [,content]=el('live-captions').children[0].children;
  const [proofLink]=content.children.find(child=>child.className==='cue-speaker-evidence').children.filter(child=>child.href);
  assert.equal(proofLink.href,officialVod+'&position=7229');
  assert.equal(proofLink.textContent,'발언자 근거 영상');
  assert.equal(proofLink.target,'_blank');
  assert.equal(proofLink.rel,'noopener noreferrer');
  assert.equal((el('live-captions').allText.match(/발언자 근거 영상/g)||[]).length,1);
  el('live-save').onclick();
  assert.equal(context.exported.segments.length,1);
  assert.equal(context.exported.segments[0].speaker,'정연화 위원 · 추정');
  assert.equal(context.exported.speechRows[0].speaker,'정연화 위원');
  for (const [id,timer] of [...timers.entries()].filter(([,t])=>t.delay===3000)) { timers.delete(id); timer.fn(); }
  const changedSpeaker=feed('2852','발언 내용');
  changedSpeaker.cues[0].speaker={name:'김정아',role:'과장',confidence:'medium',method:'self_intro',evidence:['x'],
    registeredVodReference:{...priorSpeech,sourceUrl:officialVod+'&redirect=https://evil.example'}};
  pending.shift().resolve(response(changedSpeaker)); await settle();
  assert.equal(latestCaptionSpeaker(),'과장');
  assert.doesNotMatch(el('live-captions').allText,/김정아|실명 미확인/);
  el('live-save').onclick();
  assert.equal(context.exported.segments[0].speaker,'과장');
  assert.equal(context.exported.speechRows[0].speaker,'과장');
  assert.doesNotMatch(el('live-captions').allText,/정연화/);
  assert.doesNotMatch(el('live-captions').allText,/발언자 근거 영상/);
  for (const [id,timer] of [...timers.entries()].filter(([,t])=>t.delay===3000)) { timers.delete(id); timer.fn(); }
  const roleOnly=feed('2852','환경정책 과장입니다.');
  roleOnly.cues[0].speaker={name:'',role:'환경정책 과장',method:'직책 자기소개',evidence:['x']};
  pending.shift().resolve(response(roleOnly)); await settle();
  assert.equal(latestCaptionSpeaker(),'과장');
  assert.match(el('live-captions').allText,/환경정책 과장입니다/,'keep department wording in the speech itself');
  for (const [id,timer] of [...timers.entries()].filter(([,t])=>t.delay===3000)) { timers.delete(id); timer.fn(); }
  const cleared=feed('2852','발언 내용','interrupted'); cleared.updatedAt='2000-01-01T00:00:00Z';
  pending.shift().resolve(response(cleared)); await settle();
  assert.match(el('live-captions').allText,/발언자 미확인/);
  assert.doesNotMatch(el('live-captions').allText,/김정아|현재 발언/);
  assert.match(el('caption-status').textContent,/중단/);
  let localOptions, tabPrompts=0;
  const attributionCalls=[];
  const liveSpeaker = context.window.CouncilLiveSpeaker;
  context.window.CouncilLiveSpeaker={attribute(selected, cues, observations, gaps) {
    attributionCalls.push({cues,observations,gaps});
    const candidates=liveSpeaker.attribute(selected,cues,observations,gaps);
    const playerCue=cues.find(cue=>cue.text==='영상 발언');
    if (playerCue) candidates[playerCue.id]={name:'박정민',role:'의원',confidence:'low',method:'자기소개 단서',evidence:[playerCue.id]};
    return candidates;
  }};
  context.window.CouncilTabCapture={
    async startPlayer(options) { localOptions=options; },
    async start(options) {
      localOptions=options;
      if (++tabPrompts===1) {
        options.onEnd();
        throw Object.assign(new Error('Permission denied'),{name:'NotAllowedError'});
      }
    },
    stop() { localOptions.onEnd(); }
  };
  el('live-video').paused=false;
  chooseTrack('personal');
  await settle();
  assert.ok(localOptions,'starting embedded playback automatically starts personal capture');
  assert.equal(el('capture-start').hidden,true);
  await el('capture-start').onclick();
  assert.equal(tabPrompts,0,'normal embedded playback never asks for a sharing permission');
  localOptions.onStatus('Whisper Small 모델 준비 중 · 25 / 249 MB');
  assert.equal(el('caption-status').hidden,false,'model load progress remains visible');
  assert.match(el('caption-status').textContent,/음성 인식 모델 준비 중.*25/);
  assert.doesNotMatch(el('caption-status').textContent,/Whisper Small/);
  assert.equal(el('capture-start').hidden,true,'non-terminal status does not expose a fallback');
  localOptions.onStatus('Whisper Small로 방송 음성을 듣고 있습니다.');
  assert.equal(el('caption-status').hidden,true,'healthy recognition needs no status banner');
  localOptions.onStatus('음성 인식이 밀려 일부 구간을 건너뜁니다.');
  assert.equal(el('caption-status').hidden,false,'a real dropped-audio warning remains visible');
  localOptions.onCue({text:'영상 발언',start:0,end:1,observedAt:Date.now()});
  assert.match(el('caption-status').textContent,/일부 구간을 건너뜁니다/,'new captions cannot retract a missed-audio warning');
  localOptions.onStatus('Whisper Small로 방송 음성을 듣고 있습니다.');
  assert.equal(el('caption-status').hidden,false,'routine status cannot hide an ongoing warning');
  assert.equal(attributionCalls.length,1);
  assert.equal(attributionCalls[0].cues[0].capture,'player');
  assert.match(el('live-captions').allText,/박정민 의원 · 자기소개 단서 · 추정/);
  el('live-save').onclick();
  assert.equal(context.exported.segments[0].speaker,'박정민 의원 · 자기소개 단서 · 추정');
  assert.equal(context.exported.speechRows[0].speaker,'박정민 의원');
  localOptions.onEnd('영상 소리가 끊겼습니다.');
  assert.equal(el('capture-start').hidden,false,'a terminal embedded capture error exposes the connection action');
  assert.match(el('caption-status').textContent,/영상 소리가 끊겼습니다/);
  await el('capture-start').onclick();
  assert.equal(el('capture-start').hidden,false,'permission denial leaves the connection action available');
  assert.match(el('caption-status').textContent,/공유가 허용되지 않았습니다/);
  await el('capture-start').onclick();
  assert.equal(tabPrompts,2);
  assert.equal(el('capture-start').hidden,true,'active tab capture also hides the connection action');
  const tabWall=Date.now()+5000;
  localOptions.onCue({text:'다른 탭 발언',start:0,end:1,observedAt:tabWall});
  assert.equal(attributionCalls.length,2);
  assert.equal(attributionCalls.at(-1).cues.at(-1).capture,'tab');
  assert.equal(attributionCalls.at(-1).observations.length,0,'tab audio sends no OCR observations');
  assert.equal(latestCaptionSpeaker(),'발언자 미확인');
  assert.match(el('live-captions').allText,/박정민/);
  assert.match(el('live-captions').allText,/다른 탭 발언/);
  assert.match(el('live-captions').allText,/발언자 미확인/);
  el('live-save').onclick();
  assert.equal(context.exported.segments.at(-1).speaker,'발언자 미확인');
  localOptions.onGap({start:1,end:2,observedAt:tabWall+1000,reason:'test-gap'});
  localOptions.onCue({text:'조우현 의원님 질의해 주십시오.',start:2,end:6,observedAt:tabWall+2000});
  localOptions.onCue({text:'조우현 의원입니다. 과장님, 예산 내역을 설명해 주세요.',start:6,end:10,observedAt:tabWall+6000});
  assert.doesNotMatch(latestCaptionSpeaker(),/조우현/);
  assert.equal(attributionCalls.at(-1).gaps[0].reason,'test-gap');
  scheduleData = {...scheduleData,meetings:scheduleData.meetings.map(item=>
    item.id==='2852' ? {...item,members:['조우현']} : item)};
  const callsBeforeRoster=attributionCalls.length;
  await refresh();
  assert.equal(attributionCalls.length,callsBeforeRoster+1,'roster arrival reattributes previously received captions');
  assert.equal(attributionCalls.at(-1).observations.length,0);
  assert.match(latestCaptionSpeaker(),/조우현 의원.*추정/);
  el('live-save').onclick();
  assert.match(context.exported.segments.at(-1).speaker,/조우현 의원.*추정/);
  assert.equal(context.exported.speechRows.at(-2).breakBefore,true);
  const endedTab = localOptions;
  chooseTrack('shared');
  endedTab.onCue({text:'늦게 도착한 탭 발언',start:2,end:3,observedAt:Date.now()});
  assert.doesNotMatch(el('live-captions').allText,/늦게 도착한 탭 발언/);
  assert.equal(el('capture-start').hidden,true);
  let nativeStarts=0;
  context.window.CouncilTabCapture.startPlayer = async options => {
    localOptions=options;
    ++nativeStarts;
    if (nativeStarts===2) return;
    options.onEnd();
    if (nativeStarts===4) throw Error('영상 오디오 트랙 없음');
    throw Object.assign(Error('사용자 입력이 필요합니다.'),{code:'audio-activation-required'});
  };
  chooseTrack('personal'); await settle();
  assert.equal(el('capture-start').hidden,false,'native activation is a retryable startup failure');
  await el('capture-start').onclick();
  assert.equal(nativeStarts,2,'click retries direct video audio when activation alone was missing');
  assert.equal(tabPrompts,2,'native retry avoids the tab-sharing prompt');
  assert.equal(el('capture-start').hidden,true);
  chooseTrack('shared'); chooseTrack('personal'); await settle();
  await el('capture-start').onclick();
  assert.equal(nativeStarts,4);
  assert.equal(tabPrompts,2,'a failed native retry cannot request a tab without a new click');
  assert.equal(el('capture-start').hidden,false,'real no-audio exposes the permitted tab fallback');
  await el('capture-start').onclick();
  assert.equal(tabPrompts,3);
  chooseTrack('shared');
  el('live-history-first').handlers.click();
  const earlierMinutes=pending.findLast(item=>item.url.includes('minutes?meetingId=2852'));
  earlierMinutes.resolve(response({meetingId:'2852',gaps:[{start:'2026-12-15T00:00:10Z',end:'2026-12-15T00:00:11Z'}],cues:[
    {id:'earlier-call',start:2,end:6,text:'조우현 의원님 질의해 주십시오.'},
    {id:'earlier-intro',start:6,end:10,observedAt:'2026-12-15T00:00:06Z',text:'조우현 의원입니다. 과장님, 예산 내역을 설명해 주세요.'},
    {id:'stale-label',start:11,end:12,observedAt:'2026-12-15T00:00:11Z',text:'옛 원문 발언',speaker:{name:'옛이름',role:'의원'}}
  ]}));
  await settle();
  const earlierNameplates=pending.findLast(item=>item.url.includes('nameplates?meetingId=2852'));
  assert.ok(earlierNameplates,'unattributed shared archives can reuse archived OCR observations');
  earlierNameplates.resolve({ok:false,status:404,json:async()=>({})});
  await settle();
  assert.match(el('live-captions').allText,/조우현 의원.*추정/);
  assert.doesNotMatch(el('live-captions').allText,/옛이름/);
  el('live-save').onclick();
  assert.equal(context.exported.speechRows.find(row=>row.text==='옛 원문 발언').breakBefore,true);
  pending.splice(pending.indexOf(earlierMinutes),1);
  pending.splice(pending.indexOf(earlierNameplates),1);
  el('live-history-latest').handlers.click();
  const history=el('live-speaker-history'); history.open=true; history.handlers.toggle();
  const historyCall=pending.find(item=>item.url.includes('minutes?meetingId=2852'));
  const nameplateCall=pending.find(item=>item.url.includes('nameplates?meetingId=2852'));
  assert.ok(historyCall,'history fetches the archived minutes');
  assert.ok(nameplateCall,'history optionally fetches nameplate observations');
  let attributionArgs;
  const historicSpeaker={name:'조우현',role:'의원',method:'자기소개',evidence:['historic']};
  context.window.CouncilLiveSpeaker={attribute(...args) { attributionArgs=args; return {historic:historicSpeaker}; }};
  historyCall.resolve(response({meetingId:'2852',gaps:[{start:10,end:11}],cues:[
    {id:'historic',start:9,end:10,observedAt:new Date().toISOString(),text:'조우현 의원입니다.',rawText:'조우현 의원입니다.',flags:[]},
    {id:'retired',start:12,end:13,text:'원문 발언',speaker:{name:'옛이름',role:'의원'}},
  ]}));
  nameplateCall.resolve(response({meetingId:'2852',observations:[{capturedAt:new Date().toISOString(),matchedMembers:['조우현']}] }));
  await settle();
  assert.equal(attributionArgs[2].length,1,'archived OCR observations are passed to the speaker core');
  assert.equal(attributionArgs[3].length,1,'archived gaps are passed to the speaker core');
  assert.match(el('live-speaker-history-list').allText,/조우현 의원/);
  assert.doesNotMatch(el('live-speaker-history-list').allText,/옛이름/);
  assert.match(el('live-speaker-history-list').allText,/명패 판독\(발언자 확정 아님\)/);
  assert.match(el('live-speaker-history-status').textContent,/이 회의에서 추정한 발언 1건/);
  history.handlers.toggle(); const stale=pending.filter(item=>item.url.includes('minutes?meetingId=2852') || item.url.includes('nameplates?meetingId=2852'));
  chooseCommittee('2853');
  chooseTrack('shared');
  assert.equal(el('live-speaker-history-list').allText,'');
  for (const request of stale) request.resolve(response({meetingId:'2852',cues:[{id:'old',start:1,end:2,text:'old',speaker:{name:'옛이름'}}]}));
  await settle(); assert.doesNotMatch(el('live-speaker-history-list').allText,/옛이름/);
  const nextHistory=pending.find(item=>item.url.includes('minutes?meetingId=2853'));
  const nextNameplates=pending.find(item=>item.url.includes('nameplates?meetingId=2853'));
  nextHistory.resolve(response({meetingId:'2853',cues:[]})); await settle();
  nextNameplates?.resolve({ok:false,status:404,json:async()=>({})}); await settle();
  assert.match(el('live-speaker-history-status').textContent,/없습니다/);
  history.open=false;
  location.href='https://example.test/?live=2853&cue=unlabeled';
  chooseCommittee('2853');
  assert.equal(history.open,true,'deep link opens the archive');
  history.handlers.toggle();
  const deepMinutes=pending.filter(item=>item.url.includes('minutes?meetingId=2853')).at(-1);
  const deepNames=pending.filter(item=>item.url.includes('nameplates?meetingId=2853')).at(-1);
  deepMinutes.resolve(response({meetingId:'2853',cues:[{id:'unlabeled',start:11,end:12,text:'옛 원문 발언',rawText:'옛 원문 발언',flags:[]}]}));
  deepNames.resolve({ok:false,status:404,json:async()=>({})}); await settle();
  assert.match(el('live-speaker-history-list').allText,/옛 원문 발언/);
  assert.equal(el('live-speaker-history-list').children[0]['aria-current'],'true');
  assert.equal(el('live-speaker-history-list').children[0].scrolled,1);
  assert.match(el('live-speaker-history-list').allText,/발언자 미확인/);
  chooseCommittee('2852');
  assert.equal(new URL(location.href).searchParams.has('cue'),false,'meeting change clears cue');
  location.href='https://example.test/?live=2852&cue=missing';
  chooseCommittee('2852');
  const missingMinutes=pending.filter(item=>item.url.includes('minutes?meetingId=2852')).at(-1);
  const missingNames=pending.filter(item=>item.url.includes('nameplates?meetingId=2852')).at(-1);
  missingMinutes.resolve(response({meetingId:'2852',cues:[]}));
  missingNames.resolve({ok:false,status:404,json:async()=>({})}); await settle();
  assert.match(el('live-speaker-history-status').textContent,/요청한 자막을 찾을 수 없습니다/);
  location.href='https://example.test/?live=2852&speaker=recent&vod=5483';
  chooseCommittee('2852');
  const recentMinutes=pending.filter(item=>item.url.includes('minutes?meetingId=2852')).at(-1);
  const recentNames=pending.filter(item=>item.url.includes('nameplates?meetingId=2852')).at(-1);
  attributionArgs=undefined;
  recentMinutes.resolve(response({meetingId:'2852',speakerAttributionApplied:true,cues:[{id:'real-last',start:13,end:14,text:'자기소개',rawText:'원문 자기소개',flags:[],speaker:{name:'조우현',role:'의원'}}]}));
  recentNames.resolve({ok:false,status:404,json:async()=>({})}); await settle();
  assert.equal(new URL(location.href).searchParams.get('cue'),'real-last');
  assert.equal(new URL(location.href).searchParams.has('speaker'),false);
  assert.equal(el('live-speaker-history-list').children[0]['aria-current'],'true');
  assert.equal(el('live-speaker-history-list').children[0].scrolled,1);
  assert.match(el('live-speaker-history-list').allText,/원문 자기소개/);
  assert.equal(attributionArgs,undefined,'archive attribution from the server is used once');
  location.href='https://example.test/?live=2852&speaker=recent';
  chooseCommittee('2852');
  pending.filter(item=>item.url.includes('minutes?meetingId=2852')).at(-1).resolve(response({meetingId:'2852',cues:[]}));
  pending.filter(item=>item.url.includes('nameplates?meetingId=2852')).at(-1).resolve({ok:false,status:404,json:async()=>({})}); await settle();
  assert.match(el('live-speaker-history-status').textContent,/아직 이름이 추정된 발언이 없습니다/);
  async function refresh() { const timer=[...timers.entries()].find(([,t])=>t.delay===60000); assert.ok(timer); timers.delete(timer[0]); timer[1].fn(); await settle(); }
  assert.equal(el('live-session-title').textContent,'session');
  scheduleData = {...scheduleData, sessionTitle:'changed', meetings:[meeting('2852'),meeting('2853')]};
  await refresh(); assert.equal(selectedCommittee(),'2852');
  scheduleData = {...scheduleData, meetings:[]}; await refresh();
  assert.equal(el('live-source').hidden,true); assert.equal(el('live-captions').children.length,0);
  scheduleFail=true; await refresh(); assert.equal(el('live-committee-shelf').hidden,true);
  scheduleFail=false; scheduleData = {...scheduleData, meetings:[meeting('2853')]}; await refresh();
  assert.equal(selectedCommittee(),'2853');
  const saved = new Map();
  const storage = {getItem:key=>saved.get(key) ?? null,setItem:(key,value)=>saved.set(key,value)};
  context.localStorage = context.window.localStorage = storage;
  context.window.CouncilNameplateReview = require('../dist/nameplate-review.js');
  context.CouncilExports.minutesText = data=>{ context.exported=data; return (data.minutesLines || data.segments.map(segment=>segment.text)).join('\n'); };
  context.window.CouncilLiveSpeaker = {attribute() { return {}; }};
  const sessions = [];
  let active;
  function capture(kind,options) { active = options; sessions.push({kind,options}); }
  context.window.CouncilTabCapture = {
    startPlayer(options){ capture('player',options); },
    start(options){ capture('tab',options); },
    stop(){ if (active) { const closed = active; active = null; closed.onGap({start:12,end:13,observedAt:Date.now(),reason:'capture-stop'}); closed.onEnd(); } }
  };
  vm.runInNewContext(fs.readFileSync('dist/live-minutes.js','utf8'),context);
  el('live-minutes').hidden = true;
  const members = ['안광환','장일남','김옥수','서은경','정봉규','정연화','조우현'];
  const staffRoster = [{name:'장미라',role:'자원순환과장'}];
  const rawName = '서운경 의원님. 실장님. 네.';
  const cleanName = '서은경 의원님. 실장님. 네.';
  const four = [
    {...meeting('2860','경제환경위원회'), scheduledAt:'2020-01-02T00:00:00Z', agenda:['경제환경 예산안'],members,staffRoster},
    {...meeting('2861','행정교육위원회')},
    {...meeting('2862','문화복지체육위원회'),provider:'youtube',playlist:null,youtubeId:'abc',allExternal:true},
    {...meeting('schedule-'+scheduleData.date+'-4','도시건설위원회'),provider:null,playlist:null,allExternal:true}
  ];
  const wall = Date.now();
  const savedKey = JSON.stringify([Date.parse(four[0].scheduledAt),four[0].title]);
  const savedRecordKey = 'council-personal-live:'+savedKey;
  const reviewedKey = `council-personal-minutes:${savedKey}:prior-reviewed`;
  const oldCues = [
    {id:'prior-raw',stage:'draft',start:0,end:4,observedAt:new Date(wall-10000).toISOString(),text:'이전경량 오류',displayText:'이전 경량 오류'},
    {id:'prior-reviewed',stage:'draft',start:4,end:8,observedAt:new Date(wall-6000).toISOString(),text:'이전 속기 오류'}
  ];
  saved.set(savedRecordKey, JSON.stringify({cues:oldCues,gaps:[],origin:wall-10000,nextId:2}));
  saved.set(reviewedKey,'담당자가 정정한 이전 발언'); saved.set(reviewedKey+':explicit','1');
  scheduleData = {...scheduleData,meetings:four};
  await refresh();
  assert.deepEqual(committeeCards().map(card=>card.dataset.meetingId),four.map(item=>item.id));
  assert.equal(sessions.length,0,'loading a schedule never requests capture');
  const player = el('live-video');
  assert.equal(el('capture-start').hidden,true);
  player.handlers.error();
  assert.equal(el('capture-start').hidden,false,'a native media error offers connection before playing');
  player.paused = false; player.readyState = 3;
  player.handlers.playing();
  assert.equal(el('capture-start').hidden,true,'recovering native playback hides the fallback');
  assert.equal(sessions.length,1);
  assert.equal(sessions[0].kind,'player');
  assert.equal(active.quality,'shared-grade');
  assert.match(active.hints,/경제환경 예산안/);
  assert.doesNotMatch(active.hints,/장미라/,'staff names must not prime automatic speech');
  const direct = active;
  const cue = {id:'1',start:0,end:5,observedAt:wall,text:'임시 재확인 표시',rawText:rawName,flags:['segment_review']};
  direct.onCue(cue);
  assert.ok(el('live-captions').allText.includes(cleanName));
  assert.ok(el('live-captions').allText.includes(rawName),'live raw evidence remains visible');
  assert.equal(JSON.parse(saved.get(savedRecordKey)).cues.at(-1).rawText,rawName);
  assert.deepEqual(nameCalls.find(call=>call.text===rawName),{text:rawName,members,excludeNames:['장미라'],preferredNames:[]});
  assert.doesNotMatch(el('live-captions').allText,/이전 경량 오류|이전 속기 오류/);
  assert.equal(el('live-legacy-drafts').hidden,false);
  assert.match(el('live-legacy-drafts-label').textContent,/2건/);
  const earlyLabel = el('live-captions').children[0].children[0].title;
  el('minutes-open').onclick();
  assert.ok(el('minutes-preview').textContent.includes(cleanName));
  assert.ok(!el('minutes-preview').textContent.includes(rawName));
  assert.match(el('minutes-preview').textContent,/담당자가 정정한 이전 발언/);
  assert.doesNotMatch(el('minutes-preview').textContent,/이전 경량 오류|이전 속기 오류/);
  el('live-save').onclick();
  assert.equal(context.exported.segments.length,1);
  assert.ok(context.exported.segments[0].text.includes(cleanName));
  assert.equal(context.exported.speechRows.at(-1).text,cleanName);
  assert.ok(!context.exported.speechRows.some(row=>row.text.includes('이전 경량 오류')));
  assert.ok(context.exported.segments[0].text.includes(`인식 원문: ${rawName}`));
  el('local-save-txt').onclick();
  assert.ok(!('speechRows' in context.exported));
  assert.equal(context.exported.segments.length,1);
  assert.ok(context.exported.segments[0].text.includes(cleanName));
  el('minutes-hwpx').onclick();
  assert.ok(context.exported.minutesLines.join('\n').includes(cleanName));
  assert.deepEqual(Array.from(context.exported.speechRows,row=>row.text),['담당자가 정정한 이전 발언',cleanName]);
  const optIn = el('live-include-legacy-drafts');
  optIn.checked = true; optIn.handlers.change();
  assert.match(el('live-captions').allText,/이전 경량 오류.*이전 빠른 자막/);
  assert.match(el('minutes-preview').textContent,/이전 빠른 전사.*이전 경량 오류/);
  el('live-save').onclick();
  assert.equal(context.exported.segments.length,3);
  optIn.checked = false; optIn.handlers.change();
  el('minutes-edit').open = true; el('minutes-edit').handlers.toggle();
  const card = el('minutes-cues').children.at(-1), textarea = card.children[0].children[1];
  assert.equal(textarea.value,cleanName);
  assert.match(card.allText,/문맥 교정됨 · 원문 대조/);
  assert.ok(card.allText.includes(`원문: ${rawName}`));
  const manual = '검토하여 수정한 발언. 정봉구 의원님 질의해 주십시오.';
  textarea.value = manual; textarea.handlers.input(); textarea.handlers.change();
  assert.match(card.allText,/담당자 편집됨/);
  direct.onCorrection({id:'1',stage:'refined',text:'재인식한 안건 설명',rawText:'재인식한 안건 설명'});
  assert.equal(el('live-captions').children.length,1);
  assert.equal(el('live-captions').children[0].children[0].title,earlyLabel);
  assert.match(el('live-captions').allText,/재인식한 안건 설명/);
  assert.match(el('minutes-preview').textContent,/검토하여 수정한 발언/);
  assert.doesNotMatch(el('minutes-preview').textContent,/빠른 전사/);
  el('minutes-hwpx').onclick();
  assert.ok(context.exported.minutesLines.join('\n').includes(manual));
  assert.equal(context.exported.speechRows.at(-1).text,manual);
  el('live-save').onclick();
  assert.equal(context.exported.speechRows.at(-1).text,manual);
  el('minutes-txt').onclick();
  assert.ok(!('speechRows' in context.exported));
  assert.ok(context.exported.minutesLines.join('\n').includes(manual));
  assert.doesNotMatch(context.exported.minutesLines.join('\n'),/이전 경량 오류|이전 속기 오류/);
  assert.deepEqual(JSON.parse(saved.get(savedRecordKey)).cues.slice(0,2).map(item=>item.text),oldCues.map(item=>item.text));
  assert.equal(saved.get(reviewedKey),'담당자가 정정한 이전 발언');
  direct.onCue({id:'nope',start:5,end:6,observedAt:wall+5000,text:'폐기된 결과',rejected:true});
  assert.equal(el('live-captions').children.length,1);
  scheduleData = {...scheduleData,meetings:[{...four[0],agenda:['갱신된 안건']},...four.slice(1)]};
  await refresh();
  assert.equal(active,direct,'metadata updates preserve active player capture');
  assert.match(el('minutes-preview').textContent,/갱신된 안건/);
  scheduleFail = true; await refresh(); scheduleFail = false;
  assert.match(el('minutes-preview').textContent,/검토하여 수정한 발언/);

  optIn.checked = true; optIn.handlers.change();
  for (let index=1;index<four.length;index++) {
    const {id,title} = four[index];
    chooseCommittee(id);
    assert.equal(new URL(location.href).searchParams.get('view'),null);
    assert.equal(el('minutes-open').disabled,false);
    assert.equal(el('live-legacy-drafts').hidden,true);
    assert.equal(optIn.checked,false,'legacy draft opt-in applies only to the current meeting');
    if (index===1) {
      direct.onCue({...cue,text:'늦은 직접 재생 결과'});
      direct.onGap({start:20,end:22,observedAt:wall+20000,reason:'late'});
      assert.doesNotMatch(el('live-captions').allText,/늦은 직접 재생 결과/);
      player.handlers.playing();
      assert.equal(sessions.at(-1).kind,'player');
    } else {
      const count = sessions.length;
      if (index===2) assert.equal(el('live-inline-frame').hidden,false);
      player.handlers.playing();
      assert.equal(sessions.length,count,'external broadcasts wait for the Share button');
      assert.equal(el('capture-start').hidden,false);
      await el('capture-start').onclick();
      assert.equal(sessions.at(-1).kind,'tab');
    }
    assert.equal(active.quality,'shared-grade');
    assert.match(active.hints,new RegExp(title));
    active.onCue({id:'1',text:title+' 발언 기록',start:1,end:3,observedAt:wall+index*1000});
    assert.match(el('minutes-preview').textContent,new RegExp(title+' 발언 기록'));
    assert.doesNotMatch(el('minutes-preview').textContent,/검토하여 수정한 발언/);
    if (index>1) {
      assert.match(el('minutes-preview').textContent,/공유한 탭 오디오 포함 · 원본 미확인/);
      assert.match(el('minutes-preview').textContent,/공식 방송 안내  https:/);
      el('live-save').onclick();
      assert.match(context.exported.coverage,/공유한 탭 오디오 포함 · 원본 미확인/);
      assert.equal(context.exported.sourceLabel,'공식 방송 안내');
    }
  }
  chooseCommittee(four[0].id);
  assert.match(el('minutes-preview').textContent,/검토하여 수정한 발언/);
  assert.match(el('minutes-preview').textContent,/담당자가 정정한 이전 발언/);
  assert.doesNotMatch(el('minutes-preview').textContent,/이전 경량 오류|이전 속기 오류/);
  assert.match(el('minutes-status').textContent,/미수집·미인식 구간 1개/);
  assert.doesNotMatch(el('minutes-preview').textContent,/도시건설위원회 발언 기록/);
  el('minutes-close').onclick(); assert.equal(el('live-minutes').hidden,true);
  el('minutes-open').onclick(); assert.match(el('minutes-preview').textContent,/검토하여 수정한 발언/);
  player.handlers.playing();
  const started = sessions.length;
  chooseTrack('shared'); chooseTrack('personal');
  assert.equal(sessions.length,started+1,'switching back to personal resumes capture on a playing video');
  context.document.dispatchEvent(new context.CustomEvent('council:tabchange',{detail:{tab:'tab-vod'}}));
  assert.equal(active,null,'leaving the live tab releases the capture');
  assert.equal(el('capture-start').hidden,true);
  context.document.dispatchEvent(new context.CustomEvent('council:tabchange',{detail:{tab:'tab-live'}}));
  player.handlers.playing();
  assert.equal(sessions.length,started+2,'returning to the live tab resumes automatic capture');

  const ocrSessions = [], speakerInputs = [];
  context.window.CouncilLiveNameplates = {observe(options) {
    const entry = {options,stops:0};
    ocrSessions.push(entry);
    return ()=>entry.stops++;
  }};
  context.window.CouncilLiveSpeaker = {attribute(_meeting,cues,plates) {
    speakerInputs.push(Array.from(plates));
    const name = plates.at(-1)?.matchedMembers[0];
    return name && cues.length ? {[cues.at(-1).id]:{name,role:'위원',method:'화면 명패 단서'}} : {};
  }};
  const official = {
    ...meeting('2866','공식 위원회'),members,staffRoster,
    officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2866',
    playlist:'https://cast.sncouncil.go.kr:4443/live/ch2.sdp/playlist.m3u8'
  };
  player.canPlayType = ()=>'maybe';
  scheduleData = {...scheduleData,meetings:[official,four[1],four[2]]};
  await refresh();
  assert.equal(ocrSessions.length,0,'attached video alone does not start OCR');
  player.handlers.playing();
  assert.equal(ocrSessions.length,1);
  const firstOcr = ocrSessions[0], when = Date.now();
  player.getVideoPlaybackQuality=()=>({totalVideoFrames:16,droppedVideoFrames:0});
  context.document.hidden=true;
  documentEvents.get('visibilitychange')();
  assert.equal(firstOcr.stops,0,'an active official player can keep reading when its tab is hidden');
  context.document.hidden=false;
  documentEvents.get('visibilitychange')();
  assert.equal(ocrSessions.length,1,'focus changes must not create a second OCR worker');
  delete player.getVideoPlaybackQuality;
  const at = offset=>new Date(when+offset).toISOString();
  const observation = (offset,names,roles=[],split=false)=>({capturedAt:at(offset),matchedMembers:names,roles,split,usable:true});
  nameCalls.length = 0;
  firstOcr.options.onObservation(observation(1,['김옥수'],['과장'],true));
  assert.match(el('live-status').textContent,/명패.*김옥수 의원.*과장/,'display the desk as soon as the plate arrives, even with no transcript');
  firstOcr.options.onObservation(observation(2,['김옥수','정연화'],[],true));
  assert.doesNotMatch(el('live-status').textContent,/김옥수|정연화/,'two different members cannot be shown as one');
  active.onCue({id:'ocr-cue',start:0,end:5,text:rawName,observedAt:when});
  firstOcr.options.onObservation(observation(5,[],[],true));
  assert.equal(speakerInputs.at(-1).at(-1)?.split,true,'keep a split view even when neither desk label was legible');
  assert.equal(speakerInputs.at(-1).at(-1)?.boundary,true,'the view proves neither an identity nor a title');
  firstOcr.options.onObservation(observation(10,['김옥수'],['소통관'],true));
  assert.ok(nameCalls.every(call=>call.preferredNames.length===0),'split frames do not influence caption spelling');
  assert.equal(latestCaptionSpeaker(),'발언자 미확인');
  assert.equal(speakerInputs.at(-1).at(-1).matchedMembers.length,0,'a split name is visual context, not a speaker name');
  assert.deepEqual(Array.from(speakerInputs.at(-1).at(-1).roles),['소통관']);
  assert.equal(speakerInputs.at(-1).at(-1).personalPlate,true,'a role captured after the cue is sent for reevaluation');
  assert.match(el('nameplate-list').allText,/이름 김옥수.*직책 소통관.*분할 화면/);
  const ocrTextarea = el('minutes-cues').children.at(-1).children[0].children[1];
  ocrTextarea.value = '명패 판독 전에 수정한 발언'; ocrTextarea.handlers.input(); ocrTextarea.handlers.change();
  firstOcr.options.onObservation(observation(20,['정연화']));
  assert.deepEqual(nameCalls.filter(call=>call.text===rawName).at(-1).preferredNames,['정연화']);
  assert.ok(el('live-captions').allText.includes(cleanName),'the nameplate does not replace the stronger roster match');
  assert.deepEqual(Array.from(speakerInputs.at(-1)).flatMap(row=>row.matchedMembers),['정연화']);
  assert.match(latestCaptionSpeaker(),/정연화 위원 · 추정/);
  assert.match(el('minutes-preview').textContent,/명패 판독 전에 수정한 발언/);
  assert.doesNotMatch(el('minutes-preview').textContent,/정연화 위원/,'nameplates do not confirm the minutes speaker');
  firstOcr.options.onObservation({...observation(23,[]),sceneCut:true,interrupted:true});
  assert.equal(speakerInputs.at(-1).at(-1).sceneCut,true,'cut reaches attribution immediately');
  assert.doesNotMatch(el('live-status').textContent,/정연화|김옥수/,'cut immediately clears the desk names');
  firstOcr.options.onObservation(observation(22,['정연화']));
  assert.equal(latestCaptionSpeaker(),'발언자 미확인','late old OCR cannot restore the previous speaker');
  firstOcr.options.onObservation(observation(25,[]));
  assert.equal(latestCaptionSpeaker(),'발언자 미확인','an unreadable current frame clears the old inferred speaker');
  assert.equal(speakerInputs.at(-1).at(-1).matchedMembers.length,0,'a gap in visual evidence cuts off carry-over');
  assert.match(el('nameplate-list').allText,/정연화/,'the minutes retain the previous named frame');
  const speakerInput = el('minutes-cues').children.at(-1).children.flatMap(child=>child.children || [])
    .find(child=>child['aria-label']==='확인한 발언자');
  assert.ok(speakerInput);
  speakerInput.value='김옥수 의원';
  speakerInput.handlers.input();
  assert.match(latestCaptionSpeaker(),/김옥수 의원 · 확인/,'a reviewed name is reflected on the live caption');
  assert.match(el('minutes-preview').textContent,/김옥수 의원/);
  speakerInput.value='';
  speakerInput.handlers.input();
  assert.equal(latestCaptionSpeaker(),'발언자 미확인');

  firstOcr.options.onObservation(observation(30,['정연화']));
  assert.equal(el('live-captions').dataset.cameraPending,'true','OCR alone does not make the old caption current');
  assert.equal(latestCaptionSpeaker(),'발언자 미확인','a new plate cannot rewrite a mixed sentence');
  active.onCue({id:'new-desk',start:5,end:10,text:'이어서 질문하겠습니다.',observedAt:when+29});
  assert.equal(el('live-captions').dataset.cameraPending,undefined,'a fresh line ends the transition message');
  player.handlers.pause();
  assert.equal(firstOcr.stops,1);
  assert.doesNotMatch(el('live-status').textContent,/정연화|김옥수/,'pause clears the preview');
  assert.equal(speakerInputs.at(-1).at(-1).matchedMembers.length,0,'pausing after a name cuts off carry-over');
  player.handlers.playing();
  assert.equal(ocrSessions.length,2);
  const beforeStale=speakerInputs.length;
  firstOcr.options.onObservation(observation(45,['김옥수']));
  assert.equal(speakerInputs.length,beforeStale,'stale OCR callbacks do not reattribute captions');
  const secondOcr = ocrSessions[1];
  secondOcr.options.onObservation(observation(50,['김옥수']));
  assert.match(latestCaptionSpeaker(),/김옥수 위원 · 추정/);
  secondOcr.options.onError('화면 명패를 읽을 수 없습니다.');
  assert.equal(secondOcr.stops,1);
  assert.equal(latestCaptionSpeaker(),'발언자 미확인');
  assert.equal(speakerInputs.at(-1).at(-1).matchedMembers.length,0,'OCR failure cuts off carry-over');
  history.open=false;
  chooseTrack('shared');
  assert.equal(secondOcr.stops,1);
  const sharedFeed = feed(official.id,rawName);
  Object.assign(sharedFeed.cues[0],{observedAt:at(0),rawText:rawName});
  sharedFeed.nameplateStatus = {latest:{capturedAt:at(0),matchedMembers:['김옥수']}};
  pending.findLast(item=>item.url.includes('captions?meetingId='+official.id)).resolve(response(sharedFeed));
  await settle();
  secondOcr.options.onObservation(observation(40,['정연화']));
  assert.ok(el('live-captions').allText.includes(cleanName));
  assert.doesNotMatch(el('live-captions').allText,/정연화|김옥수/);
  assert.deepEqual(nameCalls.filter(call=>call.text===rawName).at(-1).preferredNames,['김옥수']);
  const sharedCue = Object.freeze({...sharedFeed.cues[0],flags:['segment_review'],text:'임시 재확인 표시'});
  pending.findLast(item=>item.url.includes('minutes?meetingId='+official.id)).resolve(response({meetingId:official.id,speakerAttributionApplied:true,cues:[sharedCue]}));
  await settle();
  const sharedCard = el('minutes-cues').children[0], sharedArea = sharedCard.children[0].children[1];
  assert.equal(sharedArea.value,cleanName,'shared minutes render before the nameplate fetch completes');
  sharedArea.value = manual; sharedArea.handlers.input(); sharedArea.handlers.change();
  nameCalls.length = 0;
  pending.findLast(item=>item.url.includes('nameplates?meetingId='+official.id)).resolve(response({meetingId:official.id,observations:[
    observation(20,['서은경']),observation(25,['명부외이름']),observation(5000,['정연화'])
  ]}));
  await settle();
  assert.deepEqual(nameCalls.filter(call=>call.text===rawName).at(-1).preferredNames,['서은경']);
  assert.equal(sharedCue.rawText,rawName);
  assert.equal(sharedArea.value,manual);
  assert.match(sharedCard.allText,/담당자 편집됨/);
  el('minutes-hwpx').onclick();
  assert.ok(context.exported.minutesLines.join('\n').includes(manual));
  assert.equal(context.exported.speechRows[0].text,manual);
  scheduleData = {...scheduleData,meetings:[{...official,members:['김옥수','정연화']},four[1],four[2]]};
  await refresh();
  assert.ok(!el('live-captions').allText.includes(cleanName),'shared captions update when the active meeting roster changes');
  assert.equal(sharedArea.value,manual);
  chooseTrack('personal');
  assert.equal(ocrSessions.length,3);
  chooseCommittee(four[1].id);
  assert.equal(ocrSessions[2].stops,1);
  ocrSessions[2].options.onObservation(observation(50,['정연화']));
  player.handlers.playing();
  assert.equal(ocrSessions.length,3,'an unverified HLS source cannot start OCR');
  assert.doesNotMatch(el('live-captions').allText,/정연화/);
  chooseCommittee(four[2].id);
  await el('capture-start').onclick();
  assert.equal(ocrSessions.length,3,'tab captures cannot start OCR');
  chooseCommittee(official.id);
  assert.equal(el('capture-start').hidden,true,'an available player does not offer tab capture');
  player.handlers.playing();
  assert.equal(sessions.at(-1).kind,'player');
  player.handlers.error();
  assert.equal(active,null,'player failure releases native capture before sharing a tab');
  assert.equal(el('capture-start').hidden,false);
  await el('capture-start').onclick();
  assert.equal(sessions.at(-1).kind,'tab');
  active.onCue({id:'tab-after-player',start:0,end:5,text:'공유 탭 발언',observedAt:when+1000});
  assert.equal(speakerInputs.at(-1).length,0,'tab capture does not reuse stored player OCR from the same meeting');
  const budget={...official,id:'2895',title:'예산결산특별위원회',members:[],staffRoster:[],
    officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2895',
    playlist:'https://cast.sncouncil.go.kr:4443/live/ch1.sdp/playlist.m3u8'};
  scheduleData={...scheduleData,meetings:[...scheduleData.meetings,budget]};
  await refresh();
  chooseCommittee(budget.id);
  const beforeRoster=ocrSessions.length;
  player.handlers.playing();
  const audio=active;
  assert.equal(ocrSessions.length,beforeRoster,'empty roster does not consume the OCR lease');
  assert.match(el('live-plate-state').textContent,/명단/);
  const applyMembers=async members=>{
    scheduleData={...scheduleData,meetings:scheduleData.meetings.map(item=>item.id===budget.id ? {...item,members} : item)};
    await refresh();
  };
  await applyMembers(['김가나']);
  assert.equal(ocrSessions.length,beforeRoster+1,'a late roster starts the reader on the current video');
  const oldReader=ocrSessions.at(-1);
  await applyMembers(['박다라']);
  assert.equal(oldReader.stops,1);
  assert.equal(ocrSessions.length,beforeRoster+2,'a changed roster replaces the active reader');
  assert.deepEqual([...ocrSessions.at(-1).options.meeting.members],['박다라']);
  oldReader.options.onError('늦은 오류');
  assert.equal(ocrSessions.at(-1).stops,0);
  ocrSessions.at(-1).options.onError('읽기 실패');
  assert.match(el('live-plate-state').textContent,/명패/);
  assert.equal(active,audio,'a reader failure and roster replacement leave audio capture intact');
  audio.onCue({id:'post-error',start:0,end:4,text:'오류 이후에도 이어지는 발언입니다.',observedAt:Date.now()});
  assert.match(el('live-captions').allText,/오류 이후에도/);
  assert.equal(latestCaptionSpeaker(),'발언자 미확인');
  context.window.CouncilLiveSpeaker = require('../dist/live-speaker.js');
  context.window.CouncilLiveNameplates = undefined;
  const discussion = {...meeting('2878','경제환경위원회'),
    officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2878',
    playlist:'https://cast.sncouncil.go.kr:4443/live/ch2.sdp/playlist.m3u8'};
  scheduleData = {...scheduleData,meetings:[...scheduleData.meetings, discussion]};
  await refresh();
  chooseCommittee(discussion.id);
  player.handlers.playing();
  assert.equal(sessions.at(-1).kind,'player');
  const voteCues = [
    ['15:28:43', '죄송합니다. 해외 방산 전시회 단체 참가지원 국회 업무비 여비 1950만 원 중 975만 원.'],
    ['15:28:59', '총 6건 10535만 원 삭감에 대하여 의견이 나눠져 있으므로 가구결정을 위한 표결의 폐결을 하도록 하겠습니다.'],
    ['15:29:15', '본사과만에 대하여 찬상하시는 의원님은 그수하여 주시기 바랍니다.']
  ];
  let firstVoteNode;
  for (const [index,[time,text]] of voteCues.entries()) {
    active.onCue({id:`vote-${index}`,start:index*16,end:(index+1)*16,stage:'refined',text,rawText:text,
      observedAt:Date.parse(`2026-12-07T${time}+09:00`)});
    firstVoteNode ??= el('live-captions').children[0];
    assert.equal(el('live-captions').children[0],firstVoteNode,'a new cue must not rebuild an unchanged earlier vote row');
  }
  const voteRows = el('live-captions').children;
  assert.deepEqual(voteRows.map(row=>row.children[0].textContent.match(/\d+/g).join(':')),voteCues.map(([time])=>time));
  const voteLabels = voteRows.map(row=>row.children[1].children[0].textContent);
  const chairRole = /^의사진행자(?: \(실명 미확인\))? · 추정$/;
  assert.equal(voteLabels[0],'발언자 미확인','reading a budget line is not procedural speaker evidence');
  for (const label of voteLabels.slice(1)) {
    assert.match(label,chairRole,'live voting language supplies a role but no name');
  }

  const cachedDiscussion = {...discussion,id:'2881',scheduledAt:'2020-01-03T00:00:00Z',members:['서은경']};
  const cacheKey = JSON.stringify([Date.parse(cachedDiscussion.scheduledAt),cachedDiscussion.title]);
  const cacheStorageKey = 'council-personal-live:'+cacheKey;
  const savedSpeaker = {name:'기록 보존',role:'의원'};
  const cachedRows = voteCues.map(([time,text],index)=>({
    id:`cached-${index}`,capture:'player',stage:'refined',start:index*16,end:(index+1)*16,text,rawText:text,
    observedAt:new Date(`2026-12-07T${time}+09:00`).toISOString()
  }));
  cachedRows[0].speaker = savedSpeaker;
  cachedRows.push({...cachedRows[1],id:'cached-edited',start:48,end:64,observedAt:'2026-12-07T06:29:31.000Z'});
  cachedRows.push({...cachedRows[2],id:'cached-tab',capture:'tab',start:64,end:80,observedAt:'2026-12-07T06:29:47.000Z'});
  cachedRows.push({...cachedRows[0],id:'cached-tab-other',capture:'tab',speaker:undefined,start:80,end:96,observedAt:'2026-12-07T06:30:03.000Z'});
  const selfIntro = '서은경 의원입니다.';
  const cachedNameCue = {...cachedRows[0],id:'cached-player-name',speaker:undefined,text:selfIntro,rawText:selfIntro,
    start:96,end:112,observedAt:'2026-12-07T06:30:19.000Z'};
  cachedRows.push(cachedNameCue);
  assert.equal(context.window.CouncilLiveSpeaker.attribute(cachedDiscussion,cachedRows)[cachedNameCue.id]?.name,'서은경',
    'the regular speaker engine recognizes this name before the restore policy limits what it fills');
  const editStorageKey = `council-personal-minutes:${cacheKey}:cached-edited:meta`;
  const savedEdit = JSON.stringify({speaker:'담당자 확인'});
  saved.set(editStorageKey,savedEdit);
  saved.set(cacheStorageKey,JSON.stringify({cues:cachedRows,gaps:[],origin:Date.parse(cachedRows[0].observedAt),nextId:cachedRows.length}));
  scheduleData = {...scheduleData,meetings:[...scheduleData.meetings, cachedDiscussion]};
  await refresh();
  const beforeRestore = sessions.length;
  chooseCommittee(cachedDiscussion.id);
  assert.equal(sessions.length,beforeRestore,'stored speaker labels are filled before any new capture');
  const restoredLabels = el('live-captions').children.map(row=>row.children[1].children[0].textContent);
  assert.match(restoredLabels[0],/^기록 보존 의원 · 추정$/);
  assert.match(restoredLabels[1],chairRole);
  assert.match(restoredLabels[2],chairRole);
  assert.equal(restoredLabels[3],'담당자 확인 · 확인','a manually confirmed speaker still takes priority');
  assert.match(restoredLabels[4],chairRole,'an explicit procedural role also backfills saved tab audio');
  assert.equal(restoredLabels[5],'발언자 미확인','ordinary saved tab audio does not get a speaker');
  assert.equal(restoredLabels[6],'발언자 미확인','reopening stored player audio does not infer a new name');
  const restored = JSON.parse(saved.get(cacheStorageKey)).cues;
  assert.deepEqual(restored[0].speaker,savedSpeaker);
  assert.equal(restored[1].speaker.role,'의사진행자');
  assert.equal(restored[4].speaker.basis,'committee-vote-procedure');
  assert.equal(saved.get(editStorageKey),savedEdit);
  el('live-save').onclick();
  assert.match(context.exported.segments[1].speaker,chairRole);
  {
    const afterCut={...cachedDiscussion,id:'2882',scheduledAt:'2020-01-04T00:00:00Z',members:['이군수','안극수']};
    const afterKey=JSON.stringify([Date.parse(afterCut.scheduledAt),afterCut.title]);
    const prior={name:'이군수',role:'의원',confidence:'low',method:'앞서 호명한 의원의 질의 추정'};
    const stamp=seconds=>new Date(Date.parse('2026-12-15T01:00:00Z')+seconds*1000).toISOString();
    const oldCues=[0,16,32,48,64].map((start,n)=>({...cachedRows[0],id:'old'+n,observedAt:stamp(start),
      text:'현재 검토 중인 사항입니다.',rawText:'현재 검토 중인 사항입니다.',start,end:start+16,speaker:prior,speakerConfirmed:n===2}));
    const plates=[1,17,22.2,27.4,33,38.2,43.4,49,54.2,59.4,65,70.2,75.4].map(at=>({
      capturedAt:stamp(at),matchedMembers:[at===70.2?'이군수':'안극수'],roles:[],split:false,usable:true}));
    const manualKey='council-personal-minutes:'+afterKey+':old3:meta';
    saved.set(manualKey,JSON.stringify({speaker:'직접 확인'}));
    saved.set('council-personal-live:'+afterKey,JSON.stringify({cues:oldCues,gaps:[],nameplates:plates,origin:Date.parse(stamp(0)),nextId:5}));
    scheduleData={...scheduleData,meetings:[...scheduleData.meetings,afterCut]};
    await refresh();
    chooseCommittee(afterCut.id);
    const past=el('live-captions').children.map(row=>row.children[1].children[0].textContent);
    assert.match(past[0],/이군수 의원/,'a single different frame does not alter prior records');
    assert.doesNotMatch(past[1],/이군수/,'consistent different solo plates prevent stale inherited names after refresh');
    assert.match(past[2],/이군수 의원 · 확인/,'a confirmed cue is immutable');
    assert.equal(past[3],'직접 확인 · 확인');
    assert.match(past[4],/이군수 의원/,'conflicting frames cannot revise earlier automatic labels');
    el('live-save').onclick();
    assert.doesNotMatch(context.exported.segments[1].speaker,/이군수/);
    assert.equal(context.exported.segments[3].speaker,'직접 확인 · 확인');
    assert.equal(context.exported.speechRows[2].speaker,'이군수 의원');
    assert.equal(context.exported.speechRows[3].speaker,'직접 확인');
    const legacy={...afterCut,id:'2883',scheduledAt:'2020-01-05T00:00:00Z',agenda:['제3회 추가경정예산안']};
    const key=JSON.stringify([Date.parse(legacy.scheduledAt),legacy.title]);
    const rows=['이군수 의원입니다.','안극수 의원님, 질의해 주십시오.','어떻게 준비하고 있습니까?',
      '내년에도 계속됩니까?', '앞서 말씀드렸습니다.'].map((text,i)=>({...oldCues[i],text,rawText:text,
        speaker:i===1 ? undefined : prior,speakerConfirmed:i===4}));
    saved.set('council-personal-minutes:'+key+':old3:meta',JSON.stringify({speaker:'직접 입력'}));
    saved.set('council-personal-live:'+key,JSON.stringify({cues:rows,gaps:[],nameplates:[],origin:Date.parse(stamp(0)),nextId:5}));
    scheduleData={...scheduleData,meetings:[...scheduleData.meetings,legacy]};
    await refresh();
    chooseCommittee(legacy.id);
    const labels=el('live-captions').children.map(row=>row.children[1].children[0].textContent);
    assert.match(labels[0],/이군수 의원/);
    assert.equal(labels[2],'발언자 미확인','a later direct invitation must veto a stale inherited speaker without a plate');
    assert.equal(labels[3],'직접 입력 · 확인');
    assert.match(labels[4],/이군수 의원 · 확인/);
    assert.equal(JSON.parse(saved.get('council-personal-live:'+key)).cues[2].speaker.name,'이군수','the view never rewrites the archived guess');
    el('live-save').onclick();
    assert.equal(context.exported.segments[2].speaker,'발언자 미확인');
    assert.equal(context.exported.speechRows[3].speaker,'직접 입력');
    assert.equal(context.exported.members.join(','),legacy.members.join(','));
    assert.equal(context.exported.agenda.join(','),legacy.agenda.join(','));
    const savedSplit={...afterCut,id:'2886',scheduledAt:'2020-01-06T00:00:00Z',members:['남가람','민나래']};
    const splitKey=JSON.stringify([Date.parse(savedSplit.scheduledAt),savedSplit.title]);
    const label={role:'질의자',name:'',method:'질의 표현 일치',confidence:'low'};
    const questions=[[0,5,'사업 평가를 하는 이유가 무엇일까요?'],[5,20,'어떤 절차가 필요하죠? 왜 별도로 하는 거죠? 사업자 선정에 필요한 조치죠.'],
      [20,35,'선정 기준에 동의하시죠? 과장님도 말씀해 주십시오. 이 사업의 대상은 누구입니까?'],
      [35,46,'저희가 사업 공모를 준비하고 있습니다.'],[46,51,'사업 평가를 하는 이유가 무엇일까요?']].map(
      ([start,end,text],i)=>({...cachedRows[0],id:'split-'+i,start,end,observedAt:stamp(start),text,rawText:text,
        speaker:i===2 ? label : undefined}));
    const observed=[2,6,11,17,23,30,46.15,51.35].map(t=>({capturedAt:stamp(t),matchedMembers:[2,6,23].includes(t)?[]:['남가람'],
      roles:['과장'],split:true,usable:false}));
    saved.set('council-personal-minutes:'+splitKey+':split-4:meta',JSON.stringify({speaker:'수동 확인'}));
    saved.set('council-personal-live:'+splitKey,JSON.stringify({cues:questions,gaps:[],nameplates:observed,origin:Date.parse(stamp(0)),nextId:5}));
    scheduleData={...scheduleData,meetings:[...scheduleData.meetings,savedSplit]};
    await refresh();
    chooseCommittee(savedSplit.id);
    const restoredSplit=el('live-captions').children.map(row=>row.children[1].children[0].textContent);
    for (const name of restoredSplit.slice(0,3)) assert.match(name,/남가람 의원 · 추정/,'restore a saved question once repeated split evidence is available');
    assert.doesNotMatch(restoredSplit[3],/남가람/,'no backfill on answers');
    assert.equal(restoredSplit[4],'수동 확인 · 확인');
    el('live-save').onclick();
    assert.equal(context.exported.speechRows.slice(0,3).map(r=>r.speaker).join('/'),'남가람 의원/남가람 의원/남가람 의원');
    assert.equal(context.exported.speechRows[4].speaker,'수동 확인');

    // A plate can be pushed completely out of view. Reconstruct roles from
    // the stored exchange even when the earlier player retained no plate.
    for (const withPlate of [false,true]) {
      const cachedExchange={...afterCut,id:withPlate?'2877':'2876',scheduledAt:withPlate?'2020-01-08T00:00:00Z':'2020-01-07T00:00:00Z'};
      const key=JSON.stringify([Date.parse(cachedExchange.scheduledAt),cachedExchange.title]);
      const rows=[[0,6,'4,500만 원이 날아갔어요.'],[6,14,'이 부분에 대해서 어떻게 생각해요? 행사 예산이 들어갔어요.'],
          [14,20,'그런데 다 사라졌습니다.'],[20,24,'어떻게 생각해?'],[24,32,'네, 저희가 관련 내용을 검토해서 별도로 보고드리겠습니다.'],
          [32,36,'어떻게 생각해요?']].map(([start,end,text],i)=>({...cachedRows[0],id:'exchange-'+i,
            start,end,observedAt:stamp(start),capture:'player',text,rawText:text,flags:i<2?['number']:[],speaker:undefined}));
      const visual=withPlate ? [1,6.2,11.4,16.6,21.8,27,32.2].map(s=>({capturedAt:stamp(s),matchedMembers:[],roles:['과장'],split:true,usable:false})) : [];
      saved.set('council-personal-minutes:'+key+':exchange-5:meta',JSON.stringify({speaker:'직접 확인'}));
      saved.set('council-personal-live:'+key,JSON.stringify({cues:rows,gaps:[],nameplates:visual,origin:Date.parse(stamp(0)),nextId:6}));
      scheduleData={...scheduleData,meetings:[...scheduleData.meetings,cachedExchange]};
      await refresh();chooseCommittee(cachedExchange.id);
      const display=el('live-captions').children.map(r=>r.children[1].children[0].textContent);
      assert.deepEqual(display.slice(0,4),Array(4).fill('질의자 · 추정'));
      assert.equal(display[4],withPlate?'과장':'답변자 · 추정');
      assert.equal(display[5],'직접 확인 · 확인');
      el('live-save').onclick();
      assert.equal(Array.from(context.exported.speechRows,r=>r.speaker).join('/'),'질의자/질의자/질의자/질의자/'+(withPlate?'과장':'답변자')+'/직접 확인');
    }
  }
  {
    const review={...official,id:'2998',title:'소관 안건 설명 위원회',
      officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2998'};
    let reader;
    context.window.CouncilLiveNameplates={observe(options){reader=options;return ()=>{};}};
    const engine=require('../dist/live-speaker.js'), beforeCut=[];
    context.window.CouncilLiveSpeaker={...engine,attribute(...args){
      if (args[4]?.before?.length) beforeCut.push({prior:args[4].before,current:args[1],member:args[4].memberConflicts,stop:args[4].conflicts});
      return engine.attribute(...args);
    }};
    scheduleData={...scheduleData,meetings:[...scheduleData.meetings,review]};
    await refresh();
    chooseCommittee(review.id);
    player.handlers.playing();
    const origin=Date.now(), utter=(n,text)=>active.onCue({id:'presentation-'+n,start:n*5,end:(n+1)*5,
      observedAt:origin+n*5000,text,rawText:text});
    const cut=n=>reader.onObservation({capturedAt:new Date(origin+n*1000).toISOString(),
      sceneCut:true,matchedMembers:[],roles:[],split:false});
    utter(0,'안녕하십니까? 기업육성국장 한가름입니다.');
    cut(5); cut(6);
    utter(1,'설명에 앞서 담당 과장을 소개해 드리겠습니다.');
    cut(10); cut(11);
    utter(2,'박보람 기업지원과장입니다.');
    assert.equal(latestCaptionSpeaker(),'국장','a closed shot can supply only a bounded, text-only list context');
    assert.equal(beforeCut.at(-1).current.length,1);
    assert.ok(beforeCut.at(-1).prior.every(cue=>!cue.speaker && !cue.id),'no prior identity or speaker evidence is shared');
    cut(15);
    utter(3,'안녕하십니까? 기업지원과장 박보람입니다.');
    assert.equal(latestCaptionSpeaker(),'과장','an independent introduction ends the list');
    utter(4,'설명에 앞서 담당 팀장을 소개하겠습니다.');
    cut(25);
    utter(5,'조하늘 지원팀장입니다.');
    assert.equal(latestCaptionSpeaker(),'과장');
    reader.onObservation({capturedAt:new Date(origin+26500).toISOString(),
      matchedMembers:[],roles:['위원장'],split:false,usable:false});
    assert.equal(latestCaptionSpeaker(),'발언자 미확인','a conflicting chair plate cannot promote the person being announced');
    // Cut just before the next cue so that 26.5s belongs to the closed shot.
    cut(29.9);
    utter(6,'나여름 기업육성팀장입니다.');
    assert.deepEqual(Array.from(beforeCut.at(-1).member),[origin+26500]);
    assert.deepEqual(Array.from(beforeCut.at(-1).stop),[]);
    assert.equal(latestCaptionSpeaker(),'발언자 미확인','do not restore the list under the next shot after a conflict');
    cut(35);
    utter(7,'안녕하십니까? 기업육성팀장 나여름입니다.');
    assert.equal(latestCaptionSpeaker(),'팀장','a new greeting can establish a fresh title');
  }
  {
    // Audio may arrive after the shot change, or before the matching sign.
    const m={...official,id:'2995',title:'지역사업특별위원회',members:['남가람','민나래'],
      officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2995'};
    let reader;
    context.window.CouncilLiveNameplates={observe(options){reader=options;return ()=>{};}};
    context.window.CouncilLiveSpeaker=require('../dist/live-speaker.js');
    scheduleData={...scheduleData,meetings:[...scheduleData.meetings,m]};
    await refresh();chooseCommittee(m.id);player.handlers.playing();
    const origin=Date.now()-26000;
    const utter=(part,start,end,text)=>active.onCue({id:'vote-turn-'+part,start,end,
      observedAt:origin+start*1000,text,rawText:text,flags:part==='floor'?['name']:[]});
    const observation=(s,data)=>reader.onObservation({capturedAt:new Date(origin+s*1000).toISOString(),
      split:true,usable:false,matchedMembers:[],roles:[],...data});
    const labels=()=>el('live-captions').children.map(r=>r.children[1].children[0].textContent);
    utter('close',0,6,'알겠습니다. 이상입니다. 수고하셨습니다.');
    observation(11.5,{sceneCut:true,split:false});
    utter('floor',6,12,'다른 의원님, 남가란 의원님 질의해 주십시오.');
    utter('ask',12,19,'의원은 그냥 국장님께 한 가지 부탁드리겠습니다.');
    assert.doesNotMatch(labels()[2],/남가람/,'no prior name without fresh visual corroboration');
    observation(13,{matchedMembers:['남가람'],roles:['국장','과장']});
    assert.match(labels()[1],/의사진행자/,'the caller speaks, not the person being invited');
    assert.match(labels()[2],/남가람 의원 · 추정/,'late confirmation must reach the question after a cut in the invitation');
    observation(18.2,{matchedMembers:['남가람'],roles:['국장','과장']});
    utter('answer',19,24,'네, 저희가 현장을 확인해서 별도로 보고드리겠습니다.');
    assert.doesNotMatch(labels()[3],/남가람/,'an answer on the same shot is independent');
    el('live-save').onclick();
    assert.equal(context.exported.speechRows[1].speaker,'의사진행자');
    assert.equal(context.exported.speechRows[2].speaker,'남가람 의원');
    assert.doesNotMatch(context.exported.speechRows[3].speaker,/남가람/);
    assert.match(context.exported.segments[1].text,/남가란/,'the original caption remains available');
    // The camera monitor samples every 250 ms. The first audio cue may
    // already have started at the first frame of the new view.
    const engine=context.window.CouncilLiveSpeaker;
    let inputs;
    context.window.CouncilLiveSpeaker={...engine,attribute(...args){
      inputs=args[1].map(row=>row.text);
      return engine.attribute(...args);
    }};
    observation(26,{sceneCut:true,split:false});
    utter('early',25.96,31,'이번 사업의 예산입니다.');
    observation(26.15,{matchedMembers:['민나래'],roles:['과장']});
    utter('next',31,34,'어떻게 구분하시나요?');
    assert.equal(inputs[0],'이번 사업의 예산입니다.','a cut detected 40 ms late must retain the opening words for review');
    assert.ok(!inputs.includes('의원은 그냥 국장님께 한 가지 부탁드리겠습니다.'));
    assert.doesNotMatch(labels()[4],/남가람/);
    observation(36,{sceneCut:true,split:false});
    utter('late',35.6,40,'화면 전환을 포함한 발언입니다.');
    utter('fresh',40,43,'새로운 발언입니다.');
    assert.equal(inputs[0],'새로운 발언입니다.','an earlier speaker outside the camera sampling interval is not passed on');
    context.window.CouncilLiveSpeaker=engine;
  }
  {
    const m={...official,id:'2996',members:['남가람','민나래'],
      officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2996'};
    let observer,stopCount=0,started=0,recognizing=false;
    context.Hls=context.window.Hls=class {
      static isSupported(){return true;}
      static Events={ERROR:'error'};
      on(){} loadSource(){} attachMedia(){} destroy(){}
    };
    const session={active:true,holding:true,options:{},stop(){},attach(){},begin(){recognizing=true;}};
    context.window.CouncilLiveSync={create(){return session;}};
    context.window.CouncilLiveNameplates={observe(opts){started++;observer=opts;return ()=>stopCount++;}};
    scheduleData={...scheduleData,meetings:[...scheduleData.meetings,m]};
    await refresh();
    player.paused=true;player.readyState=0;
    chooseCommittee(m.id);await settle();
    assert.ok(recognizing);
    assert.equal(started,1,'prepare Korean OCR while synchronized playback is buffering');
    player.handlers.waiting();
    observer.onObservation({capturedAt:new Date().toISOString(),matchedMembers:['남가람'],roles:[],usable:true});
    assert.doesNotMatch(el('live-status').textContent,/남가람/,'no candidate until playback');
    session.holding=false;player.paused=false;player.readyState=4;player.handlers.playing();
    assert.equal(started,1,'reuse the prepared reader');
    assert.equal(stopCount,0);
    observer.onObservation({capturedAt:new Date().toISOString(),matchedMembers:['민나래'],roles:[],usable:true});
    assert.match(el('live-status').textContent,/민나래/);
    player.paused=true;player.handlers.pause();
    assert.equal(stopCount,1,'real pauses must still release the active worker');
  }
  console.log('PASS: player and tab speaker attribution, roster refresh, shared archive, name cleanup, verified OCR, raw evidence, manual minutes edits and exports');
}
run().catch(error=>{console.error(error);process.exitCode=1});
