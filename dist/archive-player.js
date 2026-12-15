(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const video = el('vod-video');
  const VOD_EPOCH = Date.UTC(2000,0,1);
  let meetings = [], meeting = null, hls = null, loaded = false, resolveGeneration = 0;
  let scheduleRequest = null;
  let initialSeekCleanup = null;
  let capture = false, generation = 0, generated = [], catalogCues = [], track = 'existing', canGenerate = false;
  let renderedCues = null, cueButtons = [], activeButton = null, recentCue = null, captureError = '';
  let speechContext = [];
  let vodObservations = [], vodGaps = [], visualPass = 0, nameplateLease = null, interruptedAt = null;
  let nameplateStatus = null;
  const cuePasses = new WeakMap();
  let reference = null, referenceRequest = null, referenceState = 'idle';
  let attributionMeeting = null, capturedReference = null, capturedRequest = null;
  const captureContexts = new WeakMap(), followingCue = new WeakMap(), blockedCues = new WeakSet();
  const reportTools=window.CouncilPersonalCaptionReport;
  const reportMode=reportTools?.modeFor?.(location.origin);
  const showReportForm=reportMode==='hosted' ? reportTools.bindForm(el('vod-report'),el('caption-report-template')) : null;
  const reportDrafts=new WeakMap();
  let selectedReport=null, reportDismissed=false;
  const pageUrl=new URL(location.href);
  const loopback=pageUrl.protocol==='http:' && ['127.0.0.1','localhost'].includes(pageUrl.hostname);
  const hybrid=pageUrl.searchParams.get('asr')==='hybrid';

  function updateAsrOptions() {
    const options=el('vod-asr-options'), toggle=el('vod-asr-toggle'), label=el('vod-asr-current');
    if (!options || !toggle || !label) return;
    const id=String(meeting?.id || '');
    options.hidden=!(canGenerate && /^[1-9][0-9]{0,7}$/.test(id) && (loopback || pageUrl.protocol==='https:'));
    if (options.hidden) return;
    const next=new URL(pageUrl);
    next.searchParams.set('view','vod');
    next.searchParams.set('vod',id);
    next.searchParams.set('track','personal');
    const pending=initialSeekCleanup && pageUrl.searchParams.get('vod')===id ? Number(pageUrl.searchParams.get('t')) : null;
    const position=pending ?? Number(video.currentTime);
    if (Number.isFinite(position) && position>=0) next.searchParams.set('t',String(Math.round(position*1000)/1000));
    else next.searchParams.delete('t');
    if (!hybrid) next.searchParams.set('asr','hybrid');
    else if (loopback) next.searchParams.set('asr','whisper');
    else next.searchParams.delete('asr');
    const current=hybrid ? '빠른 자막 선택됨' : '기본 인식 선택됨';
    const action=hybrid ? '기본 인식으로 돌아가기' : '빠른 자막 사용';
    if (label.textContent!==current) label.textContent=current;
    if (toggle.textContent!==action) toggle.textContent=action;
    if (toggle.href!==next.href) toggle.href=next.href;
  }

  function stamp(value) {
    const n = Math.max(0, Math.floor(Number(value) || 0));
    return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
      .map(part => String(part).padStart(2, '0')).join(':');
  }
  function cueList() { return track === 'existing' ? catalogCues : generated; }
  function updateTrackSummary() {
    const personal = track === 'personal';
    const sourceStatus = {loading:'발언자 대조 자료를 불러오는 중입니다.', ready:'이 회의의 공식 발언록과 인식한 문장을 대조합니다.',
      empty:'공식 발언록이 아직 없습니다.', error:'공식 발언록을 불러오지 못했습니다.'};
    const sharedStatus = capturedReference ? ' 당시 생중계 자막과도 대조합니다.' : meeting?.liveMeetingId ? ' 당시 회의 명부와 자기소개를 대조합니다.' : '';
    el('vod-track-summary').textContent = personal
      ? '현재 재생 위치의 음성을 받아씁니다. ' + (sourceStatus[referenceState] || '') + sharedStatus
      : catalogCues[0]?.source === 'live_archive'
        ? '당시 생중계에서 수집한 자막입니다. 시각은 수집 시작 기준입니다.'
        : '영상에 미리 준비한 자막입니다. 각 발언에 회의록 대조 여부를 표시합니다.';
  }
  function updateTrackUI(message) {
    updateTrackSummary();
    updateAsrOptions();
    const personal = track === 'personal';
    el('vod-mode-existing').checked = !personal;
    el('vod-mode-personal').checked = personal;
    el('vod-generate').hidden = !personal || capture || !canGenerate;
    el('vod-stop').hidden = !personal || !capture;
    if (message) el('vod-caption-status').textContent = message;
    else if (!personal) el('vod-caption-status').textContent = catalogCues.length
      ? `현재 영상에 기존 자막 ${catalogCues.length}개 구간이 있습니다.`
      : '이 영상에 기존 자막이 없습니다. 지금 음성 인식을 선택해 생성할 수 있습니다.';
    else if (!canGenerate) el('vod-caption-status').textContent = '영상 연결을 확인할 수 없어 음성 인식을 시작할 수 없습니다.';
    else if (!capture) el('vod-caption-status').textContent = generated.length
      ? '생성한 개인 자막이 있습니다. 재생 중 다시 생성할 수 있습니다.'
      : '영상을 재생한 뒤 ‘음성 인식 시작’을 누르세요.';
  }
  function referenceDecision(cue, context) {
    if (cue.malformedText) return;
    const aligned = window.CouncilVodSpeaker?.assess(meeting,cue);
    if (aligned) return aligned;
    const official=reference && window.CouncilVodTranscript?.assess(meeting,cue,reference,context);
    return official || window.CouncilVodTranscript?.assessCaptured?.(meeting,cue,capturedReference);
  }
  function blocksAttribution(decision) {
    // An inconclusive transcript match leaves independent roster and OCR evidence usable.
    return decision?.blocked && decision.reason!=='ambiguous-speaker';
  }
  function withReferenceRoster(selected, data) {
    const candidateOnly=!!selected.memberRoster?.candidateOnly;
    const members = new Set(candidateOnly ? [] : (selected.members || []));
    const currentStaff = candidateOnly ? [] : (selected.staffRoster || []).filter(row => !row.candidateOnly);
    const staff = new Map(currentStaff.map(row => [row.name + '|' + row.role, row]));
    for (const {name,role} of data.turns) {
      if (!/^[가-힣]{2,4}$/.test(name) || typeof role !== 'string' || !role.trim()) continue;
      if (/^(?:의원|위원|(?:부)?의장|(?:부)?위원장|위원장대리|의장직무대리)$/.test(role)) members.add(name);
      else if (!staff.has(name + '|' + role)) staff.set(name + '|' + role,{name,role,source:data.sourceUrl});
    }
    return {...selected, members:[...members], staffRoster:[...staff.values()]};
  }
  function reconcileHybrid(item,context) {
    if (!item.hybridDraft || !item.hybridRefinement) return;
    const draft={...item,...item.hybridDraft,stage:'draft',speakerConflict:false};
    const refined={...item,...item.hybridRefinement,stage:'refined',speakerConflict:false};
    cuePasses.set(draft,cuePasses.get(item));
    cuePasses.set(refined,cuePasses.get(item));
    const draftContext=context.map(row=>row===item ? draft : row);
    const refinedContext=context.map(row=>row===item ? refined : row);
    const beforeDecision=referenceDecision(draft,draftContext), afterDecision=referenceDecision(refined,refinedContext);
    const before=inferFromContext(draft,draftContext,beforeDecision || null), after=inferFromContext(refined,refinedContext,afterDecision || null);
    const afterConflict=blocksAttribution(afterDecision) || !!(before?.name && after?.name && before.name!==after.name);
    const independentAgreement=!!before?.name && before.name===after?.name && !after.officialReference;
    const beforeConflict=!!beforeDecision?.blocked && (afterConflict || beforeDecision.reason!=='ambiguous-speaker' ||
      (!independentAgreement && window.CouncilVodTranscript?.resolvePredicateAmbiguity?.(
        meeting,draft,refined,reference,refinedContext,afterDecision?.speaker)!==true));
    const conflict=beforeConflict || afterConflict;
    if (afterConflict || blocksAttribution(beforeDecision)) blockedCues.add(item);
    else blockedCues.delete(item);
    if (conflict) Object.assign(item,item.hybridRefinement,{stage:'refined',speaker:undefined,speakerConflict:true});
    else if (before?.name && !after?.name) Object.assign(item,item.hybridDraft,{stage:'draft_retained',speaker:before,speakerConflict:false});
    else {
      // Keep a role inferred from only one hybrid rendering open to the official next-cue check.
      const label=reference && !after?.name && before?.role!==after?.role ? undefined : after;
      Object.assign(item,item.hybridRefinement,{stage:'refined',speaker:label,speakerConflict:false});
    }
  }
  function liveContext(context, cue) {
    const lastBreak=context.findLastIndex(row=>row!==cue && (!generated.includes(row) || blockedCues.has(row) || row.malformedText));
    return context.slice(lastBreak+1);
  }
  function attachedPredicate(cue) {
    const accepts=window.CouncilVodTranscript?.attachedPredicate;
    return !!(cue && !cue.malformedText && accepts && (accepts(cue) ||
      (cue.hybridRefinement && accepts({...cue,...cue.hybridRefinement}))));
  }
  function speakerContextFor(cue) {
    const context=liveContext(captureContexts.get(cue) || [cue],cue);
    const prior=context.at(-2);
    if (!attachedPredicate(cue) || !prior) return context;
    // A retained draft can still be shown, but an unsupported refinement does not back the next cue.
    if (prior.stage==='draft_retained' || prior.speakerConflict) return [cue];
    // Consecutive hybrid audio blocks do not share samples, but their independent video clock
    // reads can report a small overlap. Correct only the private attribution interval.
    const clockOverlap=prior.end-cue.start;
    if (!(clockOverlap>0 && clockOverlap<=0.01)) return context;
    const localChunk=/^(local-\d+-\d+)-(\d+)$/;
    const left=localChunk.exec(prior.id), right=localChunk.exec(cue.id);
    if (left && right && left[1]===right[1] && Number(left[2])+1===Number(right[2])) {
      return context.with(-2,{...prior,end:cue.start});
    }
    return context;
  }
  function refreshCueSpeaker(cue) {
    cue.laterSpeaker=undefined;
    const context=speakerContextFor(cue);
    if (cue.hybridRefinement) reconcileHybrid(cue,context);
    else {
      const decision=referenceDecision(cue,context);
      if (blocksAttribution(decision)) blockedCues.add(cue);
      else blockedCues.delete(cue);
      cue.speaker=inferFromContext(cue,context,decision || null);
    }
  }
  function updatePreviousSpeaker(cue) {
    const prior=cue && captureContexts.get(cue)?.at(-2);
    if (!prior || followingCue.get(prior)!==cue || !generated.includes(prior)) return;
    prior.laterSpeaker=undefined;
    if (!reference || prior.speaker || prior.speakerConflict || prior.malformedText || cue.speakerConflict || cue.malformedText || !cue.speaker?.officialReference ||
        !generated.includes(cue) || referenceDecision(prior,speakerContextFor(prior))?.blocked) return;
    prior.laterSpeaker=window.CouncilVodTranscript?.previousSpeaker?.(meeting,prior,cue,reference);
  }
  function refreshGenerated(cues=generated) {
    for (const cue of cues) refreshCueSpeaker(cue);
    for (const cue of cues) updatePreviousSpeaker(cue);
    renderedCues=null;
  }
  function validCues(rows) {
    return (Array.isArray(rows) ? rows : []).filter(cue => cue && Number.isFinite(Number(cue.start)) &&
      Number.isFinite(Number(cue.end)) && Number(cue.end) > Number(cue.start) && typeof cue.text === 'string')
      .sort((a,b) => Number(a.start) - Number(b.start));
  }
  function hasSpeaker(cue) {
    return typeof cue.speaker === 'string' ? !!cue.speaker.trim() : !!(cue.speaker?.name || cue.speaker?.role);
  }
  function attributeArchive(identity,cues,observations,gaps) {
    let labels;
    try { labels=window.CouncilLiveSpeaker?.attribute({...identity,staffLabelsOnly:true},cues,observations,gaps); }
    catch (_) { return cues; }
    return labels ? cues.map(cue=>hasSpeaker(cue) || !Object.hasOwn(labels,cue.id) ? cue : {...cue,speaker:labels[cue.id]}) : cues;
  }
  function refreshCatalog() {
    if (catalogCues[0]?.source === 'live_archive') return;
    const cues=validCues(meeting?.cues);
    catalogCues=cues.some(cue=>!hasSpeaker(cue)) ? attributeArchive(identityFor(attributionMeeting || meeting),
      cues.map(cue=>cue.observedAt ? cue : {...cue,observedAt:mediaDate(Number(cue.start))}),[],[]) : cues;
  }
  async function loadCapturedReference() {
    if (!meeting?.liveMeetingId || capturedRequest || capturedReference || catalogCues[0]?.source === 'live_archive') return;
    const selected=meeting, controller=new AbortController();
    capturedRequest=controller;
    const timeout=setTimeout(()=>controller.abort(),16000);
    try {
      const id=String(selected.liveMeetingId), query='?meetingId='+encodeURIComponent(id);
      const [minutes, nameplates]=await Promise.allSettled(['minutes','nameplates'].map(async type=>{
        const response=await fetch('/api/live/'+type+query,{cache:'no-store',signal:controller.signal});
        if (response.ok) return response.json();
      }));
      if (capturedRequest!==controller || meeting!==selected) return;
      const archive=minutes.status === 'fulfilled' ? minutes.value : null;
      if (String(archive?.meetingId)!==id || !Array.isArray(archive.cues)) return;
      const plates=nameplates.status === 'fulfilled' ? nameplates.value : null;
      const observations=String(plates?.meetingId)===id && Array.isArray(plates.observations) ? plates.observations : [];
      const baseline=validCues(archive.cues);
      const cues=archive.speakerAttributionApplied===true ? baseline :
        attributeArchive({...identityFor(attributionMeeting || selected),id},
          baseline.map(cue=>({...cue,speaker:undefined})),observations,archive.gaps || []);
      capturedReference=window.CouncilVodTranscript?.prepareCaptured?.({...selected,liveMeetingId:id},
        {...archive,meetingId:id,cues,speakerAttributionApplied:true},window.CouncilLiveSpeaker);
      if (!catalogCues.length && cues.length) catalogCues=cues.map(cue=>({...cue,source:'live_archive'}));
      if (capturedReference) refreshGenerated();
      updateTrackUI(); render();
    } catch (_) { /* Video playback and local captioning remain available. */ }
    finally { clearTimeout(timeout); if (capturedRequest===controller) capturedRequest=null; }
  }
  async function loadReference() {
    if (!meeting || referenceRequest || ['ready','empty'].includes(referenceState)) return;
    const selected = meeting, controller = new AbortController();
    referenceRequest = controller; referenceState = 'loading'; updateTrackSummary();
    const timeout = setTimeout(() => controller.abort(), 22000);
    const query = encodeURIComponent(selected.id);
    try {
      const urls = selected.speakerTranscript ? ['/data/vod-transcripts/' + query + '.json', '/api/vod/transcript?id=' + query] : ['/api/vod/transcript?id=' + query];
      let data;
      for (const url of urls) {
        const response = await fetch(url, {signal:controller.signal});
        if (response.ok) { data = await response.json(); break; }
      }
      if (!data || String(data.meetingId) !== String(selected.id) || !Array.isArray(data.turns)) throw Error('Invalid meeting transcript');
      if (referenceRequest !== controller) return;
      if (!data.turns.length) { referenceState = 'empty'; return; }
      if (!window.CouncilVodTranscript?.validatesSource(selected,data)) throw Error('Unlinked meeting transcript');
      reference = data;
      referenceState = 'ready';
      attributionMeeting = withReferenceRoster(selected,data);
      // An official record can arrive after recognition has already emitted a cue.
      refreshCatalog();
      refreshGenerated();
      stopNameplates(); startNameplates();
    } catch (_) {
      if (referenceRequest === controller) referenceState = 'error';
    } finally {
      clearTimeout(timeout);
      if (referenceRequest === controller) {
        referenceRequest = null;
        updateTrackSummary(); render();
      }
    }
  }
  function inferPersonalSpeaker(cue) {
    if (!speechContext.includes(cue)) speechContext=[...speechContext.slice(-239),cue];
    const index=speechContext.indexOf(cue);
    const contextAtCue=liveContext(speechContext.slice(0,index+1),cue);
    speechContext=[...contextAtCue,...speechContext.slice(index+1)];
    captureContexts.set(cue,contextAtCue);
    const context=speakerContextFor(cue);
    const decision=referenceDecision(cue,context);
    if (blocksAttribution(decision)) {
      blockedCues.add(cue);
      speechContext=speechContext.slice(contextAtCue.length);
      return;
    }
    return inferFromContext(cue,context,decision || null);
  }
  function inferFromContext(cue,context,decision=referenceDecision(cue,context)) {
    if (!meeting || cue.rejected || blocksAttribution(decision)) return;
    if (decision?.speaker) return automaticLabel(cue,decision.speaker);
    if (!window.CouncilLiveSpeaker?.attribute) return;
    try {
      const identity = identityFor(attributionMeeting || meeting);
      const candidate = window.CouncilLiveSpeaker.attribute({...identity,staffLabelsOnly:true},context,observationsFor(cue),
        vodGaps.filter(gap=>gap.pass===cuePasses.get(cue)))[cue.id];
      if (!candidate) return;
      if (candidate.roleOnly || identity.members?.length || identity.staffRoster?.length || candidate.registeredVodReference) return candidate;
      // Unknown archives can still show a role without implying a roster match.
      const role = String(candidate.role || '').trim().match(/(센터장|위원장|의사진행자|질의자|답변자|담당관|주무관|과장|국장|팀장|부장|소장|의원|위원)$/)?.[1] || '';
      if (role) return {...candidate,name:'',role};
    } catch (_) { return undefined; }
  }
  function sourceLabel(cue) {
    if (cue.source === 'minutes_aligned') return '공식 회의록 대조';
    if (cue.source === 'asr') return '사전 자동 전사 · 미검토';
    if (cue.source === 'live_archive') return '당시 생중계 자동 전사 · 미검토';
    const prefix=cue.stage==='draft' ? '빠른 초안' : cue.stage==='refined' ? '재인식' : cue.stage==='draft_retained' ? '빠른 초안 · 보강 보류' : '개인 자막';
    if (cue.source === 'local') {
      const warning = hasUnusualNumberSeries(cue) ? ' · 숫자 재확인 필요' : '';
      if (!cue.speaker && cue.laterSpeaker) return prefix + ' · 다음 자막 수신 후 공식 회의록 대조' + warning;
      if (cue.speaker?.officialReference) return prefix + ' · 공식 회의록 대조 추정' + warning;
      if (cue.speaker?.liveReference) return prefix + ' · 당시 생중계 자막 대조 추정' + warning;
      return (cue.stage ? prefix : '지금 음성 인식') + ' · 미검토' + warning;
    }
    return '제공 자막';
  }
  function hasUnusualNumberSeries(cue) {
    if (cue.rejected) return false;
    // Eight identical consecutive three-digit groups go beyond ordinary amount notation.
    const thousands = /(?<![\d,])\d{1,3}(?:,\d{3})*,(\d{3})(?:,\1){7}(?!\d)/u;
    const commaLists = /(?<!\d)\d+(?:[ \t]*[,，][ \t]*\d+){23,}/gu;
    const displayed = cue.stage === 'draft' || cue.stage === 'draft_retained' ? cue.draftDisplayText : '';
    return [cue.text,cue.rawText,displayed].some(text=>{
      if (typeof text !== 'string') return false;
      if (thousands.test(text)) return true;
      // Repeated digits separated by commas need review even when each token is a valid index.
      for (const [series] of text.matchAll(commaLists)) {
        const numbers = series.match(/\d+/g);
        if (numbers.every(number=>number.length===1) && new Set(numbers).size<=3) return true;
      }
      return false;
    });
  }
  function safeText(cue) {
    const text = String(cue.text || '');
    if (cue.source === 'minutes_aligned') return text;
    if (cue.rejected || window.CouncilQuality?.repeated(text)) return '[음성 재확인 필요]';
    const isDraft = cue.stage === 'draft' || cue.stage === 'draft_retained';
    let display = (isDraft && cue.draftDisplayText) || text;
    if (track === 'personal' && cue.source === 'local' && cue.meetingId === '5554' && String(meeting?.id) === '5554') {
      display = correctReportedVodWording(display,cue);
    }
    const corrections = window.CouncilKoreanCorrections;
    return corrections?.correct(display, corrections.meetingOptions?.(attributionMeeting || meeting, observationsFor(cue), cue)).text || display;
  }
  function mediaEpoch(selected=meeting) {
    const scheduled=Date.parse(selected?.scheduledAt);
    if (Number.isFinite(scheduled)) return scheduled;
    const day=Date.parse((selected?.date || '')+'T00:00:00+09:00');
    return Number.isFinite(day) ? day : VOD_EPOCH;
  }
  function identityFor(selected) {
    return {...selected,scheduledAt:new Date(mediaEpoch(selected)).toISOString()};
  }
  function mediaDate(seconds) { return new Date(mediaEpoch() + seconds*1000).toISOString(); }
  function observationsFor(cue) {
    return cuePasses.has(cue) ? vodObservations.filter(row=>row.pass===cuePasses.get(cue)) : [];
  }
  function setNameplateStatus(message) {
    if (!nameplateStatus && message) {
      nameplateStatus=el('vod-nameplate-status');
      if (!nameplateStatus) {
        const anchor=el('vod-caption-status');
        if (!anchor) return;
        nameplateStatus=part('p','live-note','');
        nameplateStatus.id='vod-nameplate-status';
        nameplateStatus.setAttribute('role','status');
        anchor.after(nameplateStatus);
      }
    }
    if (nameplateStatus && nameplateStatus.textContent!==message) {
      nameplateStatus.textContent=message;
      nameplateStatus.hidden=!message;
    }
  }
  function stopNameplates() {
    const lease=nameplateLease;
    nameplateLease=null;
    lease?.stop?.();
    setNameplateStatus('');
  }
  function interruptVisualPass() {
    const previous=vodObservations.at(-1);
    if (previous?.pass===visualPass && !previous.interrupted) {
      const lastCue=speechContext.at(-1);
      const capturedAt=new Date(Math.max(Date.parse(previous.capturedAt)+1,
        lastCue ? Date.parse(mediaDate(lastCue.end))+1 : 0)).toISOString();
      vodObservations.push({capturedAt,pass:visualPass,matchedMembers:[],visibleMembers:[],roles:[],split:false,
        usable:false,hasMember:false,personalPlate:true,boundary:true,interrupted:true});
      if (vodObservations.length>600) vodObservations.shift();
    }
    ++visualPass;
  }
  function startNameplates() {
    const observe=window.CouncilLiveNameplates?.observe, identity=identityFor(attributionMeeting || meeting);
    if (!observe || !identity?.members?.length || nameplateLease || !capture || track!=='personal' ||
        interruptedAt!==null || document.hidden || video.paused || video.ended || video.seeking || video.readyState<2) return;
    const roster=new Set(identity.members), lease={stop:null};
    nameplateLease=lease;
    setNameplateStatus('영상 명패 · 인식을 준비하고 있습니다.');
    const fail=message=>{
      if (nameplateLease!==lease) return;
      stopNameplates();
      setNameplateStatus('영상 명패 · '+message);
    };
    try {
      lease.stop=observe({video,meeting:identity,onError:fail,onObservation:row=>{
        if (nameplateLease!==lease || document.hidden || video.paused || video.ended || video.seeking || video.readyState<2 ||
            !Number.isFinite(row?.mediaTime) || row.mediaTime<0) return;
        const sceneCut=row.sceneCut===true;
        const matchedMembers=sceneCut ? [] : [...new Set((Array.isArray(row.matchedMembers) ? row.matchedMembers : []).filter(name=>roster.has(name)))];
        const roleLabel=value=>typeof value==='string' && /^[가-힣 A-Za-z·]{1,32}$/.test(value);
        const roles=sceneCut ? [] : [...new Set((Array.isArray(row.roles) ? row.roles : []).filter(roleLabel))].slice(0,8);
        const previous=vodObservations.at(-1), capturedAt=mediaDate(row.mediaTime);
        if (previous?.pass===visualPass && previous.capturedAt>=capturedAt) return;
        const split=row.split===true, usable=row.usable===true && !split && matchedMembers.length===1 && !roles.length;
        const label=[...matchedMembers,...roles].join(', ');
        setNameplateStatus(sceneCut ? '화면 전환 · 새 발언자를 확인하고 있습니다.' :
          label ? '영상 명패 · '+(usable ? '인식: ' : '후보: ')+label :
          '영상 명패 · 현재 화면에서 읽은 명패가 없습니다.');
        if (!sceneCut && !label && !(previous?.pass===visualPass && (previous.usable || previous.hasMember || previous.roles?.length))) return;
        const observation={capturedAt,matchedMembers:usable ? matchedMembers : [],visibleMembers:matchedMembers,
          hasMember:matchedMembers.length>0,roles,split,usable,personalPlate:true,boundary:!usable,
          interrupted:sceneCut,sceneCut,pass:visualPass};
        vodObservations.push(observation);
        const removed=vodObservations.length>600 ? vodObservations.shift() : null;
        const samples=[observation,removed].filter(Boolean);
        const affected=generated.filter(cue=>samples.some(sample=>{
          const time=(Date.parse(sample.capturedAt)-mediaEpoch())/1000;
          return cuePasses.get(cue)===sample.pass && cue.end>=time-15 &&
            (captureContexts.get(cue)?.[0]?.start ?? cue.start)<=time+15;
        }));
        if (affected.length) { refreshGenerated(affected); render(); }
      }});
      if (nameplateLease!==lease) lease.stop?.();
    } catch (_) {
      fail('인식을 시작하지 못했습니다.');
    }
  }
  function meetingHints() {
    const identity=attributionMeeting || meeting;
    const agenda=(identity.agenda || []).filter(item=>typeof item==='string').join(', ');
    const members=identity.memberRoster?.candidateOnly && !attributionMeeting ? '' :
      (identity.members || []).filter(item=>typeof item==='string').join(', ');
    const staff=[...new Set((identity.staffRoster || []).filter(row=>row && !row.candidateOnly && row.role)
      .map(row=>row.role))].join(', ');
    return [identity.title,agenda && '회의 안건: '+agenda,members && '위원 명단(출석 여부 미확인): '+members,
      staff && '직책: '+staff].filter(Boolean).join('. ').slice(0,500);
  }
  // The intervals cover each reported cue and its verified wording in the official VOD.
  const vodQuotedText = /"[^"\r\n]*"?|'[^'\r\n]*'?|“[^”\r\n]*”?|‘[^’\r\n]*’?|「[^」\r\n]*」?|『[^』\r\n]*』?/u;
  const vodWordingDiscussion = /오인식|오타|잘못[ \t]*(?:적|쓴|읽|부르|인식|기록|표기)|(?:호칭|용어|표기|철자|발음)(?:의)?[ \t]*(?:오류|교정|수정|정정)/u;
  const vod5554Wording = [
    [103,109,/이승현[ \t]+소통가님(?=[ \t]+나오셔서[ \t]+선서(?:해)?(?![\p{L}\p{M}\p{N}_]))/u,
      ()=>'이승연 소통관님'],
    [168,176,/김보석[ \t]+의원장님/u, match=>match.replace('의원장님','위원장님')],
    [314,321,/성남시 시정문이 더/u, ()=>'성남시 시정모니터'],
    [445,454,/새해 인사해(?=[ \t,，·ㆍ:：]*(?:(?:및|그리고)[ \t]+)?소통[ \t]*라이브)/u, ()=>'새해 인사회'],
    [694,701,/생생수품 편장투어/u, ()=>'생생소통 현장투어'],
    [2518,2526,/생생포착 문의더린 현황표/u, ()=>'생생포착모니터링 현황표'],
    [3452,3461,/시민소동태인(?=[ \t]+같은[ \t]+경우)/u, ()=>'시민소통팀'],
    [4289,4301,/이 종목 분장님(?:께서는|께서|에게|으로|까지|부터|을|이|은|의|과|도|께)?/u,
      match=>match.replace('이 종목 분장님','이종목 부위원장님')],
    [4308,4316,/김혁이 형(?=[ \t]*[,，]?[ \t]*SNS[ \t]*홍보팀장(?:입니다|이에요)?(?![\p{L}\p{M}\p{N}_]))/u,
      ()=>'김혜경'],
    [5031,5038,/지난 호흡과 키레프 호흡/u, ()=>'지난호까지 PDF 보기'],
    [5392,5403,/(?:^|(?<=[.!?。！？\r\n]))[ \t]*(?:(?:네|예|안녕하세요|안녕하십니까)[,， \t]+)?(?:저는[ \t]+)?김정현입니다/u,
      match=>match.replace('김정현입니다','김주현 위원입니다')],
    [6229,6236,/미스터로 되어서(?=[ \t]+홍보를[ \t]+했다(?![\p{L}\p{M}\p{N}_]))/u, ()=>'미스터트롯에 대해서'],
    [6476,6482,/저동TV에서는/u, ()=>'TV조선은'],
    [6571,6577,/오케이 비싼(?=[^.!?。？！"“”'‘’「」『』\r\n]*이[ \t]+기준은[ \t]+누가(?![\p{L}\p{M}\p{N}_]))/u, ()=>'KBS는'],
    [6761,6770,/성한티브(?=[ \t]+외부[ \t]+제작(?![\p{L}\p{M}\p{N}_]))/u, ()=>'성남TV'],
    [6949,6963,/아시아[ \t]+고위국[ \t]+이스티포롬(?=[ \t]+예산[ \t]+통과(?![\p{L}\p{M}\p{N}_]))/u,
      ()=>'아시아 고위급 EST 포럼'],
    [8226,8238,/윤창현[ \t]+감상한(?=[ \t]+나오셔서[ \t]+선서(?:해)?(?![\p{L}\p{M}\p{N}_]))/u,
      ()=>'윤창현 감사관님'],
    [8263,8269,/(?:성남시|송남시)[ \t]+감사한[ \t]+윤창현/u, match=>match.replace('감사한','감사관')],
    [8358,8366,/공직자[ \t]+유일위원회/u, ()=>'공직자윤리위원회'],
    [8377,8383,/성남시[ \t]*상권[ \t]*활성화[ \t]*대단(?:에)?/u,
      match=>match.endsWith('에') ? '성남시상권활성화재단에' : '성남시상권활성화재단'],
    [9044,9053,/(?:공재부자[ \t]*[,，][ \t]*보호제도|공익재보자[ \t]+보호재도)/u,
      ()=>'공익제보자 보호제도'],
    [9527,9533,/공원[ \t]+행동[ \t]+강량[ \t]*[,，][ \t]*이반자[ \t]+현안(?:에)?/u,
      match=>match.endsWith('에') ? '공무원 행동강령 위반자 현황에' : '공무원 행동강령 위반자 현황'],
    [9622,9633,/가산[ \t]+증수금(?:을)?/u, match=>match.replace(/가산[ \t]+증수금/u,'가산징수금')],
    [10166,10172,/정확[ \t]*감사를(?=[ \t]+실시[ \t]*해야[ \t]+되는데)/u, ()=>'종합감사를'],
    [10926,10939,/지방사실[ \t]+법의에(?=[ \t]+취지는[ \t]+시[ \t]*의회가(?![\p{L}\p{M}\p{N}_]))/u,
      ()=>'지방자치법의'],
    [11269,11278,/청남시[ \t]+인사위원회/u, ()=>'성남시인사위원회'],
    [11345,11359,/경진계(?:이나|나)[ \t]+중진계/u, ()=>'경징계나 중징계'],
    [11744,11759,/경기도[ \t]+지역[ \t]*개발[ \t]*책권/u, ()=>'경기도 지역개발채권'],
    [11934,11949,/청소연[ \t]+재단(?=[ \t]+종합[ \t]*감사[ \t]+결과[ \t]*보고)/u, ()=>'청소년재단'],
    [11991,11998,/청소자[ \t]+청년[ \t]*재단(?:에)?/u,
      match=>match.endsWith('에') ? '청소년청년재단에' : '청소년청년재단']
  ].map(([start,end,heard,correct])=>({
    start,end,correct,
    pattern:new RegExp(vodQuotedText.source + String.raw`|(?<![\p{L}\p{M}\p{N}_])(${heard.source})(?![\p{L}\p{M}\p{N}_])`,'gu')
  }));
  function correctReportedVodWording(text,cue) {
    if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end<=cue.start) return text;
    for (const rule of vod5554Wording) {
      if (cue.start>=rule.end || cue.end<=rule.start) continue;
      text = text.replace(rule.pattern,(match,heard,index,original)=>{
        if (!heard) return match;
        const before = original.slice(0,index).split(/[.!?。？！\r\n]/u).at(-1);
        const after = original.slice(index+match.length).split(/[.!?。？！\r\n]/u,1)[0];
        return vodWordingDiscussion.test(before) || vodWordingDiscussion.test(after) ? match : rule.correct(heard);
      });
    }
    return text;
  }
  function malformedCueText(cue) {
    return [cue.text,cue.rawText,cue.displayText].some(text=>typeof text==='string' && text.includes('\uFFFD'));
  }
  function automaticLabel(cue,value) {
    const normalize=window.CouncilLiveSpeaker?.captionSpeaker;
    return cue.speakerConfirmed || cue.source==='minutes_aligned' || !normalize ? value : normalize(value);
  }
  function speaker(cue) {
    if (typeof cue.speaker === 'string' && cue.speaker.trim()) {
      return cue.speaker.trim() + (cue.source === 'minutes_aligned' ? ' · 기록 확인' : ' · 추정');
    }
    const label=automaticLabel(cue,cue.speaker || cue.laterSpeaker);
    if (label?.roleOnly) return label.role;
    if (label && (label.name || label.role)) {
      const who = [label.name,label.role].filter(Boolean).join(' ');
      return who + (cue.source === 'minutes_aligned' && !label.confidence ? ' · 기록 확인' : ' · 추정');
    }
    return '발언자 미확인';
  }
  function part(tag, className, text) {
    const node = document.createElement(tag); node.className = className; node.textContent = text; return node;
  }
  function updateReportControl() {
    if (!reportMode) return;
    const panel=el('vod-report'), action=el('vod-report-open');
    if (!panel || !action) return;
    panel.hidden=showReportForm ? !selectedReport && (reportDismissed || track==='existing' || !generated.length) :
      track!=='personal' || (!generated.length && !selectedReport);
    const href=selectedReport?.url || '', disabled=String(!href);
    const cancel=el('vod-report-cancel'), issues=el('vod-report-issues');
    if (cancel) cancel.hidden=!selectedReport;
    action.hidden=!!showReportForm;
    if (issues) { issues.hidden=!showReportForm; issues.href=reportTools.issuesUrl; }
    if (showReportForm) showReportForm(selectedReport?.form);
    if ((action.getAttribute('href')||'')!==href) {
      if (href) action.href=href;
      else action.removeAttribute('href');
    }
    if (action.getAttribute('aria-disabled')!==disabled) action.setAttribute('aria-disabled',disabled);
    const status=el('vod-report-status'), message=selectedReport?.status || '신고할 자막 줄을 선택하세요.';
    if (status.textContent!==message) status.textContent=message;
  }
  function chooseReportCue(cue) {
    const meetingId=String(meeting?.id||'');
    if (parseVodId(meeting?.officialPage||'')!==meetingId || !meetingId) return;
    video.pause();
    const quote=safeText(cue), input={meetingId,meetingTitle:meeting.title,cueId:String(cue.id),
      start:cue.start,end:cue.end,speaker:speaker(cue),quote,rawQuote:String(cue.rawText||cue.text||'')};
    const signature=JSON.stringify(input), existing=reportDrafts.get(cue);
    let draft=existing;
    if (draft?.signature!==signature) {
      const form=showReportForm ? reportTools.hostedDraft(input,track==='existing' ? 'vod-existing' : 'vod-personal') : null;
      const url=showReportForm ? '' : reportTools.reportUrl(input,{id:crypto.randomUUID(),kind:'자막 내용 오류',note:''});
      draft={id:cue.id,signature,form,url,status:form || url ? stamp(cue.start)+' 자막을 선택했습니다.' :
        '이 자막의 신고 정보를 준비할 수 없습니다.'};
      reportDrafts.set(cue,draft);
    }
    selectedReport=draft; reportDismissed=false; renderedCues=null;
    if (draft.url && reportMode==='local') void reportTools.bridgeReady().then(available=>{
      if (selectedReport!==draft) return;
      draft.status=stamp(cue.start)+(available ? ' 자막을 선택했습니다.' :
        ' 자막을 선택했습니다. 먼저 GitHub_이슈_연결.cmd를 실행한 뒤 신고 양식을 열어 주세요.');
      updateReportControl();
    });
  }
  el('vod-report-cancel')?.addEventListener('click',()=>{
    const id=selectedReport?.id;
    reportDismissed=!!showReportForm;
    selectedReport=null;
    renderedCues=null;
    render();
    const selector=track==='existing' ? '[data-cue-action="report"]' : '.vod-cue';
    const origin=Array.from(el('vod-captions').querySelectorAll(selector)).find(button=>button.dataset.cueId===String(id));
    (origin || el('vod-meeting-select')).focus();
  });
  function render() {
    const cues = cueList(), now = video.currentTime || 0, box = el('vod-captions');
    if (renderedCues !== cues) {
      const savedScroll=box.scrollTop, focused=box.contains(document.activeElement) ? document.activeElement : null;
      const focusedId=focused?.dataset?.cueId, focusedAction=focused?.dataset?.cueAction;
      let referenceToFocus=null;
      renderedCues = cues; cueButtons = []; activeButton = null; box.replaceChildren();
      for (const cue of cues) {
        const archived=cue.source==='live_archive';
        const button = document.createElement(archived ? 'div' : 'button');
        if (!archived) button.type = 'button';
        button.className = 'vod-cue'; button.dataset.cueId=String(cue.id);
        button.append(part('span','vod-cue-time',stamp(cue.start)), part('strong','vod-cue-speaker',speaker(cue)),
          part('span','vod-cue-text',safeText(cue)), part('small','vod-cue-source',sourceLabel(cue)));
        if (reportMode && track==='personal') button.setAttribute('aria-pressed',String(selectedReport?.id===cue.id));
        if (!archived) button.onclick = () => {
          if (reportMode && track==='personal' && cue.source==='local') chooseReportCue(cue);
          window.CouncilTabCapture?.userSeek?.(video); video.currentTime = Number(cue.start);
          updateAsrOptions();
          if (reportMode && track==='personal') render();
        };
        const href=window.CouncilLiveSpeaker?.registeredVodHref?.(automaticLabel(cue,cue.speaker)?.registeredVodReference);
        const canReport=!archived && !!showReportForm && track==='existing' && parseVodId(meeting?.officialPage||'')===String(meeting?.id);
        if (href || canReport) {
          const row=part('div','vod-cue-row',''); row.append(button);
          if (href) {
            const link=part('a','registered-vod-reference','발언자 근거 영상');
            link.href=href; link.target='_blank'; link.rel='noopener noreferrer';
            link.dataset.cueId=button.dataset.cueId; link.dataset.cueAction='reference';
            row.append(link);
            if (focusedAction==='reference' && link.dataset.cueId===focusedId) referenceToFocus=link;
          }
          if (canReport) {
            const reportButton=part('button','vod-report-cue','오류 제보');
            reportButton.type='button'; reportButton.dataset.cueId=button.dataset.cueId;
            reportButton.dataset.cueAction='report';
            reportButton.setAttribute('aria-label',stamp(cue.start)+' 자막 오류 제보');
            reportButton.onclick=()=>{
              chooseReportCue(cue); render();
              el('vod-report').querySelector('[name=note]')?.focus();
            };
            row.append(reportButton);
            if (focusedAction==='report' && reportButton.dataset.cueId===focusedId) referenceToFocus=reportButton;
          }
          box.append(row);
        } else box.append(button);
        cueButtons.push(button);
      }
      box.scrollTop=savedScroll;
      if (focusedId) (referenceToFocus || cueButtons.find(button=>button.dataset.cueId===focusedId))?.focus({preventScroll:true});
    }
    let index = -1;
    for (let i = 0; i < cues.length; i++) {
      if (cues[i].source!=='live_archive' && Number(cues[i].start) <= now && now < Number(cues[i].end)) {
        index = i;
        if (cues[i].source === 'minutes_aligned') break;
      }
    }
    const current = index < 0 ? null : cues[index];
    const nextButton = index < 0 ? null : cueButtons[index];
    if (nextButton !== activeButton) {
      activeButton?.removeAttribute('aria-current');
      nextButton?.setAttribute('aria-current', 'true'); activeButton = nextButton;
    }
    updateReportControl();
    const output = el('vod-caption-now');
    const fresh = track === 'personal' && capture && !video.paused && !video.seeking && recentCue &&
      Date.now() - recentCue.receivedAt <= 15000 && now >= recentCue.cue.start && now - recentCue.cue.end <= 60;
    const recent = fresh && current !== recentCue.cue ? recentCue.cue : null;
    const signature = JSON.stringify([current?.id, current && speaker(current), current && sourceLabel(current), current && safeText(current), recent?.id, recent && speaker(recent), recent && sourceLabel(recent), recent && safeText(recent), track, cues.length]);
    if (output.dataset.signature !== signature) {
      output.dataset.signature = signature; output.replaceChildren();
      if (current) output.append(part('strong','vod-now-speaker',speaker(current)), part('span','vod-now-text',safeText(current)), part('small','vod-now-source',sourceLabel(current)));
      else output.append(part('span','vod-now-text',cues[0]?.source==='live_archive' ? '생중계 수집 자막은 아래 목록에서 볼 수 있습니다.' :
        cues.length ? '현재 재생 위치에 자막이 없습니다.' : '표시할 자막이 없습니다.'));
      if (recent) {
        const note = document.createElement('div'); note.className = 'vod-now-recent';
        note.append(part('small','vod-now-source',`최근 인식 [${stamp(recent.start)}] · 인식 지연 · ${sourceLabel(recent)}`),
          part('strong','vod-now-speaker',speaker(recent)), part('span','vod-now-text',safeText(recent)));
        output.append(note);
      }
    }
  }
  function stopCapture(message) {
    if (!capture) return;
    capture = false; ++generation; recentCue = null;
    stopNameplates();
    window.CouncilTabCapture?.stop();
    updateTrackUI(message); render();
  }
  function stopPlayer() {
    stopCapture(); video.pause();
    if (hls) { hls.destroy(); hls = null; }
    video.removeAttribute('src'); video.load();
  }
  function validSource(value) {
    try { const url = new URL(value, location.href); return ['https:', 'http:'].includes(url.protocol) ? url.href : ''; }
    catch (_) { return ''; }
  }
  function renderPreviews(rows) {
    const archive = window.CouncilDatedArchive, list = el('vod-preview-list'), section = el('vod-preview');
    if (!archive || !list || !section) return;
    list.replaceChildren();
    const sorted = [...rows].sort((a,b)=>Number(!!archive.posterPath(b.id))-Number(!!archive.posterPath(a.id)) ||
      b.date.localeCompare(a.date) || Number(b.id)-Number(a.id));
    for (const item of sorted.slice(0,8)) {
      const row = document.createElement('li'), button = document.createElement('button');
      const title = document.createElement('strong'), date = document.createElement('time');
      button.type = 'button'; button.className = 'cinema-preview-button'; button.dataset.vodPreviewId = String(item.id);
      title.className = 'cinema-preview-title'; title.textContent = item.title;
      date.className = 'cinema-preview-date'; date.dateTime = date.textContent = item.date;
      button.append(archive.posterPreview(item.id),title,date);
      row.append(button);
      list.append(row);
    }
    section.hidden = !sorted.length;
  }
  function updateMeetingPresentation() {
    const title = el('vod-selected-title'), meta = el('vod-selected-meta');
    if (!title || !meta) return;
    title.textContent = meeting?.title || '';
    meta.textContent = [meeting?.date,meeting?.body].filter(value=>value && !meeting.title.includes(value)).join(' · ');
    title.hidden = !title.textContent; meta.hidden = !meta.textContent;
    const poster = window.CouncilDatedArchive?.posterPath(meeting?.id);
    if (poster) video.poster = poster; else video.removeAttribute('poster');
    for (const button of el('vod-preview-list')?.querySelectorAll('button') || []) {
      if (button.dataset.vodPreviewId===String(meeting?.id)) button.setAttribute('aria-current','true');
      else button.removeAttribute('aria-current');
    }
  }
  function selectMeeting(id, initialLink = false) {
    initialSeekCleanup?.(); initialSeekCleanup=null;
    referenceRequest?.abort(); referenceRequest = null; reference = null; referenceState = 'idle'; attributionMeeting = null;
    capturedRequest?.abort(); capturedRequest=null; capturedReference=null;
    ++resolveGeneration; stopPlayer(); meeting = meetings.find(item => String(item.id) === String(id)) || null;
    updateMeetingPresentation();
    generated = []; catalogCues = []; vodObservations = []; vodGaps = [];
    track = initialLink && pageUrl.searchParams.get('track')==='personal' ? 'personal' : 'existing';
    canGenerate = false; recentCue = null; selectedReport=null; reportDismissed=false;
    const placeholder = el('vod-placeholder'); placeholder.hidden = false;
    el('vod-video-status').textContent = '';
    el('vod-stop').hidden = true; el('vod-generate').hidden = true;
    if (!meeting) { placeholder.querySelector('p').textContent = '회의를 선택해 주세요.'; updateAsrOptions(); render(); return; }
    el('vod-source').href = validSource(meeting.officialPage);
    const minutesLink = el('vod-minutes');
    minutesLink.hidden = true; minutesLink.removeAttribute('href');
    if (/^https:\/\/www\.sncouncil\.go\.kr\/record\/recordView\.do\?key=[a-f0-9]+$/.test(meeting.minutesUrl || '')) {
      minutesLink.href = meeting.minutesUrl;
      minutesLink.hidden = false;
    }
    refreshCatalog();
    if (!catalogCues.length && !meeting.liveMeetingId && !(initialLink && pageUrl.searchParams.get('track')==='existing')) track='personal';
    void loadReference();
    void loadCapturedReference();
    updateTrackUI();
    const playlist = validSource(meeting.playlist);
    if (!playlist) { placeholder.querySelector('p').textContent = '영상 주소를 확인할 수 없습니다. 공식 영상에서 확인하세요.'; render(); return; }
    canGenerate = true; updateTrackUI();
    placeholder.querySelector('p').textContent = '영상 연결 중입니다.';
    if (initialLink) {
      const q=new URL(location.href).searchParams, ids=q.getAll('vod'), values=q.getAll('t');
      if (ids.length===1 && ids[0]===String(meeting.id) && values.length===1 && /^(?:\d+)(?:\.\d+)?$/.test(values[0])) {
        const target=Number(values[0]), selected=meeting, token=resolveGeneration;
        if (Number.isFinite(target)) {
          const apply=()=>{
            if (meeting!==selected || resolveGeneration!==token || !Number.isFinite(video.duration)) return;
            initialSeekCleanup?.(); initialSeekCleanup=null;
            if (target>=0 && target<=video.duration) video.currentTime=target;
          };
          const cancel=()=>{initialSeekCleanup?.(); initialSeekCleanup=null;};
          video.addEventListener('loadedmetadata',apply);
          video.addEventListener('seeking',cancel);
          initialSeekCleanup=()=>{video.removeEventListener('loadedmetadata',apply);video.removeEventListener('seeking',cancel);};
        }
      }
    }
    updateAsrOptions();
    video.crossOrigin = 'anonymous';
    if (window.Hls?.isSupported()) {
      const current = meeting;
      hls = new window.Hls();
      hls.on(window.Hls.Events.ERROR, (_, data) => {
        if (meeting === current && !data.fatal) window.CouncilTabCapture?.hlsRecovery?.(video, data);
        if (meeting !== current || !data.fatal) return;
        canGenerate = false; stopCapture('영상 연결이 끊겨 자막 생성을 중지했습니다.'); updateTrackUI('영상 연결에 실패했습니다. 공식 영상에서 확인해 주세요.');
        el('vod-video-status').textContent = '영상 연결에 실패했습니다. 공식 영상 보기에서 확인해 주세요.';
        placeholder.hidden = false; placeholder.querySelector('p').textContent = '영상을 불러오지 못했습니다.';
      });
      hls.loadSource(playlist); hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = playlist;
    else { canGenerate = false; updateTrackUI(); el('vod-video-status').textContent = '이 브라우저에서 영상을 재생할 수 없습니다. 공식 영상에서 확인해 주세요.'; }
    render();
  }
  async function generate() {
    if (capture || !meeting || track !== 'personal' || !canGenerate) return;
    if (video.paused || video.ended || !video.readyState) { el('vod-caption-status').textContent = '영상을 재생한 뒤 ‘음성 인식 시작’을 누르세요.'; return; }
    const token = ++generation; capture = true; captureError = ''; speechContext = [];
    ++visualPass; interruptedAt=null;
    void loadCapturedReference();
    void loadReference();
    updateTrackUI('개인 음성 인식을 준비하고 있습니다.');
    try {
      const starting=window.CouncilTabCapture.startPlayer({video, mediaTimeline:true, hints:meetingHints(),getMediaPass:()=>visualPass,
        onCue: cue => {
          if (!capture || token !== generation) return;
          const start = Number(cue.start), end = Number(cue.end);
          const malformedText=malformedCueText(cue);
          if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end - start > 30 ||
            (!malformedText && !String(cue.text || '').trim())) return;
          const item = {id:`local-${token}-${cue.id || cue.start}`, meetingId:String(meeting.id), start, end, observedAt:mediaDate(start),
            text:cue.text,rawText:cue.rawText || cue.text,malformedText,rejected:malformedText || cue.rejected,
            flags:cue.flags,source:'local',...(cue.stage ? {stage:cue.stage} : {})};
          const pass=Number.isInteger(cue.mediaPass) ? cue.mediaPass : visualPass;
          const currentPass=pass===visualPass;
          cuePasses.set(item,pass);
          const overlaps=old=>Math.abs(old.start-item.start)<=0.5 && Math.abs(old.end-item.end)<=0.5;
          if (!currentPass && generated.some(old=>cuePasses.get(old)>pass && overlaps(old))) return;
          if (cue.stage==='draft') {
            item.hybridDraft={text:item.text,rawText:item.rawText,malformedText,rejected:!!item.rejected};
            item.draftDisplayText=cue.displayText;
          }
          const changedFollowers=new Set();
          const replaced=new Set();
          generated = generated.filter(old => {
            if (!overlaps(old)) return true;
            replaced.add(old);
            const prior=captureContexts.get(old)?.at(-2);
            if (prior && followingCue.get(prior)===old) {
              prior.laterSpeaker=undefined;
              followingCue.delete(prior);
            }
            const following=followingCue.get(old);
            if (attachedPredicate(following)) changedFollowers.add(following);
            followingCue.delete(old);
            return false;
          });
          if (replaced.size && currentPass) {
            const replace=row=>replaced.has(row) && cuePasses.get(row)===pass ? item : row;
            speechContext=[...new Set(speechContext.map(replace))];
            for (const follower of generated) {
              if (cuePasses.get(follower)!==pass) continue;
              const context=captureContexts.get(follower);
              if (!context?.some(row=>replace(row)!==row)) continue;
              const updated=[...new Set(context.map(replace))];
              captureContexts.set(follower,updated);
              if (updated.at(-2)===item) followingCue.set(item,follower);
              changedFollowers.add(follower);
            }
          }
          if (currentPass) item.speaker=inferPersonalSpeaker(item);
          else { captureContexts.set(item,[item]); item.speaker=inferFromContext(item,[item]); }
          generated.push(item); generated.sort((a,b) => a.start - b.start);
          const prior=captureContexts.get(item)?.at(-2);
          if (prior) followingCue.set(prior,item);
          updatePreviousSpeaker(item);
          for (const following of changedFollowers) if (generated.includes(following)) {
            refreshCueSpeaker(following);
            updatePreviousSpeaker(following);
          }
          if (changedFollowers.size) renderedCues=null;
          if (currentPass) recentCue = {cue:item, receivedAt:Date.now()};
          render();
        },
        onCorrection: cue => {
          if (!capture || token !== generation || !cue?.id || cue.rejected || malformedCueText(cue) || !String(cue.text || '').trim()) return;
          const item=generated.find(row=>row.id===`local-${token}-${cue.id}`);
          if (!item || item.start!==Number(cue.start) || item.end!==Number(cue.end)) return;
          item.hybridRefinement={text:cue.text,rawText:cue.rawText || cue.text,malformedText:false,rejected:false};
          refreshCueSpeaker(item);
          updatePreviousSpeaker(item);
          const following=followingCue.get(item);
          if (attachedPredicate(following) && generated.includes(following)) refreshCueSpeaker(following);
          updatePreviousSpeaker(following);
          renderedCues=null;
          if (recentCue?.cue===item) recentCue.receivedAt=Date.now();
          render();
        },
        onGap:gap=>{
          if (!capture || token!==generation || !Number.isFinite(gap?.start) || !Number.isFinite(gap.end) ||
              gap.start<0 || gap.end<=gap.start) return;
          const pass=Number.isInteger(gap.mediaPass) ? gap.mediaPass : visualPass;
          vodGaps.push({start:mediaDate(gap.start),end:mediaDate(gap.end),pass});
        },
        onStatus: text => { if (capture && token === generation) { if (/오류|못했습니다/.test(text)) captureError = text; el('vod-caption-status').textContent = `개인 자막 · ${text}`; } },
        onEnd: () => { if (!capture || token !== generation) return; capture = false; recentCue = null; stopNameplates(); updateTrackUI(captureError || '자막 생성이 종료되었습니다. 재생 중 다시 시작할 수 있습니다.'); render(); }
      });
      startNameplates();
      await starting;
    } catch (error) {
      if (token !== generation) return;
      capture = false; stopNameplates(); updateTrackUI(error.message || '이 영상의 음성을 가져오지 못했습니다. 공식 영상에서 확인해 주세요.');
    }
  }
  function parseVodId(value) {
    const text = value.trim();
    if (/^\d{1,12}$/.test(text)) return text;
    try {
      const url = new URL(text);
      const ids = url.searchParams.getAll('pk_vod_no');
      if (url.protocol !== 'https:' || url.hostname !== 'cast.sncouncil.go.kr' ||
          (url.port && url.port !== '443') || url.username || url.password ||
          url.pathname !== '/vod/vod_view.jsp' || ids.length !== 1 || !/^\d{1,12}$/.test(ids[0])) return '';
      return ids[0];
    } catch (_) { return ''; }
  }
  function validMeeting(row, id) {
    if (!row || String(row.id) !== id || typeof row.title !== 'string' || !row.title.trim()) return false;
    try {
      const page = new URL(row.officialPage);
      const playlist = new URL(row.playlist, location.href);
      return parseVodId(page.href) === id && !playlist.username && !playlist.password &&
        ((playlist.protocol === 'https:' && playlist.hostname === 'cast.sncouncil.go.kr') || playlist.origin === location.origin);
    } catch (_) { return false; }
  }
  async function readMeetings(url) {
    try {
      const response=await fetch(url,{cache:'no-store'});
      if (response.ok) {
        const data=await response.json();
        if (Array.isArray(data?.meetings)) return data.meetings;
      }
    } catch (_) { /* Additional meeting data is optional. */ }
    return null;
  }
  function loadSchedule() {
    return scheduleRequest ??= Promise.all([readMeetings('/api/live/schedule'),readMeetings('/data/live-meetings.json')]);
  }
  function hasMetadata(value) {
    if (Array.isArray(value)) return value.length>0;
    if (typeof value==='string') return !!value.trim();
    if (value && typeof value==='object') return Object.keys(value).length>0;
    return value!=null;
  }
  function mergeMeeting(current, incoming) {
    const merged={...current};
    for (const [key,value] of Object.entries(incoming)) {
      if (hasMetadata(value) && !hasMetadata(merged[key])) merged[key]=value;
    }
    return merged;
  }
  function enrichMeeting(row,[schedule,fallback]) {
    const validBody=/^[가-힣]{2,25}위원회$|^본회의$/u;
    const entries=rows=>(rows || []).map(item=>({item,body:item?.committee || item?.body || item?.title})).filter(entry=>validBody.test(entry.body));
    const current=entries(schedule), stored=entries(fallback);
    const known=['의회운영위원회','행정교육위원회','경제환경위원회','문화복지체육위원회','도시건설위원회',
      '예산결산특별위원회','윤리특별위원회','본회의'];
    const matched=[...new Set([...known,...[...current,...stored].map(entry=>entry.body)])].filter(body=>row.title?.includes(body));
    const body=row.body || (matched.length===1 ? matched[0] : '');
    if (!body) return row;
    const candidates=rows=>rows.filter(entry=>entry.body===body).map(entry=>entry.item);
    const scheduled=candidates(current), archived=candidates(stored);
    const inTenthTerm=/^\d{4}-\d{2}-\d{2}$/.test(row.date || '') && row.date>='2026-07-01' && row.date<='2030-06-30';
    const sittingDay=item=>{
      const scheduled=Date.parse(item.scheduledAt);
      return Number.isFinite(scheduled) ? new Date(scheduled+9*3600000).toISOString().slice(0,10) : '';
    };
    const linked=rows=>row.liveMeetingId ? rows.filter(item=>String(item.id)===String(row.liveMeetingId) &&
      (!row.date || sittingDay(item)===row.date)) : [];
    const currentLink=linked(scheduled), storedLink=linked(archived);
    const dated=rows=>rows.filter(item=>sittingDay(item)===row.date);
    const memberLists=rows=>rows.filter(item=>Array.isArray(item.members) && item.members.length &&
      item.members.every(name=>typeof name==='string' && /^[가-힣]{2,4}$/u.test(name)) &&
      new Set(item.members).size===item.members.length);
    // A committee can meet more than once in the schedule. Use its member list
    // only when the matching rows agree, and take staff only from a linked sitting.
    // A current directory cannot establish the membership of an earlier sitting.
    // Old budget committees in particular changed their members during the term.
    const reusable=rows=>rows.filter(item=>item.memberRoster?.basis!=='official-member-directory' &&
      !item.memberRoster?.candidateOnly && !body.endsWith('특별위원회'));
    const rosters=[currentLink,storedLink,...(inTenthTerm ? [dated(scheduled),dated(archived),reusable(scheduled),reusable(archived)] : [])].map(memberLists)
      .find(rows=>rows.length) || [];
    const unique=new Set(rosters.map(item=>JSON.stringify([...item.members].sort())));
    const roster=unique.size===1 ? rosters[0] : null;
    const linkedSitting=rows=>rows.length===1 ? rows[0] : null;
    const currentSitting=linkedSitting(currentLink), storedSitting=linkedSitting(storedLink);
    const sitting=mergeMeeting(currentSitting,storedSitting || {});
    const result=mergeMeeting(row,{body,staffRoster:sitting?.staffRoster,agenda:sitting?.agenda,scheduledAt:sitting?.scheduledAt});
    if (hasMetadata(row.members) || !roster) return result;
    return mergeMeeting(result,{members:roster.members,memberSource:roster.memberSource,memberRoster:roster.memberRoster});
  }
  async function resolveMeeting(event, initialLink = false) {
    event?.preventDefault();
    const id = parseVodId(el('vod-resolve-input').value);
    const status = el('vod-resolve-status');
    const token = ++resolveGeneration;
    if (!id) { status.textContent = '성남시의회 공식 영상 주소 또는 숫자 영상 번호를 입력해 주세요.'; return; }
    let found = meetings.find(item => String(item.id) === id);
    if (!found) {
      status.textContent = '공식 영상을 확인하고 있습니다.';
      try {
        const response = await fetch('/api/vod/resolve?id=' + encodeURIComponent(id), {cache:'no-store'});
        if (!response.ok) throw Error(response.status === 404 ? '영상을 찾지 못했습니다. 공식 영상 주소를 확인해 주세요.' : '공식 영상 목록에 연결할 수 없습니다. 잠시 후 다시 열어 주세요.');
        const [data,schedule]=await Promise.all([response.json(),loadSchedule()]);
        if (token !== resolveGeneration || el('vod-panel').hidden) return;
        if (!validMeeting(data, id)) throw Error('공식 영상 정보를 확인할 수 없습니다.');
        found = enrichMeeting(data,schedule); meetings.push(found);
        const option = document.createElement('option'); option.value = id;
        option.textContent = [found.date, found.title].filter(Boolean).join(' · ');
        el('vod-meeting-select').append(option);
      } catch (error) {
        if (token === resolveGeneration && !el('vod-panel').hidden) status.textContent = error.message || '영상을 불러오지 못했습니다.';
        return;
      }
    }
    if (token !== resolveGeneration || el('vod-panel').hidden) return;
    el('vod-meeting-select').value = id; selectMeeting(id,initialLink);
    status.textContent = '선택한 영상을 열었습니다.';
  }
  async function loadCatalog() {
    if (loaded) return;
    loaded = true;
    try {
      const dated = window.CouncilDatedArchive;
      const [response,index,archive,rawArchive,schedule] = await Promise.all([
        fetch('/data/vod-catalog.json', {cache:'no-store'}),
        readMeetings('/data/vod-index.json'),
        dated?.load().catch(()=>null),
        readMeetings('/api/vod/archive').then(rows=>rows ?? readMeetings('/data/vod-archive.json')),
        loadSchedule()
      ]);
      if (!response.ok) throw Error('목록을 불러올 수 없습니다.');
      const data=await response.json();
      const byId=new Map((Array.isArray(data.meetings) ? data.meetings : []).map(row=>[String(row.id),row]));
      for (const row of [...(index || []),...(rawArchive || []),...(archive?.meetings || [])]) {
        const id=String(row?.id);
        if (!validMeeting(row,id)) continue;
        byId.set(id,byId.has(id) ? mergeMeeting(byId.get(id),row) : row);
      }
      meetings=[...byId.values()].map(row=>enrichMeeting(row,schedule));
      const select = el('vod-meeting-select'); select.replaceChildren();
      for (const item of meetings) { const option = document.createElement('option'); option.value = String(item.id); option.textContent = [item.date,item.title].filter(Boolean).join(' · '); select.append(option); }
      if (!meetings.length) throw Error('등록된 다시보기 영상이 없습니다.');
      const requested = new URL(location.href).searchParams.get('vod');
      const chosen = meetings.find(item => String(item.id) === requested) || meetings[0];
      if (dated) renderPreviews(meetings.filter(item=>dated.validDate(item.date) && validMeeting(item,String(item.id))));
      select.value = String(chosen.id); selectMeeting(chosen.id,requested === String(chosen.id));
      if (requested && requested !== String(chosen.id) && parseVodId(requested) && !el('vod-panel').hidden) {
        el('vod-resolve-input').value = requested;
        await resolveMeeting(null,true);
      }
    } catch (error) { loaded = false; el('vod-caption-status').textContent = error.message || '회의 목록을 불러올 수 없습니다.'; }
    finally { el('vod-resolve-form').querySelector('button').disabled = false; }
  }
  el('vod-resolve-form').addEventListener('submit', resolveMeeting);
  el('vod-resolve-input').addEventListener('input', () => { ++resolveGeneration; el('vod-resolve-status').textContent = ''; });
  el('vod-meeting-select').addEventListener('change', event => selectMeeting(event.target.value));
  el('vod-preview-list')?.addEventListener('click',event=>{
    const button = event.target.closest('button[data-vod-preview-id]');
    if (!button) return;
    const select = el('vod-meeting-select');
    if (select.value !== button.dataset.vodPreviewId) {
      select.value = button.dataset.vodPreviewId;
      selectMeeting(select.value);
    }
    el('vod-viewer')?.focus();
  });
  for (const value of ['existing','personal']) {
    el('vod-mode-' + value).addEventListener('change', event => {
      if (!event.target.checked) return;
      if (value === 'existing') stopCapture();
      track = value; recentCue = null; selectedReport=null; reportDismissed=false;
      if (value === 'personal') void loadReference();
      updateTrackUI(); render();
    });
  }
  el('vod-generate').addEventListener('click', generate);
  el('vod-stop').addEventListener('click', () => stopCapture('자막 생성을 중지했습니다.'));
  el('vod-asr-toggle')?.addEventListener('click', updateAsrOptions);
  for (const event of ['pause','seeking','ratechange','waiting','stalled','ended']) {
    video.addEventListener(event, () => {
      if (event!=='ratechange') {
        recentCue=null; interruptedAt=video.currentTime;
        stopNameplates();
      }
      if (capture && (event==='seeking' || event==='ended')) { interruptVisualPass(); speechContext=[]; }
      if (capture && track === 'personal') el('vod-caption-status').textContent =
        event === 'ended' ? '재생이 끝났습니다. 다시 재생하면 인식을 이어갑니다.' :
        event === 'pause' ? '영상이 일시정지되어 음성 인식이 대기 중입니다.' :
        event === 'waiting' || event === 'stalled' ? '영상 연결을 기다리는 동안 음성 인식이 대기 중입니다.' :
        '재생 위치나 속도가 바뀌어 음성 인식 구간을 다시 맞추고 있습니다.';
      render();
    });
  }
  for (const event of ['seeked','playing']) video.addEventListener(event, () => {
    if (event === 'playing' && capture && track === 'personal') el('vod-caption-status').textContent = '영상 재생 중 · 음성 인식을 진행합니다.';
    updateAsrOptions();
    interruptedAt=null; startNameplates();
    render();
  });
  video.addEventListener('timeupdate', () => {
    if (interruptedAt!==null && video.currentTime!==interruptedAt && !video.seeking) {
      interruptedAt=null; startNameplates();
    }
    updateAsrOptions(); render();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopNameplates(); else startNameplates(); });
  video.addEventListener('loadeddata', () => { el('vod-placeholder').hidden = true; });
  video.addEventListener('error', () => { canGenerate = false; stopCapture('영상 오류로 자막 생성을 중지했습니다.'); updateTrackUI('영상 오류로 자막 생성을 중지했습니다.'); el('vod-video-status').textContent = '영상을 재생할 수 없습니다. 공식 영상 보기에서 확인해 주세요.'; });
  document.addEventListener('council:tabchange', event => {
    if (event.detail?.tab === 'tab-vod') loadCatalog();
    else { ++resolveGeneration; stopCapture('다시보기 탭을 벗어나 자막 생성을 중지했습니다.'); video.pause(); }
  });
})();
