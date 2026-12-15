/* Read the official player locally. A nameplate is a visual observation, not a speaker label. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CouncilLiveNameplates = {observe:api.observe};
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';

  const CDN = 'https://cdn.jsdelivr.net/npm/';
  const TESSERACT = CDN + 'tesseract.js@6.0.1/dist/';
  const INTEGRITY = 'sha384-r1ru3tcf6FhnCFR4B7pIFG+BhFF9LlFtz/P1y4pblWn3AGs9y3lBx5SKLNf4+rED';
  const SAMPLE_INTERVAL = 6000;
  const splitRegions = [
    [85/855,399/481,96/855,37/481,-8,130], [584/855,406/481,96/855,31/481,0,155],
    // Different committee cameras frame the desk and witness plates at different heights.
    [74/855,364/481,86/855,39/481,-8,130], [595/855,393/481,90/855,28/481,0,175],
    // Verified 2026-12-07 live split-screen framing: wide margin around all 3 syllables of the desk nameplate.
    [78/855,360/481,112/855,52/481,-8,135], [80/855,366/481,108/855,44/481,-8,145],
    // Mirrored left-table nameplates sit near the bottom-right of the left pane.
    [250/855,360/481,130/855,56/481,8,135], [240/855,365/481,135/855,52/481,0,145],
    [62/855,364/481,106/855,46/481,-8,155], [589/855,388/481,107/855,37/481,0,150],
    [578/855,404/481,106/855,34/481,0,175],
    [58/855,364/482,119/855,50/482], [622/855,387/482,119/855,50/482]
  ];
  const singleRegions = [
    // Budget committee, center desk (2895) and the angled desk in VOD 5633 at 03:48.
    [496/1280,662/720,214/1280,58/720,0,158], [281/1080,510/608,128/1080,54/608,-8,150],
    [0.075,0.680,0.245,0.222], [0.380,0.735,0.305,0.193],
    [106/1280,458/720,111/1280,58/720]
  ];
  const officeRoles = [
    '소통관','공보관','감사관','재난안전관','위원장','부위원장','의장','부의장','전문위원','사무국장',
    '실장','국장','과장','팀장','소장','본부장','단장','센터장','담당관','주무관','대표이사','부장','원장'
  ];
  const detailedOffice = /^(?:AI)?[가-힣]{1,15}(?:실장|국장|과장|팀장|부장|소장|본부장|단장|센터장|담당관|주무관|대표이사|원장)$/u;
  const councilLabel = '성남시의회|(?:의회운영|행정교육|경제환경|문화복지(?:체육)?|도시건설|예산결산특별|윤리특별)?위원회|부위원장|위원장|부의장|의장|의원|위원';
  const memberPrefix = new RegExp('^(?:'+councilLabel+')+','u');
  const memberSuffix = new RegExp('(?:'+councilLabel+')+$','u');
  const nodeNameCorrection = typeof module !== 'undefined' && module.exports && typeof require === 'function'
    ? require('./name-correction.js') : null;
  let library;

  function loadLibrary() {
    if (!library) {
      library = new Promise((resolve,reject) => {
        const script = root.document.createElement('script');
        script.src=TESSERACT+'tesseract.min.js';
        script.integrity=INTEGRITY;
        script.crossOrigin='anonymous';
        const timer=root.setTimeout(()=>fail(),20000);
        function fail() {
          root.clearTimeout(timer);
          script.remove();
          reject(new Error('명패 인식 모듈을 불러오지 못했습니다.'));
        }
        script.onload=()=>{
          root.clearTimeout(timer);
          if (typeof root.Tesseract?.createWorker==='function') resolve(root.Tesseract);
          else fail();
        };
        script.onerror=fail;
        root.document.head.append(script);
      }).catch(error => { library=null; throw error; });
    }
    return library;
  }

  function hangul(value) {
    return typeof value==='string' ? value.normalize('NFKC').replace(/[^가-힣]/gu,'') : '';
  }
  function officeLabel(value) {
    return typeof value==='string' ? value.normalize('NFKC').replace(/[^가-힣A-Za-z]/gu,'')
      .replace(/^(?:ai|에이아이)(?=[가-힣])/iu,'AI') : '';
  }
  function hasOneVowelChange(heard, name) {
    if (heard.length!==name.length) return false;
    let changes=0;
    for (let i=0;i<heard.length;i++) {
      if (heard[i]===name[i]) continue;
      const a=heard.charCodeAt(i)-0xac00, b=name.charCodeAt(i)-0xac00;
      // The observed plate errors change one medial vowel and keep the onset and coda.
      if (Math.floor(a/588)!==Math.floor(b/588) || a%28!==b%28 || ++changes>1) return false;
    }
    return changes===1;
  }
  function observation(meeting, readings, divided, capturedAt) {
    const members=new Set((meeting.members || []).filter(name=>/^[가-힣]{2,4}$/u.test(name)));
    const roster=[...members];
    const staffNames=new Set((meeting.staffRoster || []).map(row=>hangul(row?.name)));
    const permittedRoles=new Set([...officeRoles,...(meeting.staffRoster || [])
      .map(row=>officeLabel(row?.role)).filter(role=>role.length>=2 && role.length<=18)]);
    const matchMember=root.CouncilNameCorrection?.matchMember || nodeNameCorrection?.matchMember;
    const names=new Map(), roles=new Set();
    let ambiguousLine=false;
    for (const {text,confidence} of readings) {
      if (!Number.isFinite(confidence) || confidence<35) continue;
      for (const line of String(text || '').split(/\n/u)) {
        const plate=hangul(line);
        if (!plate) continue;
        // An office prefix also matters when it appears on the member's own plate.
        const presiding=plate.match(/부위원장|위원장|부의장|의장/u);
        if (presiding) roles.add(presiding[0]);
        // Strip only known council labels, so a name inside a sentence cannot become a match.
        const name=members.has(plate) ? plate : plate.replace(memberPrefix,'').replace(memberSuffix,'');
        if (members.has(name)) {
          names.set(name,Math.max(confidence,names.get(name) || 0));
          continue;
        }
        const office=officeLabel(line);
        if (permittedRoles.has(office) || (confidence>=78 && detailedOffice.test(office))) {
          roles.add(office);
          continue;
        }
        if (roster.filter(member=>plate.includes(member)).length>1) {
          ambiguousLine=true;
          continue;
        }
        if (confidence<50 || name.length<2 || name.length>4 || staffNames.has(name) || typeof matchMember!=='function') continue;
        const match=matchMember(name,roster,{allowSurname:false,strictOnly:true});
        if (members.has(match) && hasOneVowelChange(name,match)) {
          names.set(match,Math.max(confidence,names.get(match) || 0));
        }
      }
    }
    const matchedMembers=ambiguousLine ? [] : [...names.keys()];
    const split=!!divided;
    const usable=!split && !ambiguousLine && !roles.size && matchedMembers.length===1 && names.get(matchedMembers[0])>=68;
    return {capturedAt,matchedMembers,roles:[...roles],split,usable};
  }

  function splitBorder(context,width,height) {
    const middle=Math.round(width/2), top=Math.round(height*0.13), length=Math.round(height*0.64);
    const pixels=context.getImageData(middle-5,top,11,length).data;
    for (let x=3;x<=7;x++) {
      let hits=0;
      for (let y=0;y<length;y+=3) {
        const idx=(y*11+x)*4, left=idx-12, right=idx+12;
        const white=pixels[idx]>=218 && pixels[idx+1]>=218 && pixels[idx+2]>=218;
        if (white && pixels[idx]>Math.min(pixels[left],pixels[right])+25) hits++;
      }
      if (hits>=Math.ceil(length/3)*0.76) return true;
    }
    return false;
  }

  function cropFrame(canvas,region,crop,prepared) {
    const [x,y,w,h,angle=0,threshold]=region;
    const sw=Math.max(1,Math.round(w*canvas.width)), sh=Math.max(1,Math.round(h*canvas.height));
    const sx=Math.round(x*canvas.width),sy=Math.round(y*canvas.height);
    const scale=Math.min(4,440/sw);
    const ww=Math.round(sw*scale),hh=Math.round(sh*scale),padding=16;
    crop.width=ww+2*padding;
    crop.height=hh+2*padding;
    const context=crop.getContext('2d');
    context.fillStyle='#fff';
    context.fillRect(0,0,crop.width,crop.height);
    context.translate(crop.width/2,crop.height/2);
    context.rotate(angle*Math.PI/180);
    if (!threshold) {
      context.filter='grayscale(1) contrast(1.7)';
      context.drawImage(canvas,sx,sy,sw,sh,-ww/2,-hh/2,ww,hh);
      return;
    }
    // Threshold the glyphs before rotating. Post-rotation thresholding can erase thin strokes.
    prepared.width=ww;
    prepared.height=hh;
    const staging=prepared.getContext('2d',{willReadFrequently:true});
    staging.drawImage(canvas,sx,sy,sw,sh,0,0,ww,hh);
    const pixels=staging.getImageData(0,0,ww,hh);
    for (let i=0;i<pixels.data.length;i+=4) {
      const luminance=.299*pixels.data[i]+.587*pixels.data[i+1]+.114*pixels.data[i+2];
      pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=luminance>=threshold ? 0 : 255;
    }
    staging.putImageData(pixels,0,0);
    context.drawImage(prepared,-ww/2,-hh/2);
  }

  function observe({video,meeting,onObservation=()=>{},onStatus=()=>{},onError=onStatus}) {
    if (!video || !meeting?.members?.length) return () => {};
    const canvas=root.document.createElement('canvas'), crop=root.document.createElement('canvas');
    const prepared=root.document.createElement('canvas');
    const context=canvas.getContext('2d',{willReadFrequently:true});
    let stopped=false, timer, worker, lastVideoTime, status;
    function report(message) {
      if (!stopped && status!==message) { status=message; onStatus(message); }
    }
    function stop() {
      if (stopped) return;
      stopped=true;
      root.clearTimeout(timer);
      if (worker) void worker.terminate().catch(()=>{});
    }
    function fail(message) {
      if (stopped) return;
      stop();
      onError(message);
    }
    function next(delay=SAMPLE_INTERVAL) {
      if (!stopped) timer=root.setTimeout(()=>void sample(),delay);
    }
    async function sample() {
      if (stopped) return;
      if (root.document.hidden || video.paused || video.ended || video.seeking || video.readyState<2 ||
          !video.videoWidth || !video.videoHeight || video.currentTime===lastVideoTime) return next();
      try {
        lastVideoTime=video.currentTime;
        canvas.width=Math.min(video.videoWidth,1080);
        canvas.height=Math.round(video.videoHeight*canvas.width/video.videoWidth);
        const capturedAt=new Date().toISOString();
        context.drawImage(video,0,0,canvas.width,canvas.height);
        const divided=splitBorder(context,canvas.width,canvas.height);
        const readings=[];
        for (const region of divided ? splitRegions : [...singleRegions,...splitRegions.slice(0,4)]) {
          if (stopped || video.seeking) return next();
          cropFrame(canvas,region,crop,prepared);
          const {data}=await worker.recognize(crop);
          readings.push({text:data?.text,confidence:data?.confidence});
        }
        if (!stopped && !video.seeking && video.currentTime>=lastVideoTime) {
          const result=observation(meeting,readings,divided,capturedAt);
          // OCR completes asynchronously, so expose the video time of the sampled frame.
          onObservation({...result,mediaTime:lastVideoTime});
          report(result.matchedMembers.length || result.roles.length
            ? '영상 명패를 읽고 있습니다.' : '현재 화면에서 확인된 명패가 없습니다.');
        }
        next();
      } catch (error) {
        fail(error?.name==='SecurityError' ? '이 영상은 브라우저에서 명패를 읽을 수 없습니다.' : '영상 명패 인식이 중단됐습니다.');
      }
    }
    report('한글 명패 인식을 준비하고 있습니다.');
    void (async()=>{
      try {
        const ocr=await loadLibrary();
        if (stopped) return;
        const ready=await ocr.createWorker('kor',ocr.OEM.LSTM_ONLY,{
          workerPath:TESSERACT+'worker.min.js',corePath:CDN+'tesseract.js-core@6.0.0',
          langPath:CDN+'@tesseract.js-data/kor@1.0.0/4.0.0_best_int'
        });
        if (stopped) return void ready.terminate().catch(()=>{});
        worker=ready;
        await worker.setParameters({tessedit_pageseg_mode:ocr.PSM.SINGLE_LINE});
        next(0);
      } catch {
        fail('한글 명패 인식을 시작하지 못했습니다.');
      }
    })();
    return stop;
  }

  return {observe,observation,splitBorder};
});
