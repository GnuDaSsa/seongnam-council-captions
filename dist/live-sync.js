/* Queue HLS speech ahead of presentation. Only released rows enter personal records. */
(function(root) {
  'use strict';
  const TARGET=17, EXTRA=9, LOCAL='http://127.0.0.1:4197';
  const finite=Number.isFinite;
  const current=v=>finite(v.currentTime) ? v.currentTime : 0;
  const key=f=>f && f.type==='main' && Number.isSafeInteger(f.sn) ? f.cc+':'+f.sn : '';
  const byStart=(a,b)=>a.start-b.start;
  const playing=v=>!v.paused && !v.seeking && !v.ended && v.readyState>=2;
  // Keep a small wall-time history as well as media time. An ASR result can
  // arrive after a pause or a stall. The earlier nameplate still belongs to
  // the wall time when that picture actually passed the playhead.
  function presentation(video,callbacks) {
    let waiting=[], history=[], last=null, stopped=false, seeking=false, floor=-Infinity;
    const seen=new Set(), active=new Map();
    function wallTime(media) {
      const anchor=history.findLast(h=>h.t<=media+.005) || history[0];
      return Math.round(anchor.now+1000*(media-anchor.t)/anchor.rate);
    }
    function finish(t,cut=false) {
      for(const [id,row] of active) {
        if(!cut && row.end>t)continue;
        active.delete(id);
        const end=cut?Math.min(Date.now(),row.expected):wallTime(row.end);
        if(cut || Math.abs(end-row.expected)>150)callbacks.onTiming?.(id,end,cut);
      }
    }
    function tick() {
      if (stopped || seeking || !playing(video)) return;
      const t=current(video), now=Date.now(), rate=video.playbackRate||1;
      const drift=last ? Math.abs(t-last.t-(now-last.now)*rate/1000) : Infinity;
      if (!last || drift>.28 || rate!==last.rate || now-last.now>500) {
        history.push({t,now,rate});
        if (history.length>320) history.shift();
        last=history.at(-1);
      }
      finish(t);
      while(waiting.length && waiting[0].start<=t+.005) {
        const row=waiting.shift();
        if (row.start<floor) continue;
        const observedAt=wallTime(row.start), expected=wallTime(Math.min(t,row.end))+
          Math.round(Math.max(0,row.end-t)*1000/rate);
        const {gap,...cue}=row;
        const duration=Math.max(.001,(expected-observedAt)/1000);
        if(!gap && row.end>t) active.set(row.id,{end:row.end,expected});
        (gap ? callbacks.onGap : callbacks.onCue)({...cue,end:cue.start+duration,observedAt});
      }
    }
    function enqueue(row,gap=false) {
      if (stopped || !finite(row.start) || !finite(row.end) || row.end<=row.start || row.start<floor) return;
      const id=(gap?'g':'c')+':'+Math.round(1000*row.start)+':'+Math.round(1000*row.end);
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size>1000) seen.delete(seen.values().next().value);
      waiting.push({...row,gap,id});waiting.sort(byStart);
      if (waiting.length>220) waiting.shift();
      tick();
    }
    const interrupt=()=>{last=null;};
    const seek=()=>{finish(0,true);seeking=true;interrupt();};
    const resume=()=>{
      if(seeking) {
        const to=current(video);
        floor=Math.max(floor,to-.06);
        waiting=waiting.filter(r=>r.start>=floor);
        history=[];last=null;seeking=false;
      }
      tick();
    };
    const events={timeupdate:tick,playing:resume,seeking:seek,seeked:resume,pause:interrupt,waiting:interrupt,ratechange:interrupt};
    for(const [e,fn] of Object.entries(events)) video.addEventListener(e,fn);
    const timer=root.setInterval(tick,80);
    tick();
    return {enqueue,tick,close(){
      stopped=true;waiting=[];history=[];active.clear();root.clearInterval(timer);
      for(const [e,fn] of Object.entries(events)) video.removeEventListener(e,fn);
    }};
  }

  function create({video,Hls,mode,meetingId,info,play,fallback}) {
    const Loader=Hls?.DefaultConfig?.loader;
    const Offline=root.OfflineAudioContext||root.webkitOfflineAudioContext;
    if (mode==='off'||typeof Loader!=='function'||!Hls?.Events?.FRAG_BUFFERED||
        typeof root.CouncilExtractAudio!=='function'||!Offline||!root.AbortController) return null;
    let stopped=false, holding=true, connected=false, failed=false, busy=false, playingOnce=false;
    let watchdog, deadline, engine, callbacks, presenter, consumer, ctx, pendingPair, pairTimer, firstBuffer;
    let lastEnd, lastSeq, lastCC, bufferedEnough=false, serverReady=false;
    const loading=new Map(), seen=new Set(), queue=[], controllers=new Set();
    const local=mode==='local';
    // Wait for the first response when the initial playlist fills unusually
    // fast. A slow recognizer must never extend the startup deadline.
    function readyToPlay() {
      if(holding && bufferedEnough && (engine==='browser'||serverReady)) {
        release();
        setDetail();
      }
    }
    const syncPath='/api/live/sync?meetingId='+encodeURIComponent(meetingId);
    const say=text=>{if(!stopped)info(text);};
    function release() {
      if(stopped||!holding) return;
      holding=false;root.clearTimeout(deadline);
      if (!playingOnce && video.paused) play();
    }
    function onPlay() {playingOnce=true;release();setDetail();}
    function setDetail() {
      if (holding) say('자막 준비 중');
      else if (engine==='server') say(local?'이 PC 서버 · 자막 맞춤':'서버 · 자막 맞춤');
      else if (engine==='browser') say(local?'서버 미연결 · 브라우저 전사':'브라우저 · 자막 맞춤');
      else say('자막 연결 중');
    }
    function stop() {
      if (stopped) return;
      stopped=true;connected=false;
      for(const id of [watchdog,deadline,pairTimer]) root.clearTimeout(id);
      for(const controller of controllers) controller.abort();
      controllers.clear();loading.clear();queue.length=0;pendingPair=null;
      presenter?.close();
      video.removeEventListener('playing',onPlay);
    }
    function fail() {
      if(stopped||failed)return;
      failed=true;
      const resume=holding;
      stop();
      fallback(resume);
    }
    async function request(path,init,ms) {
      if(stopped) throw Error('Closed');
      const controller=new root.AbortController();
      controllers.add(controller);
      const timer=root.setTimeout(()=>controller.abort(),ms);
      try {
        const response=await root.fetch(path,{...init,cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal});
        if(!response.ok)throw Error('Speech service unavailable');
        return await response.json();
      } finally {root.clearTimeout(timer);controllers.delete(controller);}
    }
    function fromWorker(cue,gap=false) {
      if(stopped||!finite(cue.observedAt))return;
      const start=Math.max(0,cue.observedAt/1000);
      presenter.enqueue({...cue,start,end:start+cue.end-cue.start},gap);
    }
    async function browser() {
      if(stopped)return;
      engine='browser';setDetail();
      await root.CouncilTabCapture.startPlayer({...callbacks,
        aheadFeed:read=>{consumer=read;return ()=>{consumer=null;};},
        onCue:cue=>fromWorker(cue),onGap:gap=>fromWorker(gap,true),
        onEnd:reason=>{if(!stopped){stop();callbacks.onEnd(reason);}}
      });
      if(!consumer&&!stopped)throw Error('Missing audio decoder');
      if(!stopped)readyToPlay();
    }
    async function feedBrowser(clip,start) {
      ctx??=new Offline(1,1,16000);
      const sound=await ctx.decodeAudioData(clip.audio.slice().buffer);
      if(stopped)return;
      if(sound.sampleRate!==16000 || !sound.length || sound.length>201600 || Math.abs(sound.duration-clip.duration)>.18)throw Error('Audio clock mismatch');
      const mono=new Float32Array(sound.length);
      for(let j=0;j<sound.numberOfChannels;j++){
        const samples=sound.getChannelData(j);
        for(let i=0;i<mono.length;i++) mono[i]+=samples[i]/sound.numberOfChannels;
      }
      consumer(mono,start);
    }
    async function feedServer(clip,start,item) {
      // The public route fetches only the scheduled council segment. A loopback
      // recognizer receives the extracted AAC only after explicit selection.
      const path=local?LOCAL+'/transcribe':syncPath+'&sn='+item.sn+'&count='+item.count;
      const data=await request(path,local ? {method:'POST',headers:{'Content-Type':'audio/mp4'},body:clip.audio} :
        {method:'POST',headers:{'Content-Type':'application/json'},body:'{}'},11000);
      if(stopped)return;
      if(data.version!==1 || !finite(data.duration) || Math.abs(data.duration-clip.duration)>.15 ||
          !Array.isArray(data.cues) || data.cues.length>50)throw Error('Invalid speech response');
      if(!local){
        const hash=await root.crypto.subtle.digest('SHA-256',clip.audio);
        const digest=[...new Uint8Array(hash)].map(v=>v.toString(16).padStart(2,'0')).join('');
        if(data.digest!==digest)throw Error('Different source segment');
      }
      const rows=data.cues.map(c=>{
        if(!finite(c?.start)||!finite(c.end)||c.start<0||c.end<=c.start||c.end>data.duration+.03||
           !c.text?.trim()||c.text.length>2000)throw Error('Invalid subtitle');
        const flags=Array.isArray(c.flags) ? c.flags.filter(f=>typeof f==='string'&&f.length<80).slice(0,12) : [];
        return {start:start+c.start,end:start+c.end,text:c.text,rawText:typeof c.rawText==='string'?c.rawText.slice(0,2000):c.text,
          flags:[...new Set([...flags,...(root.CouncilQuality?.reviewFlags?.(c.text)||[])])]};
      });
      if(!stopped) {
        for(const row of rows.sort(byStart))presenter.enqueue(row);
        serverReady=true;
        readyToPlay();
      }
    }
    async function drain(){
      if(stopped||busy||!engine||!connected)return;
      busy=true;
      try {
        while(!stopped && queue.length) {
          const item=queue.shift(), clip=item.clip;
          let start=Math.max(0,item.start+clip.offset);
          if (lastCC===item.cc && lastSeq+1===item.sn && Math.abs(lastEnd-start)<.12) start=lastEnd;
          lastSeq=item.sn+item.count-1;lastCC=item.cc;lastEnd=start+clip.duration;
          if(engine==='server'){
            try {await feedServer(clip,start,item);continue;}
            catch { if(stopped)return;await browser(); }
          }
          await feedBrowser(clip,start);
        }
      } catch {fail();}
      finally {busy=false;}
    }
    function submit(item) {
      if(stopped)return;
      if(queue.length>=7){fail();return;}
      queue.push(item);void drain();
    }
    function flushPair() {
      if(!pendingPair)return;
      const prev=pendingPair;pendingPair=null;root.clearTimeout(pairTimer);
      submit(prev);
    }
    function prepare(item) {
      if (pendingPair) {
        const prev=pendingPair;
        if (item.cc===prev.cc && item.sn===prev.sn+1 && Math.abs(item.start-prev.start-prev.clip.duration)<.18 &&
             item.clip.duration+prev.clip.duration<=12) {
          try {
            const bytes=new Uint8Array(prev.bytes.length+item.bytes.length);
            bytes.set(prev.bytes);bytes.set(item.bytes,prev.bytes.length);
            const clip=root.CouncilExtractAudio(bytes,prev.bytes.length);
            pendingPair=null;root.clearTimeout(pairTimer);
            submit({...prev,count:2,bytes:null,clip});
            return;
          } catch { /* Keep two separate jobs when timing or frame boundaries disagree. */ }
        }
        flushPair();
      }
      if(engine!=='browser' && item.clip.duration<6.6 && (holding||item.start-current(video)>9)){
        pendingPair=item;
        pairTimer=root.setTimeout(flushPair,6850);
      }else submit(item);
    }
    function buffered(_,data){
      if (stopped)return;
      const frag=data?.frag,id=key(frag);
      if(!id || seen.has(id))return;
      const bytes=loading.get(id);
      loading.delete(id);
      if(!bytes || !finite(frag.start)){fail();return;}
      let clip;
      try{clip=root.CouncilExtractAudio(bytes);}catch{fail();return;}
      seen.add(id);if(seen.size>96)seen.delete(seen.values().next().value);
      const start=finite(frag.elementaryStreams?.video?.startPTS)?frag.elementaryStreams.video.startPTS:frag.start;
      if(!finite(clip.offset)||Math.abs(clip.offset)>1 || !finite(clip.duration) || clip.duration<.25 ||
         !finite(frag.duration)||Math.abs(clip.duration-frag.duration)>.8){fail();return;}
      root.clearTimeout(watchdog);
      firstBuffer??=start;
      prepare({sn:frag.sn,cc:frag.cc,start,clip,count:1,bytes});
      if(holding) {
        const ahead=Math.max(0,start+clip.duration-Math.max(firstBuffer,current(video)));
        say('자막 준비 '+Math.min(TARGET,Math.round(ahead))+' / '+TARGET+'초');
        if(ahead>=TARGET-.25){bufferedEnough=true;readyToPlay();}
      }
    }
    // Save before Hls.js transfers ownership of the buffer to its demux worker.
    class MainLoader extends Loader {
      load(context,config,callbacks) {
        const id=key(context.frag);
        if(stopped || !id)return super.load(context,config,callbacks);
        return super.load(context,config,{...callbacks,onSuccess:(response,...rest)=>{
          if(!stopped && response.data?.byteLength && response.data.byteLength<=8*1024*1024) {
            loading.set(id,new Uint8Array(response.data).slice());
            if(loading.size>12)loading.delete(loading.keys().next().value);
          }
          return callbacks.onSuccess(response,...rest);
        }});
      }
    }
    async function begin(options){
      if(stopped||connected)return;
      connected=true;callbacks=options;presenter=presentation(video,options);
      let health;
      if(local)say('이 PC의 전사 서버 연결 중');
      try{health=await request(local?LOCAL+'/health':syncPath,{},local?15000:1600);}catch{}
      if(stopped)return;
      if(health?.ready===true && health.version===1 && health.model==='whisper-small'){
        engine='server';setDetail();
        if(local)try{root.localStorage?.setItem('council-live-engine','local');}catch{}
      }else{
        try{await browser();}catch{fail();return;}
      }
      void drain();
    }
    return {
      options:{lowLatencyMode:false,liveSyncDuration:TARGET,liveMaxLatencyDuration:60,
        maxBufferLength:38,backBufferLength:35,startOnSegmentBoundary:true,fLoader:MainLoader},
      attach(hls){
        hls.on(Hls.Events.FRAG_BUFFERED,buffered);
        video.addEventListener('playing',onPlay);
        say('자막 준비 중');
        deadline=root.setTimeout(()=>{release();setDetail();},EXTRA*1000);
        watchdog=root.setTimeout(()=>{if(!seen.size)fail();},14000);
      },
      get holding(){return holding&&!stopped;},
      get active(){return !stopped;},
      begin,stop
    };
  }
  root.CouncilLiveSync={create,presentation};
})(window);
