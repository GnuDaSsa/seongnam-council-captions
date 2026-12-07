/* Use the same editable HWPX template and verified corrections as the player. */
const fs = require('node:fs');
const path = require('node:path');
const {minutesHwpx, minutesText, liveTime} = require('../dist/exports.js');
const {correct} = require('../dist/korean-corrections.js');
const {attribute,displayCandidate} = require('../dist/live-speaker.js');

const reviewFlags = new Map([
  ['number', '수치'], ['name', '이름·직책'], ['proceeding', '의결·출석'],
  ['low_confidence', '인식 낮음'], ['severe_uncertainty', '인식 불확실'],
  ['repetition', '반복음'], ['segment_review', '구간 확인'],
]);

function videoTime(value) {
  const total = Math.floor(value);
  return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

function documentLines({meeting, document}) {
  const lines = [
    meeting.title, document.heading, '',
    '회의일  ' + meeting.date, '회의체  ' + meeting.body,
    '수록 범위  ' + document.coverage, '원본 영상  ' + meeting.officialPage,
    '출처  ' + document.source,
    ...document.notes, '',
  ];
  if (document.gaps?.length) {
    lines.push('기록된 수집 중단');
    for (const gap of document.gaps)
      lines.push(liveTime(gap.start) + ' ~ ' + (gap.end ? liveTime(gap.end) : '재개 시각 미확인'));
    lines.push('');
  }
  if (document.lines) return lines.concat(document.lines);
  lines.push('발언 기록');
  const appendix = [];
  for (const [index, cue] of document.cues.entries()) {
    const time = cue.observedAt ? liveTime(cue.observedAt)
      : '영상 ' + videoTime(cue.start);
    const candidate = displayCandidate(cue, cue.speaker);
    const role = candidate?.role || '';
    const speaker = candidate?.name
      ? '발언자 미확인 · 후보 ' + [candidate.name, role].filter(Boolean).join(' ')
      : '발언자 미확인' + (role ? ' · 역할 후보 ' + role : '');
    const notes = (cue.flags || []).map(flag => reviewFlags.get(flag)).filter(Boolean);
    const singleLine = value => value.replace(/\s+/g, ' ').trim();
    const text = singleLine(correct(cue.text).text);
    lines.push('[' + time + '] [' + speaker + '] ' + text);
    const original = singleLine(cue.rawText || cue.text);
    const detail = [];
    if (notes.length) detail.push(notes.join('·') + ' 확인');
    if (candidate?.method) detail.push('후보 근거 ' + candidate.method + ' (' + candidate.evidence.join(', ') + ')');
    if (text !== original) detail.push('자동 인식 원문 ' + original);
    if (detail.length) appendix.push((index + 1) + '번째 발언 [' + time + '] (' + cue.id + ')  ' + detail.join(' · '));
  }
  if (appendix.length) lines.push('', '원음 대조가 필요한 발언과 표기 교정 이력', ...appendix);
  return lines;
}

async function applyVodSpeakerPolicy(payload) {
  const {meeting, document} = payload;
  if (!document.cues?.length || document.cues.some(cue => cue.observedAt)) return;
  const {withPriorVodRoster} = await import('../worker/vod.mjs');
  const read = name => JSON.parse(fs.readFileSync(path.join(__dirname, '../dist/data', name), 'utf8'));
  const existing = read('vod-index.json').meetings.find(row => row.id === meeting.id &&
    row.date === meeting.date && row.playlist === meeting.playlist && row.officialPage === meeting.officialPage);
  const normalizedTitle = meeting.title
    .replace(/(\S위원회)\s+\d{4}년도\s+행정사무감사\s*\(제(\d+)일차\)/u, '$1 행정사무감사 제$2일차');
  const reference = withPriorVodRoster(
    {...meeting,title:normalizedTitle,...existing}, read('vod-rosters.json'), read('registered-vod-staff.json'));
  const speakers = attribute(reference, document.cues);
  for (const cue of document.cues) if (speakers[cue.id]) cue.speaker = speakers[cue.id];
}

async function main() {
  const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  await applyVodSpeakerPolicy(payload);
  const template = {minutesLines:documentLines(payload)};
  const hwpx = await minutesHwpx(template).arrayBuffer();
  process.stdout.write(JSON.stringify({text:minutesText(template) + '\n', hwpx:Buffer.from(hwpx).toString('base64')}));
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
else module.exports = {documentLines,applyVodSpeakerPolicy};
