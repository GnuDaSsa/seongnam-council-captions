(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  if (!byId('dated-archive')) return;
  const form = byId('dated-archive-filters');
  const status = byId('dated-archive-status');
  const results = byId('dated-archive-results');
  const pagination = byId('dated-archive-pagination');
  const previous = byId('dated-archive-previous');
  const next = byId('dated-archive-next');
  const retry = byId('dated-archive-retry');
  const query = byId('dated-archive-query');
  const date = byId('dated-archive-date');
  const committee = byId('dated-archive-body');
  const downloadable = byId('dated-archive-downloadable');
  const archiveTitle = byId('dated-archive-title');
  const feature = byId('dated-archive-feature');
  const illustratedVideos = new Set(['5550', '5551', '5552', '5554', '5555']);
  const bodyByCategory = new Map([
    ['A0001', '본회의'], ['A0002', '의회운영위원회'], ['A0003', '행정교육위원회'],
    ['A0004', '경제환경위원회'], ['A0005', '문화복지체육위원회'], ['A0006', '도시건설위원회'],
  ]);
  const recognizableBodies = ['예산결산특별위원회', '윤리특별위원회', ...bodyByCategory.values()];
  const PAGE_SIZE = 8;
  const dateFormat = new Intl.DateTimeFormat('ko-KR', {dateStyle:'full', timeZone:'UTC'});
  const phases = {
    official: '공식 회의록',
    automatic: '자동 전사 초안',
    partial: '일부 구간 초안',
    pending: '다운로드 미제공',
  };
  const defaultCoverage = {
    official: '공식 회의록 원문에서 수록 범위를 확인하세요.',
    automatic: '자동 전사 자료입니다. 발언은 원문에서 대조해 주세요.',
    partial: '확인된 일부 구간을 담았습니다.',
    pending: '영상 원문을 확인할 수 있습니다.',
  };
  let request, catalog, page = 0;

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function posterPath(id) {
    const key = String(id);
    return illustratedVideos.has(key) ? `./media/council-${key}.png` : '';
  }

  function watchLink(meeting, text, className) {
    const link = node('a', text, className);
    link.href = `./?vod=${meeting.id}#vod-viewer`;
    link.setAttribute('aria-label', `${meeting.title} ${text}`);
    return link;
  }

  function posterImage(src, className, loading = 'lazy') {
    const image = node('img', null, className);
    image.alt = '';
    image.loading = loading;
    image.decoding = 'async';
    image.src = src;
    return image;
  }

  function posterPreview(id) {
    const path = posterPath(id);
    if (path) return posterImage(path, 'cinema-card-image');
    const placeholder = node('span', '성남시의회', 'cinema-card-image cinema-card-placeholder');
    placeholder.setAttribute('aria-hidden', 'true');
    return placeholder;
  }

  function renderFeature(meeting) {
    feature.hidden = !meeting;
    if (!meeting) {
      feature.replaceChildren();
      return;
    }
    if (feature.dataset.meetingId === meeting.id && feature.hasChildNodes()) return;
    feature.dataset.meetingId = meeting.id;
    const dateLabel = node('time', dateFormat.format(new Date(meeting.date)));
    dateLabel.dateTime = meeting.date;
    const meta = node('p', null, 'cinema-feature-meta');
    meta.append(dateLabel);
    if (meeting.body) meta.append(` · ${meeting.body}`);
    const title = node('h2', meeting.title);
    const actions = node('div', null, 'cinema-feature-actions');
    actions.append(watchLink(meeting, '영상·자막 열기', 'archive-action archive-action-primary'));
    if (meeting.minutesUrl && meeting.minutesUrl !== meeting.officialPage) {
      actions.append(sourceLink('회의록 원문 ↗', meeting.minutesUrl, 'archive-action'));
    }
    const content = node('div', null, 'cinema-feature-content');
    content.append(meta, title, actions);
    const path = posterPath(meeting.id);
    feature.replaceChildren(...(path ? [posterImage(path, 'cinema-feature-image', 'eager'), content] : [content]));
  }

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const day = new Date(value);
    return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
  }

  function officialUrl(value, hostname, allowedPort = '') {
    if (typeof value !== 'string') return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.hostname === hostname && (!url.port || url.port === allowedPort) &&
        !url.username && !url.password ? url : null;
    } catch { return null; }
  }

  function committeeName(body, title, playlist) {
    const named = typeof body === 'string' ? body.trim() : '';
    if (named.length <= 120 && /^[가-힣\d\s·()\-]*(?:위원회|본회의)$/u.test(named)) return named;
    const category = playlist?.pathname.match(/\/mp4:(A\d{4})\//u)?.[1];
    return bodyByCategory.get(category) || recognizableBodies.find(name => title.includes(name)) || '';
  }

  function readFiles(value, id) {
    const files = {};
    for (const ext of ['hwpx', 'txt']) {
      const path = value?.[ext];
      if (typeof path === 'string' && new RegExp(`^/data/vod-archive/${id}-[a-f0-9]{64}\\.${ext}$`).test(path)) {
        files[ext] = path;
      }
    }
    return files;
  }

  function readMeeting(row, launchDate, indexed) {
    const id = String(row?.id ?? '');
    if (!/^[1-9]\d{0,7}$/.test(id) || !validDate(row.date) || (launchDate && row.date < launchDate) ||
        typeof row.title !== 'string' || !row.title.trim() || row.title.length > 300 ||
        (!indexed && !Object.hasOwn(phases, row.status))) return null;
    const source = officialUrl(row.officialPage, 'cast.sncouncil.go.kr');
    if (source?.pathname !== '/vod/vod_view.jsp' || source.searchParams.getAll('pk_vod_no').length !== 1 ||
        source.searchParams.get('pk_vod_no') !== id) return null;
    const record = officialUrl(row.minutesUrl, 'www.sncouncil.go.kr') || officialUrl(row.minutesUrl, 'sncouncil.go.kr');
    const transcript = officialUrl(row.minutesUrl, 'cast.sncouncil.go.kr');
    const recordLink = record?.pathname === '/record/recordView.do' &&
      record.searchParams.getAll('key').length === 1 && /^[a-f0-9]+$/.test(record.searchParams.get('key') ?? '');
    const transcriptLink = transcript?.pathname === source.pathname &&
      transcript.searchParams.getAll('pk_vod_no').length === 1 && transcript.searchParams.get('pk_vod_no') === id;
    const minutesUrl = recordLink ? record.href : transcriptLink ? transcript.href : '';
    const state = indexed ? (minutesUrl ? 'official' : 'pending') : row.status;
    const media = officialUrl(row.playlist, 'cast.sncouncil.go.kr', '4443');
    const playlist = media?.pathname.startsWith('/vod/') && media.pathname.endsWith('.m3u8') ? media : null;
    const files = indexed || state === 'pending' ? {} : readFiles(row.files, id);
    const captureCoverage = !indexed && typeof row.captureCoverage === 'string' ? row.captureCoverage.trim() : '';
    const captureFiles = captureCoverage ? readFiles(row.captureFiles, id) : {};
    return {
      id, date: row.date, title: row.title.trim(), status: state, officialPage: source.href, files, captureFiles, captureCoverage,
      body: committeeName(row.body, row.title, playlist),
      label: typeof row.label === 'string' ? row.label.trim() : '',
      coverage: !indexed && typeof row.coverage === 'string' && row.coverage.trim() ? row.coverage.trim() : defaultCoverage[state],
      playlist: playlist?.href || '',
      minutesUrl,
    };
  }

  async function fetchCatalog(path, indexed = false) {
    const response = await fetch(path, {cache:'no-store'});
    if (!response.ok) throw Error('unavailable');
    const data = await response.json();
    if (!Array.isArray(data?.meetings) || (!indexed && (data.schemaVersion !== 1 || !validDate(data.launchDate)))) {
      throw Error('invalid catalog');
    }
    const ids = new Set();
    const meetings = [];
    for (const row of data.meetings) {
      const meeting = readMeeting(row, indexed ? null : data.launchDate, indexed);
      if (!meeting || ids.has(meeting.id)) continue;
      ids.add(meeting.id);
      meetings.push(meeting);
    }
    if (data.meetings.length && !meetings.length) throw Error('invalid meetings');
    return {launchDate: data.launchDate, sourceUrl: officialUrl(data.sourceUrl, 'cast.sncouncil.go.kr')?.href, meetings};
  }

  async function loadCatalog() {
    const [published, indexed] = await Promise.all([
      fetchCatalog('/api/vod/archive').catch(() => fetchCatalog('/data/vod-archive.json')).catch(() => null),
      fetchCatalog('/data/vod-index.json', true).catch(() => null),
    ]);
    if (!published && !indexed) throw Error('archive and index unavailable');
    const combined = new Map((indexed?.meetings || []).map(meeting => [meeting.id, meeting]));
    for (const meeting of published?.meetings || []) {
      const supplement = combined.get(meeting.id);
      combined.set(meeting.id, {...meeting,
        body: meeting.body || supplement?.body || '',
        playlist: meeting.playlist || supplement?.playlist || '',
        minutesUrl: meeting.minutesUrl || supplement?.minutesUrl || '',
      });
    }
    const meetings = Array.from(combined.values())
      .sort((a, b) => b.date.localeCompare(a.date) || Number(b.id) - Number(a.id));
    return {
      launchDate: meetings.at(-1)?.date || published?.launchDate,
      sourceUrl: published?.sourceUrl,
      meetings,
    };
  }

  function load() {
    request ??= loadCatalog().catch(error => { request = null; throw error; });
    return request;
  }

  function sourceLink(text, href, className) {
    const link = node('a', text, className);
    link.href = href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  }

  // Archived captures have no reliable turn boundaries. Never transfer an
  // inferred speaker to the next line, even when the clock is identical.
  function captureSpeech(meeting, text) {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const begin = lines.indexOf('발언 기록');
    const end = lines.indexOf('원음 대조가 필요한 발언과 표기 교정 이력');
    const header = lines.slice(0, begin);
    if (begin < 1 || end <= begin + 1 || lines[1] !== '공유 자막 회의록 초안 · 일부 구간 · 미검토' ||
        !header.includes('원본 영상  ' + meeting.officialPage) || !header.includes('회의일  ' + meeting.date)) return null;
    const rows = [];
    let captureGap = false;
    for (const line of lines.slice(begin + 1, end)) {
      if (!line) continue;
      const row = /^\[(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\] \[발언자 미확인(?: · (역할 후보|후보) ([^\]]+))?\] (.+)$/u.exec(line);
      if (!row) return null;
      const [,kind,label,body] = row;
      if (body === '[인식 구간 오류 · 원본 청크 전체 재확인 필요]') { captureGap = true; continue; }
      const captureSecond = line.slice(1,9).split(':').reduce((sum,value) => sum * 60 + Number(value),0);
      let speaker = '발언자 미확인';
      if (kind === '후보' && /^[가-힣]{2,4} 의원$/u.test(label)) speaker = label + ' (추정)';
      else if (kind === '역할 후보' && /^(?:의원|질의자|답변자|의사진행자)$/u.test(label)) speaker = label;
      else if (label) {
        const rank = window.CouncilLiveSpeaker?.captionSpeaker?.({role:label});
        if (rank?.roleOnly) speaker = rank.role;
      }
      rows.push({speaker, text:body, breakBefore:true, captureSecond, captureGap});
      captureGap = false;
    }
    return rows.length ? rows : null;
  }

  function readableCapture(link, meeting, files) {
    let pending = false;
    link.addEventListener('click', async event => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
          !window.CouncilExports?.minutesHwpx || !window.crypto?.subtle) return;
      event.preventDefault();
      if (pending) return;
      pending = true;
      const target = node('a');
      target.download = link.download;
      target.href = files.hwpx;
      try {
        // readFiles has already confined the paired paths to this meeting.
        const response = await fetch(files.txt, {mode:'same-origin', redirect:'error', signal:AbortSignal.timeout(10000)});
        if (!response.ok) return;
        const bytes = await response.arrayBuffer();
        if (bytes.byteLength > 16 * 1024 * 1024) return;
        const hash = new Uint8Array(await window.crypto.subtle.digest('SHA-256', bytes));
        const hex = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
        if (!files.txt.endsWith('-' + hex + '.txt')) return;
        const speechRows = captureSpeech(meeting, new TextDecoder('utf-8', {fatal:true}).decode(bytes));
        if (!speechRows) return;
        target.href = URL.createObjectURL(window.CouncilExports.minutesHwpx({speechRows,title:meeting.title,body:meeting.body,agenda:meeting.agenda}));
        setTimeout(() => URL.revokeObjectURL(target.href), 3000);
      } catch {
        // Keep the published HWPX as the fallback without modifying its link.
      } finally {
        pending = false;
        target.click();
      }
    });
  }

  function downloadLinks(meeting, files, label, primary = false) {
    const downloads = node('div', null, 'dated-archive-downloads');
    for (const [ext, path] of Object.entries(files)) {
      const format = ext.toUpperCase();
      const link = node('a', `${format} 받기`, primary ? 'archive-action archive-action-primary' : 'archive-action');
      link.href = path;
      link.download = `${meeting.date}_${meeting.title.replace(/[\\/:*?"<>|]/g, '_')}_${label.replaceAll(' ', '_')}_${meeting.id}.${ext}`;
      link.setAttribute('aria-label', `${meeting.title} ${label} ${format} 받기`);
      if (ext === 'hwpx' && files.txt && (!primary || meeting.status === 'partial')) readableCapture(link, meeting, files);
      downloads.append(link);
    }
    return downloads;
  }

  function hasDownloads(meeting) {
    return Object.keys(meeting.files).length > 0 || Object.keys(meeting.captureFiles).length > 0;
  }

  function card(meeting) {
    const row = node('li', null, 'dated-archive-card');
    const details = node('div', null, 'dated-archive-card-details');
    const cardTitle = node('h3', meeting.title, 'dated-archive-card-title');
    const broadcastDate = node('time', meeting.date, 'cinema-card-date');
    broadcastDate.dateTime = meeting.date;
    const phase = node('span', phases[meeting.status], `dated-archive-phase phase-${meeting.status}`);
    details.append(broadcastDate);
    if (meeting.body && !meeting.title.includes(meeting.body)) details.append(node('p', meeting.body, 'dated-archive-committee'));
    details.append(cardTitle);
    if (meeting.label && !meeting.title.includes(meeting.label)) details.append(node('p', meeting.label, 'dated-archive-committee'));
    details.append(phase, node('p', meeting.coverage, 'dated-archive-coverage'));
    const actions = node('div', null, 'dated-archive-actions');
    const links = node('div', null, 'dated-archive-links');
    const watch = watchLink(meeting, '영상·자막 열기', 'archive-action');
    links.append(watch, sourceLink('공식 영상 ↗', meeting.officialPage, 'dated-archive-source-link'));
    if (meeting.minutesUrl && meeting.minutesUrl !== meeting.officialPage) {
      links.append(sourceLink('회의록 원문 ↗', meeting.minutesUrl, 'dated-archive-source-link'));
    }
    actions.append(links);
    if (Object.keys(meeting.files).length) actions.append(downloadLinks(meeting, meeting.files, phases[meeting.status], true));
    const preview = watchLink(meeting, '영상 포스터에서 열기', 'cinema-card-poster');
    preview.replaceChildren(posterPreview(meeting.id));
    row.append(preview, details, actions);
    if (Object.keys(meeting.captureFiles).length) {
      const capture = node('details', null, 'dated-archive-capture');
      capture.append(node('summary', '생중계 자막 수집본 · 일부 구간'),
        node('p', meeting.captureCoverage, 'dated-archive-coverage'), downloadLinks(meeting, meeting.captureFiles, '생중계 자막 수집본'));
      row.append(capture);
    }
    return row;
  }

  function searchText(value) {
    return value.normalize('NFKC').toLocaleLowerCase('ko').replace(/\s+/g, '');
  }

  function render() {
    if (!catalog) return;
    const terms = query.value.trim().split(/\s+/).map(searchText).filter(Boolean);
    const found = catalog.meetings.filter(meeting => {
      if ((date.value && meeting.date !== date.value) || (committee.value && meeting.body !== committee.value) ||
          (downloadable.checked && !hasDownloads(meeting))) return false;
      const text = searchText([meeting.title, meeting.body, meeting.label, meeting.id, meeting.date, dateFormat.format(new Date(meeting.date))].join(' '));
      return terms.every(term => text.includes(term));
    });
    const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    const first = page * PAGE_SIZE;
    const displayed = found.slice(first, first + PAGE_SIZE);
    const unfiltered = !terms.length && !date.value && !committee.value && !downloadable.checked;
    if (displayed.length) {
      const rows = node('ul', null, 'dated-archive-cards');
      rows.setAttribute('role', 'list');
      rows.setAttribute('aria-label', '공개 영상');
      rows.append(...displayed.map(card));
      results.replaceChildren(rows);
    } else {
      results.replaceChildren();
    }
    const featured = unfiltered && page === 0 && (found.find(meeting => posterPath(meeting.id)) || displayed[0]);
    renderFeature(featured || null);
    status.textContent = found.length ?
      `영상 ${found.length}건${pages > 1 ? ` · ${first + 1}–${first + displayed.length}번째 영상` : ''}` :
      catalog.meetings.length ? '조건에 맞는 영상이 없습니다. 필터를 변경해 주세요.' : '이용 가능한 공개 영상이 아직 목록에 없습니다.';
    pagination.hidden = pages === 1;
    previous.disabled = page === 0;
    next.disabled = page >= pages - 1;
    byId('dated-archive-page').textContent = `${page + 1} / ${pages}`;
  }

  async function refresh() {
    if (catalog) return;
    retry.hidden = true;
    status.textContent = '공개 영상 목록을 불러오는 중입니다.';
    try {
      catalog = await load();
      const {launchDate, sourceUrl, meetings} = catalog;
      const start = launchDate ? dateFormat.format(new Date(launchDate)) : '';
      if (start) byId('dated-archive-range').textContent = `${start}부터 공개된 회의 영상과 회의록을 찾아보세요.`;
      if (sourceUrl) byId('dated-archive-source').href = sourceUrl;
      if (meetings.length) {
        const withFiles = meetings.filter(hasDownloads).length;
        const summary = byId('vod-archive-summary');
        if (summary) summary.textContent = `공개 영상 ${meetings.length}건 · 회의록 다운로드 ${withFiles}건`;
      }
      date.min = launchDate || '';
      if (meetings.length) date.max = meetings[0].date;
      const committees = [...new Set(meetings.map(meeting => meeting.body).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'ko'));
      committee.replaceChildren(new Option('전체 위원회', ''), ...committees.map(name => new Option(name, name)));
      form.hidden = !meetings.length;
      render();
    } catch {
      status.textContent = '공개 영상 목록을 불러오지 못했습니다. 의회 공식 다시보기를 이용하거나 다시 불러와 주세요.';
      retry.hidden = false;
    }
  }

  function showFirstPage() {
    page = 0;
    render();
  }
  function changePage(offset) {
    page = Math.max(0, page + offset);
    render();
    status.focus();
  }
  form.addEventListener('input', showFirstPage);
  form.addEventListener('submit', event => { event.preventDefault(); showFirstPage(); });
  form.addEventListener('reset', event => {
    event.preventDefault();
    query.value = date.value = committee.value = '';
    downloadable.checked = false;
    showFirstPage();
  });
  previous.addEventListener('click', () => changePage(-1));
  next.addEventListener('click', () => changePage(1));
  retry.addEventListener('click', refresh);
  for (const link of document.querySelectorAll('[data-open-dated-archive]')) {
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      byId('tab-archive').click();
      archiveTitle.focus();
    });
  }
  document.addEventListener('council:tabchange', event => {
    if (['tab-archive', 'tab-vod'].includes(event.detail?.tab)) void refresh();
  });
  if (location.hash === '#vod-viewer') {
    document.addEventListener('DOMContentLoaded', () => {
      requestAnimationFrame(() => byId('vod-viewer')?.focus());
    }, {once: true});
  }

  window.CouncilDatedArchive = Object.freeze({load, posterPath, posterImage, posterPreview, validDate});
})();
