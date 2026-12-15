'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const flush=()=>new Promise(r=>setImmediate(r));
function harness() {
  const handlers=new Map(), timers=new Map(), cues=[],gaps=[],requests=[], marks=[],browserInput=[];
  let t=1700000000000,n=0,loaded=0,buffered,playCount=0,fallCount=0,browserStarts=0;
  const video={currentTime:0,playbackRate:1,paused:true,seeking:false,ended:false,readyState:4,
    addEventListener(name,fn){if(!handlers.has(name))handlers.set(name,new Set());handlers.get(name).add(fn);},
    removeEventListener(name,fn){handlers.get(name)?.delete(fn);}};
  const fire=event=>{for(const listener of handlers.get(event)||[])listener();};
  class Loader {load(c,config,callbacks){callbacks.onSuccess({data:new Uint8Array([c.frag.duration]).buffer},null,c);}}
  const Hls={DefaultConfig:{loader:Loader},Events:{FRAG_BUFFERED:'fb'}};
  const window={AbortController,crypto:globalThis.crypto,
    setTimeout(fn,ms){timers.set(++n,{fn,ms});return n;},
    clearTimeout(id){timers.delete(id);},setInterval(fn){timers.set(++n,{fn});return n;},clearInterval(id){timers.delete(id);},
    OfflineAudioContext:class {async decodeAudioData(buf){
      const duration=new Uint8Array(buf)[0];return {duration,length:16000*duration,sampleRate:16000,numberOfChannels:1,getChannelData(){return new Float32Array(16000*duration);}};
    }},
    CouncilTabCapture:{startPlayer:async o=>{browserStarts++;o.aheadFeed((pcm,start)=>browserInput.push({pcm,start,o}));}},
    CouncilExtractAudio(bytes){const duration=bytes.reduce((a,b)=>a+b,0);return {duration,offset:0,audio:new Uint8Array([duration])};},
    fetch:async (path,init)=>{
      requests.push({path,init});
      const data=init.body ? {version:1,duration:init.body[0],cues:[{text:'질의합니다.',start:1,end:3,flags:[]}]} :
        {version:1,model:'whisper-small',ready:true};
      return {ok:true,json:async()=>data};
    }};
  vm.runInNewContext(fs.readFileSync('dist/live-sync.js','utf8'),{window,Uint8Array,Float32Array,Date:class extends Date {static now(){return t;}}});
  const callbacks={onCue:r=>cues.push(r),onGap:r=>gaps.push(r),onEnd:()=>{}};
  const play=()=>{playCount++;video.paused=false;fire('playing');};
  const create=(mode='local')=>window.CouncilLiveSync.create({video,Hls,mode,meetingId:'2895',info:x=>marks.push(x),play,fallback:()=>fallCount++});
  function attach(sync){
    const hls={on(e,cb){assert.equal(e,'fb');buffered=cb;}};
    sync.attach(hls);
    const loader=new sync.options.fLoader();
    return (sn,start,duration,cc=0)=>{
      const frag={sn,start,duration,cc,type:'main'};
      loader.load({frag},{},{onSuccess(resp){loaded++;new Uint8Array(resp.data).fill(0);}});
      buffered(null,{frag});
    };
  }
  return {window,video,Hls,cues,gaps,requests,marks,callbacks,browserInput,play,create,attach,fire,timers,
    tick(media,ms){t+=ms;video.currentTime=media;fire('timeupdate');},
    count:()=>({loaded,playCount,fallCount,browserStarts})};
}
test('future words cannot reach the caption or file callback during prebuffer, pause or seek',()=>{
  const h=harness(), q=h.window.CouncilLiveSync.presentation(h.video,h.callbacks);
  q.enqueue({start:2,end:4,text:'둘'});q.enqueue({start:0,end:2,text:'하나'});
  h.tick(0,5000);assert.equal(h.cues.length,0);
  h.play();assert.equal(h.cues.length,1);assert.equal(h.cues[0].observedAt,1700000005000);
  h.tick(1,1000);h.video.paused=true;h.fire('pause');h.tick(1,20000);assert.equal(h.cues.length,1);
  h.play();h.tick(2,1000);
  assert.equal(h.cues[1].observedAt,1700000027000);
  q.enqueue({start:2,end:4,text:'중복'});assert.equal(h.cues.length,2);
  h.video.seeking=true;h.fire('seeking');
  q.enqueue({start:5,end:7,text:'건너뛴 문장'});h.tick(12,300);
  h.video.seeking=false;h.fire('seeked');assert.equal(h.cues.length,2);
  q.enqueue({start:13,end:14,text:'새 화면'});h.tick(13,1000);assert.equal(h.cues[2].text,'새 화면');
  q.close();h.tick(18,5000);assert.equal(h.timers.size,0);
});
test('server receives only AAC for adjacent segments. 17 s buffer, independent from cue release',async()=>{
  const h=harness(),s=h.create(),frag=h.attach(s);await s.begin(h.callbacks);
  assert.equal(s.options.liveSyncDuration,17);
  frag(1,0,6);frag(2,6,4);frag(2,6,4);await flush();
  assert.equal(h.requests.length,2);assert.equal(h.requests[1].init.body[0],10);
  assert.equal(h.requests[1].init.headers['Content-Type'],'audio/mp4');
  assert.equal(h.count().playCount,0);assert.equal(h.cues.length,0);
  frag(3,10,4);frag(4,14,6);await flush();
  assert.equal(h.count().playCount,1);assert.equal(h.cues.length,0);
  h.tick(1,1000);assert.equal(h.cues.length,1);h.tick(11,10000);assert.equal(h.cues.length,2);
  assert.equal(h.count().browserStarts,0);s.stop();assert.equal(h.timers.size,0);
});
test('no server configured uses the buffered Small decoder without probing local network',async()=>{
  const h=harness();let path;
  h.window.fetch=async u=>{path=u;return {ok:true,json:async()=>({ready:false})};};
  const s=h.create('auto'),frag=h.attach(s);await s.begin(h.callbacks);
  assert.equal(path,'/api/live/sync?meetingId=2895');
  frag(7,1,6);frag(8,7,4);await flush();
  assert.deepEqual(h.browserInput.map(b=>b.start),[1,7]);
  const opts=h.browserInput[0].o;
  opts.onCue({start:0,end:3,observedAt:1000,text:'지금'});
  assert.equal(h.cues.length,0);h.play();h.tick(1,1000);assert.equal(h.cues.length,1);
  opts.onGap({start:0,end:1,observedAt:6000,reason:'backlog'});
  assert.equal(h.gaps.length,0);h.tick(6,5000);assert.equal(h.gaps.length,1);
  s.stop();opts.onCue({start:7,end:9,observedAt:7000,text:'지난 회의'});h.tick(8,2000);assert.equal(h.cues.length,1);
});
test('failed inference retries that audio locally, a broken segment releases legacy playback once',async()=>{
  const h=harness(),s=h.create(),frag=h.attach(s);await s.begin(h.callbacks);
  h.window.fetch=async()=>{throw Error('offline');};
  frag(12,0,6);frag(13,6,4);await flush();
  assert.equal(h.browserInput.length,1);assert.equal(h.browserInput[0].pcm.length,160000);
  assert.equal(h.count().browserStarts,1);
  h.window.CouncilExtractAudio=()=>{throw Error('bad media');};
  frag(14,10,4);frag(15,14,6);
  assert.equal(h.count().fallCount,1);assert.equal(s.active,false);assert.equal(h.timers.size,0);
});
test('no adjacent join after discontinuity, deadline never waits indefinitely for recognition',async()=>{
  const h=harness(),s=h.create(),frag=h.attach(s);await s.begin(h.callbacks);
  frag(100,0,4,0);frag(101,4,6,1);await flush();
  assert.equal(h.requests[1].init.body[0],4);
  [...h.timers.values()].find(r=>r.ms===9000).fn();
  assert.equal(h.count().playCount,1);
  s.stop();assert.equal(h.create('off'),null);
});

test('a cue spanning a pause follows the displayed clock, and a seek drops crossed rows',()=>{
  const h=harness(),timings=[];
  h.callbacks.onTiming=(...args)=>timings.push(args);
  const q=h.window.CouncilLiveSync.presentation(h.video,h.callbacks);
  h.play();q.enqueue({start:0,end:5,text:'회의를 시작합니다.'});
  h.tick(2,2000);h.video.paused=true;h.fire('pause');h.tick(2,6000);
  h.play();h.tick(5,3000);
  assert.deepEqual(timings,[[h.cues[0].id,1700000011000,false]]);
  h.video.playbackRate=2;h.fire('ratechange');h.tick(6,500);
  q.enqueue({start:6,end:10,text:'안건입니다.'});
  assert.equal(h.cues[1].end-h.cues[1].start,2);
  q.enqueue({start:11,end:16,text:'보지 못한 시작'});
  h.video.seeking=true;h.fire('seeking');h.tick(14,200);h.video.seeking=false;h.fire('seeked');
  assert.equal(h.cues.length,2);assert.equal(timings.at(-1)[2],true);
  q.enqueue({start:13,end:15,text:'재생 전 자막'});assert.equal(h.cues.length,2);
  q.close();
});
