const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');
const correction = require('../dist/korean-corrections.js');
const format = require('../dist/minutes-format.js');
const fixture = require('./garum_public_fixture.json');
const result = text => correction.correct(text).text;
const substitutions = [
  ['서면으로 가름.', '서면으로 갈음.'],
  ['답변은 배부해 드린 자료로 가름', '답변은 배부해 드린 자료로 갈음'],
  ['보고는 이것으로 가름을 하겠습니다', '보고는 이것으로 갈음을 하겠습니다'],
  ['브리핑은 설명서로 가름됩니다', '브리핑은 설명서로 갈음됩니다'],
  ['서면으로가름하겠습니다', '서면으로갈음하겠습니다'],
  ['승패를 가름하면 자료로 갈음하겠습니다', '승패를 가름하면 자료로 갈음하겠습니다'],
  ['성패를 가름하며 보고는 서면으로 가름하겠습니다', '성패를 가름하며 보고는 서면으로 갈음하겠습니다'],
  ['우열을 가름하면 보고는 서면으로 가름', '우열을 가름하면 보고는 서면으로 갈음'],
  ['먼저 서면으로 가름. 성패를 가름하고 끝냅니다.', '먼저 서면으로 갈음. 성패를 가름하고 끝냅니다.'],
  ['자료로 가름하겠습니다.', '자료로 갈음하겠습니다.'],
  ['서면으로 보고를 가름하겠습니다.', '서면으로 보고를 갈음하겠습니다.'],
  ['유인물로 설명을 가름하겠습니다.', '유인물로 설명을 갈음하겠습니다.'],
  ['식물으로 가름하겠습니다.', '식물으로 갈음하겠습니다.'],
  ['자료로 상세한 내용을 가름하도록 하겠습니다.', '자료로 상세한 내용을 갈음하도록 하겠습니다.'],
  ['보고는 가름 합니다!', '보고는 갈음 합니다!'],
  ['보고는 가름했으며, 이후 안건입니다.', '보고는 갈음했으며, 이후 안건입니다.'],
  ['가름하여 주시기 바랍니다.', '갈음하여 주시기 바랍니다.'],
  ['기업의 성패를 가름하는 핵심 요소입니다. 보고는 가름하겠습니다.', '기업의 성패를 가름하는 핵심 요소입니다. 보고는 갈음하겠습니다.'],
  ['자료로 가름하겠습니다. 다음 안건을 상정합니다.', '자료로 갈음하겠습니다. 다음 안건을 상정합니다.']
];
for (const [input, expected] of substitutions) {
  assert.equal(result(input), expected, input);
  assert.equal(correction.correct(input).changed, input !== expected, input);
}
const protectedText = [
  '기업의 성패를 가름하는 핵심 요소', '승패를 가름하겠습니다.', '우열을 자료로 가름하겠습니다.',
  '진위는 서면으로 가름합니다.', '당락을 가름하는 기준입니다.', '책임 소재를 가름하겠습니다.',
  '자리 가름하겠습니다.', '자리 가름을 하겠습니다.', '길을 가름하겠습니다.',
  '경계를 가름합니다.', '판가름하겠습니다.', '편가름하지 맙시다.', '가름끈과 가름선입니다.',
  '우열을 가름.', '길을 가름', '서면으로 가름선입니다.', '판가름합니다.', '서면으로가름끈', '가름을 설명합니다.',
  '가름하여 성패를 결정합니다.', '가름을 설명하겠습니다.', '가름선 표시입니다.', '앞판가름하겠습니다.'
];
for (const text of protectedText) {
  assert.equal(result(text), text, text);
  assert.equal(correction.correct(text).changed, false, text);
}
assert.equal(result('당락을 가름합니다. 답변은 가름합니다.'), '당락을 가름합니다. 답변은 갈음합니다.');
const changed = fixture.filter(row => correction.correct(row.text).changed);
assert.equal(fixture.length, 10);
assert.equal(changed.length, 10);
const uncertain = fixture.find(row => row.id === '1795587268650153586');
assert.equal(result(uncertain.text), uncertain.text.replace('가름', '갈음'));
const cue = {text:'유인물로 가름하겠습니다.', rawText:'유인물로 가름하겠습니다.', flags:[]};
assert.equal(format.initial(cue), '유인물로 갈음하겠습니다.');
assert.equal(cue.rawText, '유인물로 가름하겠습니다.');
const manual = '유인물로 가름하겠습니다.';
const lines = format.lines({meeting:{title:'시험'}, archive:{cues:[cue],gaps:[]}, read:()=>manual,
  meta:()=>({}), coverage:'시험', bad:format.bad, initial:format.initial});
assert.ok(lines.join('\n').includes(manual), 'staff text must not be rewritten');
const completionCases = [
  ['중공검사', '준공검사'], ['중공 승인', '준공 승인'],
  ['올해 중공 예정', '올해 준공 예정'], ['올해중공예정', '올해준공예정'],
  ['착공부터 중공까지', '착공부터 준공까지'],
  ['언제 중공이 됩니까?', '언제 준공이 됩니까?'],
  ['34년의 중 공이 되더라도', '34년의 준공이 되더라도'],
  ['자료로 가름하고 올해 중공 예정입니다.', '자료로 갈음하고 올해 준공 예정입니다.']
];
for (const [input, expected] of completionCases) assert.equal(result(input), expected, input);
for (const input of [
  '중공 슬래브', '중공 구조', '중공축', '중공 정부', '중공업',
  '중공 슬래브 중공 검사', '속이 중공이 됩니다.',
  '중공을 할 수 있는 가공 공법', '중공하고 심지어는 골조까지 끝났는데'
]) assert.equal(result(input), input, input);
// Captured public ASR cues, not an official transcript or audio verification.
const observedCompletion = [
  ['1795587268650154077', '기후 에너지 환경부에서 사업 허가를 받는 걸 28년까지 끝내야만 34년의 중공을 할 수가 있습니다.', true],
  ['1795587268650154081', '34년의 중공이 되더라도', true],
  ['1795585934998639647', '일단 아직 중공이 되지 않아서요.', true],
  ['1795585934998639649', '저희가 중공된 다음에 지속적으로', true],
  ['1795587269017471438', '그 그 중공 이후에 건축...', true],
  ['1795587269017471484', '승인 착공, 중공, 애정인 단지들입니다.', true],
  ['1795587269017471551', '중공하고 심지어는 골조까지 끝났는데', false],
  ['1795587269017471729', '이제 곧 중공을 앞두고 나서', true]
];
for (const [id, text, changed] of observedCompletion) {
  assert.equal(correction.correct(text).changed, changed, id);
}
const completionCue = {text:'올해 중공 예정', rawText:'올해 중공 예정', flags:[]};
assert.equal(format.initial(completionCue), '올해 준공 예정');
assert.equal(completionCue.rawText, '올해 중공 예정');
const inquiryCases = [
  ['관원 질의에 대한 회신', '관원질의에 대한 회신'],
  ['그런데 늦었다고 하는 건 관원질이 부분에 있어서 저희가 회신을 못 받고 있는 거, 그거를 늦었다고 표현하시는 것 같은데, 사실은 관원질이는 해도 되고 안 해도 되는 사항입니다.',
   '그런데 늦었다고 하는 건 관원질의 부분에 있어서 저희가 회신을 못 받고 있는 거, 그거를 늦었다고 표현하시는 것 같은데, 사실은 관원질의는 해도 되고 안 해도 되는 사항입니다.'],
  ['그런데 저희가 작년에 관원질을 해놓은 거에 대해서 답변을 아직까지 못 받고 있기 때문에...',
   '그런데 저희가 작년에 관원질의를 해놓은 거에 대해서 답변을 아직까지 못 받고 있기 때문에...'],
  ['그 부분에 있어서 좀 관원질이가 늦어졌다는 거지 행정 절차가 지금 늦지는 않습니다.',
   '그 부분에 있어서 좀 관원질의가 늦어졌다는 거지 행정 절차가 지금 늦지는 않습니다.'],
  ['아니, 관원질이가 늦어지는데 아직까지 답을 못 받았다는 거는...',
   '아니, 관원질의가 늦어지는데 아직까지 답을 못 받았다는 거는...']
];
for (const [input, expected] of inquiryCases) assert.equal(result(input), expected, input);
for (const input of [
  '의원 질의에 답변합니다.', '위원 질의에 답변합니다.', '공원 질의에 답변합니다.',
  '관원 질이 좋습니다.', '관언 질의는 불명확합니다.', '관용 질의는 불명확합니다.',
  '관원 지리를 살펴봅니다.', '관원질이가 늦어졌습니다.'
]) assert.equal(result(input), input, input);
const inquiryCue = {text:'관원질이가 늦어졌다는 거지 행정 절차가 지금 늦지는 않습니다.',
  rawText:'관원질이가 늦어졌다는 거지 행정 절차가 지금 늦지는 않습니다.', flags:[]};
assert.equal(format.initial(inquiryCue), '관원질의가 늦어졌다는 거지 행정 절차가 지금 늦지는 않습니다.');
assert.equal(inquiryCue.rawText, '관원질이가 늦어졌다는 거지 행정 절차가 지금 늦지는 않습니다.');
const fastCue = {stage:'draft',text:'다음은자원수란과장내로하고서',displayText:'다음은 자원 수란 과장 내로 하고서'};
assert.equal(format.initial(fastCue),'다음은 자원순환과장 내로 하고서');
assert.equal(fastCue.text,'다음은자원수란과장내로하고서');
assert.equal(format.initial({...fastCue,displayText:'다음은 자원 수란 과장 김의원'}),fastCue.text);
assert.equal(result('“자원 수란 과장”은 잘못 들린 표기입니다.'),'“자원 수란 과장”은 잘못 들린 표기입니다.');
assert.equal(result('이어서 산업 진웅원에 대한 2026년도 행정사무감사를 실시하겠습니다.'),
  '이어서 산업진흥원에 대한 2026년도 행정사무감사를 실시하겠습니다.');
const reportCases = [
  ['공공개발성책가에서 사업을 하고 있습니다.', '공공개발정책과에서 사업을 하고 있습니다.'],
  ['지금 용정률을 600에서 800%로 높여준다니까', '지금 용적률을 600에서 800%로 높여준다니까'],
  ['위원님께서 먼저 지리를 해주셨어요.', '위원님께서 먼저 질의를 해주셨어요.'],
  ['제5판교 테크놀베리 타당성 용역', '제5판교 테크노밸리 타당성 용역']
];
for (const [input,expected] of reportCases) assert.equal(result(input),expected);
for (const input of ['먼저 지리를 설명해 주셨어요.', '“용정률”을 600%라고 읽었습니다.', '테크놀베리라는 표기']) {
  assert.equal(result(input),input);
}
// Agenda announcements in official VOD 5443 and 5548. Preserve the raw text
// and leave descriptions, quoted spellings and other uses of "기획" alone.
for (const [heard,expected] of [
  ['다음은 성남산업진흥원소관 2026년도 행정사무처리상황정직권을 상정합니다.',
    '다음은 성남산업진흥원 소관 2026년도 행정사무처리상황 청취 건을 상정합니다.'],
  ['2027년도 행정사무처리상황 청치권을 상정하겠습니다.',
    '2027년도 행정사무처리상황 청취 건을 상정하겠습니다.'],
  ['2026년도 행정사무감사기획 변경의권은 원한 가결되었습니다.',
    '2026년도 행정사무감사계획 변경의 건은 원안 가결되었습니다.'],
  ['없으시면 2026년도 행정사무감사기획 변경의권을 배부해 드린 자료대로',
    '없으시면 2026년도 행정사무감사계획 변경의 건을 배부해 드린 자료대로']
]) {
  const raw={text:heard};
  assert.equal(format.initial(raw),expected);
  assert.equal(result(expected),expected);
  assert.equal(raw.text,heard);
}
for (const input of ['정직권을 상정합니다.', '행정사무처리상황 정직권을 논의합니다.',
  '2026년도 행정사무감사기획 변경을 검토합니다.',
  '“행정사무처리상황 정직권을 상정합니다.”라는 문구', '행정사무처리상황 정직권을 상정합니다. 오타입니다.',
  '산업진흥원소관이라는 표기', '원한 관계는 가결과 무관합니다.', '원한 가결이라는 발음']) {
  assert.equal(result(input),input);
}
// VOD 5548, 466–490s and 609–618s. Correct only the complete spoken
// procedure. A proposal must remain a proposal and a question a question.
for (const [heard,expected] of [
  ['국장님께 지리하실 의원님 계시면 지리해 주시기 바랍니다.',
    '국장님께 질의하실 의원님 계시면 질의해 주시기 바랍니다.'],
  ['질의하실 위원님 계시면 지리해주시기 바랍니다.',
    '질의하실 위원님 계시면 질의해주시기 바랍니다.'],
  ['없으시면 2026년도 행정사무감사기획 변경의권을 배우에 드린 자료대로 원한 가결하고 자는데 다른 의견 있으십니까?',
    '없으시면 2026년도 행정사무감사계획 변경의 건을 배부해 드린 자료대로 원안 가결하고자 하는데 다른 의견 있으십니까?'],
  ['없으시면 2026년도 행정사무감사기획 변경의권은 원한 가결되어 숨을 선포합니다.',
    '없으시면 2026년도 행정사무감사계획 변경의 건은 원안 가결되었음을 선포합니다.']
]) {
  const cue=Object.freeze({text:heard,rawText:heard});
  assert.equal(result(heard),expected);
  assert.equal(result(expected),expected);
  assert.equal(format.initial(cue),expected);
  assert.equal(cue.rawText,heard);
}
for (const untouched of [
  '어디까지 지리해 주시기 바랍니다.', '질의하실 의원님 계시면 지역 지리에 대해 설명해 주시기 바랍니다.',
  '‘질의하실 위원님 계시면 지리해 주시기 바랍니다.’라는 오타가 있습니다.',
  '배우에 드린 자료대로 원한 관계를 설명합니다.', '원한 가결하고 자는데 다른 의견 있으십니까?',
  '행정사무감사계획 변경의 건은 원안 가결되지 못했음을 선포합니다.',
  '행정사무감사계획 변경의 건은 부결되어 숨을 선포합니다.',
  '행정사무감사계획 변경의 건은 원안 가결되어 숨을 선포합니다. 발음에 유의하세요.',
  '행정사무감사계획 변경의 건은 원안 가결되어 숨을 선포하지 않았습니다.'
]) assert.equal(result(untouched),untouched);

const agendaCue = {text:'자원순환과 소간 2026년도 제3의 추가경정예산안 및 2026년도 행정사무처리상황청치권을 일괄상정합니다.'};
assert.equal(format.initial(agendaCue),
  '자원순환과 소관 2026년도 제3회 추가경정예산안 및 2026년도 행정사무처리상황 청취 건을 일괄상정합니다.');
for (const input of ['제3의 방법을 검토합니다.', '자원순환과 소간이라는 표기를 확인합니다.', '행정사무처리상황청치권이라는 오타가 들어갔습니다.']) {
  assert.equal(result(input),input);
}

const members = Object.freeze(['안광환','장일남','김옥수','서은경','정봉규','정연화','조우현']);
const misheardName = '서운경 의원님. 실장님. 네.';
const correctedName = '서은경 의원님. 실장님. 네.';
for (const [input, expected] of [
  [misheardName, correctedName],
  ['정봉구 의원님 질의해 주십시오.', '정봉규 의원님 질의해 주십시오.']
]) {
  assert.deepEqual(correction.correct(input, {members}), {text:expected, changed:true});
  assert.deepEqual(correction.correct(input), {text:input, changed:false});
}
for (const input of ['조희원님 말씀해 주세요.', '서은경이 형님 말씀해 주세요.', '동료 의원 여러분', '장미라 자원순환과장님']) {
  assert.deepEqual(correction.correct(input, {members, excludeNames:['장미라']}), {text:input, changed:false});
}
assert.deepEqual(correction.correct('서면으로 가름. ' + misheardName, {members}),
  {text:'서면으로 갈음. ' + correctedName, changed:true});
assert.deepEqual(correction.correct(misheardName, null), correction.correct(misheardName));
assert.deepEqual(correction.correct(misheardName, {members:[], preferredNames:['서은경']}), correction.correct(misheardName));

const at = '2026-11-25T04:30:00.000Z';
const cueTiming = {observedAt:at, start:6, end:9};
const meeting = {members, staffRoster:[{name:'장미라'}, {name:'서운경'}]};
const frames = [
  {capturedAt:at, matchedMembers:['서은경'], usable:true},
  {capturedAt:Date.parse(at) + 1000, matchedMembers:['서은경']},
  {capturedAt:at, matchedMembers:['조희원']},
  {capturedAt:at, matchedMembers:['김옥수','안광환']},
  {capturedAt:at, matchedMembers:['정연화'], split:true},
  {capturedAt:at, matchedMembers:['조우현'], usable:false},
  {capturedAt:at, matchedMembers:['정봉규'], interrupted:true},
  {capturedAt:at, matchedMembers:['정연화'], boundary:true},
  {capturedAt:at, matchedMembers:['장일남'], roles:['과장']},
  {capturedAt:Date.parse(at) + 3000, matchedMembers:['정봉규']},
  {capturedAt:'invalid', matchedMembers:['안광환']}
];
const scopedOptions = correction.meetingOptions(meeting, frames, cueTiming);
assert.deepEqual(scopedOptions, {members, excludeNames:['장미라','서운경'], preferredNames:['서은경']});
assert.deepEqual(correction.meetingOptions(meeting, frames, {...cueTiming, capture:'tab'}).preferredNames, []);
assert.deepEqual(correction.meetingOptions(meeting, frames, {...cueTiming, observedAt:undefined}).preferredNames, []);
assert.deepEqual(correction.meetingOptions({members:['정봉규']}, [frames[0]]).preferredNames, []);

const reviewCue = Object.freeze({flags:['segment_review'], text:correctedName, rawText:misheardName,
  displayText:correctedName, stage:'draft'});
assert.equal(correction.minutesCueSource(reviewCue), misheardName);
assert.equal(correction.minutesCueSource(fastCue), fastCue.displayText);
assert.equal(correction.minutesCueSource({...reviewCue, rawText:''}), '[원문 없음 · 재확인 필요]');

const source = readFileSync(require.resolve('../dist/korean-corrections.js'), 'utf8');
const browser = {window:{}};
runInNewContext(source, browser);
const browserCorrection = browser.window.CouncilKoreanCorrections;
assert.deepEqual({...browserCorrection.correct('서면으로 가름. ' + misheardName, scopedOptions)},
  {text:'서면으로 갈음. ' + misheardName, changed:true});
browser.window.CouncilNameCorrection = {correct(text, roster, options) {
  assert.equal(text, '서면으로 갈음. ' + misheardName);
  assert.equal(roster, members);
  assert.deepEqual({...options}, {excludeNames:['장미라','서운경'], preferredNames:['서은경']});
  return {text, changed:false};
}};
assert.deepEqual({...browserCorrection.correct('서면으로 가름. ' + misheardName, scopedOptions)},
  {text:'서면으로 갈음. ' + misheardName, changed:true});

const optionalModule = {exports:{}};
runInNewContext(source, {module:optionalModule, require(path) {
  assert.equal(path, './name-correction.js');
  throw Object.assign(new Error('optional module unavailable'), {code:'MODULE_NOT_FOUND'});
}});
assert.deepEqual({...optionalModule.exports.correct(misheardName, {members})}, {text:misheardName, changed:false});
console.log('PASS: meeting-default corrections, ten captured cues, roster names, verified cue-aligned nameplates, raw and staff edits');

// Recorded opening and committee clips. Preserve numbers, quoted forms and spelling discussions.
for (const [asHeard,expected] of [
  ['성원이 되었음으로 제 313회 성남시의회의 제1자 정래회의', '성원이 되었으므로 제 313회 성남시의회 제1차 정례회'],
  ['제1자 경제환경위원회를 계획하겠습니다.', '제1차 경제환경위원회를 개의하겠습니다.'],
  ['의회사무구 경제환경위원회 담당 직원입니다.', '의회사무국 경제환경위원회 담당 직원입니다.'],
  ['제 313회 성남시의회의 제 1차 정내외 경제환경위원회 소집에 관한', '제 313회 성남시의회 제 1차 정례회 경제환경위원회 소집에 관한'],
  ['성남시의회 회의 규칙 제20조회 규정에 의하여', '성남시의회 회의 규칙 제20조의 규정에 의하여'],
  ['일부 개정 조례한 등 총 3건', '일부 개정 조례안 등 총 3건'],
  ['2025 회개년도 결산 승인한 예비 심사', '2025 회계연도 결산 승인안 예비 심사'],
  ['2025회계연도 세입세출 및 기금결상 승인한', '2025회계연도 세입세출 및 기금결산 승인안'],
  ['생활 배기물 수거 용기를 지원', '생활폐기물 수거 용기를 지원'],
  ['생활패기물 배출자에게 생활패기물 수거 용기를 지원', '생활폐기물 배출자에게 생활폐기물 수거 용기를 지원'],
  ['전문위원 검토보구는 나눠드린 자료로 가름하겠습니다.', '전문위원 검토보고는 나눠드린 자료로 갈음하겠습니다.'],
  ['지리하실 위원님 계십니까?', '질의하실 위원님 계십니까?'],
  ['저도 그렇게 알고 있기 때문에 지리를 드린 거고요.', '저도 그렇게 알고 있기 때문에 질의를 드린 거고요.'],
  ['상임위원회에서 예산한 심사를 다 했고', '상임위원회에서 예산안 심사를 다 했고'],
  ['2027년도 예산한 심사', '2027년도 예산안 심사']
]) {
  assert.equal(result(asHeard),expected,asHeard);
  assert.equal(result(expected),expected);
  assert.deepEqual(expected.match(/\d+/g),asHeard.match(/\d+/g));
}
for (const untouched of ['자연 지리를 설명드린 겁니다.', '토지 지리를 드러내다.', '올해 행사를 계획하겠습니다.', '회개년도에 대한 설명', '모임을 승인한 직원', '거래 조회 규정에 의하여',
  '“전문위원 검토보구는”이라는 발음입니다.', '생활패기물 배출자라는 오타가 있습니다.', '성남시의회의 예산입니다.', '과장님, 이 안을 승인한 겁니까?',
  '제1자 행정교육위원회를 계획하겠습니다라는 표현은 오인식입니다.', '그는 “지리하실 위원님 계십니까?”라고 썼다.']) assert.equal(result(untouched),untouched);

{
  const current={title:'예산결산특별위원회',agenda:['AI혁신국','제3회 추가경정예산안 종합심사']};
  const settings=correction.meetingOptions(current);
  const examples=[
    ['다음 AI 반도책과 질의 시작하겠습니다.','다음 AI반도체과 질의 시작하겠습니다.'],
    ['AI, AI, AI, 반도책과 이상으로 지리를 마치겠습니다.', 'AI반도체과 이상으로 질의를 마치겠습니다.'],
    ['원활한 진행을 위해서 오후 3시까지 정해를 선포합니다.', '원활한 진행을 위해서 오후 3시까지 정회를 선포합니다.'],
    ['김가나 의원, 의원, 지리하십시오.','김가나 의원, 질의하십시오.'],
    ['박다라 의원님, 지리해주십시오.','박다라 의원님, 질의해주십시오.'],
    ['예산을 사감하게 된 이유를 말씀해 주십시오.', '예산을 삭감하게 된 이유를 말씀해 주십시오.'],
    ['예산사감내용과 전액사감된 부분입니다.', '예산 삭감내용과 전액 삭감된 부분입니다.'],
    ['1,240만 원 사감 요청하겠습니다. 개수조정할 때 논의합니다.', '1,240만 원 삭감 요청하겠습니다. 계수조정할 때 논의합니다.'],
    ['양보다 지레의 신경을 써 주세요.','양보다 질에 신경을 써 주세요.'],
    ['이 UN 포럼에 대한 설명입니다. U.N. 프로농 개최가 어렵습니다.','이 UN 포럼에 대한 설명입니다. U.N. 포럼 개최가 어렵습니다.'],
    ['택가트 페스티벌이 맞습니다.', '테크아트 페스티벌이 맞습니다.'],
    ['사감 이야기까지도 안 나왔고 사감할 수도 없는 분위기입니다.', '삭감 이야기까지도 안 나왔고 삭감할 수도 없는 분위기입니다.'],
    ['사감 요청했다고. 사감 요청을 했다고 다 반대의견을 듣나요?','삭감 요청했다고. 삭감 요청을 했다고 다 반대의견을 듣나요?'],
    ['존경하는 의원님의 사감 요청 발언만 있었습니다.','존경하는 의원님의 삭감 요청 발언만 있었습니다.'],
    ['오후 회의가 속계된 지금입니다.', '오후 회의가 속개된 지금입니다.'],
    ['개수조정 때 우리 의원님들이 논의하고 위원장님이 참고해 주세요.', '계수조정 때 우리 의원님들이 논의하고 위원장님이 참고해 주세요.'],
    ['예결이 끝나고 개수조정할 때 부탁드립니다.', '예결이 끝나고 계수조정할 때 부탁드립니다.'],
    ['미래산업가가 해야 할 역할입니다.', '미래산업과가 해야 할 역할입니다.'],
    ['미래산업가는 무슨 일을 해야 되죠?', '미래산업과는 무슨 일을 해야 되죠?'],
    ['태크아트 페스티벌, 교통포롬 개최와 관련한 질의입니다.', '테크아트 페스티벌, 교통포럼 개최와 관련한 질의입니다.']
  ];
  for(const [heard,expected] of examples){
    const fixed=correction.correct(heard,settings).text;
    assert.equal(fixed,expected);
    assert.equal(correction.correct(fixed,settings).text,expected);
    assert.deepEqual(fixed.match(/\d+/gu),heard.match(/\d+/gu));
  }
  for(const text of ['기숙사 사감 요청을 받았습니다.', '자전거 거치대 개수조정할 때 이야기하죠.', '예산 때문에 거치대 개수조정할 때 말씀드리죠.', 'U.N. 프로농 개최가 어렵습니다.',
    '개인적인 사감 때문에 감액했습니까?', '개수조정할 때 몇 개 쓰나요?', '학교 기숙사에서 사감 요청했다고 합니다.',
    '지리를 공부합니다.','지역 지리와 관련된 질문입니다.', '사감 선생님께 예산을 요청했습니다.',
    '개수 조정이 필요합니다.','위원장님이 정해 주신 대로 하겠습니다.','정회를 선포하지 않겠습니다.',
    '의원님, 지리해 주십시오라는 오타를 찾았습니다.', '“예산을 사감했습니다.”라는 발음',
    '반도책과 지도책을 확인합니다.','저는 미래산업가로 성장하기 위해 노력하고 있습니다.','개인적인 사감이 없습니다.']) {
    assert.equal(correction.correct(text,settings).text,text);
  }
  for(const text of ['미래산업가가 왜 필요하죠?', '사감 요청하겠습니다.', '개수조정할 때는 누구입니까?'])assert.equal(result(text),text);
}

{
  const options=correction.meetingOptions({agenda:['AI혁신국', '성남시상권활성화재단']});
  for (const [raw,expected] of [
    ['의원은 그냥 국장인께 뭐 하나 부탁드리겠습니다.', '의원은 그냥 국장님께 뭐 하나 부탁드리겠습니다.'],
    ['과장인께 한 가지 여쭤보겠습니다.', '과장님께 한 가지 여쭤보겠습니다.'],
    ['이상으로 AI역신국 소관 심사를 모두 마치겠습니다.', '이상으로 AI혁신국 소관 심사를 모두 마치겠습니다.'],
    ['제가 여기 상권할성화재단', '제가 여기 상권활성화재단'],
    ['성남시상권할성화재단의 예산', '성남시상권활성화재단의 예산']
  ]) {
    assert.equal(correction.correct(raw,options).text,expected);
    assert.equal(correction.correct(expected,options).changed,false);
  }
  for (const raw of ['“과장인께 부탁드립니다.”', '국장인께 부탁드립니다라는 표기', '팀장인께 전달했습니다.',
    '극장인께 요청드립니다.', '‘상권할성화재단’', 'AI역신국 소관이라는 오타', '우리 국장인께서도 질문하셨습니다.'])
    assert.equal(correction.correct(raw,options).text,raw);
  for (const raw of ['AI역신국 소관 심사', '성남시상권할성화재단의 예산']) assert.equal(result(raw),raw);
}

{
  const budget=correction.meetingOptions({title:'예산결산특별위원회'});
  const raw='예산이 자금아치 1251억이 넘어요.';
  assert.equal(correction.correct(raw,budget).text,'예산이 자그마치 1251억이 넘어요.');
  assert.equal(correction.correct('자금아치 1251억이 넘어요.',budget).text,'자금아치 1251억이 넘어요.');
  assert.equal(correction.correct(raw).text,raw);
}
