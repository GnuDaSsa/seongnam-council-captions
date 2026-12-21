const {test} = require('node:test');
const assert = require('node:assert/strict');
const {correct} = require('../dist/korean-corrections.js');

test('round 8 corrections on automatic captions preserve digits and are stable', () => {
  for (const [heard, expected] of [
    ['자작을 정돈해 주시기 바랍니다.', '좌석을 정돈해 주시기 바랍니다.'],
    ['제1차 경제환경위원회를 개회하겠습니다.', '제1차 경제환경위원회를 개의하겠습니다.'],
    ['우리 위원의 소집에 관한', '우리 위원회 소집에 관한'],
    ['제2차 정례에 관련 경제환경위원회', '제2차 정례회 관련 경제환경위원회'],
    ['근본 회기의 위원님들께서 심사', '금번 회기에 위원님들께서 심사'],
    ['회의 진행 중에 앞서', '회의 진행에 앞서'],
    ['심사할 안건 안건과 일정', '심사할 안건과 일정'],
    ['조례안에 개정 취지', '조례안의 개정 취지'],
    ['정의 요청을 좀 드리겠습니다.', '정회 요청을 좀 드리겠습니다.'],
    ['정의 시간은 알아서 마치세요.', '정회 시간은 알아서 마치세요.'],
    ['거점 배수출 시설 3개 2,500만 원', '거점 배출 시설 3개 2,500만 원'],
    ['닌미현상', '님비현상'],
    ['조례 계정에 담아', '조례 개정에 담아'],
  ]) {
    assert.deepEqual(correct(heard), {text:expected, changed:true});
    assert.deepEqual(correct(expected), {text:expected, changed:false});
  }
});

test('do not correct quotations, spelling discussions or unrelated uses', () => {
  for (const text of ['개회식', '법률상 정의', '조례 계정에 500만 원', '정의 시간은 충분합니다.',
    '용어정의 요청을 드립니다.', '회계 계정에 담아야 합니다.', '‘닌미 현상’', '닌미 현상 오타']) {
    assert.deepEqual(correct(text), {text, changed:false});
  }
});
