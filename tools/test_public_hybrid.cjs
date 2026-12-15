const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {test}=require('node:test');
const {createHash,webcrypto}=require('node:crypto');
const {gzipSync}=require('node:zlib');
const vm=require('node:vm');

function preview(href,failConstructor=false){
  const workers=[], statuses=[];
  let processor;
  const stream={getAudioTracks:()=>[{}]};
  const noop=()=>{};
  class Microphone {
    sampleRate=1000;
    createMediaStreamSource(){ return {connect:noop,disconnect:noop}; }
    createScriptProcessor(){ return processor={connect:noop,disconnect:noop}; }
    createGain(){ return {gain:{},connect:noop,disconnect:noop}; }
    async resume(){}
    async close(){}
  }
  class Worker {
    constructor(url,options){
      if(failConstructor && url.pathname.endsWith('/hybrid-worker.js')) throw Error('blocked by runtime');
      this.url=url; this.options=options; this.messages=[]; workers.push(this);
    }
    postMessage(message){ this.messages.push(message); }
    terminate(){ this.terminated=true; }
    message(data){ this.onmessage({data}); }
  }
  const window={location:{href},AudioContext:Microphone};
  const video={captureStream:()=>stream,addEventListener:noop,removeEventListener:noop,paused:false,seeking:false,ended:false,
    playbackRate:1,readyState:4,currentTime:20};
  const context={window,Worker,URL,Date,Float32Array,Math,setTimeout,clearTimeout,
    document:{currentScript:{src:new URL('/tab-captions.js?v=source-bundle',href).href}}};
  vm.runInNewContext(readFileSync('dist/tab-captions.js','utf8'),context);
  return {
    workers,statuses,
    start:()=>window.CouncilTabCapture.startPlayer({video,mediaTimeline:true,onStatus:message=>statuses.push(message)}),
    stop:window.CouncilTabCapture.stop,
    queueAudio(){ for(let i=0;i<8;i++) processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(1000).fill(.1)}}); },
  };
}

test('the public VOD flag opts into the pinned worker and a loading failure reuses queued audio through Whisper',async t=>{
  const app=preview('https://example.test/?vod=5482&asr=hybrid');
  t.after(app.stop);
  await app.start();
  const fast=app.workers[0];
  assert.equal(fast.url.href,'https://example.test/asr/hybrid-worker.js?v=source-bundle');
  assert.equal(fast.messages[0].assetMode,'public');
  app.queueAudio();
  fast.message({type:'error',message:'invalid checksum'});
  assert.ok(fast.terminated);
  const base=app.workers[1];
  assert.equal(base.url.pathname,'/asr/worker.js');
  assert.equal(base.options.type,'module');
  assert.equal(base.messages[0].assetMode,undefined);
  fast.message({type:'ready'}); // An already queued message from the dead worker cannot select it again.
  assert.equal(app.workers.length,2);
  base.message({type:'ready',model:'Xenova/whisper-base'});
  assert.equal(base.messages[1].type,'audio');
  assert.ok(app.statuses.some(message=>message.includes('기본 음성 인식으로 전환')));
});

test('local keeps verified assets, public without flag remains Whisper, and worker creation failures recover',async t=>{
  for (const [href,mode,fail] of [
    ['http://127.0.0.1:4186/?asr=hybrid','local',false],
    ['https://example.test/?vod=5482',undefined,false],
    ['https://example.test/?vod=5482&asr=hybrid',undefined,true],
  ]){
    const app=preview(href,fail);
    t.after(app.stop);
    await app.start();
    assert.equal(app.workers[0].messages[0].assetMode,mode);
    assert.equal(app.workers[0].url.pathname,mode?'/asr/hybrid-worker.js':'/asr/worker.js');
  }
});

function hybridAssetsFixture() {
  const source=readFileSync('dist/asr/hybrid-worker.js','utf8');
  const files=new Map([
    [93039,['sherpa-onnx-wasm-web.js',Buffer.from('runtime web script')]],
    [53867,['sherpa-onnx-asr.js',Buffer.from('runtime ASR script')]],
    [15133855,['sherpa-onnx-wasm-web.wasm',Buffer.from('runtime WASM')]],
    [70784728,['encoder-epoch-99-avg-1.int8.onnx',Buffer.from('speech encoder')]],
    [11309084,['decoder-epoch-99-avg-1.onnx',Buffer.from('speech decoder')]],
    [2581421,['joiner-epoch-99-avg-1.int8.onnx',Buffer.from('speech joiner')]],
    [60246,['tokens.txt',Buffer.from('speech tokens')]],
  ]);
  const tar=[...files.values()].slice(0,3).flatMap(([name,bytes])=>{
    const header=Buffer.alloc(512);
    header.write('assets/'+name);
    header.write(bytes.length.toString(8),124);
    return [header,bytes,Buffer.alloc(512-bytes.length)];
  });
  const runtime=source.match(/const runtimeArchive='([^']+)'/)[1];
  const modelRoot=source.match(/const modelRoot='([^']+)'/)[1];
  const publicAssets=new Map([...files.values()].slice(3).map(([name,bytes])=>[modelRoot+name,bytes]));
  publicAssets.set(runtime,gzipSync(Buffer.concat([...tar,Buffer.alloc(1024)])));
  files.set(4351745,['archive',publicAssets.get(runtime)]);
  const localAssets=new Map(['encoder.onnx','decoder.onnx','joiner.onnx','tokens.txt']
    .map((name,index)=>['/asr-local/'+name,[...files.values()][index+3][1]]));
  // Substitute only fixture digests and lengths. The actual worker still performs real SHA-256 checks.
  const script=source.replace(/\b(\d+),'[a-f0-9]{64}'/g,(value,length)=>{
    const bytes=files.get(Number(length))?.[1];
    return bytes ? `${bytes.length},'${createHash('sha256').update(bytes).digest('hex')}'` : value;
  });
  return {script,publicAssets,localAssets,runtime,joiner:modelRoot+'joiner-epoch-99-avg-1.int8.onnx'};
}

async function runHybridFixture(fixture,caches,mode='public',assets=mode==='public'?fixture.publicAssets:fixture.localAssets) {
  const requests=[],messages=[],reads=[];
  const self={caches,location:new URL('https://example.test/asr/hybrid-worker.js'),postMessage:message=>messages.push(message)};
  const scope={self,URL,Blob,Response,DecompressionStream,TextDecoder,crypto:webcrypto,importScripts(){},
    async fetch(url,options) {
      requests.push(url);
      assert.equal(options.credentials,'omit');
      assert.equal(options.referrerPolicy,'no-referrer');
      return assets.has(url) ? new Response(assets.get(url)) : new Response(null,{status:404});
    },
    SherpaOnnx:async()=>({FS_createDataFile(_dir,name){reads.push(name);}}),
    OfflineRecognizer:class {handle=true;}
  };
  vm.runInNewContext(fixture.script,scope);
  await self.onmessage({data:{type:'init',assetMode:mode}});
  return {requests,messages,reads};
}

function hybridCacheStub() {
  const records=new Map(), deleted=[];
  const cache={
    async match(key){return records.get(key)?.clone();},
    async put(key,response){records.set(key,response);},
    async delete(key){deleted.push(key);return records.delete(key);}
  };
  return {records,deleted,cache,caches:{async open(){return cache;}}};
}

test('a fresh worker verifies and reuses the public runtime and four cached model files',async()=>{
  const fixture=hybridAssetsFixture(), storage=hybridCacheStub();
  const first=await runHybridFixture(fixture,storage.caches);
  assert.equal(first.messages.at(-1).type,'ready');
  assert.equal(first.requests.length,5);
  assert.equal(storage.records.size,5);
  const second=await runHybridFixture(fixture,storage.caches);
  assert.equal(second.messages.at(-1).type,'ready');
  assert.deepEqual(second.reads,first.reads);
  assert.deepEqual(second.requests,[]);

  storage.records.set(fixture.runtime,new Response(new Uint8Array(fixture.publicAssets.get(fixture.runtime).length)));
  storage.records.set(fixture.joiner,new Response(new Uint8Array([0])));
  const repaired=await runHybridFixture(fixture,storage.caches);
  assert.equal(repaired.messages.at(-1).type,'ready');
  assert.deepEqual(storage.deleted,[fixture.runtime,fixture.joiner]);
  assert.deepEqual(repaired.requests,[fixture.runtime,fixture.joiner]);
  assert.deepEqual((await runHybridFixture(fixture,storage.caches)).requests,[]);
});

test('unavailable storage does not block public audio and only valid pinned files are saved',async()=>{
  const fixture=hybridAssetsFixture();
  for(const caches of [
    undefined,
    {async open(){throw Error('storage denied');}},
    {async open(){return {async match(){throw Error('read denied');},async put(){throw Error('quota');}};}}
  ]) {
    const result=await runHybridFixture(fixture,caches);
    assert.equal(result.messages.at(-1).type,'ready');
    assert.equal(result.requests.length,5);
  }
  const storage=hybridCacheStub(), badNetwork=new Map(fixture.publicAssets);
  badNetwork.set(fixture.joiner,new Uint8Array(fixture.publicAssets.get(fixture.joiner).length));
  const rejected=await runHybridFixture(fixture,storage.caches,'public',badNetwork);
  assert.equal(rejected.messages.at(-1).type,'error');
  assert.equal(storage.records.has(fixture.joiner),false);

  let cacheOpened=false;
  const local=await runHybridFixture(fixture,{async open(){cacheOpened=true;}},'local');
  assert.equal(cacheOpened,false);
  assert.equal(local.messages.at(-1).model,'local-zipformer');
  assert.equal(local.requests.length,4);
});
