/* Audio stays in this browser. The model and runtime are downloaded from their public hosts. */
import './quality.js';
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';
const SMALL_REVISION = '2d67713f236afa48a18992566e7647f6ca848e13';
const councilTerms = '성남시의회 회의 발언입니다. 의장, 의원, 위원장, 성남시, 예산, 조례, 집행부.';
let transcriber, sharedGrade, meetingTokens, decoderPrefix, previousText='', previousEnd=null, committeeHint='';

// Trim only quiet edges and keep 300 ms of context, including quiet syllables.
function speechSamples(samples) {
  const frame = 320, pad = 4800;
  let first=-1, last=0, active=0;
  for (let start=0; start<samples.length; start+=frame) {
    const end=Math.min(start+frame,samples.length);
    let energy=0;
    for (let i=start; i<end; i++) energy+=samples[i]*samples[i];
    if (energy/(end-start) < 0.003**2) continue;
    if (first<0) first=start;
    last=end;
    active+=end-start;
  }
  if (active<960) return null;
  return {audio:samples.subarray(Math.max(0,first-pad), Math.min(samples.length,last+pad)), voicedSeconds:active/16000};
}

function contextTokens(value) {
  // A meeting label or a prior recognition must never inject Whisper control tokens.
  return transcriber.tokenizer.encode(' '+value.replace(/<\|[^<>]*\|>/gu,' '), null, {add_special_tokens:false});
}
// In the pinned Transformers.js 2.17.2 loop the callback sees the prompt
// plus generated tokens. Finishing the sole beam returns normally. Never
// retain a beam or throw out of the generator to cancel a bad first pass.
function stopRepeatedSpeech(beams,promptLength) {
  if (!Array.isArray(beams) || beams.length!==1) return;
  const beam=beams[0], ids=beam?.output_token_ids;
  if (!Array.isArray(ids) || beam.done || Object.isFrozen(beam)) return;
  const n=ids.length-promptLength;
  if (n<8 || n%2) return;
  // Avoid decoding normal prefixes on each token. Check the text itself too
  // so currency, dates and other digit sequences cannot finish the beam.
  for (let width=1;width<=6 && 4*width<=n;width++) {
    let i=ids.length-1;
    while (i>=ids.length-3*width && ids[i]===ids[i-width]) i--;
    if (i>=ids.length-3*width) continue;
    const value=transcriber.tokenizer.decode(ids.slice(promptLength),{skip_special_tokens:true});
    if (/([가-힣]{2,12})\1{5,}$/u.test(value.replace(/\s+/gu,'')) && suspectText(value)) beam.done=true;
    return;
  }
}
async function decodeSpeech(features, prompt, maxTokens, beams=1, trimLoop=false) {
  const [sequence]=await transcriber.model.generate(features, {
    decoder_input_ids:prompt, forced_decoder_ids:null, num_beams:beams, do_sample:false,
    max_new_tokens:maxTokens,
    ...(trimLoop && beams===1 ? {callback_function:rows=>stopRepeatedSpeech(rows,prompt.length)} : {})
  });
  // The generated sequence includes the prompt, which is not part of the audio.
  return transcriber.tokenizer.decode(sequence.slice(prompt.length),{skip_special_tokens:true}).trim();
}
function suspectText(text) {
  // A normal budget amount (1,000,000,000) is not a phrase loop.
  const compact=text.replace(/(?<![\d,])\d{1,3}(?:,\d{3}){1,7}(?![\d,])/gu,'#')
    .replace(/[\s\p{P}\p{S}]/gu,'');
  return compact.length>=12 && /(.{2,20}?)\1{3,}/u.test(compact);
}

const letters=text=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
// One decode may contain the end of a member's question and an officer's
// reply. Split only when the text and a real gap in the captured PCM agree.
function measuredTurnBreak(samples,text) {
  if (typeof text!=='string' || samples.length<32000 || /[“”‘’「」『』"'<>]|\uFFFD/u.test(text)) return null;
  const pair=/^([^?？]{3,}(?:까|나요|가요|죠|세요|건지요|습니까|있어요|없어요)[?？])\s*((?:(?:네|예)[.,，\s]+)?(?:저희(?:가|는|쪽|부서|시)|말씀하신|질의하신|답변\s*드리|그렇습니다|맞습니다|아닙니다)[^?？]*)$/u.exec(text);
  if (!pair || /(?:라고|라며)\s*(?:했|말씀|물었|인용)|질문드리|여쭤보/u.test(pair[2])) return null;
  const left=letters(pair[1]).length, right=letters(pair[2]).length;
  if (left<4 || right<4 || !/(?:습니다|겠습니다|입니다|드리|저희가|저희는)/u.test(pair[2])) return null;
  const rate=16000,frame=320,activity=[];
  for(let i=0;i+frame<=samples.length;i+=frame) {
    let energy=0;
    for (let k=i;k<i+frame;k++) energy+=samples[k]*samples[k];
    activity.push(energy/frame>=(220/32768)**2);
  }
  for(let i=1;i<activity.length-1;i++) {
    if (activity[i] && !activity[i-1] && !activity[i+1]) activity[i]=false;
  }
  const voiced=activity.filter(Boolean).length;
  let total=0, start=-1;
  const candidates=[];
  for(let i=0;i<activity.length;i++) {
    if (!activity[i]) {
      if (start<0) start=i;
      continue;
    }
    if (start>=0 && i-start>=18 && total>=23 && voiced-total>=23) {
      const error=Math.abs(total/voiced-left/(left+right));
      if (error<=.13) candidates.push({error,offset:(start+i)*frame/(2*rate)});
    }
    start=-1;total++;
  }
  candidates.sort((a,b)=>a.error-b.error);
  if (!candidates.length || (candidates.length>1 && candidates[1].error-candidates[0].error<.06)) return null;
  return {index:pair[1].length,offset:candidates[0].offset};
}

function recoveryBreak(audio,text) {
  const length=letters(text).length, rate=16000, frame=320;
  if (audio.length<rate*9 || length<3 || length>42) return 0;
  const pauses=[];
  let voiced=0, lastEnd=0;
  for (let start=0; start<audio.length; start+=frame) {
    const end=Math.min(start+frame,audio.length);
    let energy=0;
    for (let i=start;i<end;i++) energy+=audio[i]*audio[i];
    if (energy/(end-start)<0.005**2) continue;
    const gap=start-lastEnd;
    if (voiced && gap>=rate*0.22 && gap<=rate*1.25) {
      pauses.push({split:Math.round((lastEnd+start)/2),before:voiced,width:gap});
    }
    voiced+=end-start;
    lastEnd=end;
  }
  if (voiced<5.5*rate || voiced<audio.length*0.38 || length>3.9*voiced/rate) return 0;
  let best=0, score=0;
  for (const pause of pauses) {
    const smallerSide=Math.min(pause.before,voiced-pause.before);
    if (smallerSide<Math.max(1.8*rate,voiced*0.22)) continue;
    const balance=smallerSide+Math.min(pause.width,0.7*rate)*0.35;
    if (balance>score) { score=balance; best=pause.split; }
  }
  return best;
}
function preservesPhrase(source,candidate) {
  if (candidate.includes(source)) return true;
  if (source.length<9) return false;
  // Count ordered adjacent pairs so isolated syllables in unrelated speech do not count as agreement.
  let matched=0, from=0;
  for (let i=1;i<source.length;i++) {
    const found=candidate.indexOf(source.slice(i-1,i+1),from);
    if (found>=0) { matched++; from=found+1; }
  }
  return matched>=0.70*(source.length-1);
}
function recoveredText(original,left,right) {
  const base=letters(original), a=letters(left), b=letters(right), expanded=a+b;
  if (![a,b].every(part=>part.length>=4 && /[가-힣]/u.test(part)) || suspectText(left+' '+right) ||
      expanded.length<base.length+Math.max(6,Math.ceil(base.length*0.30)) ||
      preservesPhrase(a,b) || preservesPhrase(b,a) || !preservesPhrase(base,expanded) ||
      !(base.match(/\d+/g) || []).every(number=>expanded.includes(number))) return original;
  return left+' '+right;
}

async function recognizeSmall(data) {
  const speech=speechSamples(data.samples);
  const silenceLinked=Number.isFinite(data.silenceStart) && data.silenceStart<=data.start &&
    data.start-data.silenceStart<=12 && Math.abs(data.silenceStart-previousEnd)<0.3;
  const prior=!data.resetContext && previousEnd!==null && (Math.abs(data.start-previousEnd)<0.3 || silenceLinked) ? previousText : '';
  previousText=''; previousEnd=data.end;
  if (!speech) return {text:'',rejected:false};
  const {audio,voicedSeconds}=speech;
  const {processor}=transcriber;
  const previousTokens=prior ? contextTokens(prior).slice(-40) : [];
  // Do not let the previous text or meeting terms swamp the quieter
  // side of an abrupt change in recorded level.
  const prompt=data.levelBreak ? decoderPrefix.transcribe :
    [decoderPrefix.previous,...meetingTokens,...previousTokens,...decoderPrefix.transcribe];
  const {input_features}=await processor(audio);
  function decode(beams,features=input_features,length=audio.length,decoderPrompt=prompt,trimLoop=false) {
    return decodeSpeech(features,decoderPrompt,Math.max(32,Math.min(160,Math.ceil(length/16000*8))),beams,trimLoop);
  }
  const spoken = value => self.CouncilQuality.spokenText(value).trim();
  // Greedy decoding avoids the v2 beam search's early sentence endings on conversational clips.
  // A long uninterrupted turn benefits from two candidates on its first pass.
  const firstBeams=!data.catchUp && data.samples.length>=16*16000 ? 2 : 1;
  const busySpeech=data.catchUp && !data.levelBreak && voicedSeconds>=3.5 && audio.length>=8*16000;
  const decoded=await decode(firstBeams,input_features,audio.length,prompt,busySpeech);
  let text=spoken(decoded);
  if (decoded && !text) return {text:'',rejected:false};
  // With only a short burst of energy the decoder can generate a TV sign-off.
  // Preserve brief genuine answers such as "네" and "맞습니다".
  const unusable=value=>(voicedSeconds<.18 && letters(value).length>5) ||
    /\uFFFD|(?:,\s*(\d{3}))(?:,\s*\1){7}(?!\d)/u.test(value);
  if (unusable(text)) return {text:'',rejected:true};
  // VOD 5483 30:32: across several speakers Whisper echoed only the
  // committee name. Never propagate a repeated hint into the next prompt.
  const hintOnly=value=>{
    const s=letters(value);
    // Under load even a 16 s answer can collapse into "예산," or "의원,".
    // Retry without the meeting / previous turn only after sustained voice.
    if (voicedSeconds>=3.5 && (s==='성남시의회회의발언입니다' || s===letters(councilTerms))) return true;
    if (voicedSeconds>=2.4 && /^(?:의장|의원|위원장|성남시|예산|조례|집행부)+$/u.test(s)) return true;
    // The decoder can combine words from the glossary with the session
    // number. Retry only an entire prompt, never a real agenda sentence.
    if (voicedSeconds>=3.5 && /^(?:성남시의회회의발언입니다)?(?:의장|의원|위원장|성남시|예산|조례|집행부|제\d{1,3}회추가경정예산안?){0,12}제\d{1,3}회의발언입니다$/u.test(s)) return true;
    if (voicedSeconds>=3.5 && /^성남시의회회의발언입니다(?:의장|의원|위원장|성남시|예산|조례|집행부){2,10}$/u.test(s)) return true;
    if (voicedSeconds>=7 && (/^제\d{1,3}회$/u.test(s) ||
        /^0몬[ \t]+PT$/u.test(value))) return true;
    if (voicedSeconds>=3.5 && !/[.!?。！？\d]/u.test(value) && /^([가-힣]{7,20})\1+$/u.test(s) &&
        /(?:의원|위원장|집행부|위원회)/u.test(s) && !/(?:니다|세요|어요|해요|군요|지요)$/u.test(s)) return true;
    return !!committeeHint && !!s && s.length%committeeHint.length===0 &&
      s===committeeHint.repeat(s.length/committeeHint.length) &&
      (voicedSeconds>=4 || (voicedSeconds>=2 && s.length>committeeHint.length));
  };
  const echo=hintOnly(text);
  const longTitleEcho=echo && !prior && voicedSeconds>=7 && audio.length>=12*16000 &&
    !!committeeHint && letters(text)===committeeHint;
  const stuck=busySpeech && (longTitleEcho || (!echo && suspectText(text)));
  if (echo || stuck) {
    try {
      // A loop on a clipped word can survive a second pass with the same
      // onset. Give the decoder the usual 300 ms lead-in and no committee
      // or speaker context. The caption still covers the original PCM only.
      let features=input_features, length=audio.length, retry=decoderPrefix.transcribe;
      if (stuck) {
        const padded=new Float32Array(audio.length+4800);
        padded.set(audio,4800);
        features=(await processor(padded)).input_features;
        length=padded.length;
        retry=[decoderPrefix.previous,...contextTokens(councilTerms),...decoderPrefix.transcribe];
      }
      const fresh=spoken(await decode(1,features,length,retry));
      if (!fresh || hintOnly(fresh) || suspectText(fresh)) return {text:'',rejected:true};
      text=fresh;
    } catch {return {text:'',rejected:true};}
  } else if (suspectText(text) || (!text && voicedSeconds>=2.4)) {
    // As in the shared producer, spend extra decoding on suspicious audio only.
    // Keeping the current meeting hints without the last utterance limits repeated spillover.
    const retryPrompt=[decoderPrefix.previous,...meetingTokens,...decoderPrefix.transcribe];
    try {
      const alternative=spoken(await decode(data.catchUp ? 2 : 5,input_features,audio.length,retryPrompt));
      if (alternative && !suspectText(alternative)) text=alternative;
    } catch { /* Keep the first result available for the review decision. */ }
  } else if (!data.catchUp && data.samples.length>=10*16000) {
    // On time, a very short hypothesis between sustained voices can omit a whole phrase.
    const hasTime=()=>!Number.isFinite(data.observedAt) || Date.now()-data.observedAt<(data.end-data.start)*2000+6000;
    const split=hasTime() && recoveryBreak(audio,text);
    if (split) {
      try {
        const leftAudio=audio.subarray(0,split), rightAudio=audio.subarray(split);
        const left=spoken(await decode(1,(await processor(leftAudio)).input_features,leftAudio.length));
        if (left && !suspectText(left) && hasTime()) {
          const right=spoken(await decode(1,(await processor(rightAudio)).input_features,rightAudio.length));
          text=recoveredText(text,left,right);
        }
      } catch { /* An optional split must not discard the completed first pass. */ }
    }
  }
  if (unusable(text)) return {text:'',rejected:true};
  const rejected=hintOnly(text) || suspectText(text) || (!text && voicedSeconds>=2.4);
  const turnBreak=text && !rejected && measuredTurnBreak(data.samples,text);
  if (text && !rejected) previousText=(turnBreak ? text.slice(turnBreak.index).trim() : text).slice(-300);
  return {text,rejected,...(turnBreak ? {turnBreak} : {})};
}

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      sharedGrade=data.quality==='shared-grade';
      const { pipeline, env } = await import(TRANSFORMERS);
      env.allowLocalModels = false;
      if (sharedGrade && self.location?.protocol==='http:' && ['127.0.0.1','localhost'].includes(self.location.hostname)) {
        // A loopback preview can share verified weights across browser profiles on this PC.
        env.allowLocalModels=true;
        env.localModelPath=self.location.origin+'/preview-models/'+SMALL_REVISION+'/';
      }
      const threads = sharedGrade && self.crossOriginIsolated
        ? Math.min(3,Math.max(1,(self.navigator.hardwareConcurrency || 1)-1)) : 1;
      env.backends.onnx.wasm.numThreads = threads;
      const options = {
        quantized: true,
        ...(sharedGrade ? {revision:SMALL_REVISION} : {}),
        progress_callback: p => self.postMessage({type:'progress', progress:p})
      };
      let model = sharedGrade ? 'Xenova/whisper-small' : data.mediaTimeline ? 'Xenova/whisper-base' : 'Xenova/whisper-tiny';
      try {
        transcriber = await pipeline('automatic-speech-recognition', model, options);
      } catch (error) {
        if (sharedGrade || !data.mediaTimeline) throw error;
        model = 'Xenova/whisper-tiny';
        transcriber = await pipeline('automatic-speech-recognition', model, options);
      }
      const hints=typeof data.hints==='string' ? data.hints.slice(0,500).trim() : '';
      meetingTokens=decoderPrefix=undefined;
      committeeHint=letters(hints.match(/(?:의회운영|행정교육|경제환경|문화복지체육|도시건설|예산결산특별|윤리특별)위원회|본회의/u)?.[0] || '');
      if (sharedGrade || (data.mediaTimeline && hints)) {
        const {tokenizer}=transcriber;
        // Long agenda strings exceeded the prompt budget and could stop in
        // the middle of a Korean syllable. A roster is not evidence of speech.
        const topic=sharedGrade && !data.mediaTimeline && committeeHint ? committeeHint : hints;
        meetingTokens=contextTokens(councilTerms+' '+topic).slice(0,72);
        decoderPrefix={
          previous:tokenizer.encode('<|startofprev|>',null,{add_special_tokens:false})[0],
          transcribe:[transcriber.model.config.decoder_start_token_id,
            ...tokenizer.get_decoder_prompt_ids({language:'korean',task:'transcribe',no_timestamps:true}).map(pair=>pair[1])]
        };
        previousText=''; previousEnd=null;
      }
      self.postMessage({type:'ready',model,threads});
    } catch (error) { self.postMessage({type:'error', message:String(error?.message || error)}); }
  } else if (data.type === 'audio' && transcriber) {
    try {
      if (sharedGrade) {
        const result=await recognizeSmall(data);
        self.postMessage({type:'result',...result,start:data.start,end:data.end});
        return;
      }
      let decoded;
      if (decoderPrefix) {
        const {input_features}=await transcriber.processor(data.samples);
        const prompt=[decoderPrefix.previous,...meetingTokens,...decoderPrefix.transcribe];
        decoded=await decodeSpeech(input_features,prompt,128);
      } else {
        const result=await transcriber(data.samples,{language:'korean',task:'transcribe',max_new_tokens:128});
        decoded=result.text;
      }
      const text = self.CouncilQuality.spokenText(decoded);
      self.postMessage({type:'result', text, rejected:self.CouncilQuality.repeated(text), start:data.start, end:data.end});
    } catch (error) { self.postMessage({type:'error', message:String(error?.message || error)}); }
  }
};
