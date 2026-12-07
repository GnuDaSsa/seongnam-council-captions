const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

test('muted live PCM reaches small at pauses, with capture time preserved through delayed results',async()=>{
  let now=100000,read,worker,closed=0;
  class Clock extends Date { static now(){return now;} }
  class TrackProcessor {
    readable={getReader:()=>({read:()=>new Promise(resolve=>{read=resolve;}),
      cancel:async()=>read({done:true})})};
  }
  class Worker {
    constructor(){worker=this;}
    messages=[];
    postMessage(message){this.messages.push(message);}
    terminate(){}
    reply(data){this.onmessage({data});}
  }
  const window={MediaStreamTrackProcessor:TrackProcessor};
  const ctx={window,navigator:{},Worker,MediaStreamTrackProcessor:TrackProcessor,URL,Date:Clock,setTimeout,clearTimeout,
    document:{currentScript:{src:'http://127.0.0.1:4190/tab-captions.js'}}};
  vm.runInNewContext(readFileSync('dist/tab-captions.js','utf8'),ctx);
  const cues=[];
  const video={muted:true,paused:false,readyState:4,captureStream:()=>({getAudioTracks:()=>[{}]})};
  await window.CouncilTabCapture.startPlayer({video,quality:'shared-grade',hints:'경제환경위원회',onCue:cue=>cues.push(cue)});
  try {
    assert.equal(worker.messages[0].quality,'shared-grade');
    assert.equal(worker.messages[0].hints,'경제환경위원회');
    worker.reply({type:'ready',model:'Xenova/whisper-small'});
    async function frame(amplitude) {
      now+=500;
      read({done:false,value:{sampleRate:16000,numberOfFrames:8000,numberOfChannels:2,
        copyTo:(a,{planeIndex})=>a.fill(planeIndex===1 ? amplitude : 0),close(){closed++;}}});
      await new Promise(resolve=>setImmediate(resolve));
    }
    for(let i=0;i<8;i++) await frame(0.2);
    await frame(0);await frame(0);
    const chunk=worker.messages[1];
    assert.equal(chunk.type,'audio');
    assert.equal(chunk.samples.length,80000);
    assert.ok(Math.abs(chunk.samples[0]-.1)<.00001);
    assert.equal(chunk.start,0);assert.equal(chunk.end,5);
    now+=3000;
    worker.reply({type:'result',text:'첫 발언',start:chunk.start,end:chunk.end});
    assert.equal(cues[0].observedAt,100000);
    for(let i=0;i<8;i++) await frame(0.2);
    await frame(0);await frame(0);
    const next=worker.messages[2];
    assert.equal(next.start,8);assert.equal(next.observedAt,108000);
    assert.equal(closed,20);assert.equal(video.muted,true);
    worker.reply({type:'result',text:'이어서',start:next.start,end:next.end});
    for(let i=0;i<10;i++) await frame(0);
    for(let i=0;i<8;i++) await frame(0.2);
    await frame(0);await frame(0);
    assert.equal(worker.messages[3].start,18);
    assert.equal(worker.messages[3].silenceStart,next.end);
  } finally { window.CouncilTabCapture.stop(); }
});
