const assert = require('node:assert/strict'), vm = require('node:vm'), fs = require('node:fs');
let now = 100000, processor, worker, context;
class Clock extends Date { static now() { return now; } }
class AudioContext {
  constructor() { this.sampleRate = 1000; context = this; }
  createMediaStreamSource() { return {connect(){}, disconnect(){}}; }
  createScriptProcessor() { return processor = {connect(){},disconnect(){}}; }
  createGain() { return {gain:{},connect(){},disconnect(){}}; }
  resume() { return Promise.resolve(); } close() { return Promise.resolve(); }
}
const workers=[];
class Worker {
 constructor(url){ worker=this; workers.push(this); this.url=url; this.messages=[]; }
 postMessage(m) { this.messages.push(m); }
 terminate() { this.terminated=true; }
}
const track={addEventListener(){},stop(){}};
const stream={getAudioTracks:()=>[track],getVideoTracks:()=>[track],getTracks:()=>[track]};
let release;
const navigator={mediaDevices:{getDisplayMedia:()=>new Promise(r=>release=r)}};
const window={AudioContext}, video={play:()=>Promise.resolve(),pause(){}};
const ctx={window,navigator,Worker,URL,Date:Clock,Float32Array,Math,console,setTimeout,clearTimeout,document:{currentScript:{src:'https://example.test/tab-captions.js'}}};
vm.runInNewContext(fs.readFileSync('dist/asr/quality.js','utf8'),ctx);
window.CouncilQuality=ctx.CouncilQuality;
vm.runInNewContext(fs.readFileSync('dist/tab-captions.js','utf8'),ctx);
async function checkDelayedPermission() {
 let cue; const promise=window.CouncilTabCapture.start({video,onCue:c=>cue=c});
 now=160000; release(stream); await promise;
 worker.onmessage({data:{type:'ready'}});
 const block=new Float32Array(1000).fill(.1);
 for(let i=0;i<8;i++) { now=161000+i*1000; processor.onaudioprocess({inputBuffer:{getChannelData:()=>block}}); }
 const chunk=worker.messages.find(m=>m.type==='audio');
 assert.equal(chunk.start,0); assert.equal(chunk.end,8);
 now=180000; worker.onmessage({data:{type:'result',text:'hello',start:chunk.start,end:chunk.end}});
 assert.equal(cue.observedAt,160000, 'permission and inference delays must not shift first PCM time');
 window.CouncilTabCapture.stop();
 console.log('PASS: delayed permission and inference anchor at first PCM sample');
}

const voice=new Float32Array(1000).fill(.1);
const quiet=new Float32Array(1000);
const smallReady={data:{type:'ready',model:'Xenova/whisper-small'}};
function pcm(block,count=1) {
 for (let i=0;i<count;i++) {
  now+=1000;
  processor.onaudioprocess({inputBuffer:{getChannelData:()=>block}});
 }
}
async function startPersonal(playerMode,callbacks) {
 const video={play:()=>Promise.resolve(),pause(){},captureStream:()=>stream,paused:false,readyState:4};
 const options={video,quality:'shared-grade',hints:'committee',...callbacks};
 startPersonal.video=video;
 const before=workers.length;
 const starting=playerMode ? window.CouncilTabCapture.startPlayer(options) : window.CouncilTabCapture.start(options);
 if (!playerMode) release(stream);
 await starting;
 assert.equal(workers.length,before+1);
 assert.match(worker.url.pathname,/\/asr\/worker\.js$/);
 assert.equal(worker.messages[0].quality,'shared-grade');
 assert.equal(worker.messages[0].hints,'committee');
 return worker;
}
async function checkPersonalLive(playerMode) {
 const cues=[], gaps=[];
 const model=await startPersonal(playerMode,{onCue:cue=>cues.push(cue),onGap:gap=>gaps.push(gap)});
 model.onmessage(smallReady);
 assert.equal(worker,model,'a ready Small model must not start a draft worker');
 pcm(quiet,5);
 assert.equal(worker.messages.length,1,'silence must not start decoding');
 pcm(voice,4);
 assert.equal(worker.messages.length,1,'retain enough context before decoding');
 pcm(quiet);
 const first=worker.messages.at(-1);
 assert.equal(first.end-first.start,5,'dispatch at a speech boundary');
 assert.equal(first.silenceStart,0,'the worker can carry context through a short quiet interval');
 pcm(voice,16*4);
 assert.equal(gaps.length,1,'oldest queued audio is identified when the worker is behind');
 assert.equal(gaps[0].reason,'backlog');
 assert.equal(gaps[0].end-gaps[0].start,16,'continuous speech has a bounded wait');
 worker.onmessage({data:{type:'result',text:'2027년 예산을 심사하겠습니다.',start:first.start,end:first.end}});
 assert.equal(cues[0].observedAt,first.observedAt);
 assert.equal(cues[0].flags.join(','),'number');
 assert.equal(cues[0].stage,undefined,'personal captions publish only the Small result');
 const second=worker.messages.at(-1);
 assert.ok(second.start>=gaps[0].end);
 assert.equal(second.catchUp,true,'a delayed clip can skip optional extra decoding');
 worker.onmessage({data:{type:'result',text:'repeated',rejected:true,start:second.start,end:second.end}});
 assert.equal(cues.length,1,'suspect text is excluded from the draft');
 assert.equal(gaps[1].reason,'recognition');
 pcm(voice);
 window.CouncilTabCapture.stop();
 assert.equal(gaps.filter(gap=>gap.reason==='interrupted').length,3,
   'stopping marks active inference, queued speech and the unfinished input');
}

async function checkWarmup() {
 const cues=[], gaps=[], ended=[];
 const model=await startPersonal(true,{onCue:cue=>cues.push(cue),onGap:gap=>gaps.push(gap),onEnd:reason=>ended.push(reason)});
 const anchor=now;
 pcm(voice,16*5);
 assert.equal(model.messages.length,1,'no speech is sent until the Small model is ready');
 assert.deepEqual(gaps.map(gap=>[gap.start,gap.end]),[[16,32],[32,48]],'startup overflow is recorded and the first speech is retained');
 model.onmessage(smallReady);
 const first=model.messages.at(-1);
 assert.equal(first.start,0);
 assert.equal(first.observedAt,anchor);
 model.onmessage({data:{type:'result',text:'첫 발언',start:first.start,end:first.end}});
 assert.equal(model.messages.at(-1).start,48);
 model.onmessage({data:{type:'error',message:'unavailable'}});
 assert.equal(worker,model,'Small failure must not switch to a weaker model');
 assert.equal(model.terminated,true);
 assert.match(ended[0],/unavailable/);
 model.onmessage({data:{type:'result',text:'중단 후 늦은 결과',start:48,end:64}});
 assert.equal(cues.length,1);
}

async function checkPauseLatency() {
 const gaps=[];
 const model=await startPersonal(true,{onGap:g=>gaps.push(g)});
 model.onmessage({...smallReady,data:{...smallReady.data,threads:1}});
 const feed=(block,count)=>{for(let i=0;i<count;i++){
  now+=100;
  processor.onaudioprocess({inputBuffer:{getChannelData:()=>block.subarray(0,100)}});
 }};
 feed(voice,56);feed(quiet,4);
 const first=model.messages.at(-1);
 assert.equal(first.type,'audio','a 400ms phrase break should release the first speech');
 assert.equal(first.end,6);
 assert.equal(first.samples.length,6*16000);
 feed(voice,55);feed(quiet,5);feed(voice,100);
 model.onmessage({data:{type:'result',text:'첫 문장입니다.',start:0,end:6}});
 const second=model.messages.at(-1);
 assert.equal(second.start,6);
 assert.equal(second.end,22,'slower inference should leave a longer context for the next turn');
 assert.equal(second.catchUp,true,'limit extra decoding when even the prior job ran slower than audio');
 model.onmessage({data:{type:'result',text:'두 번째 문장입니다.',start:6,end:22}});
 feed(voice,2);
 window.CouncilTabCapture.stop();
 assert.equal(gaps.length,1);
 assert.equal(gaps[0].reason,'interrupted');
 assert.ok(Math.abs(gaps[0].end-22.2)<0.001);
}

async function checkCameraCut() {
 const model=await startPersonal(true);
 model.onmessage(smallReady);
 pcm(voice,4);
 window.CouncilTabCapture.sceneCut({});
 pcm(voice);
 assert.equal(model.messages.length,1);
 window.CouncilTabCapture.sceneCut(startPersonal.video);
 pcm(voice);
 const first=model.messages.at(-1);
 assert.equal(first.end,6,'release a spoken fragment when the camera switches');
 model.onmessage({data:{type:'result',text:'이군수 의원입니다.',start:0,end:6}});
 pcm(voice,5); pcm(quiet);
 assert.equal(model.messages.at(-1).resetContext,true,'new desk must not inherit decoded names');
 window.CouncilTabCapture.stop();
}

async function checkTurnClock() {
 const cues=[];
 const model=await startPersonal(true,{onCue:row=>cues.push(row)});
 model.onmessage(smallReady);
 pcm(voice,10);
 const pending=model.messages.at(-1);
 const question='지원을 확대할 예정입니까?';
 const answer='저희가 적극 검토하겠습니다.';
 model.onmessage({data:{type:'result',text:question+' '+answer,start:0,end:10,turnBreak:{index:question.length,offset:4.56}}});
 assert.equal(cues.length,2);
 assert.equal(cues[0].text,question);
 assert.equal(cues[1].text,answer);
 assert.equal(cues[0].observedAt,pending.observedAt);
 assert.equal(cues[1].observedAt,pending.observedAt+4560);
 assert.equal(cues[0].end,cues[1].start);
 assert.equal(cues[1].end,10);
 assert.ok(cues.every(c=>c.rawText===c.text && c.timingBasis==='speech-pause'));
 pcm(voice,5);pcm(quiet,2);
 model.onmessage({data:{type:'result',text:question+' '+answer,start:10,end:17,turnBreak:{index:question.length,offset:-1}}});
 assert.equal(cues.length,3);
 assert.equal(cues[2].text,question+' '+answer);
 window.CouncilTabCapture.stop();
}

async function checkLevelBoundary() {
 for (const pattern of ['change','same','peak','ambiguous']) {
  const gaps=[];
  const model=await startPersonal(true,{onGap:gap=>gaps.push(gap)});
  model.onmessage(smallReady);
  const stamp=now;
  pcm(voice,10);
  const first=model.messages.at(-1);
  model.onmessage({data:{type:'result',text:'첫 발언',start:first.start,end:first.end}});
  const feed=(ms,level)=>{
   for(let t=0;t<ms;t+=20) {
    now+=20;
    const part=new Float32Array(20).fill(level);
    processor.onaudioprocess({inputBuffer:{getChannelData:()=>part}});
   }
  };
  feed(11000,.022);feed(200,0);
  feed(200,pattern==='same'?.022:.095);
  feed(200,pattern==='ambiguous'?0:pattern==='change'?.095:.022);
  feed(4400,pattern==='change'||pattern==='ambiguous'?.095:.022);
  const chunk=model.messages.at(-1);
  if(pattern==='change') {
   assert.ok(Math.abs(chunk.end-21.1)<.001);
   assert.equal(chunk.samples.length,11100*16);
   assert.equal(chunk.observedAt,stamp+10000);
   assert.equal(chunk.levelBreak,true);
   model.onmessage({data:{type:'result',text:'직전 답변',start:chunk.start,end:chunk.end}});
   feed(1100,.095);feed(1200,0);
   const after=model.messages.at(-1);
   assert.equal(after.resetContext,true);
   assert.equal(after.start,chunk.end);
   assert.equal(after.observedAt,stamp+21100);
   assert.equal(after.samples[0],0);
   assert.ok(after.samples[3200]>.09);
   assert.equal(after.samples.length,Math.round((after.end-after.start)*16000));
   assert.equal(gaps.length,0);
  } else assert.equal(chunk.end,26,pattern);
  window.CouncilTabCapture.stop();
 }
}

async function checkUnexpectedModel() {
 const ended=[];
 const model=await startPersonal(false,{onEnd:reason=>ended.push(reason)});
 model.onmessage({data:{type:'ready',model:'Xenova/whisper-tiny'}});
 assert.equal(worker,model,'unexpected ready status must not create a fallback worker');
 assert.equal(model.terminated,true);
 assert.match(ended[0],/Whisper Small/);
}

(async()=>{
 await checkDelayedPermission();
 window.isSecureContext=true;
 window.location={href:'https://example.test/?asr=hybrid'};
 await checkPersonalLive(true);
 await checkPersonalLive(false);
 await checkWarmup();
 await checkPauseLatency();
 await checkCameraCut();
 await checkTurnClock();
 await checkLevelBoundary();
 await checkUnexpectedModel();
 // A muted, not-yet-playing HLS buffer must run the same free model with
 // media timestamps. A slow fetch between consecutive segments is no gap.
 let push, closed=0;
 const ahead=[], holes=[];
 const preVideo={paused:true,currentTime:0,readyState:0,srcObject:null};
 await window.CouncilTabCapture.startPlayer({video:preVideo,quality:'shared-grade',
   aheadFeed:handler=>{push=handler;return ()=>closed++;},
   onCue:cue=>ahead.push(cue),onGap:gap=>holes.push(gap)});
 worker.onmessage(smallReady);
 const pcm=new Float32Array(16000*5).fill(.05);
 push(pcm,12); now+=6200; push(pcm,17);
 const sent=worker.messages.find(m=>m.type==='audio');
 assert.equal(sent.start,12);
 assert.equal(sent.end,22);
 assert.equal(sent.observedAt,12000);
 worker.onmessage({data:{type:'result',start:sent.start,end:sent.end,text:'예산을 심사하겠습니다.'}});
 assert.equal(ahead.length,1);assert.equal(ahead[0].observedAt,12000);
 assert.equal(holes.length,0);
 window.CouncilTabCapture.stop();assert.equal(closed,1);
 // The first HLS fragments routinely arrive before the browser model starts.
 // Keep the same bounded first window, and never discard the extra PCM.
 await window.CouncilTabCapture.startPlayer({video:preVideo,quality:'shared-grade',
   aheadFeed:handler=>{push=handler;return ()=>closed++;},
   onCue:cue=>ahead.push(cue),onGap:gap=>holes.push(gap)});
 push(new Float32Array(16000*16).fill(.05),0);
 assert.ok(!worker.messages.some(m=>m.type==='audio'));
 worker.onmessage(smallReady);
 const firstJob=worker.messages.find(m=>m.type==='audio');
 assert.equal(firstJob.start,0);
 assert.equal(firstJob.end,10);
 assert.equal(firstJob.samples.length,160000);
 worker.onmessage({data:{type:'result',start:0,end:10,text:'위원회 질의를 시작합니다.'}});
 push(new Float32Array(16000*10).fill(.05),16);
 const secondJob=worker.messages.filter(m=>m.type==='audio')[1];
 assert.equal(secondJob.start,10);assert.equal(secondJob.end,26);
 assert.equal(secondJob.samples.length,256000);
 assert.equal(holes.length,0);
 window.CouncilTabCapture.stop();assert.equal(closed,2);
 console.log('PASS: personal live captions use Small for player and tab audio, preserve the first speech, and report gaps without downgrading');
})().catch(e=>{console.error(e);process.exitCode=1});
