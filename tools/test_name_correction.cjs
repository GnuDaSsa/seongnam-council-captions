const assert = require('node:assert/strict');
const test = require('node:test');
const {jamo, distance, matchMember, matchStaff, correct} = require('../dist/name-correction.js');
const {attribute} = require('../dist/live-speaker.js');

const roster = ['안광환', '장일남', '김옥수', '서은경', '정봉규', '정연화', '조우현'];
const staffRoster = [
  {name: '이원용', role: '환경보건국장', source: 'https://www.sncouncil.go.kr/record/recordView.do?key=1'},
  {name: '유성희', role: '환경정책과장', source: 'https://www.sncouncil.go.kr/record/recordView.do?key=1'},
  {name: '장미라', role: '자원순환과장', source: 'https://www.sncouncil.go.kr/record/recordView.do?key=1'},
  {name: '이종빈', role: '푸른도시사업소장', source: 'https://www.sncouncil.go.kr/record/recordView.do?key=2'},
];

test('exact and close roster names resolve by jamo', () => {
  assert.ok(jamo('조우현').length >= 6);
  assert.equal(distance(jamo('정봉구'), jamo('정봉규')), 1);
  assert.equal(matchMember('조우현', roster), '조우현');
  assert.equal(matchMember('정봉구', roster), '정봉규');
  assert.equal(matchMember('성경', roster), '서은경');
  assert.equal(matchMember('서원경', roster), '서은경');
  assert.equal(matchMember('서은경이', roster), '서은경');
});

test('ambiguous and excluded names stay unresolved', () => {
  assert.equal(matchMember('정', roster), null);
  assert.equal(matchMember('동료', roster), null);
  assert.equal(matchMember('장미라', roster, {excludeNames: staffRoster.map(r => r.name)}), null);
});

test('a unique surname is insufficient to resolve a different given name', () => {
  assert.equal(matchMember('조희원', roster), null, 'a unique 조 surname cannot justify 조우현');
});

test('a bare surname is insufficient without a formal call', () => {
  assert.equal(matchMember('조', roster), null);
});

const meeting = {id: '2853', members: roster};
const cue = (id, text, start, end, flags = []) => ({id, text, rawText: text, start, end, flags});
for (const flags of [[], ['name']]) {
  test(`조희원님 stays unresolved (${flags.length ? 'name flag' : 'no flags'})`, () => {
    const text = '조희원님 말씀해 주세요';
    assert.equal(correct(text, roster).text, text);
    const rows = [cue('call', text, 0, 3, flags), cue('question', '과장님, 추가 자료를 제출해 주세요.', 3, 7)];
    const result = attribute(meeting, rows);
    assert.notEqual(result.call?.name, '조우현');
    assert.notEqual(result.question?.name, '조우현');
  });
}

for (const text of ['서은경이 형님 말씀해 주세요.', '조 말씀해 주세요.']) {
  test(`informal address leaves the following question unnamed (${text})`, () => {
    assert.equal(correct(text, roster).text, text);
    const rows = [cue('call', text, 0, 3), cue('question', '과장님, 추가 자료를 제출해 주세요.', 3, 7)];
    assert.equal(attribute(meeting, rows).question?.name ?? '', '');
  });
}

test('text correction respects the honorific', () => {
  const c1 = correct('정봉구 의원님 질의해 주십시오.', roster);
  assert.equal(c1.text, '정봉규 의원님 질의해 주십시오.');
  assert.equal(c1.changed, true);

  const c2 = correct('장미라 자원순환과장님 답변해 주십시오.', roster);
  assert.equal(c2.text, '장미라 자원순환과장님 답변해 주십시오.');
  assert.equal(c2.changed, false);

  assert.equal(correct('동료 의원 여러분 반갑습니다.', roster).changed, false);
});

test('unique staff titles resolve and generic titles stay unnamed', () => {
  assert.equal(matchStaff('자원순환과장', staffRoster).name, '장미라');
  assert.equal(matchStaff('푸른도시사업소장', staffRoster).name, '이종빈');
  assert.equal(matchStaff('과장', staffRoster).name, '');
  assert.equal(matchStaff('과장', staffRoster).role, '과장');
  assert.equal(matchStaff('과장', staffRoster, '유성희').name, '유성희');
});
