(function () {
  'use strict';
  const scriptUrl = new URL(document.currentScript.src);
  const workerUrl = new URL('asr/worker.js', scriptUrl);
  workerUrl.search = scriptUrl.search;
  function hybridAssets(playerMode, mediaTimeline) {
    if (!playerMode || !mediaTimeline || !window.location) return null;
    const page = new URL(window.location.href);
    if (page.searchParams.get('asr') !== 'hybrid') return null;
    if (page.protocol === 'http:' && ['127.0.0.1','localhost'].includes(page.hostname)) return 'local';
    return page.protocol === 'https:' ? 'public' : null;
  }
  let session = null;
  function stop(reason) {
    const s = session;
    if (!s) return;
    session = null;
    s.stopped = true;
    clearTimeout(s.loadTimer);
    clearTimeout(s.refinerTimer);
    s.removeMediaEvents?.();
    s.disconnectFeed?.();
    s.worker?.terminate();
    s.refiner?.terminate();
    s.reader?.cancel().catch(() => {});
    if (s.processor) { s.processor.onaudioprocess = null; s.processor.disconnect(); }
    s.source?.disconnect();
    s.silent?.disconnect();
    if (s.context) s.context.close().catch(() => {});
    if (!s.playerMode || s.personalLive) s.stream?.getTracks().forEach(t => t.stop());
    if (s.video && s.stream && s.video.srcObject === s.stream) { s.video.pause(); s.video.srcObject = null; }
    try { s.reportUnfinished?.(); }
    finally { s.onEnd?.(reason); }
  }
  async function start({video, onCue = () => {}, onCorrection = () => {}, onStatus = () => {}, onEnd = () => {}, onGap = () => {}, playerMode = false, mediaTimeline = false, getMediaPass, quality, hints='', aheadFeed}) {
    if (session) stop();
    if (!playerMode && !navigator.mediaDevices?.getDisplayMedia) throw new Error('이 브라우저에서는 화면 공유를 사용할 수 없습니다.');
    const personalLive=quality==='shared-grade' && !mediaTimeline;
    const buffered=playerMode && personalLive && typeof aheadFeed==='function';
    const assetMode=hybridAssets(playerMode,mediaTimeline);
    let hybrid=!!assetMode;
    const s = {video, onEnd, playerMode, personalLive, stopped:false, busy:false, ready:false, pending:[]};
    session = s;
    try {
      if (buffered) {
        // Already demuxed HLS audio uses its media clock, never a second capture device.
      } else if (playerMode) {
        if (typeof video.captureStream !== 'function') throw new Error('이 브라우저는 영상 오디오 캡처를 지원하지 않습니다. 탭 공유를 이용해 주세요.');
        s.stream = video.captureStream();
        if (!s.stream.getAudioTracks().length) throw new Error('영상 오디오가 아직 준비되지 않았습니다. 재생을 확인한 후 다시 시작해 주세요.');
      } else {
        // Called before any awaits so the browser can use the user's click activation.
        s.stream = await navigator.mediaDevices.getDisplayMedia({video:true, audio:true});
        if (s.stopped) { s.stream.getTracks().forEach(t => t.stop()); return; }
        if (!s.stream.getAudioTracks().length) throw new Error('공유된 오디오가 없습니다. 브라우저 탭과 탭 오디오 공유를 선택해 주세요.');
        s.stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (session === s) stop(); });
        video.srcObject = s.stream;
        video.muted = true; // Prevent a captured tab from being fed back into itself.
        video.playsInline = true;
        await video.play();
        if (s.stopped) return;
      }
      if (!buffered && personalLive && typeof window.MediaStreamTrackProcessor==='function') {
        const track=s.stream.getAudioTracks()[0];
        try { s.reader=new window.MediaStreamTrackProcessor({track}).readable.getReader(); }
        catch (error) {
          // Some implementations expose the processor for video tracks only.
          if (error.name!=='TypeError' && error.name!=='NotSupportedError') throw error;
        }
      }
      if (!buffered && !s.reader) {
        s.context = new (window.AudioContext || window.webkitAudioContext)();
        s.source = s.context.createMediaStreamSource(s.stream);
        s.processor = s.context.createScriptProcessor(4096, 1, 1);
        s.silent = s.context.createGain(); s.silent.gain.value = 0;
        s.source.connect(s.processor); s.processor.connect(s.silent); s.silent.connect(s.context.destination);
        if (personalLive && s.context.state==='suspended' && !navigator.userActivation?.isActive)
          throw Object.assign(Error('자막 연결을 눌러 방송 소리를 연결해 주세요.'),{code:'audio-activation-required'});
        await s.context.resume();
      }
      if (s.stopped) return;
      const fastUrl = new URL('asr/hybrid-worker.js', scriptUrl);
      fastUrl.search=scriptUrl.search;
      let blocks = [], length = 0, position = 0, firstFrameWallTime = null;
      let chunkWallStart=null, lastPacketAt=null;
      let liveChunk=null, decodeStarted=0, decodeRatio=0, firstSpeech=true;
      let silenceStart=null, silenceEnd=null;
      let cameraChanged=false, clearPrior=false;
      if (personalLive && playerMode && !buffered) s.sceneCut=()=>{cameraChanged=true;};
      let epoch = 0, dispatchedEpoch = 0, mediaStart = null, waiting = false, serial = 0, active = null;
      let dispatchedMediaPass;
      const refine={ready:false,busy:false,disabled:false,pending:[],active:null};
      if (mediaTimeline) {
        function invalidate() { ++epoch; s.pending = []; refine.pending = []; blocks = []; length = 0; mediaStart = null; }
        // Buffering only interrupts the partial PCM block; completed chunks keep their
        // original clock and may finish. A real seek/source reset still invalidates them.
        function wait() { waiting = true; blocks = []; length = 0; mediaStart = null; }
        function empty() { waiting = true; invalidate(); }
        function resume() { waiting = false; }
        let recovery = null, userUntil = 0;
        s.hlsRecovery = data => {
          if (Date.now() < userUntil || !data || !['bufferSeekOverHole','bufferNudgeOnStall'].includes(data.details)) return;
          recovery = {at:Date.now(), target:video.currentTime};
        };
        function userAction() { recovery = null; userUntil = Date.now()+1000; }
        s.userSeek = () => { userAction(); invalidate(); };
        function seek() {
          const safe = recovery && Date.now()-recovery.at <= 100 && Math.abs(video.currentTime-recovery.target)<0.01;
          recovery = null;
          if (!safe) return invalidate();
          // Never join audio across even an internally repaired discontinuity.
          blocks = []; length = 0; mediaStart = null;
        }
        const events = {seeking:seek,ratechange:invalidate,pause:invalidate,waiting:wait,playing:resume,emptied:empty,pointerdown:userAction,keydown:userAction};
        for (const [name, handler] of Object.entries(events)) video.addEventListener(name,handler);
        s.removeMediaEvents = () => { for (const [name, handler] of Object.entries(events)) video.removeEventListener(name,handler); };
      }
      let quietSamples=0, meterSamples=0, meterEnergy=0, voiceSeen=false, lastRate=0;
      const liveQueueSamples=60*16000;
      function reportGap(chunk, reason) {
        if (!personalLive) return;
        const {start,end,observedAt}=chunk;
        onGap({start,end,observedAt,reason});
      }
      function livePosition(at) {
        return Math.max(position,(at-firstFrameWallTime)/1000);
      }
      function reportPartial() {
        if (!(voiceSeen || (meterSamples && meterEnergy/meterSamples>=(220/32768)**2)) || !length || !lastRate || chunkWallStart===null) return;
        const start=livePosition(chunkWallStart);
        reportGap({start,end:start+length/lastRate,observedAt:chunkWallStart},'interrupted');
      }
      if (personalLive) s.reportUnfinished=()=>{
        if (liveChunk) reportGap(liveChunk,'interrupted');
        for (const chunk of s.pending) reportGap(chunk,'interrupted');
        reportPartial();
      };
      function dispatch(chunk) {
        s.busy = true;
        dispatchedEpoch = epoch;
        dispatchedMediaPass = chunk.mediaPass;
        if (personalLive) {
          liveChunk=chunk; decodeStarted=Date.now(); firstSpeech=false;
        }
        active = hybrid ? {...chunk,id:`${epoch}-${++serial}`,epoch,samples:chunk.samples.slice()} : null;
        const behind=personalLive && (decodeRatio>0.85 || (!buffered && Date.now()-chunk.observedAt-(chunk.end-chunk.start)*1000>5000));
        s.worker.postMessage({type:'audio', ...chunk,...(behind ? {catchUp:true} : {})}, [chunk.samples.buffer]);
      }
      function dispatchNext() {
        if (s.ready && !s.busy && s.pending.length) dispatch(s.pending.shift());
      }
      function queueLiveChunk(chunk) {
        let sampleCount=s.pending.reduce((total,item)=>total+item.samples.length,chunk.samples.length);
        const overflow=sampleCount>liveQueueSamples;
        while (sampleCount>liveQueueSamples && s.pending.length) {
          // Preserve the first utterance during model startup. Once decoding has
          // started, discard the oldest queued audio if needed to recover latency.
          const index=!s.ready && s.pending.length>1 ? 1 : 0;
          const [dropped]=s.pending.splice(index,1);
          sampleCount-=dropped.samples.length;
          reportGap(dropped,'backlog');
        }
        s.pending.push(chunk);
        if (overflow && s.ready) onStatus('음성 인식이 밀려 일부 구간을 건너뜁니다.');
      }
      function dispatchRefinement() {
        if (!hybrid || refine.disabled || !refine.ready || refine.busy || !refine.pending.length) return;
        const item=refine.pending.shift();
        if (item.epoch !== epoch) return dispatchRefinement();
        refine.busy=true; refine.active=item;
        const {samples,start,end}=item;
        s.refiner.postMessage({type:'audio',samples,start,end},[samples.buffer]);
      }
      function disableRefinement() {
        clearTimeout(s.refinerTimer);
        refine.disabled=true;
        refine.pending=[]; refine.active=null;
        s.refiner?.terminate();
        onStatus('빠른 자막은 계속 표시하며 추가 재인식은 중지했습니다.');
      }
      function queueRefinement(item) {
        if (refine.disabled) return;
        if (refine.pending.length>=2) refine.pending.shift();
        refine.pending.push(item);
        dispatchRefinement();
      }
      function markForReview(text) {
        return personalLive ? {flags:window.CouncilQuality?.reviewFlags?.(text) || []} : {};
      }
      function startRefiner() {
        if (!hybrid || s.refiner || refine.disabled) return;
        try {
          s.refiner=new Worker(workerUrl,{type:'module'});
          s.refinerTimer=setTimeout(()=>{ if (!s.stopped && !refine.ready) disableRefinement(); },300000);
          s.refiner.onmessage=({data}) => {
            if (s.stopped || refine.disabled) return;
            if (data.type==='ready') {
              clearTimeout(s.refinerTimer);
              refine.ready=true;
              dispatchRefinement();
            }
            else if (data.type==='result') {
              const item=refine.active; refine.active=null; refine.busy=false;
              if (item && item.epoch===epoch) {
                const text=typeof data.text==='string' ? data.text.trim() : '';
                if (text && !data.rejected) {
                  const result={id:item.id,start:item.start,end:item.end,text,rawText:text,rejected:false,stage:'refined',observedAt:null,
                    ...(item.mediaPass == null ? {} : {mediaPass:item.mediaPass})};
                  if (item.emitted) onCorrection(result); else onCue(result);
                }
              }
              dispatchRefinement();
            } else if (data.type==='error') disableRefinement();
          };
          s.refiner.onerror=()=>{
            if (!s.stopped && !refine.disabled) disableRefinement();
          };
          s.refiner.postMessage({type:'init',mediaTimeline:true,hints});
        } catch (_) { disableRefinement(); }
      }
      function workerFailed(message) {
        if (s.stopped) return;
        if (!hybrid) { onStatus(message); stop(message); return; }
        clearTimeout(s.loadTimer);
        clearTimeout(s.refinerTimer);
        s.worker?.terminate();
        s.refiner?.terminate();
        if (active?.epoch===epoch) {
          const {samples,start,end,observedAt,silenceStart,mediaPass}=active;
          s.pending.unshift({samples,start,end,observedAt,silenceStart,mediaPass});
        }
        active=null; liveChunk=null;
        refine.disabled=true; refine.pending=[]; refine.active=null;
        hybrid=false; s.ready=false; s.busy=false;
        onStatus('빠른 자막을 불러오지 못해 기본 음성 인식으로 전환합니다.');
        startWorker();
      }
      function workerMessage({data}) {
        if (data.type === 'progress') {
          const p = data.progress;
          if (p.status === 'progress' && Number.isFinite(p.progress)) {
            if (personalLive) {
              if (!p.file?.endsWith('.onnx') || !p.loaded || p.loaded<=(s.downloaded?.get(p.file) || 0)) return;
              (s.downloaded ??=new Map()).set(p.file,p.loaded);
              armLoadTimer(s.worker);
              const mb=Math.round([...s.downloaded.values()].reduce((sum,n)=>sum+n,0)/1e6);
              if (mb!==s.progressMB) {
                s.progressMB=mb;
                onStatus(mb>=249 ? 'Whisper Small 인식을 준비하고 있습니다.' : `Whisper Small 모델 준비 중 · ${mb} / 249 MB`);
              }
            } else {
              onStatus(`음성 인식 모델 준비 중 · ${Math.round(p.progress)}%`);
            }
          }
          else if (p.status === 'initiate' && !personalLive) onStatus('음성 인식 모델을 준비하고 있습니다.');
        } else if (data.type === 'ready') {
          if (personalLive && data.model!=='Xenova/whisper-small') {
            workerFailed('개인 자막에 필요한 Whisper Small 모델을 불러오지 못했습니다.');
            return;
          }
          clearTimeout(s.loadTimer);
          s.ready = true;
          if (hybrid) startRefiner();
          onStatus(hybrid ? '빠른 자막을 표시하고 추가 재인식을 준비합니다.' : personalLive ? 'Whisper Small로 방송 음성을 듣고 있습니다.' : mediaTimeline && data.model === 'Xenova/whisper-tiny'
            ? '경량 음성 모델로 영상 오디오를 듣고 있습니다.'
            : playerMode ? '영상 오디오를 듣고 있습니다.' : '탭 오디오를 듣고 있습니다.');
          dispatchNext();
        } else if (data.type === 'result') {
          s.busy = false;
          const item=active; active=null;
          const completed=liveChunk; liveChunk=null;
          if (personalLive && completed && completed.end>completed.start) {
            const cost=Math.max(0,Date.now()-decodeStarted)/1000/(completed.end-completed.start);
            decodeRatio=Math.max(cost,decodeRatio*0.55);
          }
          if (dispatchedEpoch === epoch) {
            const text=typeof data.text==='string' ? data.text.trim() : '';
            const observedAt=personalLive ? completed?.observedAt : mediaTimeline || firstFrameWallTime===null
              ? null : firstFrameWallTime+Number(data.start)*1000;
            const playback=dispatchedMediaPass == null ? {} : {mediaPass:dispatchedMediaPass};
            if (hybrid && item) {
              item.emitted=!!text;
              if (item.emitted) onCue({id:item.id,stage:'draft',displayText:data.displayText?.trim(),text,rawText:text,rejected:!!data.rejected,start:item.start,end:item.end,observedAt,...playback});
              queueRefinement(item);
            } else if (completed && data.rejected) reportGap(completed,'recognition');
            else if (text) {
              const split=completed && data.turnBreak;
              const first=split && text.slice(0,split.index).trim();
              const second=split && text.slice(split.index).trim();
              if (split && Number.isInteger(split.index) && split.index>0 && split.index<text.length &&
                  first && second && Number.isFinite(split.offset) && split.offset>=.4 &&
                  split.offset<=data.end-data.start-.4 && Number.isFinite(observedAt)) {
                const cut=data.start+split.offset;
                for (const [part,start,end,clock] of [[first,data.start,cut,observedAt],
                  [second,cut,data.end,observedAt+Math.round(split.offset*1000)]]) {
                  onCue({text:part,rawText:part,rejected:false,start,end,observedAt:clock,
                    timingBasis:'speech-pause',...playback,...markForReview(part)});
                }
              } else {
                onCue({text,rawText:text,rejected:!!data.rejected,start:data.start,end:data.end,observedAt,...playback,...markForReview(text)});
              }
            }
          }
          dispatchNext();
        } else if (data.type === 'error') {
          workerFailed('음성 인식 오류: ' + data.message);
        }
      }
      function armLoadTimer(worker) {
        clearTimeout(s.loadTimer);
        s.loadTimer=setTimeout(()=>{
          if (!s.stopped && s.worker===worker && !s.ready)
            workerFailed('음성 인식 모델을 불러오지 못했습니다. 네트워크와 브라우저 보안 설정을 확인해 주세요.');
        }, personalLive ? 300000 : hybrid && assetMode==='public' ? 180000 : 120000);
      }
      function startWorker() {
        try {
          const worker=hybrid ? new Worker(fastUrl) : new Worker(workerUrl,{type:'module'});
          s.worker=worker;
          worker.onmessage=event=>{ if (!s.stopped && s.worker===worker) workerMessage(event); };
          worker.onerror=event=>{
            if (!s.stopped && s.worker===worker) workerFailed('음성 인식 모듈 오류: '+event.message);
          };
          armLoadTimer(worker);
          worker.postMessage({type:'init',mediaTimeline,...(personalLive ? {quality,hints} : {}),
            ...(hybrid ? {assetMode} : mediaTimeline ? {hints} : {})});
        } catch (error) {
          workerFailed('음성 인식 모듈 오류: '+error.message);
        }
      }
      // When a long window hits the time limit, a brief pause between
      // sustained levels can be a better place to split than mid-word.
      // This only segments audio. It does not identify a speaker.
      function levelBreak(samples,rate) {
        const frame=Math.round(rate/50), levels=[];
        if (!(frame>0)) return 0;
        for(let i=0;i+frame<=samples.length;i+=frame) {
          let sum=0;
          for(let j=i;j<i+frame;j++) sum+=samples[j]*samples[j];
          levels.push(sum/frame);
        }
        const floor=(220/32768)**2;
        function typical(start,end) {
          const active=levels.slice(start,end).filter(x=>x>=floor);
          if(active.length<(end-start)*.42) return 0;
          active.sort((a,b)=>a-b);
          return active[Math.floor(active.length*.72)];
        }
        let gap=0,best=0;
        for(let i=0;i+120<=levels.length;i++) {
          if (levels[i]<floor) {gap++;continue;}
          if(gap>=6 && gap<=50 && i-gap>=Math.max(120,levels.length*.60)) {
            const end=i-gap;
            const a=typical(end-50,end),b=typical(i,i+50);
            const c=typical(end-120,end),d=typical(i,i+120);
            // Reject a transient peak, a brief aside and competing boundaries.
            if (a && b && c && d && Math.max(Math.min(a/b,c/d),Math.min(b/a,d/c))>=2.2**2) {
              if (best) return 0;
              best=Math.round((i-gap/2)*frame);
            }
          }
          gap=0;
        }
        return best;
      }
      function meter(input,rate) {
        // Use the publisher's quiet-window threshold and prefer breaks in speech.
        for (const sample of input) {
          meterEnergy+=sample*sample;
          if (++meterSamples>=rate/10) {
            const quiet=meterEnergy/meterSamples<(220/32768)**2;
            quietSamples=quiet ? quietSamples+meterSamples : 0;
            voiceSeen ||= !quiet;
            meterSamples=meterEnergy=0;
          }
        }
      }
      function receiveAudio(input,rate,mediaEnd) {
        if (personalLive) {
          const now=buffered ? mediaEnd : Date.now();
          const paused=!buffered && playerMode && (video.paused || video.seeking || video.ended || video.readyState<2);
          const delta=lastPacketAt===null ? 0 : now-input.length/rate*1000-lastPacketAt;
          if (paused || (lastPacketAt!==null && (buffered ? Math.abs(delta)>180 : now-lastPacketAt>1000))) {
            reportPartial();
            blocks=[]; length=quietSamples=meterSamples=meterEnergy=0; chunkWallStart=null;
            voiceSeen=false;
            cameraChanged=false; clearPrior=true;
            silenceStart=silenceEnd=null;
          }
          if (paused) return;
          lastPacketAt=now; lastRate=rate;
          if (chunkWallStart===null) chunkWallStart=now-input.length/rate*1000;
        }
        if (mediaTimeline) {
          if (waiting || video.paused || video.seeking || video.ended || video.readyState < 2) return;
          if (mediaStart === null) mediaStart = Math.max(0, video.currentTime - input.length / rate * video.playbackRate);
        }
        // The callback receives a completed input block; anchor its first sample, then use the sample clock.
        if (firstFrameWallTime === null) firstFrameWallTime = buffered ? 0 : Date.now() - (position + input.length / rate) * 1000;
        blocks.push(new Float32Array(input)); length += input.length;
        let containsVoice=false, cut=false, hardLimit=false;
        if (personalLive) {
          meter(input,rate);
          // Whisper pads even short inputs to 30 s. Start at the first natural
          // break, then avoid many short jobs while the decoder is occupied.
          const idle=s.ready && !s.busy && !s.pending.length;
          // Buffered HLS often supplies 16 s before the model is initialized.
          // Bound its first voiced job just as when the model is already warm.
          const opening=firstSpeech && voiceSeen && (idle || (buffered && !s.ready && !s.pending.length));
          const pressure=!idle || decodeRatio>0.85;
          const minSeconds=opening ? 4.5 : 5;
          const pause=opening || length>=13*rate ? 0.4 : pressure && voiceSeen ? 1.1 : 0.7;
          const atBreak=length>=rate*minSeconds && quietSamples>=rate*pause;
          // Finish the current PCM window at a camera change. Avoid promoting
          // flashes or sub-second inserts to separate, unreliable decodes.
          cut=cameraChanged; cameraChanged=false;
          const atCut=cut && length>=rate*3.5 && s.pending.length<2;
          if (cut && !atCut) clearPrior=true;
          if (!atBreak && !atCut && length<rate*(opening ? 10 : 16)) return;
          hardLimit=!cut && !atBreak && !opening && length>=16*rate && s.pending.length<2;
          containsVoice=voiceSeen;
          quietSamples=meterSamples=meterEnergy=0; voiceSeen=false;
        } else if (length < Math.round(rate*8)) return;
        let joined = new Float32Array(length), off=0;
        for (const b of blocks) { joined.set(b,off); off += b.length; }
        blocks=[]; length=0;
        const splitAt=hardLimit && levelBreak(joined,rate);
        if (splitAt) {
          const rest=joined.subarray(splitAt);
          blocks=[rest]; length=rest.length;
          meter(rest,rate);
          joined=joined.subarray(0,splitAt);
        }
        const output = new Float32Array(Math.floor(joined.length * 16000 / rate));
        let energy=0;
        for (let i=0; i<output.length; i++) {
          const x=i*rate/16000, j=Math.floor(x), f=x-j;
          output[i]=joined[j]*(1-f)+(joined[Math.min(j+1,joined.length-1)]||0)*f;
          energy += output[i]*output[i];
        }
        const start = mediaTimeline ? mediaStart : personalLive ? livePosition(chunkWallStart) : position;
        const end = mediaTimeline ? video.currentTime : start + joined.length/rate;
        const observedAt=chunkWallStart;
        chunkWallStart=splitAt ? observedAt+joined.length/rate*1000 : null;
        mediaStart = null; position = mediaTimeline ? position+joined.length/rate : end;
        if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
        if (!containsVoice && Math.sqrt(energy/output.length) < (personalLive ? 0.004 : 0.003)) {
          if (personalLive) {
            if (silenceEnd===null || Math.abs(start-silenceEnd)>0.3) silenceStart=start;
            silenceEnd=end;
            if (cut) clearPrior=true;
          }
          return;
        }
        const contiguousSilence=silenceEnd!==null && Math.abs(start-silenceEnd)<=0.3;
        const mediaPass=mediaTimeline ? getMediaPass?.() : undefined;
        const chunk={samples:output, start, end,...(personalLive ? {observedAt} : {}),
          ...(clearPrior ? {resetContext:true} : {}),
          ...(splitAt ? {levelBreak:true} : {}),
          ...(mediaPass == null ? {} : {mediaPass}),
          ...(contiguousSilence ? {silenceStart} : {})};
        silenceStart=silenceEnd=null;
        clearPrior=cut || !!splitAt;
        if (s.ready && !s.busy) dispatch(chunk);
        else if (personalLive) queueLiveChunk(chunk);
        else {
          // Retain a short FIFO for VOD: inference is often slower than playback.
          // Live tab capture keeps its low-latency latest-chunk policy.
          const capacity = mediaTimeline ? 4 : 1;
          if (s.pending.length >= capacity) {
            const dropped=s.pending.shift();
            if (mediaTimeline && dropped.mediaPass != null) {
              onGap({start:dropped.start,end:dropped.end,mediaPass:dropped.mediaPass,reason:'backlog'});
            }
            if (s.ready) onStatus('인식 속도가 느려 일부 구간을 건너뜁니다.');
          }
          s.pending.push(chunk);
        }
      }
      async function readTrack() {
        try {
          while (!s.stopped) {
            const {value:frame,done}=await s.reader.read();
            if (done) break;
            try {
              const mono=new Float32Array(frame.numberOfFrames);
              const channel=new Float32Array(mono.length);
              for (let i=0;i<frame.numberOfChannels;i++) {
                frame.copyTo(channel,{planeIndex:i,format:'f32-planar'});
                for (let j=0;j<mono.length;j++) mono[j]+=channel[j]/frame.numberOfChannels;
              }
              receiveAudio(mono,frame.sampleRate);
            } finally { frame.close(); }
          }
          if (!s.stopped) workerFailed('영상의 오디오 트랙이 종료되었습니다.');
        } catch (error) {
          if (!s.stopped) workerFailed('영상 오디오를 읽을 수 없습니다. '+error.message);
        }
      }
      if (buffered) {
        // Break the HLS segment into 20 ms blocks to keep existing silence and
        // backlog rules. Absolute media-time milliseconds travel in observedAt
        // until the presentation queue maps them to the displayed picture.
        s.disconnectFeed=aheadFeed((samples,start)=>{
          if (s.stopped || !Number.isFinite(start) || !(samples instanceof Float32Array)) return;
          for(let i=0;i<samples.length;i+=320) {
            const part=samples.subarray(i,i+320);
            receiveAudio(part,16000,start*1000+(i+part.length)/16);
          }
        });
      }
      else if (s.reader) void readTrack();
      else s.processor.onaudioprocess=e=>receiveAudio(e.inputBuffer.getChannelData(0),s.context.sampleRate);
      onStatus(personalLive ? 'Whisper Small 모델을 준비합니다.' : '음성 인식 모델을 준비하고 있습니다.');
      startWorker();
    } catch (error) {
      if (session === s) stop();
      throw error;
    }
  }
  window.CouncilTabCapture = {start, startPlayer: options => start({...options, playerMode:true}), stop,
    sceneCut: video => { if (session?.video === video) session.sceneCut?.(); },
    userSeek: video => { if (session?.video === video) session.userSeek?.(); },
    hlsRecovery: (video, data) => { if (session?.video === video) session.hlsRecovery?.(data); }};
})();

