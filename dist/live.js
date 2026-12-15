(() => {
  'use strict';
  const el = id => document.getElementById(id);
  let meeting = null, meetingId = '', source = '', playlist = '', selection = 0, meetings = [];
  let defaultMeeting = null;
  const councilDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'});
  let pollTimer, scheduleTimer, refreshTimer, liveVisible = true;
  let scheduleDate = '', scheduleGeneration = 0, scheduleLoading = false, linkedHistorical = false;
  const video = el('live-video'), frame = el('live-video-placeholder'), captions = el('live-captions');
  const includeLegacyDrafts = el('live-include-legacy-drafts');
  let hls, retry, mode = '', generation = 0, lastShared = null, localCues = [];
  let ahead=null;
  const syncChoice=el('live-sync-mode'), syncControl=el('live-sync-control'), syncInfo=el('live-sync-info');
  let requestedSync=new URL(location.href).searchParams.get('sync');
  if(!requestedSync)try{requestedSync=window.localStorage?.getItem('council-live-engine');}catch{}
  let syncMode=['local','off'].includes(requestedSync)?requestedSync:'auto';
  if(syncChoice) {
    syncChoice.value=syncMode;
    syncChoice.onchange=()=>{
      if (!['auto','local','off'].includes(syncChoice.value) || syncChoice.value===syncMode) return;
      syncMode=syncChoice.value;
      try { window.localStorage?.removeItem('council-live-engine'); } catch {}
      const url=new URL(location.href);
      url.searchParams.set('sync',syncMode);
      history.replaceState(null,'',url);
      if(!liveVisible || !personal || mode==='tab' || !meeting)return;
      stopCapture('영상 재생 방식을 변경합니다.');
      autoAttempted=playbackUnavailable=false;playerCaptureIssue='';
      video.pause();
      openBroadcast();
    };
  }
  let personal = true, autoAttempted = false, playbackUnavailable = false, playerCaptureIssue = '';
  let personalRecord = null, personalKey = '';
  let closingGeneration = null;
  let nameplateLease = null;
  const nameplateLimit = 600;
  const personalRecords = new Map();
  let historyGeneration = 0, historyScrollPending = false;
  const reportTools=window.CouncilPersonalCaptionReport;
  const reportMode=reportTools?.modeFor?.(location.origin);
  const showReportForm=reportMode==='hosted' ? reportTools.bindForm(el('live-report'),el('caption-report-template')) : null;
  const reportDrafts=new Map();
  let sharedHold=null, selectedReport=null;
  const historySize=220, historyOverlap=56;
  let sharedArchive=null, historyWindow=null, historyLoad=null, historyError='';
  let sharedBoundaries=null;

  function report(text) {
    const status = el('caption-status');
    status.hidden = !text;
    if (status.textContent !== text) status.textContent = text;
  }
  const hasShared = () => /^[1-9]\d{0,7}$/.test(meetingId);
  const speakerRecordRequested = url => url.searchParams.has('cue') || url.searchParams.get('speaker') === 'recent';
  const sharedRequested = url => url.searchParams.get('view') === 'shared' || speakerRecordRequested(url);
  function clearRecordRequest(url) {
    url.searchParams.delete('cue');
    url.searchParams.delete('speaker');
    if (url.searchParams.get('view') === 'shared') url.searchParams.delete('view');
  }
  const provisional = cue => cue.provisional || cue.stage === 'draft' || cue.flags?.includes('provisional');
  const personalRows = () => includeLegacyDrafts.checked ? localCues : localCues.filter(cue=>!provisional(cue));
  const currentRows = () => personal ? personalRows() : shownShared();
  function recordKey(chosen) {
    const start = Date.parse(chosen.scheduledAt);
    return Number.isFinite(start) ? JSON.stringify([start,chosen.committee || chosen.title]) : String(chosen.id);
  }
  function readPersonal(key) {
    if (personalRecords.has(key)) return personalRecords.get(key);
    let saved;
    try { saved = JSON.parse(window.localStorage.getItem('council-personal-live:'+key)); } catch (_) {}
    const record = saved && Array.isArray(saved.cues) && Array.isArray(saved.gaps)
      ? saved : {cues:[],gaps:[],origin:null,nextId:0,updatedAt:null};
    record.nameplates = Array.isArray(record.nameplates) ? record.nameplates.slice(-nameplateLimit) : [];
    personalRecords.set(key, record);
    return record;
  }
  function syncPersonal(status, persist = false) {
    if (!personalRecord) return;
    if (status) personalRecord.status = status;
    if (persist) {
      personalRecord.updatedAt = new Date().toISOString();
      personalRecord.storageUnavailable = false;
      try {
        window.localStorage.setItem('council-personal-live:'+personalKey, JSON.stringify(personalRecord));
      } catch (_) { personalRecord.storageUnavailable = true; }
    }
    const legacyCount = localCues.filter(provisional).length;
    el('live-legacy-drafts').hidden = !personal || !legacyCount;
    el('live-legacy-drafts-label').textContent = `이전 빠른 자막 ${legacyCount}건 포함`;
    window.CouncilLiveMinutes?.updatePersonal?.(personalKey, {...personalRecord,cues:hasRetiredSpeakers ? localCues.map(restoredCue) : localCues,includeLegacyDrafts:includeLegacyDrafts.checked});
    el('local-save-txt').disabled = !personalRows().length;
    el('live-storage-status').hidden = !personal || !personalRecord.storageUnavailable;
  }
  function stopPlayer() {
    ahead?.stop();ahead=null;
    if(syncControl)syncControl.hidden=true;
    if(syncInfo)syncInfo.textContent='';
    stopNameplates(); clearTimeout(retry); hls?.destroy(); hls = null;
  }
  function markPlaybackUnavailable() {
    if (mode === 'player') stopCapture('영상에 다시 연결되면 개인 자막을 이어서 만듭니다.');
    autoAttempted = false;
    playbackUnavailable = true;
    controls();
    if (personal && !mode) report(personalStatus());
  }
  function openBroadcast() {
    stopPlayer(); clearTimeout(scheduleTimer);
    if (!liveVisible || mode === 'tab' || !meeting) return;
    const inlineFrame = el('live-inline-frame');
    const now = Date.now(), startAt = Date.parse(meeting.scheduledAt), endAt = Date.parse(meeting.endsAt);
    const boundary = Number.isFinite(startAt) && now < startAt ? startAt : endAt;
    if (Number.isFinite(boundary) && boundary > now) {
      const currentSelection = selection;
      scheduleTimer = setTimeout(() => {
        if (currentSelection !== selection) return;
        if (mode) stopCapture('방송 일정이 종료되었습니다.');
        video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load();
        openBroadcast();
        if (personal && !mode && Date.parse(meeting.endsAt) > Date.now()) report(personalStatus());
      }, Math.min(boundary - now + 1, 2147483647));
    }
    if ((Number.isFinite(startAt) && now < startAt) || (Number.isFinite(endAt) && now > endAt)) {
      inlineFrame.hidden = true; inlineFrame.removeAttribute('src'); video.hidden = false;
      frame.hidden = false;
      const ended = Number.isFinite(endAt) && now > endAt;
      el('live-status').textContent = ended ? '방송 일정 종료' : '방송 예정';
      frame.querySelector('p').textContent = ended ? '지난 회의는 공식 중계 페이지에서 확인하세요.' : '방송 예정 시간 전입니다.';
      controls();
      return;
    }
    if (meeting.provider === 'youtube' && meeting.youtubeId) {
      video.hidden = true;
      inlineFrame.hidden = false;
      inlineFrame.src = `https://www.youtube.com/embed/${encodeURIComponent(meeting.youtubeId)}`;
      frame.hidden = true;
      el('live-status').textContent = '유튜브 중계';
      el('live-note').textContent = '영상이 표시되지 않으면 공식 중계 링크에서 시청하세요.';
      controls();
      return;
    }
    inlineFrame.hidden = true; inlineFrame.removeAttribute('src'); video.hidden = false;
    controls();
    if (!playlist) {
      frame.hidden = false;
      el('live-status').textContent = '공식 페이지에서 시청';
      frame.querySelector('p').textContent = '공식 중계 페이지에서 확인하세요.';
      return;
    }
    const currentSelection = selection;
    el('live-status').textContent = '영상 연결 중';
    video.crossOrigin = 'anonymous';
    const play=()=>{
      if(currentSelection===selection && liveVisible && !sharedHold && mode!=='tab')
        video.play().catch(()=>{if(currentSelection===selection)el('live-note').textContent='플레이어의 재생 버튼을 눌러 주세요.';});
    };
    if (window.Hls?.isSupported()) {
      if(personal && window.CouncilLiveSync && meeting.provider==='hls' &&
          /^https:\/\/cast\.sncouncil\.go\.kr:4443\/live\/ch\d+\.sdp\/playlist\.m3u8$/.test(playlist)) {
        if(syncControl)syncControl.hidden=false;
        const candidate=window.CouncilLiveSync.create({video,Hls,mode:syncMode,meetingId,play,
          info:text=>{if(syncInfo && ahead===candidate)syncInfo.textContent=text;},
          fallback:resume=>{
            if(ahead!==candidate || selection!==currentSelection)return;
            ahead=null;
            if(mode==='player')stopCapture('재생 중인 소리로 자막을 이어갑니다.');
            autoAttempted=false;
            if(syncInfo)syncInfo.textContent='기본 재생으로 전환';
            if(resume)play();
            startAutomaticPlayer();
            if(!mode)controls();
          }
        });
        ahead=candidate;
      }
      hls = new Hls(ahead?.options || {lowLatencyMode:false,liveSyncDurationCount:2});
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal || currentSelection !== selection) return;
        markPlaybackUnavailable();
        stopPlayer(); el('live-status').textContent = '영상 재연결 중';
        retry = setTimeout(() => { if (currentSelection === selection) openBroadcast(); }, 7000);
      });
      ahead?.attach(hls);
      hls.loadSource(playlist); hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = playlist;
    else {
      markPlaybackUnavailable();
      el('live-status').textContent = '공식 페이지에서 시청';
      frame.querySelector('p').textContent = '아래 공식 중계 보기에서 재생하세요.';
      return;
    }
    if (ahead?.holding) {
      autoAttempted=true;
      void start('player');
    } else play();
  }
  video.addEventListener('playing', () => {
    if (!liveVisible || !meeting) return;
    if (mode === 'tab' && video.srcObject) {
      video.hidden = false; el('live-inline-frame').hidden = true;
      el('live-note').textContent = '공유 탭의 오디오에서 자막을 만들고 있습니다.';
    } else {
      playbackUnavailable = false;
      el('live-note').textContent = video.muted ? '소리를 들으려면 플레이어의 음소거를 해제하세요.' : '';
    }
    frame.hidden = true; el('live-status').textContent = mode === 'tab' ? '공유 탭 재생 중' : '영상 재생 중';
    controls();
    if (nameplateLease) nameplateLease.preparing=false;
    if (!startAutomaticPlayer()) startNameplates();
  });
  for (const event of ['pause','waiting','seeking','emptied','ended','error']) video.addEventListener(event,()=>{
    // During initial HLS attachment the element may emit waiting or seek
    // before the first picture. No name has been accepted at this point.
    if (nameplateLease?.preparing && ahead?.active && event!=='ended' && event!=='error') return;
    stopNameplates();
  });
  video.addEventListener('error', () => {
    if (!liveVisible || mode === 'tab' || !canCapturePlayer()) return;
    markPlaybackUnavailable();
    el('live-status').textContent = '공식 페이지에서 시청';
  });
  video.addEventListener('seeked',startNameplates);
  video.addEventListener('loadeddata', () => { frame.hidden = true; });
  function stamp(seconds) {
    const n = Math.max(0, Math.floor(Number(seconds) || 0));
    return `${String(Math.floor(n / 3600)).padStart(2,'0')}:${String(Math.floor(n / 60) % 60).padStart(2,'0')}:${String(n % 60).padStart(2,'0')}`;
  }
  const flagNames = {number:'숫자 확인', name:'이름 확인', proceeding:'출석·표결 확인', repetition:'구절 반복', low_confidence:'인식 불확실', severe_uncertainty:'원음 대조 필요', segment_review:'해당 구간 재확인'};
  function reviewFlags(cue) { return Array.isArray(cue.flags) ? cue.flags.map(flag => flagNames[flag] || '추가 확인') : []; }
  function rejected(cue) {
    return !!cue.rejected || cue.flags?.includes('severe_uncertainty') || cue.flags?.includes('repetition') ||
      (cue.flags?.includes('low_confidence') && cue.text === '[음성 재확인]') ||
      !!window.CouncilQuality?.repeated(cue.text) || !!window.CouncilQuality?.repeated(cue.rawText);
  }
  function captionNameplates(isPersonal = personal) {
    if (isPersonal) return personalRecord?.nameplates || [];
    const status = String(lastShared?.meetingId) === meetingId ? lastShared?.nameplateStatus : null;
    return status ? [status.latest,status.lastMatch] : [];
  }
  function safeText(cue, observations = captionNameplates()) {
    if (!rejected(cue)) {
      const corrections = window.CouncilKoreanCorrections;
      let value = String((cue.flags?.includes('segment_review') && cue.rawText) || cue.text || '');
      if (provisional(cue) && window.CouncilMinutesFormat) {
        if (!corrections?.minutesCueSource) return window.CouncilMinutesFormat.initial(cue);
        value = corrections.minutesCueSource(cue);
      }
      return corrections?.correct(value, corrections.meetingOptions?.(meeting,observations,cue)).text ?? value;
    }
    return cue.flags?.includes('low_confidence') || cue.flags?.includes('segment_review') ? '[음성 재확인 필요]' : '[음성 인식 반복 오류 · 해당 구간 재확인 필요]';
  }
  function hasSpeaker(cue) {
    return !!(String(cue.speaker?.name || '').trim() || String(cue.speaker?.role || '').trim());
  }
  function automaticSpeaker(cue) {
    const normalize=window.CouncilLiveSpeaker?.captionSpeaker;
    return cue.speakerConfirmed || cue.source==='minutes_aligned' || !normalize ? cue.speaker : normalize(cue.speaker);
  }
  function speakerLabel(cue) {
    const speaker = automaticSpeaker(cue);
    if (!speaker) return '발언자 미확인';
    const name = typeof speaker.name === 'string' ? speaker.name.trim() : '';
    const role = typeof speaker.role === 'string' ? speaker.role.trim() : '';
    if (!name && !role) return '발언자 미확인';
    if (cue.speakerConfirmed) return [name,role].filter(Boolean).join(' ') + ' · 확인';
    if (!name && ['discussion-question','discussion-answer'].includes(speaker.basis) && /^(?:질의자|답변자)$/u.test(role)) return role+' · 추정';
    if (speaker.roleOnly) return role;
    const identity = [name,role].filter(Boolean).join(' ') + (!name ? ' (실명 미확인)' : '');
    const selfIntro = /자기소개|self[_ -]?intro/i.test(String(speaker.method || ''));
    return `${identity} · ${selfIntro ? '자기소개 단서 · ' : ''}추정`;
  }
  // Re-evaluate saved automatic labels without overwriting the recording.
  // Manual edits take priority both on screen and in the exported record.
  let retiredSpeakers = new WeakMap(), hasRetiredSpeakers = false;
  const restoredCue = cue => retiredSpeakers.get(cue) || cue;
  function guardRestoredSpeakers() {
    retiredSpeakers = new WeakMap();
    hasRetiredSpeakers = false;
    const guard = window.CouncilLiveSpeaker?.guardSpeakerRows;
    const describe = window.CouncilMinutesFormat?.speechSpeaker;
    if (!personal || !guard || !describe || !meeting?.members?.length || !localCues.length) return;
    const cues = localCues.filter(cue=>!provisional(cue) && !rejected(cue));
    let previous = NaN;
    const rows = cues.map(cue=>{
      const info = window.CouncilLiveMinutes?.speechEdit?.(cue) || {};
      const who = describe(cue,info,automaticSpeaker,value=>value);
      const now = Date.parse(cue.observedAt);
      const resetSpeakerContext = personalRecord.gaps.some(gap=>Date.parse(gap.start)<=now && (!gap.end || Date.parse(gap.end)>previous));
      previous = now;
      return {...cue,...who,text:info.text ?? cue.text,resetSpeakerContext};
    });
    guard(rows,meeting.members).forEach((row,index)=>{
      if (row.speaker!==rows[index].speaker && !rows[index].preserveSpeaker) {
        retiredSpeakers.set(cues[index],{...cues[index],speaker:undefined});
        hasRetiredSpeakers = true;
      }
    });
  }
  function personalDisplayCue(cue) {
    const value = window.CouncilLiveMinutes?.personalSpeaker?.(personalKey,cue);
    if (!value) return restoredCue(cue);
    const roleOnly = cue.speaker?.role === value && !cue.speaker?.name;
    return {...cue,speakerConfirmed:true,speaker:{name:roleOnly ? '' : value,role:roleOnly ? value : ''}};
  }
  function reportSupported() {
    return !!reportMode && (!personal || (!!showReportForm && meeting?.provider==='hls')) && !!meetingId &&
      meeting?.officialPage===reportTools.officialLiveUrl(meetingId);
  }
  function sharedTail() { return sharedHold?.cues || lastShared?.cues || []; }
  function shownShared() { return historyWindow?.cues || sharedTail(); }
  function updateSharedHistoryControl() {
    const panel=el('live-history-controls');
    if (!panel) return;
    panel.hidden=!meeting || personal;
    const {first=0,end=0}=historyWindow || {};
    el('live-history-first').disabled=!!historyLoad || !!historyWindow && first===0;
    el('live-history-earlier').disabled=!!historyLoad || !!historyWindow && first===0;
    el('live-history-newer').disabled=!!historyLoad || !historyWindow || end>=sharedArchive.length;
    el('live-history-latest').disabled=!historyWindow;
    const status=el('live-history-range');
    const message=historyLoad?'앞선 자막을 불러오는 중입니다.':historyError ||
      (historyWindow?`${first+1}–${end} / ${sharedArchive.length}개 수집 자막`:'최근 공유 자막');
    if (status.textContent!==message) status.textContent=message;
  }
  function resetSharedHistory() {
    historyLoad?.abort();
    historyLoad=sharedArchive=historyWindow=sharedBoundaries=null;
    historyError='';
  }
  async function archivedNameplates(response, id) {
    if (!response?.ok) return [];
    try {
      const data=await response.json();
      return String(data.meetingId)===id && Array.isArray(data.observations) ? data.observations : [];
    } catch (_) { return []; }
  }
  function attributeArchive(archive, cues, observations) {
    if (archive.speakerAttributionApplied===true) return cues.map(cue=>{
      const speaker=automaticSpeaker(cue);
      return speaker===cue.speaker ? cue : {...cue,speaker};
    });
    let candidates={};
    try { candidates=window.CouncilLiveSpeaker?.attribute({...meeting,staffLabelsOnly:true},cues,observations,archive.gaps || []) || {}; } catch (_) {}
    return cues.map(cue=>({...cue,speaker:Object.hasOwn(candidates,cue.id) ? candidates[cue.id] : undefined}));
  }
  async function loadSharedArchive() {
    const request=new AbortController(), chosen=selection, id=meetingId;
    const timeout=setTimeout(()=>request.abort(),15000);
    historyLoad=request;historyError='';updateSharedHistoryControl();
    try {
      const response=await fetch('/api/live/minutes?meetingId='+encodeURIComponent(id),{cache:'no-store',signal:request.signal});
      if (!response.ok) throw Error('회의의 누적 자막을 불러오지 못했습니다.');
      const archive=await response.json();
      if (historyLoad!==request || selection!==chosen || personal) return false;
      if (String(archive.meetingId)!==id || !Array.isArray(archive.cues)) throw Error('회의의 누적 자막을 확인할 수 없습니다.');
      const rows=archive.cues.filter(cue=>typeof cue?.id==='string' && Number.isFinite(cue.start) && Number.isFinite(cue.end) &&
        cue.end>cue.start && typeof cue.text==='string');
      let observations=[];
      if (rows.length && archive.speakerAttributionApplied!==true && window.CouncilLiveSpeaker?.attribute) {
        const nameplates=await fetch('/api/live/nameplates?meetingId='+encodeURIComponent(id),
          {cache:'no-store',signal:request.signal}).catch(()=>null);
        observations=await archivedNameplates(nameplates,id);
        if (historyLoad!==request || selection!==chosen || personal) return false;
      }
      sharedArchive=attributeArchive(archive,uniqueCues([...rows,...sharedTail()]),observations);
      sharedBoundaries={gaps:archive.gaps || [],nameplates:observations.length ? observations : archive.nameplates || []};
      if (!sharedArchive.length) { historyError='아직 쌓인 공유 자막이 없습니다.'; return false; }
      return true;
    } catch (_) {
      if (historyLoad===request && selection===chosen && !personal) historyError='회의의 누적 자막을 불러오지 못했습니다.';
      return false;
    } finally {
      clearTimeout(timeout);
      if (historyLoad===request) { historyLoad=null; updateSharedHistoryControl(); }
    }
  }
  async function browseSharedHistory(direction) {
    if (!meeting || personal || historyLoad) return;
    if (direction==='latest') {
      resetSharedHistory();selectedReport=null;render(sharedTail());captions.scrollTop=captions.scrollHeight;return;
    }
    const anchor=direction==='earlier' ? captions.querySelector('[data-live-cue]') : null;
    const anchorId=anchor?.dataset.liveCue, anchorTop=anchor?.getBoundingClientRect().top;
    const firstId=shownShared()[0]?.id, chosen=selection;
    if (!sharedArchive && !await loadSharedArchive()) return;
    if (chosen!==selection || personal || !sharedArchive?.length) return;
    const length=sharedArchive.length;
    const before=historyWindow ? historyWindow.first : sharedArchive.findIndex(cue=>cue.id===firstId);
    let end;
    if (direction==='first') end=Math.min(historySize,length);
    else if (direction==='newer') end=Math.min(length,historyWindow.end+historySize-historyOverlap);
    else end=Math.min(length,Math.max(historySize,(before<0 ? length : before)+historyOverlap));
    const first=Math.max(0,end-historySize);
    historyWindow={first,end,cues:sharedArchive.slice(first,end)};
    render(shownShared());
    const matched=anchorId && Array.from(captions.querySelectorAll('[data-live-cue]')).find(row=>row.dataset.liveCue===anchorId);
    if (matched) captions.scrollTop+=matched.getBoundingClientRect().top-anchorTop;
    else captions.scrollTop=direction==='earlier' ? captions.scrollHeight : 0;
  }
  for (const direction of ['first','earlier','newer','latest'])
    el('live-history-'+direction)?.addEventListener('click',()=>void browseSharedHistory(direction));
  captions.addEventListener('wheel',event=>{
    if (!historyError && event.deltaY<0 && captions.scrollTop<3 && (!historyWindow || historyWindow.first>0))
      void browseSharedHistory('earlier');
  },{passive:true});
  function reportContext(cue, displayText) {
    if (!reportSupported() || provisional(cue) || cue.capture === 'tab') return null;
    const observed=Date.parse(cue.observedAt);
    const at=new Date(observed);
    if (!Number.isFinite(at.getTime())) return null;
    const observedAt=at.toISOString();
    if (!reportTools.koreanWallTime(observedAt)) return null;
    const scheduled=Date.parse(meeting.scheduledAt), ended=Date.parse(meeting.endsAt);
    if (!Number.isFinite(scheduled) || !Number.isFinite(ended) || observed<scheduled-3600000 || observed>ended+3600000) return null;
    return {meetingId,meetingTitle:[meeting.title,meeting.label].filter(Boolean).join(' '),cueId:String(cue.id||''),
      observedAt,speaker:speakerLabel(cue),quote:displayText,rawQuote:String(cue.rawText||cue.text||'')};
  }
  function updateSharedReportControl() {
    if (!reportMode) return;
    const panel=el('live-report'), hold=el('live-report-hold'), action=el('live-report-open'), status=el('live-report-status');
    if (!panel || !hold || !action || !status) return;
    const available=!personal && reportSupported() && shownShared().some(cue=>reportTools.koreanWallTime(cue.observedAt));
    panel.hidden=!selectedReport;
    hold.hidden=personal || (!available && !sharedHold);
    hold.setAttribute('aria-pressed',String(!!sharedHold));
    hold.textContent=sharedHold?'재생 재개':'자막 멈추기';
    const href=selectedReport?.url||'', disabled=String(!href);
    const cancel=el('live-report-cancel');
    if (cancel) cancel.hidden=!selectedReport;
    action.hidden=!!showReportForm;
    if (showReportForm) showReportForm(selectedReport?.form);
    if ((action.getAttribute('href')||'')!==href) {
      if (href) action.href=href; else action.removeAttribute('href');
    }
    if (action.getAttribute('aria-disabled')!==disabled) action.setAttribute('aria-disabled',disabled);
    const message=selectedReport?.status || '';
    if (status.textContent!==message) status.textContent=message;
  }
  function holdShared() {
    if (personal || sharedHold || !shownShared().length || !reportSupported()) return;
    sharedHold={cues:lastShared?.cues||[],wasPlaying:!video.paused && !video.hidden};
    if (sharedHold.wasPlaying) video.pause();
  }
  function toggleSharedHold() {
    if (!reportSupported()) return;
    if (!sharedHold) { holdShared(); updateSharedReportControl(); return; }
    const resume=sharedHold.wasPlaying;
    sharedHold=null;selectedReport=null;
    render(shownShared());
    if (resume && liveVisible) video.play().catch(()=>{});
  }
  el('live-report-hold')?.addEventListener('click',toggleSharedHold);
  el('live-report-cancel')?.addEventListener('click',()=>{
    const id=selectedReport?.id;
    selectedReport=null;
    render(currentRows());
    const origin=Array.from(captions.querySelectorAll('[data-report-cue]')).find(button=>button.dataset.reportCue===String(id));
    (origin || el('live-committee-list').querySelector('[aria-current="true"]') || el('live-title')).focus?.();
  });
  function chooseSharedReport(cue,context) {
    if (!personal) { holdShared(); if (!sharedHold) return; }
    const key=(personal?'personal:':'shared:')+context.cueId;
    const signature=JSON.stringify(context), existing=reportDrafts.get(key);
    const time=reportTools.koreanWallTime(context.observedAt);
    let recent=existing;
    if (recent?.signature!==signature) {
      const form=showReportForm ? reportTools.hostedDraft(context,personal ? 'live-personal' : 'live-shared') : null;
      const url=showReportForm ? '' : reportTools.reportUrl(context,{id:crypto.randomUUID(),kind:'자막 내용 오류',note:''});
      recent={id:cue.id,signature,form,url,status:form || url ? time+(personal?' 개인 자막을 선택했습니다.':' 자막을 선택했습니다.') : '이 자막의 신고 정보를 준비할 수 없습니다.'};
      if (!existing && reportDrafts.size>=200) reportDrafts.delete(reportDrafts.keys().next().value);
      reportDrafts.set(key,recent);
    }
    selectedReport=recent;
    render(currentRows());
    if (recent.url && reportMode==='local') void reportTools.bridgeReady().then(available=>{
      if (selectedReport!==recent || available) return;
      recent.status=time+' 자막을 선택했습니다. 먼저 GitHub_이슈_연결.cmd를 실행한 뒤 신고 양식을 열어 주세요.';
      updateSharedReportControl();
    });
  }
  function uniqueCues(cues) {
    const result = [], positions = new Map();
    for (const cue of cues) {
      const id = cue?.id == null ? '' : String(cue.id);
      if (id && positions.has(id)) result[positions.get(id)] = cue;
      else { if (id) positions.set(id, result.length); result.push(cue); }
    }
    return result;
  }
  function appendRosterSource(details, speaker) {
    if (!speaker?.name || !meeting) return;
    const staff = meeting.staffRoster?.find(row => row.name === speaker.name && row.role === speaker.role);
    const member = meeting.members?.includes(speaker.name);
    const url = staff?.source || (member && meeting.memberSource);
    if (!url || !/^https:\/\/(?:www\.)?sncouncil\.go\.kr\//.test(url)) return;
    const link = document.createElement('a');
    link.href = url;
    link.textContent = staff ? '직책과 이름을 확인한 공식 회의록' : '공식 위원회 명단';
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    details.append(link);
  }
  function appendRegisteredVodSource(details, speaker) {
    const href=window.CouncilLiveSpeaker?.registeredVodHref?.(speaker?.registeredVodReference);
    if (!href) return false;
    const link=document.createElement('a');
    link.className='registered-vod-reference'; link.textContent='발언자 근거 영상';
    link.href=href; link.target='_blank'; link.rel='noopener noreferrer';
    details.append(link);
    return true;
  }
  function speakerEvidence(cue, byId) {
    const evidence = cue.speaker?.evidence;
    const ids = Array.isArray(evidence) ? evidence : [];
    return ids.map(value => {
      const id = typeof value === 'object' && value !== null ? String(value.id ?? value.cueId ?? '') : String(value);
      const source = byId.get(id);
      if (!source) return id ? `기록 ${id} · 현재 표시 범위 밖` : '';
      const at = source.observedAt && Number.isFinite(new Date(source.observedAt).getTime()) ? new Date(source.observedAt).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}) : stamp(source.start);
      return `[${at}] ${String(source.rawText || source.text || '').slice(0,280)}`;
    }).filter(Boolean);
  }
  function nameplateDisplay(value, selectedMeeting, historical = false) {
    if (!value || !Number.isFinite(Date.parse(value.capturedAt))) return null;
    const captured = Date.parse(value.capturedAt), now = Date.now();
    if (captured > now + 60000 || (!historical && captured < now - 86400000)) return null;
    const start = Date.parse(selectedMeeting?.scheduledAt), end = Date.parse(selectedMeeting?.endsAt);
    if (Number.isFinite(start) && captured < start - 4 * 3600000) return null;
    if (Number.isFinite(end) && captured > end + 4 * 3600000) return null;
    const roster = new Set((selectedMeeting?.members || []).map(item => typeof item === 'string' ? item : item?.name).filter(Boolean).map(String));
    const names = Array.isArray(value.matchedMembers) ? [...new Set(value.matchedMembers.filter(name => typeof name === 'string' && name.length <= 24 && (!roster.size || roster.has(name))))] : [];
    return {time:new Date(captured).toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul',hour12:false}), names, captured};
  }
  // Keep the same DOM node for an unchanged personal cue, including its
  // disclosure state. Late OCR, corrected text or a changed citation invalidate it.
  let shownPersonal=new Map();
  function render(cues) {
    if (personal) cues = cues.map(personalDisplayCue);
    const scrollTop=captions.scrollTop;
    const follow = captions.scrollHeight-captions.scrollTop-captions.clientHeight < 80;
    const box=captions.getBoundingClientRect?.();
    const anchor=box && (!follow || historyWindow || sharedHold) ?
      Array.from(captions.querySelectorAll('[data-live-cue]')).find(row=>row.getBoundingClientRect().bottom>box.top) : null;
    const anchorTop=anchor?.getBoundingClientRect().top;
    const focusedId=captions.contains?.(document.activeElement) ? document.activeElement?.dataset?.reportCue : undefined;
    let restoreFocus, scrollAnchor;
    const expanded = new Set(Array.from(captions.querySelectorAll('details[open]'), item => item.dataset.cue));
    const byId = new Map(cues.map(item => [String(item.id), item]));
    const nextPersonal=new Map(), nodes=[];
    for (const cue of cues) {
      const key=String(cue.id), cached=personal && shownPersonal.get(key);
      const isSelected=selectedReport?.id===cue.id;
      if (cached && cached.cue===cue && cached.meeting===meeting && cached.isSelected===isSelected &&
          cached.refs.every(([id,value])=>byId.get(id)===value)) {
        if (anchor===cached.node) scrollAnchor=cached.node;
        nodes.push(cached.node);
        nextPersonal.set(key,cached);
        continue;
      }
      const line = document.createElement('p'), time = document.createElement('time'), content = document.createElement('span');
      line.dataset.liveCue=String(cue.id);
      if (anchor?.dataset.liveCue===line.dataset.liveCue) scrollAnchor=line;
      const interval = `수집 구간 ${stamp(cue.start)} ~ ${stamp(cue.end)}`;
      time.textContent = cue.observedAt ? new Date(cue.observedAt).toLocaleTimeString('ko-KR', {timeZone:'Asia/Seoul',hour12:false}) : stamp(cue.start);
      time.title = interval+(cue.timingBasis==='speech-pause' ? ' · 음성 휴지 기준으로 구간 분리' : '');
      const person = document.createElement('strong'); person.className = 'cue-speaker'; person.textContent = speakerLabel(cue); content.append(person);
      if (cue.speaker && !cue.speakerConfirmed && !automaticSpeaker(cue)?.roleOnly && speakerLabel(cue) !== '발언자 미확인') {
        const details = document.createElement('details'), summary = document.createElement('summary'), reason = document.createElement('small');
        details.className = 'cue-speaker-evidence'; details.dataset.cue = String(cue.id) + ':speaker'; details.open = expanded.has(details.dataset.cue);
        summary.textContent = '발언자 추정 근거';
        const method = typeof cue.speaker.method === 'string' ? cue.speaker.method.slice(0, 200) : '';
        reason.textContent = [method, ...speakerEvidence(cue, byId)].filter(Boolean).join('\n');
        details.append(summary, reason);
        appendRosterSource(details, cue.speaker);
        appendRegisteredVodSource(details, cue.speaker);
        content.append(details);
      }
      const displayText=safeText(cue);
      const context=reportContext(cue,displayText);
      const text = document.createElement(context?'button':'span'); text.className = 'cue-content'; text.textContent = displayText; content.append(text);
      if (provisional(cue)) {
        const note = document.createElement('small');
        note.className = 'cue-review'; note.textContent = '이전 빠른 자막 · 검토 필요'; content.append(note);
      }
      if (context) {
        const selected=selectedReport?.id===cue.id;
        text.type='button';text.classList.add('live-cue-select');
        text.dataset.reportCue=context.cueId; text.setAttribute('aria-pressed',String(selected));
        text.setAttribute('aria-label',`${text.textContent} · 이 자막 제보`);
        text.setAttribute('aria-controls','live-report');
        text.title='이 자막 제보';
        line.classList.add('live-cue-reportable');
        if (selected) line.classList.add('live-cue-selected');
        text.onclick=()=>chooseSharedReport(cue,context);
        line.onclick=event=>{if(!event.target.closest?.('a,button,summary,details')) chooseSharedReport(cue,context);};
        if (focusedId===context.cueId) restoreFocus=text;
      }
      const sourceText = String((cue.flags?.includes('segment_review') && cue.rawText) || cue.text || '');
      const corrected = !provisional(cue) && !rejected(cue) && text.textContent !== sourceText;
      if (corrected) { const label = document.createElement('small'); label.className = 'cue-review'; label.textContent = '문맥 교정됨 · 원문 대조'; content.append(label); }
      if (Array.isArray(cue.flags) && cue.flags.length) {
        const flag = document.createElement('small'); flag.className = 'cue-review'; flag.textContent = `검토 필요: ${reviewFlags(cue).join(', ')}`; content.append(flag);
      }
      if (rejected(cue)) {
        const details = document.createElement('details'), summary = document.createElement('summary'), raw = document.createElement('small');
        details.dataset.cue = cue.id;
        details.open = expanded.has(cue.id);
        summary.textContent = '인식 원문 대조'; raw.textContent = cue.rawText || cue.text || '';
        details.append(summary, raw); content.append(details);
      } else if ((cue.rawText || cue.text) && ((cue.rawText && cue.rawText !== cue.text) || corrected)) {
        const raw = document.createElement('small'); raw.className = 'cue-raw'; raw.textContent = `인식 원문: ${cue.rawText || cue.text}`; content.append(raw);
      }
      line.append(time, content);
      nodes.push(line);
      if (personal) {
        const sources=Array.isArray(cue.speaker?.evidence) ? cue.speaker.evidence : [];
        const refs=sources.map(item=>String(item?.id ?? item?.cueId ?? item)).map(id=>[id,byId.get(id)]);
        nextPersonal.set(key,{cue,meeting,isSelected,node:line,refs});
      }
    }
    shownPersonal=nextPersonal;
    if (!personal || captions.children.length>nodes.length || typeof captions.replaceChild!=='function') {
      captions.replaceChildren(...nodes);
    } else {
      for (let i=0;i<nodes.length;i++) {
        const current=captions.children[i];
        if (!current) captions.append(nodes[i]);
        else if (current!==nodes[i]) captions.replaceChild(nodes[i],current);
      }
    }
    if (follow && !expanded.size && !sharedHold && !historyWindow) captions.scrollTop = captions.scrollHeight;
    else {
      captions.scrollTop=scrollTop;
      if (scrollAnchor) captions.scrollTop+=scrollAnchor.getBoundingClientRect().top-anchorTop;
    }
    restoreFocus?.focus({preventScroll:true});
    updateSharedReportControl();
    updateSharedHistoryControl();
    el('live-save').disabled = !cues.length;
  }
  async function loadSpeakerHistory() {
    if (!/^[1-9]\d{0,7}$/.test(meetingId)) return;
    const panel = el('live-speaker-history'), status = el('live-speaker-history-status'), list = el('live-speaker-history-list');
    const ticket = ++historyGeneration, selected = selection, id = meetingId;
    list.replaceChildren();
    if (!panel.open || personal || !meeting) return;
    status.textContent = '이전 발언을 불러오는 중입니다.';
    try {
      const [minutesResult, nameplatesResult] = await Promise.allSettled([
        fetch(`/api/live/minutes?meetingId=${encodeURIComponent(id)}`, {cache:'no-store'}),
        fetch(`/api/live/nameplates?meetingId=${encodeURIComponent(id)}`, {cache:'no-store'})
      ]);
      if (ticket !== historyGeneration || selected !== selection || personal || !panel.open) return;
      if (minutesResult.status !== 'fulfilled' || !minutesResult.value.ok) throw new Error('회의록을 불러오지 못했습니다.');
      const archive = await minutesResult.value.json();
      if (ticket !== historyGeneration || selected !== selection || personal || !panel.open) return;
      if (String(archive.meetingId) !== id || !Array.isArray(archive.cues)) throw new Error('회의록을 확인할 수 없습니다.');
      const observations=await archivedNameplates(nameplatesResult.status==='fulfilled' ? nameplatesResult.value : null,id);
      if (ticket !== historyGeneration || selected !== selection || personal || !panel.open) return;
      const all=attributeArchive(archive,uniqueCues(archive.cues),observations);
      const matches = all.filter(hasSpeaker);
      const url = new URL(location.href);
      let requestedId = url.searchParams.get('cue');
      if (!requestedId && url.searchParams.get('speaker') === 'recent') {
        const recent = [...all].reverse().find(cue => String(cue.speaker?.name || '').trim());
        if (!recent) { status.textContent = '아직 이름이 추정된 발언이 없습니다.'; return; }
        requestedId = String(recent.id); url.searchParams.delete('speaker'); url.searchParams.set('cue', requestedId);
        history.replaceState(null, '', url);
      }
      const requested = requestedId ? all.find(cue => String(cue.id) === requestedId) : null;
      const rows = matches.slice(-30).reverse();
      if (requested) {
        const index = rows.findIndex(cue => String(cue.id) === requestedId);
        if (index >= 0) rows.splice(index,1);
        rows.unshift(requested);
      }
      if (!rows.length) { status.textContent = requestedId ? '요청한 자막을 찾을 수 없습니다.' : '이름이나 역할이 추정된 이전 발언이 없습니다.'; return; }
      status.textContent = `${requestedId && !requested ? '요청한 자막을 찾을 수 없습니다. · ' : ''}이 회의에서 추정한 발언 ${matches.length}건 · 최근 ${Math.min(matches.length,30)}건 표시`;
      const byId = new Map(archive.cues.map(cue => [String(cue.id),cue]));
      let selectedItem = null;
      for (const cue of rows) {
        const item = document.createElement('li');
        const isSelected = requestedId && String(cue.id) === requestedId;
        if (isSelected) { item.setAttribute('aria-current','true'); selectedItem = item; }
        const time = cue.observedAt && Number.isFinite(new Date(cue.observedAt).getTime()) ? new Date(cue.observedAt).toLocaleTimeString('ko-KR', {timeZone:'Asia/Seoul',hour12:false}) : stamp(cue.start);
        const heading = document.createElement('strong'), excerpt = document.createElement('span');
        heading.textContent = time + ' · ' + speakerLabel(cue);
        excerpt.textContent = isSelected ? String(cue.rawText || cue.text || '').slice(0,280) : safeText(cue,observations).slice(0,120);
        const details = document.createElement('details'), summary = document.createElement('summary'), evidence = document.createElement('small');
        summary.textContent = '발언자 추정 근거';
        details.open = !!isSelected;
        evidence.textContent = [cue.speaker?.method,...speakerEvidence(cue,byId)].filter(Boolean).join('\n');
        const observedAt = cue.observedAt && new Date(cue.observedAt).getTime();
        const nearby = Number.isFinite(observedAt) ? observations.filter(item => Math.abs(Date.parse(item.capturedAt) - observedAt) <= 5000) : [];
        if (nearby.length) evidence.textContent += '\n명패 판독(발언자 확정 아님): ' + nearby.map(item => {
          const reading = nameplateDisplay(item, meeting, true);
          return reading ? `${reading.time} · ${reading.names.join(', ') || '읽힌 이름 없음'}` : '';
        }).filter(Boolean).join(' / ');
        details.append(summary,evidence);
        appendRosterSource(details,cue.speaker);
        const hasRegisteredVod=appendRegisteredVodSource(details,cue.speaker);
        item.append(heading,excerpt);
        if (evidence.textContent.trim() || hasRegisteredVod) item.append(details);
        list.append(item);
      }
      if (selectedItem && historyScrollPending) { historyScrollPending = false; selectedItem.scrollIntoView?.({block:'nearest'}); }
    } catch (_) {
      if (ticket === historyGeneration && selected === selection && !personal && panel.open) status.textContent = '이전 발언을 불러오지 못했습니다.';
    }
  }
  el('live-speaker-history').addEventListener('toggle', () => { if (el('live-speaker-history').open) loadSpeakerHistory(); else ++historyGeneration; });
  function sharedStatus(data) {
    if (data.status === 'ended') return '공유 자막 제공 종료';
    if (data.status === 'interrupted') return '공유 자막 제공이 중단되었습니다. 마지막으로 받은 자막을 표시합니다.';
    const age = Date.now() - Date.parse(data.updatedAt);
    if (!Number.isFinite(age) || age > 30000 || age < -60000) return '공유 자막 갱신이 지연되고 있습니다. 마지막으로 받은 자막을 표시합니다.';
    return ({listening:'공유 자막 연결됨 · 발언을 기다리는 중',live:'공유 자막 제공 중 · 자동 생성, 검토 필요',ended:'공유 자막 제공 종료'})[data.status] || '공유 자막 상태를 확인할 수 없습니다.';
  }
  async function poll(currentSelection) {
    if (currentSelection !== selection) return;
    try {
      const response = await fetch(`/api/live/captions?meetingId=${encodeURIComponent(meetingId)}`, {cache:'no-store'});
      if (currentSelection !== selection) return;
      if (response.status === 404) { if (!personal) report('이 회의의 공유 자막이 아직 제공되지 않습니다.'); }
      else if (!response.ok) { if (!personal) report('공유 자막 서버에 연결할 수 없습니다. 마지막으로 받은 자막을 표시합니다.'); }
      else {
        const data = await response.json();
        if (currentSelection !== selection) return;
        if (String(data.meetingId) !== meetingId || !Array.isArray(data.cues)) {
          if (!personal) report('이 회의의 공유 자막을 확인할 수 없습니다.');
        } else {
          const changed = !lastShared || JSON.stringify(lastShared.cues) !== JSON.stringify(data.cues) || JSON.stringify(lastShared.nameplateStatus) !== JSON.stringify(data.nameplateStatus);
          data.cues = uniqueCues(data.cues);
          lastShared = data;
          if (!personal) {
            if (!sharedHold && !historyWindow && changed) render(data.cues);
            report(sharedStatus(data));
          }
        }
      }
    } catch (_) { if (currentSelection === selection && !personal) report('공유 자막 서버에 연결할 수 없습니다. 마지막으로 받은 자막을 표시합니다.'); }
    if (currentSelection === selection) pollTimer = setTimeout(() => poll(currentSelection), 3000);
  }
  // Reading a staff list can involve one camera shot per person. Supply only
  // recent words and timing to the list parser, never closed-shot identities.
  function officeListContext(cues, since) {
    const first=cues[0];
    if (!first || first.capture!=='player') return;
    const index=localCues.indexOf(first);
    const recent=localCues.slice(Math.max(0,index-12),index).filter(cue=>
      Date.parse(first.observedAt)-Date.parse(cue.observedAt)<=120000);
    const notice=cue=>typeof cue.text==='string' && cue.text.includes('소개');
    if (!recent.length || (!recent.some(notice) && !cues.some(notice))) return;
    const before=recent.map(cue=>({
      start:cue.start,end:cue.end,observedAt:cue.observedAt,capture:cue.capture,
      text:cue.text,rawText:cue.rawText,flags:cue.flags,provisional:provisional(cue),
      rejected:cue.rejected || cue.speakerConfirmed || cue.speaker?.confirmed || cue.source==='minutes_aligned' ||
        !!window.CouncilLiveMinutes?.personalSpeaker?.(personalKey,cue)
    }));
    const start=Date.parse(before[0].observedAt);
    const conflicts=[],memberConflicts=[];
    for (const row of personalRecord.nameplates) {
      if (row.sceneCut) continue;
      const at=Date.parse(row.capturedAt);
      if (!(at>=start && at<since)) continue;
      if (row.interrupted) conflicts.push(at);
      else if (row.matchedMembers?.length || (Array.isArray(row.roles) &&
          row.roles.some(role=>/^(?:부?위원장|부?의장|위원|의원)$/u.test(String(role).trim())))) memberConflicts.push(at);
    }
    return {before,conflicts,memberConflicts};
  }
  function updateLocalSpeakers(purpose = 'live', changedAt) {
    if (!personalRecord || !localCues.length || !window.CouncilLiveSpeaker?.attribute) return;
    const fillMissing = purpose === 'fill-missing';
    const restoreNameplates = purpose === 'restore-nameplates';
    // Saved player transcripts can establish question and answer roles
    // without any retained nameplate. Never use this to infer a tab identity.
    if (restoreNameplates && !personalRecord.nameplates.length && !localCues.some(c=>c.capture==='player' && !hasSpeaker(c))) return;
    const recorded = cue => cue.capture === 'player' || cue.capture === 'tab';
    const confirmed = cue => cue.speakerConfirmed || cue.speaker?.confirmed || cue.source==='minutes_aligned';
    const canFill = cue => recorded(cue) && !provisional(cue) && !confirmed(cue) && !hasSpeaker(cue);
    if (fillMissing && !localCues.some(canFill)) return;
    const capture=mode || localCues.at(-1)?.capture;
    try {
      // A split, conflicting or unreadable frame blocks carry-over from a previously visible name.
      const latestChange=purpose==='live' && capture==='player' && Number.isFinite(changedAt);
      // Every rule stops at a cut. Closed shots need neither rescoring nor
      // erasing when their old visual evidence ages out of the rolling buffer.
      const previousCut=latestChange && personalRecord.nameplates.findLast(row=>
        row?.sceneCut && Date.parse(row.capturedAt)<changedAt);
      const since=previousCut ? Date.parse(previousCut.capturedAt) : -Infinity;
      const editable=cue=>!previousCut || Date.parse(cue.observedAt)>=since;
      // The director often switches seats before the chair finishes the
      // invitation. Keep just that utterance and at most the opening response
      // as inputs. They cannot move a speaker across a cut on their own.
      let floorStart=since;
      const priorFloor=new Set();
      if (previousCut && window.CouncilLiveSpeaker.isFloorCall) {
        const idx=localCues.findLastIndex(cue=>Date.parse(cue.observedAt)<since);
        const endsAt=cue=>Date.parse(cue.observedAt)+1000*(cue.end-cue.start);
        const canUse=cue=>cue?.capture==='player' && !provisional(cue) && !rejected(cue);
        const last=localCues[idx];
        const opening=canUse(last) && endsAt(last)>since && !window.CouncilLiveSpeaker.isFloorCall(last.text);
        const call=opening ? localCues[idx-1] : last;
        if (canUse(call) && window.CouncilLiveSpeaker.isFloorCall(call.text) &&
            since-endsAt(call)<=11000 && (!opening || since-Date.parse(last.observedAt)<=6500)) {
          priorFloor.add(call);
          if (opening) priorFloor.add(last);
          floorStart=Date.parse(call.observedAt);
        }
      }
      // A wide two-pane shot sometimes becomes a close-up mid-sentence.
      // Supply both views only when the sign on each side independently
      // identifies the same member. Keep the cut and every interruption.
      if (previousCut && !priorFloor.size) {
        const plates=personalRecord.nameplates, edge=plates.indexOf(previousCut);
        const views=[plates[edge-2],plates[edge-1],plates[edge+1],plates[edge+2]];
        const name=views[0]?.matchedMembers?.[0];
        if (name && meeting.members?.includes(name) && views[0]?.split && !views[2]?.split &&
            views.every((p,i)=>p && !p.sceneCut && !p.interrupted && p.split===(i<2) &&
              p.matchedMembers?.length===1 && p.matchedMembers[0]===name && (i<2 || usableNameplate(p)) &&
              Math.abs(Date.parse(p.capturedAt)-since)<12000)) {
          const preceding=plates.slice(0,edge).findLast(row=>row.sceneCut || row.interrupted);
          const limit=Math.max(since-50000,preceding ? Date.parse(preceding.capturedAt) : -Infinity);
          for (const cue of localCues) {
            const at=Date.parse(cue.observedAt);
            if (at<limit || at>=since || provisional(cue) || cue.capture!=='player') continue;
            priorFloor.add(cue);
            floorStart=Math.min(floorStart,at);
          }
        }
      }
      // Earlier players could report a cut up to 250 ms after
      // speech starts. Keep the boundary, never pass the old name or plate.
      let openingAtCut;
      if (previousCut && !priorFloor.size) {
        const first=localCues.findLast(c=>Date.parse(c.observedAt)<since);
        const at=Date.parse(first?.observedAt);
        if (first?.capture==='player' && at>=since-250 && at+(first.end-first.start)*1000>since &&
            !confirmed(first) && !rejected(first) && !provisional(first) &&
            !personalRecord.nameplates.some(p=>Date.parse(p.capturedAt)>=at && Date.parse(p.capturedAt)<since)) {
          openingAtCut=first;
          priorFloor.add(first);
        }
      }
      const relevant=previousCut ? personalRecord.nameplates.filter(row=>Date.parse(row.capturedAt)>=floorStart) : personalRecord.nameplates;
      const observations = fillMissing || (!restoreNameplates && capture === 'tab') ? [] : relevant.map(row=>{
        const usable = usableNameplate(row);
        return {capturedAt:row.capturedAt,matchedMembers:usable ? row.matchedMembers : [],boundary:!usable,
          personalPlate:true,roles:row.roles,split:row.split,hasMember:!!row.matchedMembers?.length,
          visibleMembers:row.matchedMembers,interrupted:row.interrupted===true,sceneCut:row.sceneCut===true};
      });
      const currentCues = localCues.filter(cue=>editable(cue) && !provisional(cue) && (!fillMissing || recorded(cue)) &&
        (!restoreNameplates || cue.capture === 'player'));
      const officeContext=previousCut ? officeListContext(currentCues,since) || {} : {};
      const sourceCues=priorFloor.size ? [...priorFloor,...currentCues] : currentCues;
      officeContext.confirmed=cue=>!!window.CouncilLiveMinutes?.personalSpeaker?.(personalKey,cue);
      const candidates = window.CouncilLiveSpeaker.attribute({...meeting,staffLabelsOnly:true}, sourceCues, observations, personalRecord.gaps,officeContext);
      if (!candidates || typeof candidates !== 'object' || Array.isArray(candidates)) return;
      if (restoreNameplates) {
        const fromSplitNameplate = speaker => typeof speaker?.method === 'string' &&
          speaker.method.startsWith('분할 화면 명패(10초+)·DB 대조 기반 질의 턴');
        // A saved automatic floor can predate camera-cut detection. Only revise
        // it where the saved frames themselves consistently contradict it.
        const frames=observations.map(row=>({...row,at:Date.parse(row.capturedAt)}))
          .filter(row=>Number.isFinite(row.at)).sort((a,b)=>a.at-b.at);
        const differentPlate=(cue,candidate)=>{
          const old=cue.speaker;
          if (!old?.name || !old.method || !meeting.members?.includes(old.name) ||
              !/^(?:의원|위원)$/u.test(old.role) || candidate?.name===old.name ||
              String(cue.rawText || cue.text).replace(/\s/g,'').includes(old.name)) return false;
          const start=Date.parse(cue.observedAt),end=start+(cue.end-cue.start)*1000;
          if (!(end>start) || !frames.length || end<=frames[0].at || start>frames.at(-1).at) return false;
          const seen=frames.filter(row=>row.at>=start && row.at<end);
          const other=seen[0]?.visibleMembers?.[0];
          if (!other || other===old.name || !meeting.members.includes(other) ||
              seen.length<3 || seen.at(-1).at-seen[0].at<10000) return false;
          const split=seen[0].split;
          if (split && candidate?.name!==other) return false;
          return seen.every(row=>!row.sceneCut && !row.interrupted && row.split===split &&
            (split || !row.boundary) && row.visibleMembers?.length===1 && row.visibleMembers[0]===other) ? other : '';
        };
        const refreshed = localCues.map(cue=>{
          if (cue.capture !== 'player' || provisional(cue) || cue.speakerConfirmed || cue.speaker?.confirmed ||
              cue.source==='minutes_aligned') return cue;
          const candidate = Object.hasOwn(candidates,cue.id) ? candidates[cue.id] : undefined;
          if (window.CouncilLiveMinutes?.personalSpeaker?.(personalKey,cue)) return cue;
          if (['discussion-question','discussion-answer'].includes(candidate?.basis) &&
              (!hasSpeaker(cue) || (!cue.speaker.name && ['질의자','답변자'].includes(cue.speaker.role))) &&
              (!candidate.name || (candidate.basis==='discussion-question' && meeting.members?.includes(candidate.name)))) {
            return JSON.stringify(cue.speaker)===JSON.stringify(candidate) ? cue : {...cue,speaker:candidate};
          }
          // Older tabs can have the paired plates but no speaker or just
          // "질의자". Recompute each supported question, never carry to replies.
          if (candidate?.basis==='chair-floor-call' && (!hasSpeaker(cue) || fromSplitNameplate(cue.speaker) ||
              cue.speaker?.role==='질의자')) return {...cue,speaker:candidate};
          if (['split-plate-question','called-plate-question','continuous-plate-opinion'].includes(candidate?.basis) && meeting.members?.includes(candidate.name) &&
              (!hasSpeaker(cue) || (!cue.speaker.name && cue.speaker.role==='질의자') ||
               (cue.speaker.name===candidate.name && fromSplitNameplate(cue.speaker)))) {
            return {...cue,speaker:candidate};
          }
          const other=differentPlate(cue,candidate);
          if (other) {
            return {...cue,speaker:candidate?.name===other || candidate?.roleOnly ? candidate : undefined};
          }
          const speaker = fromSplitNameplate(candidate) ? candidate : undefined;
          if ((speaker || fromSplitNameplate(cue.speaker)) && JSON.stringify(speaker) !== JSON.stringify(cue.speaker)) {
            return {...cue,speaker};
          }
          return cue;
        });
        if (refreshed.some((cue,index)=>cue!==localCues[index])) localCues = refreshed;
      } else if (fillMissing) {
        const filled = localCues.map(cue=>{
          if (!canFill(cue) || !Object.hasOwn(candidates,cue.id)) return cue;
          const speaker = candidates[cue.id];
          const usable = speaker?.basis === 'committee-vote-procedure' && speaker.name === '' && speaker.role === '의사진행자';
          return usable ? {...cue,speaker} : cue;
        });
        if (filled.some((cue,index)=>cue!==localCues[index])) localCues = filled;
      } else {
        localCues = localCues.map(cue=>{
          if (confirmed(cue) || (!editable(cue) && !priorFloor.has(cue))) return cue;
          const speaker=!provisional(cue) && Object.hasOwn(candidates,cue.id) ? candidates[cue.id] : undefined;
          if (cue===openingAtCut && speaker?.basis!=='continuous-plate-opinion') return cue;
          if (!editable(cue) && !['chair-floor-call','called-plate-question','continuous-plate-opinion'].includes(speaker?.basis) &&
              cue.speaker?.basis!=='called-plate-question') return cue;
          return JSON.stringify(speaker)===JSON.stringify(cue.speaker) ? cue : {...cue,speaker};
        });
      }
    } catch (_) {
      // Personal transcription remains available if the optional local attribution cannot run.
      if (purpose === 'live') localCues = localCues.map(cue => confirmed(cue) ? cue : ({...cue, speaker:undefined}));
    }
  }
  function broadcastInWindow() {
    const now = Date.now();
    return !!meeting && !(Date.parse(meeting.scheduledAt) > now || Date.parse(meeting.endsAt) < now);
  }
  function canCapturePlayer() {
    return broadcastInWindow() && !!playlist && meeting.provider !== 'youtube' && !video.hidden && !video.srcObject;
  }
  function hasPlayerAudioCapture() {
    return canCapturePlayer() && (ahead?.active || typeof video.captureStream === 'function');
  }
  function canAutoCapturePlayer() {
    return hasPlayerAudioCapture() && !playerCaptureIssue;
  }
  function canRetryPlayerWithClick() {
    return playerCaptureIssue === 'activation' && hasPlayerAudioCapture() && !playbackUnavailable &&
      !video.paused && !video.ended && !!video.readyState;
  }
  function needsCaptionConnection() {
    return liveVisible && personal && !mode && broadcastInWindow() && !!source &&
      (!canAutoCapturePlayer() || playbackUnavailable);
  }
  function canConnectCaptions() {
    return needsCaptionConnection() && (canRetryPlayerWithClick() || typeof navigator.mediaDevices?.getDisplayMedia === 'function');
  }
  function startAutomaticPlayer() {
    if (!liveVisible || !personal || mode || autoAttempted || !canAutoCapturePlayer() ||
      playbackUnavailable || video.paused || video.ended || !video.readyState) return false;
    autoAttempted = true;
    void start('player');
    return true;
  }
  function isOfficialNameplateVideo() {
    if (!hasShared() || meeting?.provider !== 'hls' || !canCapturePlayer()) return false;
    const officialPage = `https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=${meetingId}`;
    return meeting.officialPage === officialPage &&
      /^https:\/\/cast\.sncouncil\.go\.kr:4443\/live\/[A-Za-z0-9_.-]+\/playlist\.m3u8$/.test(playlist) &&
      !!(hls || video.currentSrc === playlist || video.src === playlist);
  }
  function usableNameplate(observation) {
    return observation?.usable === true && !observation.split && observation.matchedMembers?.length === 1 &&
      !observation.roles?.length && meeting?.members?.includes(observation.matchedMembers[0]);
  }
  function visualPlateTouchesCue(observation) {
    if (!observation?.split && !observation?.matchedMembers?.length && !observation?.roles?.length) return false;
    const captured = Date.parse(observation.capturedAt);
    return localCues.some(cue=>{
      const start = Date.parse(cue.observedAt);
      return cue.capture === 'player' && !provisional(cue) &&
        captured >= start && captured < start + (cue.end-cue.start)*1000;
    });
  }
  function recordNameplate(observations, observation) {
    const removed = observations.length >= nameplateLimit ? observations.shift() : null;
    observations.push(observation);
    const rescore = localCues.length && (observation?.sceneCut || usableNameplate(observation) ||
      usableNameplate(observations.at(-2)) || usableNameplate(removed) ||
      observation?.matchedMembers?.length === 1 || observations.at(-2)?.matchedMembers?.length === 1 ||
      visualPlateTouchesCue(observation) || visualPlateTouchesCue(removed));
    if (rescore) {
      // Spelling can change on a plate match even when the speaker did not.
      for (const sample of [observation,removed]) {
        if (!usableNameplate(sample)) continue;
        const at=Date.parse(sample.capturedAt);
        for (const cue of localCues) {
          const start=Date.parse(cue.observedAt);
          if (at>=start && at<start+(cue.end-cue.start)*1000) shownPersonal.delete(String(cue.id));
        }
      }
      updateLocalSpeakers('live',Date.parse(observation.capturedAt));
      personalRecord.cues = localCues;
    }
    syncPersonal(null,true);
    if (rescore) render(currentRows());
  }
  // Keep a missing roster or reader failure distinct from audio capture errors.
  let plateState;
  function showPlateState(message) {
    if (!plateState && message) {
      const anchor = el('caption-status');
      if (!anchor?.after) return;
      plateState = document.createElement('p');
      plateState.id = 'live-plate-state';
      plateState.className = 'caption-status';
      plateState.setAttribute('role','status');
      anchor.after(plateState);
    }
    if (plateState) {
      plateState.textContent = message;
      plateState.hidden = !message;
    }
  }
  // The player status reflects the visible desks only. It never becomes a
  // caption, a minutes entry or evidence for a different audio timestamp.
  function showDeskNames(names=[],roles=[],captured=0) {
    const status=el('live-status');
    const prefix='영상 재생 중';
    if (!status || !(status.textContent===prefix || status.textContent?.startsWith(prefix+' · 명패 '))) return;
    const elapsed=Date.now()-captured;
    const rank=role=>window.CouncilLiveSpeaker?.captionSpeaker?.({role,name:''})?.role || role;
    const titles=[...new Set(roles.map(rank).filter(r=>/^(?:과장|국장|팀장|부장|실장|본부장|소장|단장|원장|센터장|담당관|위원장|부위원장|의장|부의장|전문위원|대표이사|소통관|감사관|공보관|주무관)$/u.test(r)))];
    const labels=elapsed>=-1000 && elapsed<2500 && names.length<=1
      ? [...names.map(name=>name+' 의원'),...titles.slice(0,2)] : [];
    const next=labels.length ? prefix+' · 명패 '+labels.join(' / ') : prefix;
    if (status.textContent!==next) status.textContent=next;
    status.title=labels.length ? '현재 화면의 명패입니다. 실제 발언자는 발언별로 구분합니다. 판독 '+Math.max(0,elapsed)+'ms' : '';
  }
  function stopNameplates() {
    showDeskNames();
    const lease = nameplateLease;
    nameplateLease = null;
    delete captions.dataset.cameraPending;
    showPlateState('');
    try { lease?.stop?.(); } catch (_) { /* The reader cannot interrupt audio capture. */ }
    if (!lease) return;
    const observations = lease.record.nameplates;
    const previous = observations.at(-1);
    if (lease.record === personalRecord && previous && !previous.interrupted) {
      const capturedAt = new Date(Math.max(Date.now(),Date.parse(previous.capturedAt)+1)).toISOString();
      recordNameplate(observations,{capturedAt,matchedMembers:[],roles:[],split:false,usable:false,interrupted:true});
    }
  }
  function startNameplates(preparing=false) {
    const observe = window.CouncilLiveNameplates?.observe;
    // Load the Korean worker while synchronized playback fills its buffer.
    // The reader itself waits for video frames and current() rejects early rows.
    if (nameplateLease || !personal || !liveVisible || document.hidden || mode !== 'player' || video.ended ||
        (!preparing && (video.paused !== false || video.seeking || video.readyState < 2)) || !isOfficialNameplateVideo()) return;
    if (!meeting.members?.length) {
      showPlateState('위원 명단을 확인할 수 없어 영상 명패 대조를 보류합니다.');
      return;
    }
    const unavailable = '영상 명패를 읽지 못해 발언 내용으로만 화자를 추정합니다.';
    if (!observe) { showPlateState(unavailable); return; }
    showPlateState('');
    const lease = {chosen:selection,session:generation,record:personalRecord,stop:null,preparing};
    nameplateLease = lease;
    const fail = () => {
      if (nameplateLease !== lease) return;
      stopNameplates();
      showPlateState(unavailable);
    };
    const current = () => !lease.preparing && nameplateLease === lease && lease.chosen === selection && lease.session === generation &&
      mode === 'player' && personal && liveVisible && (!document.hidden || typeof video.getVideoPlaybackQuality==='function') &&
      !video.paused && !video.ended &&
      !video.seeking && video.readyState >= 2 && isOfficialNameplateVideo();
    const roleLabel = value => typeof value === 'string' && /^[가-힣 A-Za-z·]{1,32}$/.test(value);
    try {
      lease.stop = observe({video,meeting,onError:fail,onObservation:row=>{
        if (!current()) return;
        const display = nameplateDisplay(row,meeting);
        if (!display || Math.abs(Date.now()-display.captured)>60000) return;
        const roster = new Set(meeting.members || []);
        const matchedMembers = display.names.filter(name=>roster.has(name));
        const roles = Array.isArray(row.roles) ? [...new Set(row.roles.filter(roleLabel))].slice(0,8) : [];
        const observations = lease.record.nameplates;
        const capturedAt = new Date(display.captured).toISOString();
        if (observations.at(-1)?.capturedAt >= capturedAt) return;
        if (row.sceneCut===true) {
          showDeskNames();
          lease.changedAt=display.captured;
          captions.dataset.cameraPending='true';
          showPlateState('화면 전환 · 새 발언의 자막을 기다리고 있습니다.');
          window.CouncilTabCapture?.sceneCut?.(video);
          recordNameplate(observations,{capturedAt,matchedMembers:[],roles:[],split:false,usable:false,interrupted:true,sceneCut:true});
          return;
        }
        showDeskNames(matchedMembers,roles,display.captured);
        const observation = {capturedAt,matchedMembers,roles,split:row.split===true,usable:row.usable===true};
        // A split view can corroborate the ongoing exchange when both
        // signs are cropped. It is never a member match. Retain a following
        // blank solo frame as a boundary when that layout disappears.
        const prior=observations.at(-1);
        if (!observation.split && !prior?.split && !matchedMembers.length && !roles.length &&
            !usableNameplate(prior) && !prior?.matchedMembers?.length) return;
        recordNameplate(observations,observation);
      }});
      if (nameplateLease !== lease) lease.stop?.();
    } catch (_) { fail(); }
  }
  function controls() {
    const connect = el('capture-start');
    connect.hidden = connect.disabled = el('live-capture-actions').hidden = !canConnectCaptions();
    el('local-save-txt').hidden = !personal;
    const link = el('live-record-link');
    link.hidden = !hasShared();
    if (link.hidden) link.removeAttribute('href');
    else {
      link.href = `?live=${meetingId}${personal ? '&view=shared' : ''}`;
      link.textContent = personal ? '공유 자막 기록' : '개인 자막으로 돌아가기';
    }
  }
  function personalStatus() {
    if (needsCaptionConnection()) return canConnectCaptions()
      ? '방송 소리를 연결하면 자동 자막이 표시됩니다.'
      : '이 브라우저에서는 방송 소리를 연결할 수 없습니다.';
    return '';
  }
  function personalCaptureStatus(text) {
    if (text === 'Whisper Small로 방송 음성을 듣고 있습니다.') return '';
    if (text === 'Whisper Small 인식을 준비하고 있습니다.') return '음성 인식을 준비하고 있습니다.';
    return text.replace(/^Whisper Small 모델/, '음성 인식 모델');
  }
  function meetingHints() {
    const agenda = (meeting.agenda || []).filter(item=>typeof item==='string').join(', ');
    const members = meeting.memberRoster?.candidateOnly ? '' : (meeting.members || []).filter(item=>typeof item==='string').join(', ');
    const staff = [...new Set((meeting.staffRoster || []).filter(row=>row && !row.candidateOnly && row.role)
      .map(row=>row.role))].join(', ');
    return [meeting.title,agenda && '회의 안건: '+agenda,members && '위원 명단(출석 여부 미확인): '+members,
      staff && '직책: '+staff].filter(Boolean).join('. ').slice(0,500);
  }
  function finishCapture(which, message, restorePlayer) {
    stopNameplates();
    mode = '';
    if (restorePlayer && which === 'tab') openBroadcast();
    controls();
    if (personal) { syncPersonal('ended'); report(message); }
  }
  function stopCapture(message, restorePlayer = false) {
    if (!mode) return;
    const which = mode;
    closingGeneration = generation++;
    stopNameplates();
    ahead?.stop();
    try { window.CouncilTabCapture?.stop(); }
    finally { closingGeneration = null; }
    finishCapture(which,message,restorePlayer);
  }
  async function start(which) {
    if (!personal || !broadcastInWindow() || !liveVisible || mode) return;
    if (which === 'player' && (!canAutoCapturePlayer() || (!ahead?.holding && (video.paused || video.ended || !video.readyState)))) return;
    const session = ++generation;
    const callbackIds = new Map();
    const sessionStarted = Date.now();
    let hasCaptureWarning = false;
    mode = which; controls(); syncPersonal('listening');
    report(which === 'tab' ? '공유 창에서 중계 탭을 선택하고 탭 소리를 함께 공유해 주세요.' : '');
    if (which === 'tab') { stopPlayer(); video.pause(); }
    function validResult() { return session === generation && mode === which; }
    function observedMillis(cue) {
      const value = typeof cue.observedAt === 'number' ? cue.observedAt : Date.parse(cue.observedAt);
      return Number.isFinite(new Date(value).getTime()) ? value : sessionStarted + cue.start * 1000;
    }
    function receive(cue, correction = false) {
      if (!validResult() || !cue) return;
      const callbackId = cue.id == null ? '' : String(cue.id);
      const existing = callbackIds.get(callbackId);
      if (correction && !existing) return;
      if (!String(cue.text || '').trim() || rejected(cue)) {
        if (existing) {
          localCues = localCues.filter(item=>item.id!==existing || !provisional(item));
          personalRecord.cues = localCues;
          syncPersonal('live',true);
          render(currentRows());
        }
        return;
      }
      const previous = existing && localCues.find(item=>item.id===existing);
      if (!previous && (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.end <= cue.start)) return;
      const observed = previous ? Date.parse(previous.observedAt) : observedMillis(cue);
      if (!previous) personalRecord.origin ??= observed - cue.start * 1000;
      const start = previous ? previous.start : Math.max(0,(observed-personalRecord.origin)/1000);
      const id = existing || 'p'+(++personalRecord.nextId);
      const entry = {...cue,id,capture:which,speaker:undefined,start,end:previous ? previous.end : start+cue.end-cue.start,observedAt:new Date(observed).toISOString(),
        text:cue.text.trim(),rawText:cue.rawText || cue.text,flags:Array.isArray(cue.flags) ? cue.flags : []};
      if (callbackId) callbackIds.set(callbackId,id);
      localCues = uniqueCues([...localCues,entry]);
      if (which==='player' && nameplateLease?.changedAt && observed>=nameplateLease.changedAt) {
        nameplateLease.changedAt=0;
        delete captions.dataset.cameraPending;
        showPlateState('');
      }
      updateLocalSpeakers('live',observed);
      personalRecord.cues = localCues;
      syncPersonal('live',true);
      if (!hasCaptureWarning) report('');
      render(currentRows());
    }
    let starting = true, startupEnd;
    function captureEnded(reason) {
      if (!validResult()) return;
      if (which === 'player') playerCaptureIssue = 'failed';
      localCues = personalRecord.cues;
      render(currentRows());
      finishCapture(which,reason || '개인 자막이 중지되었습니다. 앞서 수집한 기록은 회의록에서 확인할 수 있습니다.',true);
    }
    try {
      const recognizer = window.CouncilTabCapture;
      const handler = which === 'tab' ? recognizer.start : ahead?.active ? ahead.begin : recognizer.startPlayer;
      const capture = handler({video,quality:'shared-grade',hints:meetingHints(),onCue:receive,
        onCorrection:cue=>receive(cue,true),
        onTiming:(externalId,wallEnd,cut)=>{
          if(!validResult() || !Number.isFinite(wallEnd))return;
          const id=callbackIds.get(externalId);
          const entry=id && localCues.find(c=>c.id===id);
          if(!entry)return;
          const at=Date.parse(entry.observedAt);
          if(!Number.isFinite(at))return;
          // The timeline used by nameplates is wall time. A mid-sentence
          // pause, playback-rate change or seek can change the span of a cue.
          entry.end=entry.start+Math.max(.001,(wallEnd-at)/1000);
          if(cut)entry.timingBasis='interrupted-playback';
          shownPersonal.delete(String(id));
          updateLocalSpeakers('live',at);
          syncPersonal('live',true);render(currentRows());
        },
        onStatus:text=>{
          if (!validResult()) return;
          const message = personalCaptureStatus(text);
          const routine = !message || /^(?:음성 인식 모델(?: 준비 중|을 준비합니다)|음성 인식을 준비하고)/.test(message);
          if (!routine) hasCaptureWarning = true;
          if (!routine || !hasCaptureWarning) report(message);
        },
        onGap:gap=>{
          if ((!validResult() && closingGeneration!==session) || !Number.isFinite(gap?.start) || !Number.isFinite(gap.end) || gap.end<=gap.start) return;
          const observed = observedMillis(gap);
          personalRecord.gaps.push({start:new Date(observed).toISOString(),end:new Date(observed+(gap.end-gap.start)*1000).toISOString(),reason:gap.reason});
          syncPersonal('live',true);
        },
        onEnd:reason=>{
          if (!validResult()) return;
          if (starting) startupEnd = {reason};
          else captureEnded(reason);
        }});
      startNameplates(ahead?.holding===true);
      await capture;
      starting = false;
      if (startupEnd) captureEnded(startupEnd.reason);
    } catch (error) {
      if (!validResult()) return;
      if (which === 'player') playerCaptureIssue = error?.code === 'audio-activation-required' ? 'activation' : 'failed';
      const message = which === 'tab' && error?.name === 'NotAllowedError'
        ? '방송 소리 공유가 허용되지 않았습니다. 자막 연결을 눌러 다시 시도할 수 있습니다.'
        : error?.message || '개인 음성 인식을 시작하지 못했습니다.';
      finishCapture(which,message,true);
    }
  }
  el('capture-start').onclick = () => {
    if (!canConnectCaptions()) return;
    if (canRetryPlayerWithClick()) {
      playerCaptureIssue = '';
      return start('player');
    }
    return start('tab');
  };
  function saveCues(cues, personal, textOnly = false) {
    if (!cues.length) return;
    if (personal) cues = cues.map(personalDisplayCue);
    const observations = captionNameplates(personal);
    const segments = cues.map(cue => {
      const display = safeText(cue,observations), unsafe = rejected(cue), flags = reviewFlags(cue);
      const original = String((cue.flags?.includes('segment_review') && cue.rawText) || cue.text || '');
      return {id:cue.id,start:cue.start,end:cue.end,speaker:speakerLabel(cue),text:[
        cue.observedAt ? `수집 시각: ${new Date(cue.observedAt).toLocaleString('ko-KR', {timeZone:'Asia/Seoul'})}` : '',
        display, !unsafe && display !== original ? '문맥 교정됨' : '',
        !unsafe && (cue.rawText || cue.text) && ((cue.rawText && cue.rawText !== cue.text) || display !== String(cue.text || '')) ? `인식 원문: ${cue.rawText || cue.text}` : '',
        flags.length ? `검토 필요: ${flags.join(', ')}` : ''
      ].filter(Boolean).join('\n'),status:unsafe ? '인식 오류 · 재확인 필요' : 'AI 전사 · 미검토'};
    });
    cues.forEach((cue,index)=>{ if (provisional(cue)) segments[index].status = '이전 빠른 자막 · 검토 필요'; });
    const tabAudio = personal && cues.some(cue=>cue.capture === 'tab');
    const doc={title:`${meeting.title} ${meeting.label}`,date:meeting.scheduledAt?.slice(0,10) || '',body:`성남시의회 ${meeting.title}`,
      sourceUrl:source,sourceLabel:tabAudio ? '공식 방송 안내' : undefined,
      coverage:personal ? (tabAudio ? '공유한 탭 오디오 포함 · 원본 미확인' : '이 브라우저에서 수집한 자동 자막.') : '저장 시 표시된 공유 자동 자막.',segments};
    if (!textOnly) {
      doc.members = meeting.members;
      doc.agenda = meeting.agenda;
    }
    if (!textOnly) doc.speechRows = window.CouncilMinutesFormat.speechRows({
      archive:{cues:personal ? (hasRetiredSpeakers ? localCues.map(restoredCue) : localCues) : cues, gaps:(personal ? personalRecord : lastShared)?.gaps || [],
        nameplates:observations, ...(!personal && historyWindow ? sharedBoundaries : null)},
      include:cue=>!personal || includeLegacyDrafts.checked || !provisional(cue),
      read:cue=>safeText(cue,observations), edit:window.CouncilLiveMinutes?.speechEdit,
      normalize:window.CouncilLiveSpeaker?.captionSpeaker
    });
    const blob = textOnly ? new Blob([CouncilExports.minutesText(doc)], {type:'text/plain;charset=utf-8'}) : CouncilExports.minutesHwpx(doc);
    const url=URL.createObjectURL(blob), a=document.createElement('a');
    a.href=url; a.download=`${meeting.title}_${meeting.label}_자막초안.${textOnly ? "txt" : "hwpx"}`; a.click(); setTimeout(()=>URL.revokeObjectURL(url),3000);
  }
  el('live-save').onclick = () => saveCues(currentRows(), personal);
  el('local-save-txt').onclick = () => saveCues(personalRows(), true, true);
  includeLegacyDrafts.addEventListener('change', () => { syncPersonal(); render(currentRows()); });
  function showTrack() {
    const panel = el('live-speaker-history');
    panel.hidden = personal || !hasShared();
    controls();
    window.CouncilLiveMinutes.select({...meeting,source},personal ? {key:personalKey} : null);
    const savedCues = personalRecord.cues;
    if (personal) {
      updateLocalSpeakers('restore-nameplates');
      updateLocalSpeakers('fill-missing');
    }
    guardRestoredSpeakers();
    personalRecord.cues = localCues;
    syncPersonal('ended',localCues !== savedCues);
    render(currentRows());
    report(personal ? personalStatus() : (lastShared ? sharedStatus(lastShared) : '공유 자막을 확인하는 중입니다.'));
    if (!panel.hidden && panel.open) loadSpeakerHistory();
  }
  function switchTrack(next) {
    if (!hasShared()) return;
    if (next === personal) return;
    stopCapture('개인 자막을 중지했습니다.',true);
    ++historyGeneration;
    const resume = sharedHold?.wasPlaying;
    sharedHold=null; selectedReport=null; resetSharedHistory();
    personal = next;
    autoAttempted = false; playerCaptureIssue = '';
    if (personal) {
      const url = new URL(location.href);
      clearRecordRequest(url); history.replaceState(null,'',url);
    }
    if (resume && liveVisible) video.play().catch(()=>{});
    showTrack();
    if (window.CouncilLiveSync && liveVisible && meeting?.provider==='hls' && (ahead || personal) && hls) openBroadcast();
    else startAutomaticPlayer();
  }
  el('live-record-link').addEventListener('click',event=>{
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !hasShared()) return;
    event.preventDefault();
    history.replaceState(null,'',new URL(event.currentTarget?.href || el('live-record-link').href,location.href));
    switchTrack(!personal);
  });
  document.addEventListener?.('council:personal-speaker-edit',event=>{
    if (personal && event.detail?.key === personalKey) {
      guardRestoredSpeakers();
      render(currentRows());
    }
  });
  video.muted=true;
  document.addEventListener?.('visibilitychange',()=>{
    // Only an existing official-player session may continue in the
    // background. Without a frame counter we cannot exclude a stale image.
    if (!document.hidden) startNameplates();
    else if (typeof video.getVideoPlaybackQuality!=='function') stopNameplates();
  });
  window.addEventListener?.('pagehide',stopNameplates);
  window.addEventListener?.('pageshow',startNameplates);
  document.addEventListener?.('council:tabchange', event => {
    const visible = event.detail?.tab === 'tab-live';
    if (visible === liveVisible) return;
    liveVisible = visible;
    if (visible) { if (!mode && meeting) openBroadcast(); return; }
    stopCapture('개인 자막을 일시 중지했습니다.');
    autoAttempted = playbackUnavailable = false; playerCaptureIssue = '';
    stopPlayer(); clearTimeout(scheduleTimer);
    video.pause();
    video.removeAttribute('src'); video.load();
    const inline = el('live-inline-frame');
    if (inline && !inline.hidden) { inline.removeAttribute('src'); inline.hidden = true; }
  });
  report('생중계 일정을 확인하는 중입니다.');
  function updateMeetingDetails(chosen) {
    meeting = chosen;
    const external = chosen.externalBroadcastUrl || chosen.externalBroadcastPage ||
      (chosen.provider === 'youtube' && chosen.youtubeId ? `https://www.youtube.com/watch?v=${encodeURIComponent(chosen.youtubeId)}` : '');
    const official = chosen.officialPage || chosen.source || chosen.broadcastUrl || '';
    source = chosen.allExternal ? external || official : official || external;
    playlist = chosen.playlist;
    el('live-title').textContent = [chosen.title, chosen.label].filter(Boolean).join(' ');
    const scheduled = new Date(chosen.scheduledAt);
    const when = Number.isFinite(scheduled.getTime()) ? new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit'}).format(scheduled) : '';
    el('live-meeting-date').textContent = [when, ...(chosen.agenda || [])].filter(Boolean).join(' · ');
    el('live-source').href = source; el('live-source').hidden = !source;
    el('live-source').textContent = (chosen.provider === 'youtube' || chosen.allExternal) ? '유튜브에서 보기 ↗' : '공식 중계 보기 ↗';
    el('live-official').href = external;
    el('live-official').hidden = !external || external === source;
    el('live-official').textContent = '외청 유튜브 보기 ↗';
  }
  const committeePosters = [
    ['의회운영위원회','5550'],['도시건설위원회','5551'],['경제환경위원회','5552'],
    ['행정교육위원회','5554'],['문화복지체육위원회','5555']
  ];
  const committeeCardTime = new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  let shelfSchedule = '', shelfSelected = '';
  function renderCommitteeShelf() {
    const shelf = el('live-committee-shelf'), list = el('live-committee-list');
    shelf.hidden = !meetings.length;
    const key = JSON.stringify([scheduleDate,linkedHistorical,meetings.map(item=>[item.id,item.title,item.committee,item.label,item.scheduledAt])]);
    const rebuilt = key !== shelfSchedule;
    if (rebuilt) {
      shelfSchedule = key;
      list.replaceChildren();
      for (const item of meetings) {
        const row = document.createElement('li'), button = document.createElement('button');
        const media = document.createElement('span'), copy = document.createElement('span');
        const name = document.createElement('strong'), detail = document.createElement('span');
        const id = String(item.id);
        button.type = 'button';
        button.dataset.meetingId = id;
        media.className = 'live-committee-media';
        media.setAttribute('aria-hidden','true');
        const committeeName = typeof item.committee === 'string' ? item.committee : '';
        const poster = committeePosters.find(([committee])=>committeeName.includes(committee) || item.title.includes(committee))?.[1];
        const still = document.createElement(poster ? 'img' : 'span');
        still.className = poster ? 'live-committee-still' : 'live-committee-still live-committee-fallback';
        if (poster) {
          still.src = `./media/council-${poster}.png`;
          still.alt = '';
          still.decoding = 'async';
          const note = document.createElement('span');
          note.className = 'live-committee-image-note';
          note.textContent = '지난 회의 화면';
          media.append(still,note);
        } else media.append(still);
        copy.className = 'live-committee-card-copy';
        name.textContent = item.title;
        detail.className = 'live-committee-subtitle';
        const start = new Date(item.scheduledAt);
        const day = Number.isFinite(start.getTime()) ? councilDate.format(start) : '';
        const dateLabel = linkedHistorical && day && day!==scheduleDate ? day : '';
        detail.textContent = [dateLabel,day && committeeCardTime.format(start),item.label].filter(Boolean).join(' · ');
        copy.append(name,detail);
        button.append(media,copy);
        button.addEventListener('click',()=>{
          if (id!==meetingId) linkedHistorical=false;
          selectMeeting(id);
          el('live-title').focus?.();
        });
        row.append(button);
        list.append(row);
      }
    }
    let selectedCard;
    for (const button of list.querySelectorAll('button')) {
      if (button.dataset.meetingId===meetingId) {
        button.setAttribute('aria-current','true');
        selectedCard = button;
      } else button.removeAttribute('aria-current');
    }
    if (selectedCard && list.clientWidth && (rebuilt || shelfSelected!==meetingId)) {
      shelfSelected = meetingId;
      const row = list.getBoundingClientRect(), card = selectedCard.getBoundingClientRect();
      if (card.left<row.left || card.right>row.right) list.scrollLeft += card.left-row.left;
    }
  }
  function selectMeeting(id, updateUrl = true) {
    const chosen = meetings.find(item => String(item.id) === String(id)) || defaultMeeting;
    if (!chosen) return;
    if (meetingId === String(chosen.id)) {
      const link = new URL(location.href);
      if (hasShared() && sharedRequested(link)) {
        historyScrollPending = speakerRecordRequested(link);
        if (personal) switchTrack(false);
        if (historyScrollPending) {
          const panel = el('live-speaker-history');
          if (panel.open) loadSpeakerHistory(); else panel.open = true;
        }
      }
      return;
    }
    stopCapture('개인 자막을 중지했습니다.');
    ++selection; ++generation; ++historyGeneration; clearTimeout(pollTimer); clearTimeout(scheduleTimer);
    stopPlayer(); video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load(); video.muted = true;
    frame.hidden = false; frame.querySelector('p').textContent = '영상을 연결하고 있습니다.';
    meetingId = String(chosen.id);
    updateMeetingDetails(chosen);
    autoAttempted = playbackUnavailable = false; playerCaptureIssue = '';
    personalKey = recordKey(chosen);
    personalRecord = readPersonal(personalKey);
    includeLegacyDrafts.checked = false;
    lastShared = null; localCues = personalRecord.cues;
    sharedHold=null;selectedReport=null;reportDrafts.clear();resetSharedHistory();
    el('minutes-open').disabled = false;
    el('live-inline-frame').hidden = true; el('live-inline-frame').removeAttribute('src');
    el('live-speaker-history-list').replaceChildren(); el('live-speaker-history-status').textContent = '';
    const linkUrl = new URL(location.href);
    if (linkUrl.searchParams.has('live') && String(linkUrl.searchParams.get('live')) !== meetingId) {
      linkUrl.searchParams.delete('live'); clearRecordRequest(linkUrl); history.replaceState(null, '', linkUrl);
    }
    if (updateUrl) { linkUrl.searchParams.set('live', meetingId); history.replaceState(null, '', linkUrl); }
    const panel = el('live-speaker-history');
    personal = !hasShared() || (!sharedRequested(linkUrl) && !linkedHistorical);
    historyScrollPending = !personal && speakerRecordRequested(linkUrl);
    if (historyScrollPending) panel.open = true;
    renderCommitteeShelf();
    showTrack();
    openBroadcast();
    if (hasShared()) poll(selection);
  }
  function clearMeeting(message) {
    stopCapture('개인 자막을 중지했습니다.');
    ++selection; ++generation; ++historyGeneration; clearTimeout(pollTimer); clearTimeout(scheduleTimer);
    sharedHold=null; selectedReport=null; reportDrafts.clear(); resetSharedHistory();
    stopPlayer(); video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load();
    const inline = el('live-inline-frame'); inline.hidden = true; inline.removeAttribute('src');
    meeting = null; meetingId = ''; source = ''; playlist = ''; lastShared = null; localCues = []; personalRecord = null;
    includeLegacyDrafts.checked = false; el('live-legacy-drafts').hidden = true;
    el('live-minutes').hidden = true; window.CouncilLiveMinutes.select(null);
    render([]); el('live-save').disabled = true; el('local-save-txt').disabled = true;
    el('live-speaker-history-list').replaceChildren(); el('live-speaker-history-status').textContent = '';
    el('live-speaker-history').hidden = true;
    frame.hidden = false; frame.querySelector('p').textContent = message;
    el('live-title').textContent = '생중계'; el('live-meeting-date').textContent = '';
    el('live-source').hidden = true; el('live-official').hidden = true; el('live-note').textContent = '';
    el('minutes-open').disabled = true;
    el('live-source').removeAttribute('href'); el('live-official').removeAttribute('href');
    el('live-status').textContent = message; report(message);
    el('live-storage-status').hidden = true;
    controls();
    renderCommitteeShelf();
  }
  async function refreshSchedule(initial = false) {
    if (scheduleLoading) return;
    scheduleLoading = true;
    const ticket = ++scheduleGeneration;
    try {
      const response = await fetch('/api/live/schedule', {cache:'no-store'});
      if (!response.ok) throw new Error('일정을 불러오지 못했습니다.');
      const data = await response.json();
      if (!data || data.date !== councilDate.format(new Date()) || !Array.isArray(data.meetings)) throw new Error('일정을 확인할 수 없습니다.');
      const valid = data.meetings.filter(item => item && (/^[1-9]\d{0,7}$/.test(String(item.id)) || new RegExp('^schedule-' + data.date + '-[1-9]\\d*$').test(String(item.id))) && typeof item.title === 'string' && item.title.trim());
      const counts = new Map(); for (const item of valid) counts.set(String(item.id), (counts.get(String(item.id)) || 0) + 1);
      let next = valid.filter(item => counts.get(String(item.id)) === 1);
      let requested = initial ? new URL(location.href).searchParams.get('live') : null;
      let replaceAutoLink = false;
      const link = new URL(location.href);
      const recordLink = sharedRequested(link) || link.searchParams.has('speaker');
      if (requested && !next.some(item => String(item.id) === requested)) {
        try {
          const linkedResponse = await fetch(`/api/live/schedule?meetingId=${encodeURIComponent(requested)}`, {cache:'no-store'});
          if (linkedResponse.ok) {
            const linked = await linkedResponse.json();
            const found = Array.isArray(linked.meetings) && linked.meetings.find(item => String(item.id) === requested);
            if (found && recordLink) { next = [...next, found]; linkedHistorical = true; }
            else if (found) { const equivalent = next.find(item => (item.committee || item.title) === (found.committee || found.title)); requested = equivalent ? String(equivalent.id) : null; replaceAutoLink = true; }
            else { requested = null; replaceAutoLink = true; }
          } else { requested = null; replaceAutoLink = true; }
        } catch (_) { requested = null; replaceAutoLink = true; }
      }
      if (ticket !== scheduleGeneration) return;
      const sameDay = scheduleDate === data.date;
      if (sameDay && linkedHistorical && meeting && new URL(location.href).searchParams.get('live') === meetingId && !next.some(item => String(item.id) === meetingId)) next = [...next, meeting];
      const old = meeting && JSON.stringify(meeting);
      if (!sameDay && !initial) linkedHistorical = false;
      meetings = next;
      const now = Date.now();
      const rank = item => { const start=Date.parse(item.scheduledAt), end=Date.parse(item.endsAt); return Number.isFinite(start) && start > now ? 1 : (Number.isFinite(end) && end < now ? 2 : 0); };
      defaultMeeting = [...meetings].sort((a,b) => rank(a)-rank(b) ||
        (String(b.id) === String(data.defaultMeetingId)) - (String(a.id) === String(data.defaultMeetingId)) ||
        (b.title === '경제환경위원회') - (a.title === '경제환경위원회'))[0] || null;
      scheduleDate = data.date;
      const officialSchedule = typeof data.schedule === 'string' ? data.schedule : '';
      let scheduleUrl; try { scheduleUrl = new URL(officialSchedule); } catch (_) {}
      const validSchedule = scheduleUrl?.protocol === 'https:' && scheduleUrl.hostname === 'cast.sncouncil.go.kr' && scheduleUrl.pathname === '/schedule/live_schedule.jsp';
      el('live-today').hidden = !validSchedule;
      if (validSchedule) el('live-today').href = scheduleUrl.href;
      el('live-session-title').textContent = data.sessionTitle || ''; el('live-schedule-status').textContent = '';
      const nextCommittee = !sameDay && !initial && meeting ? meetings.find(item => (item.committee || item.title) === (meeting.committee || meeting.title)) : null;
      const upgraded = sameDay && meeting && !meetings.some(item=>String(item.id)===meetingId)
        ? meetings.find(item=>recordKey(item)===personalKey) : null;
      const desired = (initial && requested) || (upgraded && String(upgraded.id)) || (sameDay && meetingId) || (nextCommittee && String(nextCommittee.id)) || '';
      const chosen = meetings.find(item => String(item.id) === desired) || defaultMeeting;
      if (!chosen) { const url = new URL(location.href); url.searchParams.delete('live'); clearRecordRequest(url); history.replaceState(null, '', url); clearMeeting('오늘 예정된 회의가 없습니다.'); return; }
      el('live-source').hidden = false;
      if (!meeting || String(chosen.id) !== meetingId) {
        if (!sameDay && !initial) { const url = new URL(location.href); url.searchParams.delete('live'); clearRecordRequest(url); history.replaceState(null, '', url); }
        selectMeeting(chosen.id, !!(upgraded || replaceAutoLink || (initial && requested && String(chosen.id) === requested) || (!sameDay && !initial && nextCommittee)));
      } else if (old !== JSON.stringify(chosen)) {
        const reattach = ['provider','playlist','youtubeId','scheduledAt','endsAt'].some(key=>chosen[key]!==meeting[key]);
        const rosterChanged = ['members','memberRoster','staffRoster'].some(key=>JSON.stringify(chosen[key])!==JSON.stringify(meeting[key]));
        updateMeetingDetails(chosen);
        window.CouncilLiveMinutes.updateMeeting?.({...chosen,source});
        if (reattach && mode !== 'tab') {
          stopCapture('영상에 다시 연결되면 개인 자막을 이어서 만듭니다.');
          video.pause(); video.removeAttribute('src'); video.load();
          autoAttempted = playbackUnavailable = false; playerCaptureIssue = '';
          openBroadcast();
        }
        if (rosterChanged) {
          // The reader closes over the roster used to create it. Restart only OCR,
          // keeping the personal audio session and any reviewed text intact.
          stopNameplates();
          startNameplates();
          updateLocalSpeakers();
          if (localCues !== personalRecord.cues) {
            personalRecord.cues=localCues;
            syncPersonal(null,true);
          }
          render(currentRows());
        }
      }
      renderCommitteeShelf();
    } catch (_) {
      if (ticket !== scheduleGeneration) return;
      if (scheduleDate === councilDate.format(new Date())) { el('live-schedule-status').textContent = '일정 갱신에 실패해 마지막으로 확인한 오늘 일정을 표시합니다.'; return; }
      meetings = [];
      el('live-session-title').textContent = ''; el('live-today').hidden = true; clearMeeting('회의 일정을 불러오지 못했습니다. 잠시 후 다시 확인합니다.');
    } finally {
      scheduleLoading = false; clearTimeout(refreshTimer);
      const now = Date.now(), untilMidnight = 86400000 - ((now + 9 * 3600000) % 86400000);
      refreshTimer = setTimeout(() => refreshSchedule(), Math.min(60000, untilMidnight + 1));
    }
  }
  window.addEventListener?.('online', () => refreshSchedule());
  refreshSchedule(true);
})();
