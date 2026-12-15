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
 await checkUnexpectedModel();
 console.log('PASS: personal live captions use Small for player and tab audio, preserve the first speech, and report gaps without downgrading');
})().catch(e=>{console.error(e);process.exitCode=1});
