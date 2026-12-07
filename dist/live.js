(() => {
  'use strict';
  const el = id => document.getElementById(id);
  let meeting = null, meetingId = '', source = '', playlist = '', selection = 0, meetings = [];
  let defaultMeeting = null;
  const councilDate = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'});
  let pollTimer, scheduleTimer, refreshTimer, liveVisible = true;
  let scheduleDate = '', scheduleGeneration = 0, scheduleLoading = false, linkedHistorical = false;
  const video = el('live-video'), frame = el('live-video-placeholder'), captions = el('live-captions');
  const playButton = el('live-play');
  const committeeStills = new Map([
    ['의회운영위원회', '5550'], ['도시건설위원회', '5551'], ['경제환경위원회', '5552'],
    ['행정교육위원회', '5554'], ['문화복지체육위원회', '5555']
  ]);
  const stillFor = item => committeeStills.get(item.committee) || committeeStills.get(item.title) || '';
  let shelfItems = '';
  let hls, retry, mode = '', generation = 0, lastShared = null, localCues = [];
  let historyGeneration = 0, historyScrollPending = false;
  const reportTools=window.CouncilPersonalCaptionReport;
  const reportMode=reportTools?.modeFor?.(location.origin);
  const preview=location.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(location.hostname) &&
    !!document.head?.querySelector('meta[name="council-live-preview"][content="local-reports"]');
  let independent=false, autoAttempted=false, manuallyStopped=false, localClaim=null;
  let localTimeOrigin=null;
  const defaultGuide=el('live-caption-guide')?.textContent;
  const showReportForm=reportMode==='hosted' ? reportTools.bindForm(el('live-report'),el('caption-report-template'),closeReport) : null;
  const reportDrafts=new Map();
  let sharedHold=null, selectedReport=null;
  const historyPage=60;
  let sharedRows=[], archiveLoaded=false, historyLoad=null, historyError='';
  let firstVisibleId=null, followsLatest=true, lastScrollTop=0;

  function report(text) {
    const status=el('caption-status');
    if (status.textContent!==text) status.textContent=text;
  }
  function broadcastState(state, label) {
    el('live-status').textContent = label;
    if (frame.parentElement) frame.parentElement.dataset.liveState = state;
  }
  function showPoster(message, canPlay = false) {
    frame.hidden = false;
    frame.querySelector('p').textContent = message;
    if (playButton) playButton.hidden = !canPlay;
  }
  function stopPlayer() {
    clearTimeout(retry); hls?.destroy(); hls = null;
    if (playButton) playButton.hidden = true;
  }
  function playBroadcast() {
    return video.play().catch(() => {
      el('live-note').textContent = '방송 재생을 다시 시도하거나 공식 중계 페이지를 이용하세요.';
    });
  }
  if (playButton) playButton.onclick = () => { if (!playButton.hidden && liveVisible) void playBroadcast(); };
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
        video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load();
        openBroadcast();
      }, Math.min(boundary - now + 1, 2147483647));
    }
    if ((Number.isFinite(startAt) && now < startAt) || (Number.isFinite(endAt) && now > endAt)) {
      inlineFrame.hidden = true; inlineFrame.removeAttribute('src'); video.hidden = false;
      const ended = Number.isFinite(endAt) && now > endAt;
      if (independent && ended && mode) window.CouncilTabCapture?.stop();
      broadcastState('waiting', ended ? '방송 일정 종료' : '방송 예정');
      showPoster(ended ? '방송 일정이 끝났습니다.' : '방송 시작을 기다리고 있습니다.');
      if (independent) report(ended ? '방송 일정이 종료되었습니다.' : '방송이 시작되면 이 브라우저에서 자막을 만듭니다.');
      return;
    }
    if (meeting.provider === 'youtube' && meeting.youtubeId) {
      video.hidden = true;
      inlineFrame.hidden = false;
      inlineFrame.src = `https://www.youtube.com/embed/${encodeURIComponent(meeting.youtubeId)}`;
      frame.hidden = true;
      broadcastState('external', '유튜브 중계');
      el('live-note').textContent = '영상이 표시되지 않으면 유튜브에서 시청하세요. 개인 자막은 다른 탭 공유를 이용하세요.';
      return;
    }
    inlineFrame.hidden = true; inlineFrame.removeAttribute('src'); video.hidden = false;
    if (!playlist) {
      broadcastState('external', '공식 페이지에서 시청');
      showPoster('공식 중계 페이지에서 시청할 수 있습니다.');
      return;
    }
    const currentSelection = selection;
    broadcastState('connecting', '영상 연결 중');
    video.crossOrigin = 'anonymous';
    if (window.Hls?.isSupported()) {
      hls = new Hls({lowLatencyMode:false,liveSyncDurationCount:2});
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal || currentSelection !== selection) return;
        if (independent && mode==='player') { window.CouncilTabCapture?.stop(); autoAttempted=false; }
        stopPlayer(); broadcastState('connecting', '영상 재연결 중');
        showPoster('방송에 다시 연결하고 있습니다.');
        retry = setTimeout(() => { if (currentSelection === selection) openBroadcast(); }, 7000);
      });
      hls.loadSource(playlist); hls.attachMedia(video);
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) video.src = playlist;
    else {
      broadcastState('external', '공식 페이지에서 시청');
      showPoster('공식 중계 페이지에서 시청할 수 있습니다.');
      return;
    }
    showPoster('방송 영상에 연결하고 있습니다.', !sharedHold);
    if (!sharedHold) void playBroadcast();
  }
  video.addEventListener('playing', () => {
    const restoreFocus = playButton && document.activeElement === playButton;
    frame.hidden = true;
    broadcastState('playing', mode === 'tab' ? '공유 탭 재생 중' : '영상 재생 중');
    if (restoreFocus) video.focus({preventScroll:true});
    el('live-note').textContent = video.muted ? '소리를 들으려면 플레이어의 음소거를 해제하세요.' : '';
    autoStart();
  });
  video.addEventListener('pause', () => {
    if (!frame.hidden || !liveVisible || frame.parentElement?.dataset.liveState !== 'playing') return;
    broadcastState('paused', '일시정지');
  });
  function autoStart() {
    if (!independent || mode || autoAttempted || manuallyStopped || !liveVisible || document.hidden || video.paused || video.ended ||
        video.readyState<2 || Date.now()<Date.parse(meeting.scheduledAt) || Date.now()>Date.parse(meeting.endsAt)) return;
    autoAttempted=true;
    void start('player');
  }
  document.addEventListener?.('visibilitychange',()=>{ if (!document.hidden) autoStart(); });
  video.addEventListener('loadeddata', () => {
    if (!video.paused || mode === 'tab') frame.hidden = true;
    else if (playButton && !playButton.hidden) {
      broadcastState('paused', '재생 대기');
      frame.querySelector('p').textContent = '방송을 재생할 수 있습니다.';
    }
  });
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
  function safeText(cue) {
    if (!rejected(cue)) {
      const value = String((cue.flags?.includes('segment_review') && cue.rawText) || cue.text || '');
      return window.CouncilKoreanCorrections ? window.CouncilKoreanCorrections.correct(value).text : value;
    }
    return cue.flags?.includes('low_confidence') || cue.flags?.includes('segment_review') ? '[음성 재확인 필요]' : '[음성 인식 반복 오류 · 해당 구간 재확인 필요]';
  }
  function hasSpeaker(cue) {
    return !!(String(cue.speaker?.name || '').trim() || String(cue.speaker?.role || '').trim());
  }
  function speakerLabel(cue) {
    const speaker = cue.speaker;
    if (!speaker) return '발언자 미확인';
    const name = typeof speaker.name === 'string' ? speaker.name.trim() : '';
    const role = typeof speaker.role === 'string' ? speaker.role.trim() : '';
    if (!name && !role) return '발언자 미확인';
    const identity = [name,role].filter(Boolean).join(' ') + (!name ? ' (실명 미확인)' : '');
    const selfIntro = /자기소개|self[_ -]?intro/i.test(String(speaker.method || ''));
    return `${identity} · ${selfIntro ? '자기소개 단서 · ' : ''}추정`;
  }
  function reportSupported() {
    return !!reportMode && (!mode || (mode==='player' && !!showReportForm && meeting?.provider==='hls')) && !!meetingId &&
      meeting?.officialPage===reportTools.officialLiveUrl(meetingId);
  }
  function currentRows() {
    return mode || independent ? localCues : sharedHold?.cues || sharedRows;
  }
  function firstShown(rows) {
    const pinned=firstVisibleId===null ? -1 : rows.findIndex(cue=>cue.id===firstVisibleId);
    return pinned>=0 ? pinned : Math.max(0,rows.length-historyPage);
  }
  function shownShared() { return currentRows().slice(firstShown(currentRows())); }
  function canLoadHistory() {
    return firstShown(currentRows())>0 || (!mode && !independent && !archiveLoaded && /^[1-9]\d{0,7}$/.test(meetingId));
  }
  function updateSharedHistoryControl() {
    const panel=el('live-history-controls');
    if (!panel) return;
    const available=canLoadHistory(), fits=captions.scrollHeight<=captions.clientHeight+2;
    const load=el('live-history-load');
    const latest=el('live-history-latest');
    latest.hidden=followsLatest || !currentRows().length;
    load.hidden=!available || !!historyLoad || (!fits && !historyError);
    load.textContent=historyError ? '앞선 기록 다시 불러오기' : '앞선 기록 불러오기';
    const status=el('live-history-range');
    const message=historyLoad ? '앞선 자막을 불러오는 중입니다.' : historyError;
    panel.hidden=!message && load.hidden;
    if (status.textContent!==message) status.textContent=message;
  }
  function resetSharedHistory(keepShared=false) {
    historyLoad?.abort();
    historyLoad=null;
    if (!keepShared) { sharedRows=[]; archiveLoaded=false; }
    historyError='';
    firstVisibleId=null; followsLatest=true; lastScrollTop=0;
  }
  async function loadSharedArchive() {
    const request=new AbortController(), chosen=selection, id=meetingId;
    const timeout=setTimeout(()=>request.abort(),15000);
    historyLoad=request;historyError='';updateSharedHistoryControl();
    try {
      const response=await fetch('/api/live/minutes?meetingId='+encodeURIComponent(id),{cache:'no-store',signal:request.signal});
      if (!response.ok) throw Error('회의의 누적 자막을 불러오지 못했습니다.');
      const archive=await response.json();
      if (historyLoad!==request || selection!==chosen || mode) return false;
      if (String(archive.meetingId)!==id || !Array.isArray(archive.cues)) throw Error('회의의 누적 자막을 확인할 수 없습니다.');
      const rows=archive.cues.filter(cue=>typeof cue?.id==='string' && Number.isFinite(cue.start) && Number.isFinite(cue.end) &&
        cue.end>cue.start && typeof cue.text==='string');
      const trusted=archive.speakerAttributionApplied===true ? rows : rows.map(cue=>({...cue,speaker:undefined}));
      sharedRows=mergeShared(trusted,sharedRows);
      if (sharedHold) sharedHold.cues=mergeShared(trusted.filter(cue=>cue.start<(sharedHold.cues[0]?.start ?? Infinity)),sharedHold.cues);
      archiveLoaded=true;
      return true;
    } catch (_) {
      if (historyLoad===request && selection===chosen && !mode) historyError='회의의 누적 자막을 불러오지 못했습니다.';
      return false;
    } finally {
      clearTimeout(timeout);
      if (historyLoad===request) { historyLoad=null; updateSharedHistoryControl(); }
    }
  }
  function mergeShared(older,newer) {
    return uniqueCues([...older,...newer]).sort((a,b)=>a.start-b.start);
  }
  async function loadEarlier() {
    if (!meeting || historyLoad || !canLoadHistory()) return;
    const rows=currentRows();
    const beforeId=rows[firstShown(rows)]?.id, chosen=selection;
    followsLatest=false; firstVisibleId=beforeId ?? null;
    // Use the buffered window first, then fetch the meeting's cumulative record once.
    if (!firstShown(rows) && !mode && !independent && !archiveLoaded && !await loadSharedArchive()) return;
    if (chosen!==selection || followsLatest) return;
    const updated=currentRows();
    const before=beforeId===undefined ? updated.length : updated.findIndex(cue=>cue.id===beforeId);
    firstVisibleId=updated[Math.max(0,before-historyPage)]?.id ?? null;
    render(updated);
  }
  el('live-history-load')?.addEventListener('click',()=>void loadEarlier());
  el('live-history-latest')?.addEventListener('click',()=>{
    followsLatest=true; firstVisibleId=null;
    render(currentRows(),true);
    captions.focus({preventScroll:true});
  });
  captions.addEventListener('scroll',()=>{
    const top=captions.scrollTop, before=lastScrollTop;
    if (top===before) return;
    lastScrollTop=top;
    if (top<before) {
      firstVisibleId ??= currentRows()[firstShown(currentRows())]?.id ?? null;
      followsLatest=false;
      if (top<48 && !historyError) void loadEarlier();
    } else if (!historyLoad && captions.scrollHeight-top-captions.clientHeight<24) {
      followsLatest=true;
      firstVisibleId=null;
    }
    updateSharedHistoryControl();
  },{passive:true});
  captions.addEventListener('wheel',event=>{
    if (event.deltaY<0 && captions.scrollTop<3 && !historyError) void loadEarlier();
  },{passive:true});
  captions.addEventListener('keydown',event=>{
    if (event.target===captions && ['Home','PageUp','ArrowUp'].includes(event.key) && captions.scrollTop<3 && !historyError)
      void loadEarlier();
  });
  function reportContext(cue) {
    if (!reportSupported()) return null;
    const observed=(independent || mode==='player') && Number.isFinite(cue.observedAt) ? cue.observedAt : Date.parse(cue.observedAt);
    const at=new Date(observed);
    if (!Number.isFinite(at.getTime())) return null;
    const observedAt=independent || mode==='player' ? at.toISOString() : cue.observedAt;
    if (!reportTools.koreanWallTime(observedAt)) return null;
    const scheduled=Date.parse(meeting.scheduledAt), ended=Date.parse(meeting.endsAt);
    if (!Number.isFinite(scheduled) || !Number.isFinite(ended) || observed<scheduled-3600000 || observed>ended+3600000) return null;
    return {meetingId,meetingTitle:[meeting.title,meeting.label].filter(Boolean).join(' '),cueId:String(cue.id||''),
      observedAt,speaker:speakerLabel(cue),quote:safeText(cue),rawQuote:String(cue.rawText||cue.text||'')};
  }
  function updateSharedReportControl() {
    if (!reportMode) return;
    const panel=el('live-report'), hold=el('live-report-hold'), action=el('live-report-open'), status=el('live-report-status');
    if (!panel || !hold || !action || !status) return;
    const personal=independent || mode==='player';
    const available=reportSupported() && (personal ? localCues.length>0 : shownShared().some(cue=>reportTools.koreanWallTime(cue.observedAt)));
    panel.hidden=showReportForm ? !selectedReport : !available && !selectedReport;
    hold.hidden=!available || personal;
    hold.setAttribute('aria-pressed',String(!!sharedHold));
    hold.textContent=sharedHold?'재생 재개':'자막 멈추기';
    const href=selectedReport?.url||'', disabled=String(!href);
    const cancel=el('live-report-cancel'), issues=el('live-report-issues');
    if (cancel) cancel.hidden=!selectedReport;
    action.hidden=!!showReportForm;
    if (issues) { issues.hidden=!showReportForm; issues.href=reportTools.issuesUrl; }
    if (showReportForm) showReportForm(selectedReport?.form);
    if ((action.getAttribute('href')||'')!==href) {
      if (href) action.href=href; else action.removeAttribute('href');
    }
    if (action.getAttribute('aria-disabled')!==disabled) action.setAttribute('aria-disabled',disabled);
    const message=selectedReport?.status || (personal?'제보할 개인 자막 줄을 선택하세요.':sharedHold?'멈춘 목록에서 신고할 자막 줄을 선택하세요.':'신고할 자막 줄을 선택하면 목록이 멈춥니다.');
    if (status.textContent!==message) status.textContent=message;
  }
  function holdShared(forReport=false) {
    if (sharedHold || !shownShared().length || !reportSupported()) return;
    sharedHold={cues:sharedRows,wasPlaying:!video.paused && !video.hidden,forReport};
    if (sharedHold.wasPlaying) video.pause();
  }
  function releaseHold() {
    const resume=sharedHold.wasPlaying;
    sharedHold=null;selectedReport=null;
    render(currentRows());
    if (resume && liveVisible && !document.hidden && video.paused && !video.ended) video.play().catch(()=>{});
  }
  function toggleSharedHold() {
    if (!reportSupported()) return;
    if (sharedHold) releaseHold();
    else { holdShared(); updateSharedReportControl(); }
  }
  function closeReport() {
    if (!selectedReport) return;
    const restoreFocus=liveVisible && el('live-report').contains(document.activeElement);
    selectedReport=null;
    if (sharedHold?.forReport) releaseHold();
    else render(currentRows());
    if (restoreFocus) captions.focus({preventScroll:true});
  }
  el('live-report-hold')?.addEventListener('click',toggleSharedHold);
  video.addEventListener('play',()=>{
    if (sharedHold && !video.paused) sharedHold.wasPlaying=false;
  });
  el('live-report-cancel')?.addEventListener('click',closeReport);
  el('live-panel').addEventListener('keydown',event=>{
    if (event.key==='Escape' && !event.isComposing && !event.defaultPrevented && selectedReport) {
      event.preventDefault();
      closeReport();
    }
  });
  function chooseSharedReport(cue,context) {
    const personal=independent || mode==='player';
    if (!personal) { holdShared(true); if (!sharedHold) return; }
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
  function appendTermSuggestions(content, words) {
    const candidates=[
      ...(window.CouncilCommitteeTerms?.suggestions(meeting,words) || []),
      ...(window.CouncilDepartmentReview?.suggestions(words,meeting.agenda) || [])
    ];
    for (const {heard,official,source} of candidates) {
      const note=document.createElement('small');
      note.className='cue-review'; note.textContent=`표기 후보 · ${heard} → ${official}`;
      if (source?.startsWith('https://')) {
        const link=document.createElement('a');
        link.href=source; link.textContent='공식 근거'; link.target='_blank'; link.rel='noopener noreferrer';
        note.append(' ',link);
      }
      content.append(note);
    }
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
  function renderNameplateStatus() {
    const target = el('live-speaker-visual');
    if (!target) return;
    target.textContent = ''; target.hidden = true;
    if (mode || !lastShared || String(lastShared.meetingId) !== meetingId) return;
    const state = lastShared.nameplateStatus;
    if (!state || !state.latest) return;
    const latest = nameplateDisplay(state.latest, meeting);
    if (!latest) return;
    const fresh = Date.now() - latest.captured <= 120000;
    let label;
    if (fresh) {
      label = `최근 명패 판독 ${latest.time} · ${latest.names.length ? latest.names.join(', ') : '읽힌 이름 없음'}`;
      const lastMatch = nameplateDisplay(state.lastMatch, meeting);
      if (!latest.names.length && lastMatch?.names.length && lastMatch.captured<latest.captured)
        label += ` / 마지막 이름 판독 ${lastMatch.time} · ${lastMatch.names.join(', ')}`;
    } else {
      const lastMatch = nameplateDisplay(state.lastMatch, meeting);
      label = lastMatch?.names.length ? `마지막 이름 판독 ${lastMatch.time} · ${lastMatch.names.join(', ')}` : `마지막 판독 ${latest.time} · 읽힌 이름 없음`;
    }
    target.textContent = label; target.hidden = false;
  }
  const koreanClock=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  function cueClock(cue) {
    const observed=cue?.observedAt;
    if ((!Number.isFinite(observed) && (typeof observed!=='string' || !observed.trim())) ||
        !Number.isFinite(new Date(observed).getTime())) return '';
    return koreanClock.format(new Date(observed));
  }
  function render(rows, jumpToLatest=false) {
    renderNameplateStatus();
    const latest=rows.at(-1);
    const cues=rows.slice(firstShown(rows));
    const scrollTop=captions.scrollTop;
    const box=captions.getBoundingClientRect?.();
    const anchor=box && (!followsLatest || sharedHold) ?
      Array.from(captions.querySelectorAll('[data-live-cue]')).find(row=>row.getBoundingClientRect().bottom>box.top) : null;
    const anchorTop=anchor?.getBoundingClientRect().top;
    const focusedId=captions.contains?.(document.activeElement) ? document.activeElement?.dataset?.reportCue : undefined;
    let restoreFocus, scrollAnchor;
    const expanded = new Set(Array.from(captions.querySelectorAll('details[open]'), item => item.dataset.cue));
    captions.replaceChildren();
    const recentLink = el('live-speaker-recent');
    if (recentLink) {
      const recent = !mode && rows.findLast(cue => String(cue.speaker?.name || '').trim() && cue.id != null);
      const available = !mode && lastShared && String(lastShared.meetingId) === meetingId;
      recentLink.hidden = !available;
      if (available) {
        const url = new URL(location.href);
        url.search = ''; url.hash = '';
        url.searchParams.set('live', meetingId);
        if (recent) url.searchParams.set('cue', String(recent.id)); else url.searchParams.set('speaker','recent');
        recentLink.href = url.pathname + url.search + url.hash;
        const time = recent && (recent.observedAt && Number.isFinite(new Date(recent.observedAt).getTime()) ? new Date(recent.observedAt).toLocaleTimeString('ko-KR', {timeZone:'Asia/Seoul',hour12:false}) : stamp(recent.start));
        recentLink.textContent = recent ? `이름이 추정된 최근 발언 · ${time} · ${speakerLabel(recent)} · 원문 보기` : '이 회의에서 이름이 추정된 최근 발언 보기';
      } else { recentLink.removeAttribute('href'); recentLink.textContent = ''; }
    }
    const named = cues.filter(cue => String(cue.speaker?.name || '').trim()).length;
    const roles = cues.filter(cue => !String(cue.speaker?.name || '').trim() && String(cue.speaker?.role || '').trim()).length;
    const filtered = el('live-speaker-filter').checked;
    const shown = filtered ? cues.filter(hasSpeaker) : cues;
    const byId = new Map(rows.map(item => [String(item.id), item]));
    el('live-speaker-count').textContent = `전체 ${cues.length}건 중 이름 ${named}건 · 역할만 ${roles}건${filtered ? ` · 표시 ${shown.length}건` : ''}`;
    if (filtered && cues.length && !shown.length) {
      const empty = document.createElement('p'); empty.className = 'cue-speaker-empty'; empty.textContent = '이름이나 직책이 표시된 발언이 없습니다.'; captions.append(empty);
    }
    const personalPlayer=meeting?.provider==='hls' && (mode==='player' || (independent && !mode));
    for (const cue of shown) {
      const line = document.createElement('p'), time = document.createElement('time'), content = document.createElement('span');
      line.dataset.liveCue=String(cue.id);
      if (cue===latest) line.setAttribute('aria-current','true');
      if (anchor?.dataset.liveCue===line.dataset.liveCue) scrollAnchor=line;
      const clock=cueClock(cue);
      const interval = `수집 구간 ${stamp(cue.start)} ~ ${stamp(cue.end)}`;
      time.textContent = clock || stamp(cue.start);
      time.title = clock ? `한국시간 ${clock} · ${interval}` : `수집 시작 후 ${stamp(cue.start)} · ${interval}`;
      time.setAttribute('aria-label',clock ? `한국시간 ${clock}` : `수집 시작 후 ${stamp(cue.start)}`);
      if (clock) time.setAttribute('datetime',new Date(cue.observedAt).toISOString());
      else if (Number.isFinite(cue.start) && cue.start>=0) time.setAttribute('datetime',`PT${Math.floor(cue.start)}S`);
      if (hasSpeaker(cue)) {
        const person = document.createElement('span'); person.className = 'cue-speaker'; person.textContent = speakerLabel(cue); content.append(person);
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
      const context=reportContext(cue);
      const text = document.createElement(context?'button':'span'); text.className = 'cue-content'; text.textContent = safeText(cue); content.append(text);
      if (context) {
        const selected=selectedReport?.id===cue.id;
        text.type='button';text.classList.add('live-cue-select');
        text.dataset.reportCue=context.cueId; text.setAttribute('aria-pressed',String(selected));
        line.classList.add('live-cue-reportable');
        if (selected) line.classList.add('live-cue-selected');
        text.onclick=()=>chooseSharedReport(cue,context);
        line.onclick=event=>{if(!event.target.closest?.('a,button,summary,details')) chooseSharedReport(cue,context);};
        if (focusedId===context.cueId) restoreFocus=text;
      }
      const sourceText = String((cue.flags?.includes('segment_review') && cue.rawText) || cue.text || '');
      const isRejected=rejected(cue);
      const corrected = !isRejected && text.textContent !== sourceText;
      if (corrected) { const label = document.createElement('small'); label.className = 'cue-review'; label.textContent = '문맥 교정됨 · 원문 대조'; content.append(label); }
      if (personalPlayer && !isRejected) appendTermSuggestions(content,text.textContent);
      if (Array.isArray(cue.flags) && cue.flags.length) {
        const flag = document.createElement('small'); flag.className = 'cue-review'; flag.textContent = `검토 필요: ${reviewFlags(cue).join(', ')}`; content.append(flag);
      }
      if (isRejected) {
        const details = document.createElement('details'), summary = document.createElement('summary'), raw = document.createElement('small');
        details.dataset.cue = cue.id;
        details.open = expanded.has(cue.id);
        summary.textContent = '인식 원문 대조'; raw.textContent = cue.rawText || cue.text || '';
        details.append(summary, raw); content.append(details);
      } else if ((cue.rawText || cue.text) && ((cue.rawText && cue.rawText !== cue.text) || corrected)) {
        const raw = document.createElement('small'); raw.className = 'cue-raw'; raw.textContent = `인식 원문: ${cue.rawText || cue.text}`; content.append(raw);
      }
      line.append(time, content); captions.append(line);
    }
    if (jumpToLatest || (followsLatest && !expanded.size && !sharedHold && !focusedId)) captions.scrollTop = captions.scrollHeight;
    else {
      captions.scrollTop=scrollTop;
      if (scrollAnchor) captions.scrollTop+=scrollAnchor.getBoundingClientRect().top-anchorTop;
    }
    lastScrollTop=captions.scrollTop;
    restoreFocus?.focus({preventScroll:true});
    updateSharedReportControl();
    updateSharedHistoryControl();
    el('live-save').disabled = !cues.length;
  }
  el('live-speaker-filter').addEventListener('change', () => render(currentRows()));
  async function loadSpeakerHistory() {
    if (independent || !/^[1-9]\d{0,7}$/.test(meetingId)) return;
    const panel = el('live-speaker-history'), status = el('live-speaker-history-status'), list = el('live-speaker-history-list');
    const ticket = ++historyGeneration, selected = selection, id = meetingId;
    list.replaceChildren();
    if (!panel.open || mode === 'tab' || !meeting) return;
    status.textContent = '이전 발언을 불러오는 중입니다.';
    try {
      const [minutesResult, nameplatesResult] = await Promise.allSettled([
        fetch(`/api/live/minutes?meetingId=${encodeURIComponent(id)}`, {cache:'no-store'}),
        fetch(`/api/live/nameplates?meetingId=${encodeURIComponent(id)}`, {cache:'no-store'})
      ]);
      if (ticket !== historyGeneration || selected !== selection || mode === 'tab' || !panel.open) return;
      if (minutesResult.status !== 'fulfilled' || !minutesResult.value.ok) throw new Error('회의록을 불러오지 못했습니다.');
      const archive = await minutesResult.value.json();
      if (ticket !== historyGeneration || selected !== selection || mode === 'tab' || !panel.open) return;
      if (String(archive.meetingId) !== id || !Array.isArray(archive.cues)) throw new Error('회의록을 확인할 수 없습니다.');
      let observations = [];
      if (nameplatesResult.status === 'fulfilled' && nameplatesResult.value.ok) {
        try {
          const nameplates = await nameplatesResult.value.json();
          if (String(nameplates.meetingId) === id && Array.isArray(nameplates.observations)) observations = nameplates.observations;
        } catch (_) { /* Nameplate history is optional. */ }
      }
      if (ticket !== historyGeneration || selected !== selection || mode === 'tab' || !panel.open) return;
      let all = uniqueCues(archive.cues);
      if (archive.speakerAttributionApplied !== true) {
        let candidates = {};
        try { candidates = window.CouncilLiveSpeaker?.attribute(meeting, all, observations, archive.gaps || []) || {}; } catch (_) {}
        all = all.map(cue => ({...cue, speaker:Object.hasOwn(candidates,cue.id) ? candidates[cue.id] : undefined}));
      }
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
        excerpt.textContent = isSelected ? String(cue.rawText || cue.text || '').slice(0,280) : safeText(cue).slice(0,120);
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
      if (ticket === historyGeneration && selected === selection && mode !== 'tab' && panel.open) status.textContent = '이전 발언을 불러오지 못했습니다.';
    }
  }
  el('live-speaker-history').addEventListener('toggle', () => { if (el('live-speaker-history').open) loadSpeakerHistory(); else ++historyGeneration; });
  el('live-speaker-recent')?.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = el('live-speaker-recent').href;
    if (!href) return;
    event.preventDefault();
    history.replaceState(null, '', href);
    historyScrollPending = true;
    const panel = el('live-speaker-history');
    if (panel.open) loadSpeakerHistory(); else panel.open = true;
  });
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
      if (response.status === 404) { if (!mode) report('이 회의의 공유 자막이 아직 제공되지 않습니다.'); }
      else if (!response.ok) { if (!mode) report('공유 자막 서버에 연결할 수 없습니다. 마지막으로 받은 자막을 표시합니다.'); }
      else {
        const data = await response.json();
        if (currentSelection !== selection) return;
        if (String(data.meetingId) !== meetingId || !Array.isArray(data.cues)) {
          if (!mode) report('이 회의의 공유 자막을 확인할 수 없습니다.');
        } else {
          const changed = !lastShared || JSON.stringify(lastShared.cues) !== JSON.stringify(data.cues) || JSON.stringify(lastShared.nameplateStatus) !== JSON.stringify(data.nameplateStatus);
          data.cues = uniqueCues(data.cues);
          lastShared = data;
          if (changed && data.cues.length) {
            const boundary=data.cues[0].start;
            sharedRows=mergeShared(sharedRows.filter(cue=>cue.start<boundary),data.cues);
          }
          if (!mode) {
            if (!sharedHold) { if (changed) render(currentRows()); else renderNameplateStatus(); }
            report(sharedStatus(data));
          }
        }
      }
    } catch (_) { if (currentSelection === selection && !mode) report('공유 자막 서버에 연결할 수 없습니다. 마지막으로 받은 자막을 표시합니다.'); }
    if (currentSelection === selection) pollTimer = setTimeout(() => poll(currentSelection), 3000);
  }
  function updateLocalSpeakers() {
    if (mode !== 'player' || meeting?.provider !== 'hls' || !window.CouncilLiveSpeaker?.attribute) return;
    try {
      const candidates = window.CouncilLiveSpeaker.attribute(meeting, localCues, [], []);
      if (!candidates || typeof candidates !== 'object' || Array.isArray(candidates)) return;
      localCues = localCues.map(cue => ({...cue, speaker:candidates[String(cue.id)] || undefined}));
    } catch (_) {
      // Personal transcription remains available if the optional local attribution cannot run.
      localCues = localCues.map(cue => ({...cue, speaker:undefined}));
    }
  }
  function controls(busy) {
    el('player-captions').hidden = busy || independent; el('capture-start').hidden = busy || independent; el('capture-stop').hidden = !busy;
    el('live-local-start').hidden = busy || !independent;
  }
  function meetingHints() {
    const agenda=(meeting.agenda || []).filter(item=>typeof item==='string').join(', ');
    const members=meeting.memberRoster?.candidateOnly ? '' : (meeting.members || []).filter(item=>typeof item==='string').join(', ');
    const staff=(meeting.staffRoster || []).filter(row=>row && !row.candidateOnly && row.name && row.role)
      .map(row=>row.role+' '+row.name).join(', ');
    return [meeting.title,agenda && '회의 안건: '+agenda,members && '위원 명단(출석 여부 미확인): '+members,
      staff && '직책·이름 표기 참고: '+staff].filter(Boolean).join('. ').slice(0,500);
  }
  async function start(which) {
    if (mode || !meeting) return;
    const locks=window.navigator?.locks;
    if (!independent || which!=='player' || !locks) return capture(which);
    if (localClaim?.selection===selection) return;
    const claim={selection};
    localClaim=claim;
    try {
      await locks.request('council-personal-stt:'+meetingId,{ifAvailable:true},async lock=>{
        if (localClaim!==claim || claim.selection!==selection || !liveVisible) return;
        if (!lock) { report('다른 탭에서 이 방송 자막을 생성하고 있습니다. 그 탭에서 중지한 뒤 여기서 시작할 수 있습니다.'); return; }
        const finished=new Promise(resolve=>{claim.release=resolve;});
        await capture(which,claim.release);
        if (mode && localClaim===claim) await finished;
      });
    } catch (_) { if (claim.selection===selection) report('브라우저에서 자막을 시작하지 못했습니다. 이 방송 자막 시작을 눌러 주세요.'); }
    finally { if (localClaim===claim) localClaim=null; }
  }
  async function capture(which, release) {
    if (which === 'player' && (meeting?.provider === 'youtube' || !video.readyState)) {
      report(independent ? '영상이 재생되면 이 방송 자막 시작을 눌러 주세요.' : '영상을 재생한 뒤 개인 자막을 켜 주세요. 유튜브는 다른 탭 공유를 이용하세요.'); return;
    }
    const session = ++generation;
    const priorEnd=localCues.at(-1)?.end || 0;
    let captureOffset=null, previousInputEnd=0;
    sharedHold=null;selectedReport=null;resetSharedHistory(true);
    mode = which; ++historyGeneration; el('live-speaker-history').hidden = independent || which === 'tab'; controls(true);
    if (!independent) localCues=[];
    el('local-save').disabled = el('local-save-txt').disabled = !localCues.length; render(localCues);
    if (which === 'tab') stopPlayer();
    else { if (!independent) video.muted = false; if (video.paused) video.play().catch(() => {}); }
    try {
      const recognizer = window.CouncilTabCapture;
      const handler = which === 'tab' ? recognizer.start : recognizer.startPlayer;
      await handler({video,...(independent ? {quality:'shared-grade',hints:meetingHints()} : {}), onCue: cue => {
        if (session !== generation || mode!==which || !String(cue.text || '').trim()) return;
        let start=Number(cue.start), end=Number(cue.end);
        if (independent) {
          if (!Number.isFinite(start) || !Number.isFinite(end) || start<0 || end<=start || end<=previousInputEnd) return;
          previousInputEnd=end;
          const lastEnd=localCues.at(-1)?.end || 0;
          if (captureOffset===null && Number.isFinite(cue.observedAt)) {
            // Anchor once per capture. Sample boundaries within it are more precise than packet arrival times.
            if (localTimeOrigin===null) {
              captureOffset=priorEnd;
              localTimeOrigin=cue.observedAt-(start+captureOffset)*1000;
            } else captureOffset=Math.max((cue.observedAt-localTimeOrigin)/1000-start,lastEnd-start);
          }
          const duration=end-start;
          start=Math.max(lastEnd,start+(captureOffset ?? priorEnd));
          end=start+duration;
        }
        localCues.push({id:String(localCues.length+1),start,end,observedAt:cue.observedAt,capture:which,text:cue.text,rawText:cue.rawText || cue.text,rejected:cue.rejected,flags:cue.flags || []}); updateLocalSpeakers(); el('local-save').disabled = false; el('local-save-txt').disabled = false; render(localCues);
      }, onStatus: text => { if (session === generation) report(`${independent?'브라우저 자체 자막':'개인 자막'} · ${text}`); },
      onEnd: reason => {
        release?.();
        if (session !== generation) return;
        mode=''; selectedReport=null; controls(false);
        if (independent) {
          render(localCues); report(typeof reason==='string' && reason ? reason : '이 방송의 자체 자막을 중지했습니다.'); return;
        }
        el('live-speaker-history').hidden=false; if (el('live-speaker-history').open) loadSpeakerHistory();
        firstVisibleId=null; followsLatest=true;
        if (lastShared) { render(currentRows()); report(sharedStatus(lastShared)); } else { render([]); report('공유 자막을 확인하는 중입니다.'); }
        if (which === 'tab') openBroadcast();
      }});
    } catch (error) {
      release?.();
      if (session !== generation) return;
      mode=''; el('live-speaker-history').hidden = independent; if (el('live-speaker-history').open) loadSpeakerHistory(); controls(false); report(error.message || '개인 음성 인식을 시작하지 못했습니다.');
      if (!independent) { firstVisibleId=null; followsLatest=true; render(currentRows()); }
      if (which === 'tab') openBroadcast();
    }
  }
  el('player-captions').onclick = () => start('player');
  el('capture-start').onclick = () => start('tab');
  el('live-local-start').onclick = () => { manuallyStopped=false; autoAttempted=true; return start('player'); };
  el('capture-stop').onclick = () => { if (independent) manuallyStopped=true; window.CouncilTabCapture.stop(); };
  function saveCues(cues, personal, textOnly = false) {
    if (!cues.length) return;
    const segments = cues.map(cue => {
      const reviewed = personal ? null : window.CouncilLiveMinutes?.reviewedCue?.(meeting.id,cue,safeText);
      return {id:cue.id,start:cue.start,end:cue.end,observedAt:cue.observedAt,speaker:speakerLabel(cue),
        text:reviewed?.text ?? safeText(cue),confirmedSpeaker:reviewed?.confirmedSpeaker};
    });
    const doc={title:`${meeting.title} ${meeting.label}`,date:meeting.scheduledAt?.slice(0,10) || '',body:`성남시의회 ${meeting.title}`,sourceUrl:source,coverage:personal ? '이 브라우저에서 수집한 자동 자막.' : '저장 시 표시된 공유 자동 자막.',timeBasis:'observedAt',segments};
    const blob = textOnly ? new Blob([CouncilExports.minutesText(doc)], {type:'text/plain;charset=utf-8'}) : CouncilExports.minutesHwpx(doc);
    const url=URL.createObjectURL(blob), a=document.createElement('a');
    a.href=url; a.download=`${meeting.title}_${meeting.label}_자막초안.${textOnly ? "txt" : "hwpx"}`; a.click(); setTimeout(()=>URL.revokeObjectURL(url),3000);
  }
  el('live-save').onclick = () => saveCues(currentRows(), !!mode || independent);
  el('local-save').onclick = () => saveCues(localCues, true);
  el('local-save-txt').onclick = () => saveCues(localCues, true, true);
  video.muted=true;
  document.addEventListener?.('council:tabchange', event => {
    const visible = event.detail?.tab === 'tab-live';
    if (visible === liveVisible) return;
    liveVisible = visible;
    if (visible) { if (!mode && meeting) openBroadcast(); return; }
    if (independent) autoAttempted=false;
    if (mode) window.CouncilTabCapture?.stop();
    stopPlayer(); clearTimeout(scheduleTimer);
    video.pause();
    video.removeAttribute('src'); video.load();
    const inline = el('live-inline-frame');
    if (inline && !inline.hidden) { inline.removeAttribute('src'); inline.hidden = true; }
  });
  report(preview ? '방송 일정을 확인하고 있습니다.' : '공유 자막을 확인하는 중입니다.');
  function syncCommitteeSelection() {
    for (const card of el('live-committee-list')?.querySelectorAll('[data-meeting]') || []) {
      if (card.dataset.meeting === meetingId) card.setAttribute('aria-current', 'true');
      else card.removeAttribute('aria-current');
    }
  }
  function renderCommitteeShelf(today) {
    const shelf = el('live-committee-shelf'), list = el('live-committee-list');
    if (!shelf || !list) return;
    shelf.hidden = !today.length;
    const signature = JSON.stringify(today.map(item => [item.id, item.title, item.label, stillFor(item)]));
    if (signature === shelfItems) return;
    shelfItems = signature;
    list.replaceChildren();
    for (const item of today) {
      const tile = document.createElement('li'), button = document.createElement('button');
      const still = document.createElement('span'), name = document.createElement('strong');
      const id = String(item.id);
      button.type = 'button'; button.dataset.meeting = id;
      still.className = 'live-committee-still'; still.dataset.still = stillFor(item);
      if (still.dataset.still) {
        const label = document.createElement('span');
        label.className = 'live-still-label'; label.textContent = '지난 회의 영상'; still.append(label);
      }
      name.textContent = item.title;
      button.append(still, name);
      if (item.label) {
        const subtitle = document.createElement('span');
        subtitle.className = 'live-committee-subtitle'; subtitle.textContent = item.label; button.append(subtitle);
      }
      button.addEventListener('click', () => {
        if (id !== meetingId) { linkedHistorical = false; selectMeeting(id); }
        el('live-title').focus();
      });
      tile.append(button); list.append(tile);
    }
    syncCommitteeSelection();
  }
  function selectMeeting(id, updateUrl = true) {
    const chosen = meetings.find(item => String(item.id) === String(id)) || defaultMeeting;
    if (!chosen) return;
    const keepLocal=independent && String(chosen.id)===meetingId;
    ++selection; ++generation; ++historyGeneration; clearTimeout(pollTimer); clearTimeout(scheduleTimer);
    if (mode) { mode = ''; window.CouncilTabCapture?.stop(); controls(false); }
    localClaim?.release?.(); localClaim=null; autoAttempted=false;
    if (String(chosen.id)!==meetingId) manuallyStopped=false;
    stopPlayer(); video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load(); video.muted = true;
    showPoster('방송 영상을 연결하고 있습니다.');
    el('live-note').textContent = '';
    meeting = chosen; meetingId = String(chosen.id);
    if (frame.dataset) frame.dataset.still = stillFor(chosen);
    const identified = /^[1-9]\d{0,7}$/.test(meetingId);
    source = chosen.allExternal ? (chosen.externalBroadcastUrl || chosen.officialPage || '') : (chosen.officialPage || chosen.source || chosen.broadcastUrl || chosen.externalBroadcastUrl || ''); playlist = chosen.playlist;
    sharedHold=null;selectedReport=null;reportDrafts.clear();resetSharedHistory();
    const linkUrl = new URL(location.href);
    if (linkUrl.searchParams.has('live') && String(linkUrl.searchParams.get('live')) !== meetingId) { linkUrl.searchParams.delete('live'); linkUrl.searchParams.delete('cue'); linkUrl.searchParams.delete('speaker'); history.replaceState(null, '', linkUrl); }
    if (updateUrl) { linkUrl.searchParams.set('live', meetingId); history.replaceState(null, '', linkUrl); }
    const panel = el('live-speaker-history');
    const linked = linkUrl.searchParams.has('cue') || linkUrl.searchParams.get('speaker') === 'recent';
    independent=preview && !linked && !linkedHistorical && chosen.provider==='hls' && !!playlist;
    controls(false);
    if (el('live-caption-guide')) el('live-caption-guide').textContent=independent ?
      '이 브라우저에서 방송 음성을 인식합니다. 자막을 선택하면 오류를 제보할 수 있습니다.' : defaultGuide;
    el('live-minutes').hidden = true; window.CouncilLiveMinutes.select(identified && !independent ? chosen : null);
    el('player-captions').disabled = false; el('capture-start').disabled = false;
    el('minutes-open').hidden = independent; el('minutes-open').disabled = !identified || independent;
    el('live-inline-frame').hidden = true; el('live-inline-frame').removeAttribute('src');
    if (!keepLocal || !independent) { localCues=[]; localTimeOrigin=null; }
    lastShared = null; panel.hidden = !identified || independent;
    el('live-speaker-history-list').replaceChildren(); el('live-speaker-history-status').textContent = '';
    el('local-save').disabled = el('local-save-txt').disabled = !localCues.length; render(localCues);
    historyScrollPending = linked;
    if (identified && linked && !panel.open) panel.open = true;
    else if (identified && panel.open) loadSpeakerHistory();
    el('live-meeting-select').value = meetingId;
    syncCommitteeSelection();
    el('live-title').textContent = [chosen.title, chosen.label].filter(Boolean).join(' ');
    const when = chosen.scheduledAt ? new Intl.DateTimeFormat('ko-KR', {timeZone:'Asia/Seoul',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(chosen.scheduledAt)) : '';
    el('live-meeting-date').textContent = when;
    if (el('live-agenda')) el('live-agenda').textContent = (chosen.agenda || []).filter(Boolean).join(' · ');
    el('live-source').href = source; el('live-source').hidden = !source;
    el('live-source').textContent = (chosen.provider === 'youtube' || chosen.allExternal) ? '유튜브에서 보기 ↗' : '공식 중계 보기 ↗';
    el('live-official').href = chosen.externalBroadcastUrl || '';
    el('live-official').hidden = !chosen.externalBroadcastUrl || chosen.externalBroadcastUrl === source;
    el('live-official').textContent = '외청 유튜브 보기 ↗';
    report(independent ? (manuallyStopped ? '이 방송의 자체 자막을 중지했습니다.' : '영상이 재생되면 브라우저에서 자막을 자동으로 시작합니다.') :
      identified ? '공유 자막을 확인하는 중입니다.' : '회의 식별자 확인 전입니다. 공식 일정을 확인하세요.');
    openBroadcast(); if (identified && !independent) poll(selection);
  }
  el('live-meeting-select').addEventListener('change', event => { if (String(event.target.value) !== meetingId) linkedHistorical = false; selectMeeting(event.target.value); });
  function clearMeeting(message) {
    ++selection; ++generation; ++historyGeneration; clearTimeout(pollTimer); clearTimeout(scheduleTimer);
    if (mode) { mode = ''; window.CouncilTabCapture?.stop(); controls(false); }
    localClaim?.release?.(); localClaim=null; independent=false; autoAttempted=false; manuallyStopped=false;
    controls(false); el('minutes-open').hidden=false; if (el('live-caption-guide')) el('live-caption-guide').textContent=defaultGuide;
    sharedHold=null; selectedReport=null; reportDrafts.clear(); resetSharedHistory();
    stopPlayer(); video.pause(); video.srcObject = null; video.removeAttribute('src'); video.load();
    const inline = el('live-inline-frame'); inline.hidden = true; inline.removeAttribute('src');
    meeting = null; meetingId = ''; source = ''; playlist = ''; lastShared = null; localCues = []; localTimeOrigin=null;
    el('live-minutes').hidden = true; window.CouncilLiveMinutes.select(null);
    render([]); el('live-save').disabled = true; el('local-save').disabled = true; el('local-save-txt').disabled = true;
    el('live-speaker-history-list').replaceChildren(); el('live-speaker-history-status').textContent = '';
    el('live-speaker-history').hidden = true;
    if (frame.dataset) frame.dataset.still = '5555';
    showPoster(message);
    el('live-title').textContent = '생중계'; el('live-meeting-date').textContent = '';
    if (el('live-agenda')) el('live-agenda').textContent = '';
    el('live-source').hidden = true; el('live-official').hidden = true; el('live-note').textContent = '';
    el('player-captions').disabled = true; el('capture-start').disabled = true; el('minutes-open').disabled = true;
    el('live-source').removeAttribute('href'); el('live-official').removeAttribute('href');
    broadcastState('waiting', message); report(message);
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
      const today = next;
      let requested = initial ? new URL(location.href).searchParams.get('live') : null;
      let replaceAutoLink = false;
      const link = new URL(location.href);
      const recordLink = link.searchParams.has('cue') || link.searchParams.has('speaker');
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
      renderCommitteeShelf(today);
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
      const select = el('live-meeting-select'); select.replaceChildren();
      for (const item of meetings) { const option = document.createElement('option'); option.value = String(item.id); option.textContent = item.title; select.append(option); }
      select.disabled = !meetings.length;
      const nextCommittee = !sameDay && !initial && meeting ? meetings.find(item => (item.committee || item.title) === (meeting.committee || meeting.title)) : null;
      const desired = (initial && requested) || (sameDay && meetingId) || (nextCommittee && String(nextCommittee.id)) || '';
      const chosen = meetings.find(item => String(item.id) === desired) || defaultMeeting;
      if (!chosen) { const url = new URL(location.href); url.searchParams.delete('live'); url.searchParams.delete('cue'); url.searchParams.delete('speaker'); history.replaceState(null, '', url); clearMeeting('오늘 예정된 회의가 없습니다.'); return; }
      el('live-source').hidden = false;
      if (!meeting || String(chosen.id) !== meetingId || old !== JSON.stringify(chosen)) {
        if (!sameDay && !initial) { const url = new URL(location.href); url.searchParams.delete('live'); url.searchParams.delete('cue'); url.searchParams.delete('speaker'); history.replaceState(null, '', url); }
        selectMeeting(chosen.id, !!(replaceAutoLink || (initial && requested && String(chosen.id) === requested) || (!sameDay && !initial && nextCommittee)));
      }
      else select.value = meetingId;
    } catch (_) {
      if (ticket !== scheduleGeneration) return;
      if (scheduleDate === councilDate.format(new Date())) { el('live-schedule-status').textContent = '일정 갱신에 실패해 마지막으로 확인한 오늘 일정을 표시합니다.'; return; }
      meetings = []; el('live-meeting-select').replaceChildren(); el('live-meeting-select').disabled = true;
      renderCommitteeShelf([]);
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
