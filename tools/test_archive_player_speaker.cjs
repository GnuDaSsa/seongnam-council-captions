'use strict';

const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const {runInNewContext} = require('node:vm');
const speaker = require('../dist/live-speaker.js');
const corrections = require('../dist/korean-corrections.js');
const transcript = require('../dist/vod-transcript.js');
const index = require('../dist/data/vod-index.json');
const schedule = require('../dist/data/live-meetings.json');
const source = readFileSync(require.resolve('../dist/archive-player.js'), 'utf8');
const title = '경제환경위원회';
const day = '2026-11-25';
const intro = '저는 서원경 의원입니다.';

class Element extends EventTarget {
  constructor() {
    super();
    this.children = [];
    this.dataset = {};
    this.textContent = '';
    this.hidden = false;
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  contains(element) { return this.children.includes(element); }
  querySelector() { return this.child ??= new Element(); }
  querySelectorAll() { return []; }
  setAttribute() {}
  removeAttribute() {}
}

function vod(id, extra={}) {
  return {id,title:`제1차 ${title}`,date:day,
    officialPage:`https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=${id}`,
    playlist:'https://cast.sncouncil.go.kr/vod/sample.m3u8',...extra};
}

async function open(id, responses, {attribute=speaker.attribute,decision,query=''}={}) {
  const elements = new Map(), requests = [], observes = [];
  const el = id => {
    if (!elements.has(id)) elements.set(id,new Element());
    return elements.get(id);
  };
  const document = Object.assign(new EventTarget(),{getElementById:el,createElement:()=>new Element()});
  const video = Object.assign(el('vod-video'),{id:'vod-video',paused:true,readyState:4,currentTime:0,
    load(){},canPlayType:()=>true,
    pause(){this.paused=true;this.dispatchEvent(new Event('pause'));}});
  const location = new URL(`https://site.test/?vod=${id}${query}`);
  let capture;
  const window = {CouncilLiveSpeaker:{...speaker,attribute},CouncilKoreanCorrections:corrections,
    CouncilVodTranscript:{...transcript,...(decision ? {assess:decision} : {})},
    CouncilTabCapture:{async startPlayer(args){capture=args;},stop(){}},
    CouncilLiveNameplates:{observe(args){
      const lease={...args,stopped:false}; observes.push(lease);
      return ()=>{lease.stopped=true;};
    }}};
  runInNewContext(source,{window,document,location,URL,AbortController,setTimeout,clearTimeout,
    async fetch(path){
      requests.push(path);
      const value=responses[path];
      return {ok:value!=null,status:value==null ? 404 : 200,async json(){return value;}};
    }},{filename:'archive-player.js'});
  const settle = () => new Promise(resolve=>setImmediate(resolve));
  document.dispatchEvent(new CustomEvent('council:tabchange',{detail:{tab:'tab-vod'}}));
  await settle();
  function play() { video.paused=false; video.dispatchEvent(new Event('playing')); }
  function start() {
    play(); el('vod-generate').dispatchEvent(new Event('click'));
    assert.ok(capture,'personal capture starts through the normal button');
    return capture;
  }
  function emit(id,start,text,end=start+3,extra={}) {
    video.currentTime=end;
    capture.onCue({id,start,end,text,rawText:text,...extra});
  }
  function rows() { return el('vod-captions').children; }
  function row(key) { return rows().find(row=>row.dataset.cueId?.endsWith(`-${key}`) || row.dataset.cueId===key); }
  return {el,video,requests,observes,settle,start,emit,play,rows,row};
}

test('merges catalog and index metadata and applies scoped DB rosters to index and resolved VODs',async()=>{
  const ids=['9101','9102','9103'];
  const staffRoster=[{name:'유성희',role:'환경정책과장'}];
  const responses={
    '/data/vod-catalog.json':{meetings:[vod(ids[0],{members:[],cues:[
      {id:'intro',start:10,end:14,text:'저는 서은경 의원입니다.',source:'asr'},
      {id:'record',start:15,end:18,text:'공식 기록',source:'minutes_aligned',speaker:'확정 발언자'}]})]},
    '/data/vod-index.json':{meetings:[vod(ids[0],{staffRoster}),vod(ids[1])]},
    '/api/live/schedule':{meetings:[{id:'9201',title,scheduledAt:'2026-12-07T02:00:00Z',members:['정연화']}]},
    '/data/live-meetings.json':schedule,
    [`/api/vod/resolve?id=${ids[2]}`]:vod(ids[2],{title:'제1차 행정교육위원회'})
  };
  const catalog=await open(ids[0],responses);
  assert.equal(catalog.el('vod-mode-existing').checked,true);
  assert.match(catalog.row('intro').children[1].textContent,/서은경/);
  assert.equal(catalog.row('record').children[1].textContent,'확정 발언자 · 기록 확인');
  catalog.el('vod-mode-personal').checked=true;
  catalog.el('vod-mode-personal').dispatchEvent(new Event('change'));
  const hints=catalog.start().hints;
  assert.match(hints,/환경정책과장/);
  assert.doesNotMatch(hints,/유성희/);
  const indexed=await open(ids[1],responses);
  assert.equal(indexed.el('vod-mode-personal').checked,true);
  assert.match(indexed.start().hints,/서은경/);
  const resolved=await open(ids[2],responses);
  assert.equal(resolved.el('vod-mode-personal').checked,true);
  assert.match(resolved.start().hints,/김선임/);
  assert.doesNotMatch(resolved.start().hints,/서은경/);
});

test('caps context at 240 cues and preserves it across waiting, stalled and pause',async()=>{
  const seen=[];
  const page=await open('9101',{'/data/vod-catalog.json':{meetings:[vod('9101')]}},
    {attribute(_meeting,cues){seen.push(cues.map(cue=>cue.text));return {};}});
  page.start();
  for (let i=0;i<241;i++) page.emit(i,i*4,`발언 ${i}`);
  assert.equal(seen.at(-1).length,240);
  assert.equal(seen.at(-1)[0],'발언 1');
  for (const event of ['waiting','stalled','pause']) {
    page.video.dispatchEvent(new Event(event)); page.play();
  }
  page.emit(241,241*4,'재개');
  assert.equal(seen.at(-1).length,240);
  assert.equal(seen.at(-1).at(-2),'발언 240');
  for (const event of ['seeking','ended']) {
    page.video.dispatchEvent(new Event(event)); page.play();
    page.emit(event,page.video.currentTime+4,event);
    assert.deepEqual([...seen.at(-1)],[event]);
  }
});

test('falls back on ambiguous transcript matches without crossing a hard veto',async()=>{
  const calls=[];
  const page=await open('9101',{'/data/vod-catalog.json':{meetings:[vod('9101',{members:['서은경']})]},
    '/api/vod/transcript?id=9101':{meetingId:'9101',sourceUrl:vod('9101').officialPage,
      turns:[{name:'서은경',role:'의원',text:'테스트 회의 발언입니다.'}]}},
  {decision(_meeting,cue){
    if (cue.text.startsWith('후보')) return {blocked:true,reason:'ambiguous-speaker'};
    if (cue.text==='혼합') return {blocked:true,reason:'mixed-speaker'};
    if (cue.text==='충돌') return {blocked:true};
  },attribute(_meeting,cues){
    calls.push(cues.map(cue=>cue.text));
    const cue=cues.at(-1);
    return cues.some(row=>row.text==='지명') && cue.text!=='후보 이름 없음' ? {[cue.id]:{name:'서은경'}} : {};
  }});
  const capture=page.start(); await page.settle();
  page.emit('call',2,'지명');
  page.emit('ambiguous',6,'후보 불명확');
  assert.match(page.row('ambiguous').children[1].textContent,/서은경/);
  page.emit('draft',10,'후보 이름 없음',13,{stage:'draft'});
  capture.onCorrection({id:'draft',start:10,end:13,text:'후보 이름 없음'});
  assert.match(page.row('draft').children[1].textContent,/미확인/);
  page.emit('continuation',14,'계속 발언');
  assert.deepEqual([...calls.at(-1)],['지명','후보 불명확','후보 이름 없음','계속 발언']);
  assert.match(page.row('continuation').children[1].textContent,/서은경/);
  for (const veto of ['혼합','충돌']) {
    const count=calls.length, start=page.video.currentTime+4;
    page.emit(veto,start,veto);
    assert.equal(calls.length,count);
    assert.match(page.row(veto).children[1].textContent,/미확인/);
    page.emit(`after-${veto}`,start+4,'이후 발언');
    assert.deepEqual([...calls.at(-1)],['이후 발언']);
  }
});

test('a retransmitted cue within 0.5s preserves active context and repairs existing followers',async()=>{
  const calls=[];
  const page=await open('9101',{'/data/vod-catalog.json':{meetings:[vod('9101')]}},
    {attribute(_meeting,cues){calls.push(cues.map(cue=>cue.text));return {};}});
  page.start();
  page.emit('chair',2,'지명');
  page.emit('old',6,'초안');
  page.emit('follower',10,'이어진 발언');
  page.emit('replacement',6.5,'교체된 발언');
  assert.equal(page.row('old'),undefined);
  assert.deepEqual([...calls.at(-1)],['지명','교체된 발언','이어진 발언']);
  page.emit('next',14,'다음 발언');
  assert.deepEqual([...calls.at(-1)],['지명','교체된 발언','이어진 발언','다음 발언']);
});

test('VOD OCR matches the DB roster on the media clock and cleans the displayed name',async()=>{
  const seen=[];
  const page=await open('9101',{'/data/vod-catalog.json':{meetings:[vod('9101')]} ,'/data/live-meetings.json':schedule},
    {attribute(meeting,cues,plates,gaps){
      seen.push({meeting,cues,plates,gaps});
      return speaker.attribute(meeting,cues,plates,gaps);
    }});
  page.start();
  const lease=page.observes.at(-1);
  assert.equal(lease.video,page.el('vod-video'));
  assert.match(page.el('vod-nameplate-status').textContent,/준비/);
  assert.equal(lease.meeting.scheduledAt,'2026-11-24T15:00:00.000Z');
  assert.ok(lease.meeting.members.includes('서은경'));
  page.emit('intro',30,intro,35,{flags:['name']});
  assert.doesNotMatch(page.row('intro').children[1].textContent,/서은경|서원경/);
  lease.onObservation({mediaTime:32,matchedMembers:['서은경','비회원'],roles:['실장'],split:true,usable:false});
  assert.equal(seen.at(-1).cues[0].observedAt,'2026-11-24T15:00:30.000Z');
  assert.equal(seen.at(-1).plates[0].capturedAt,'2026-11-24T15:00:32.000Z');
  assert.deepEqual([...seen.at(-1).plates[0].visibleMembers],['서은경']);
  assert.match(page.row('intro').children[1].textContent,/서은경/);
  assert.match(page.el('vod-nameplate-status').textContent,/후보: 서은경, 실장/);
  lease.onObservation({mediaTime:33,matchedMembers:['서은경'],roles:[],split:false,usable:true});
  assert.equal(page.row('intro').children[2].textContent,'저는 서은경 의원입니다.');
  assert.match(page.el('vod-nameplate-status').textContent,/인식: 서은경/);
  assert.equal(seen.at(-1).cues[0].rawText,intro);
  page.video.dispatchEvent(new Event('seeking'));
  assert.equal(lease.stopped,true);
  assert.equal(page.el('vod-nameplate-status').hidden,true);
});

test('prefetches a verified official roster from the existing track before Play',async()=>{
  const selected=vod('9101',{members:['김옥수'],cues:[{id:'cache',start:2,end:6,text:'기존 자막'}]});
  const path='/api/vod/transcript?id=9101';
  const page=await open(selected.id,{'/data/vod-catalog.json':{meetings:[selected]},[path]:{
    meetingId:selected.id,sourceUrl:selected.officialPage,turns:[
      {name:'서은경',role:'의원',text:'공식 회의록에 기록된 발언입니다.'},
      {name:'유성희',role:'환경정책과장',text:'공식 담당자 설명입니다.'}
    ]
  }});
  assert.equal(page.el('vod-mode-existing').checked,true);
  assert.equal(page.video.paused,true);
  assert.equal(page.requests.filter(request=>request===path).length,1);
  assert.equal(page.observes.length,0);
  const personal=page.el('vod-mode-personal');
  personal.checked=true;
  personal.dispatchEvent(new Event('change'));
  const capture=page.start();
  assert.match(capture.hints,/서은경/);
  assert.match(capture.hints,/환경정책과장/);
  assert.doesNotMatch(capture.hints,/유성희/);
  assert.deepEqual([...page.observes[0].meeting.members],['김옥수','서은경']);
  assert.equal(page.requests.filter(request=>request===path).length,1);
});

test('a new plate refreshes the displayed text and speaker together without a media event',async()=>{
  const selected=vod('9101',{members:['서은경','서온경']});
  const text='저는 서운경 의원입니다.';
  const page=await open(selected.id,{'/data/vod-catalog.json':{meetings:[selected]}},
    {attribute(_meeting,cues,plates){
      const cue=cues.at(-1);
      return plates.some(plate=>plate.usable) ? {[cue.id]:{name:'서은경',role:'의원'}} : {};
    }});
  page.start();
  page.emit('intro',30,text,35,{flags:['name']});
  assert.equal(page.row('intro').children[1].textContent,'발언자 미확인');
  assert.equal(page.row('intro').children[2].textContent,text);
  page.video.currentTime=34;
  page.observes[0].onObservation({mediaTime:33,matchedMembers:['서은경'],roles:[],split:false,usable:true});
  assert.match(page.row('intro').children[1].textContent,/서은경 의원/);
  assert.equal(page.row('intro').children[2].textContent,'저는 서은경 의원입니다.');
  assert.match(page.el('vod-caption-now').children[0].textContent,/서은경 의원/);
  assert.equal(page.el('vod-caption-now').children[1].textContent,'저는 서은경 의원입니다.');
});

test('hydrates the linked 5552 archive on the existing track and preserves capture-relative timing',async()=>{
  const row=index.meetings.find(row=>row.id==='5552');
  const cue={id:'replay',start:2,end:6,text:'저는 서은경 의원입니다.',rawText:'저는 서은경 의원입니다.',flags:[],
    observedAt:'2026-11-25T04:31:02Z'};
  const page=await open('5552',{'/data/vod-catalog.json':{meetings:[]},'/data/vod-index.json':{meetings:[row]},
    '/data/live-meetings.json':schedule,'/api/live/minutes?meetingId=2853':{meetingId:'2853',cues:[cue]}});
  assert.ok(page.requests.includes('/api/live/minutes?meetingId=2853'));
  assert.equal(page.el('vod-mode-existing').checked,true);
  assert.match(page.el('vod-track-summary').textContent,/수집 시작 기준/);
  assert.equal(page.row('replay').children[0].textContent,'00:00:02');
  assert.match(page.row('replay').children[1].textContent,/서은경/);
  assert.equal(page.row('replay').onclick,undefined);
});

test('starts VOD OCR when a verified transcript supplies the first roster during playback',async()=>{
  const selected=vod('9101');
  let finishTranscript;
  const late=new Promise(resolve=>{finishTranscript=resolve;});
  const page=await open(selected.id,{'/data/vod-catalog.json':{meetings:[selected]},'/api/vod/transcript?id=9101':late});
  page.start();
  assert.equal(page.observes.length,0);
  finishTranscript({meetingId:selected.id,sourceUrl:selected.officialPage,
    turns:[{name:'서은경',role:'의원',text:'공식 회의록에 기록된 발언입니다.'}]});
  await page.settle();
  assert.equal(page.observes.length,1);
  assert.deepEqual([...page.observes[0].meeting.members],['서은경']);
});

test('an earlier budget hearing does not assume today’s committee roster', async()=>{
  const data=vod('9101',{title:'제1차 예산결산특별위원회',date:'2026-08-20'});
  const page=await open('9101',{'/data/vod-catalog.json':{meetings:[data]},
    '/api/live/schedule':{meetings:[{title:'예산결산특별위원회',scheduledAt:'2026-12-15T09:30:00+09:00',
      members:['이군수','장일남'],memberRoster:{basis:'official-member-directory'}}]}});
  assert.doesNotMatch(page.start().hints,/이군수|장일남/);
  assert.equal(page.observes.length,0);
});
test('a camera cut is recorded on the media clock even if OCR has not completed',async()=>{
  const data=vod('9101',{members:['이군수','안극수']});
  const seen=[];
  const page=await open('9101',{'/data/vod-catalog.json':{meetings:[data]}},
    {attribute(_m,_c,obs){seen.push(obs);return {};}});
  page.start();
  const lease=page.observes.at(-1);
  lease.onObservation({sceneCut:true,interrupted:true,mediaTime:5,matchedMembers:['이군수'],roles:[],usable:true});
  lease.onObservation({mediaTime:4,matchedMembers:['이군수'],roles:[],usable:true});
  page.emit('after',5,'과장님, 이 사업은 언제 시작했나요?');
  const latest=seen.at(-1).at(-1);
  assert.equal(latest.sceneCut,true);
  assert.equal(latest.interrupted,true);
  assert.equal(latest.visibleMembers.length,0);
});
