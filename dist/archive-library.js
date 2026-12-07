(() => {
  'use strict';
  const status = document.getElementById('archive-library-status');
  const list = document.getElementById('archive-library-list');
  const koreanClock = new Intl.DateTimeFormat('ko-KR', {
    timeZone:'Asia/Seoul', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
  });
  const format = value => koreanClock.format(new Date(value));
  const labels = {ended:'수집 종료', interrupted:'수집 중단', unknown:'마지막 수집본 · 종료 여부 미확인'};
  const recordings = new Map();
  let loading = false;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function getJson(url) {
    const response = await fetch(url, {cache:'no-store'});
    if (!response.ok) throw Error('unavailable');
    return response.json();
  }

  function verifiedRecording(meeting, index) {
    const matches = (index?.meetings || []).filter(row => row.liveMeetingId === meeting.id);
    if (matches.length !== 1) return null;
    const row = matches[0];
    if (!/^[1-9]\d{0,7}$/.test(row.id) || !row.officialPage ||
        row.officialPage !== 'https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=' + row.id + '&position=0') return null;
    // A live ID links this recording to the sitting. Per-cue media positions are not available on this surface.
    return row;
  }

  function archiveRow(meeting) {
    const row = element('article', null, 'archive-library-row');
    const details = element('div', null, 'cinema-library-details');
    const actions = element('div', null, 'archive-library-actions');
    details.append(element('h3', [meeting.title, meeting.label].filter(Boolean).join(' · ')),
      element('p', labels[meeting.status]),
      element('p', '마지막 자막 ' + format(meeting.lastCapturedAt)),
      element('p', '다운로드 기한 ' + format(meeting.expiresAt)));
    const recording = recordings.get(meeting.id);
    const source = element('a', recording ? '공식 다시보기 ↗' : '공식 생방송 페이지 ↗');
    source.href = recording?.officialPage || meeting.officialPage;
    source.className = 'archive-action';
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    actions.append(source);
    for (const kind of ['hwpx','txt']) {
      const button = element('button', '회의록 초안 다운로드 · ' + kind.toUpperCase(), 'button secondary');
      button.type = 'button';
      button.dataset.archiveId = meeting.id;
      button.dataset.archiveKind = kind;
      actions.append(button);
    }
    const archive = window.CouncilDatedArchive;
    const poster = archive?.posterPath(recording?.id);
    if (poster) row.append(archive.posterImage(poster, 'cinema-card-image'));
    row.append(details, actions);
    return row;
  }

  async function refresh() {
    if (loading) return;
    loading = true;
    status.textContent = '보관된 자막을 불러오고 있습니다.';
    try {
      const [catalog, index] = await Promise.all([
        getJson('/api/archive/catalog'),
        getJson('/data/vod-index.json').catch(() => null),
      ]);
      if (!Array.isArray(catalog.meetings)) throw Error('invalid catalog');
      const rows = [];
      recordings.clear();
      for (const meeting of catalog.meetings) {
        if (!/^[1-9]\d{0,11}$/.test(meeting.id) || !Object.hasOwn(labels, meeting.status) ||
            ![meeting.expiresAt, meeting.lastCapturedAt].every(value => Number.isFinite(Date.parse(value)))) continue;
        recordings.set(meeting.id, verifiedRecording(meeting, index));
        rows.push(archiveRow(meeting));
      }
      list.replaceChildren(...rows);
      status.textContent = rows.length ? '' : '현재 내려받을 수 있는 수집본이 없습니다.';
    } catch {
      list.replaceChildren();
      status.textContent = '보관함을 불러오지 못했습니다. 잠시 뒤 다시 확인해 주세요.';
    } finally {
      loading = false;
    }
  }

  function documentLines(meeting, minutes) {
    const recording = recordings.get(meeting.id);
    const lines = [meeting.title + ' AI 생성 회의록 초안',
      '공식 회의록이 아닙니다. 공식 영상과 원문을 확인해 주세요.',
      '회의 예정 시각  ' + format(meeting.scheduledAt), '공식 생방송 페이지  ' + meeting.officialPage];
    if (recording) lines.push('공식 다시보기  ' + recording.officialPage);
    lines.push('수집 상태  ' + labels[meeting.status], '마지막 자막  ' + format(meeting.lastCapturedAt),
      '수록 자막  ' + minutes.cues.length + '건', '', '발언 기록 · 한국시간');
    for (const cue of minutes.cues) {
      const reviewed = window.CouncilLiveMinutes.reviewedCue(meeting.id,cue);
      lines.push(window.CouncilExports.liveLine(cue.observedAt, reviewed.text, reviewed.confirmedSpeaker));
    }
    if (minutes.gaps?.length) {
      lines.push('수집 중단 기록');
      for (const gap of minutes.gaps) lines.push(format(gap.start) + ' ~ ' + (gap.end ? format(gap.end) : '재개 시각 미확인'));
    }
    return lines;
  }

  list.addEventListener('click', async event => {
    const button = event.target.closest('button[data-archive-id]');
    if (!button || button.disabled) return;
    const {archiveId:id, archiveKind:kind} = button.dataset;
    button.disabled = true;
    status.textContent = '수집본을 준비하고 있습니다.';
    try {
      const data = await getJson('/api/archive/meetings/' + encodeURIComponent(id));
      if (data.meeting?.id !== id || !Array.isArray(data.minutes?.cues) || !data.minutes.cues.length) throw Error('invalid minutes');
      const documentData = {minutesLines:documentLines(data.meeting, data.minutes)};
      const blob = kind === 'hwpx' ? window.CouncilExports.minutesHwpx(documentData) :
        new Blob([window.CouncilExports.minutesText(documentData)], {type:'text/plain;charset=utf-8'});
      const link = element('a');
      link.href = URL.createObjectURL(blob);
      link.download = '성남시의회_AI_회의록_초안_' + id + '.' + kind;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      status.textContent = 'AI 생성 회의록 초안을 내려받았습니다.';
    } catch {
      status.textContent = '수집본이 만료됐거나 불러오지 못했습니다. 목록을 다시 확인해 주세요.';
    } finally {
      button.disabled = false;
    }
  });
  document.addEventListener('council:tabchange', event => {
    if (event.detail?.tab === 'tab-archive') refresh();
  });
})();
