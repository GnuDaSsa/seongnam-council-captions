/* Source-backed review suggestions. Never edits recognized text. */
(function (root) {
  'use strict';
  const entries = [
    { heard: '맨사 환경 생태학 수본', official: '맹산환경생태학습원', department: '환경정책과', context: /생태|학습|환경/, source: 'https://www.seongnam.go.kr/pm04041101?deptCode=37803130000&orgSelect=orgSelect01' },
    { heard: '탄전습지생태원', official: '탄천습지생태원', department: '생태하천과', context: /탄전습지생태원/, source: 'https://www.sujeong-gu.go.kr/mobile/sub/content.asp?cIdx=224' },
    { heard: '1윤 차', official: '이륜차', department: '기후에너지과', context: /소음|단속|과태료|오토바이|배기|주행/, source: 'https://snvision.seongnam.go.kr/21799' },
    { heard: '이른 차', official: '이륜차', department: '기후에너지과', context: /소음|단속|과태료|오토바이|배기|주행/, source: 'https://snvision.seongnam.go.kr/21799' },
    { heard: '아프리카 대지 열병', official: '아프리카돼지열병', department: '환경정책과', context: /멧돼지|야생|포획|매몰|방역/, source: 'https://sncouncil.go.kr/record/recordView.do?key=beedbee2563c9755856c28f25d1bcf791037330e1e1e1abe32b2c4e646af14445d52610902fe66e2' }
  ];
  const industrySource = 'https://www.sncouncil.go.kr/record/recordView.do?key=f85657d3a58080ba8ac4eb432fe3d5d64081dbf308a4599eccabeab59fcc2369aa63bacfa0ccc333';
  function suggestions(meeting, text) {
    if (!meeting || typeof text !== 'string') return [];
    const agenda = Array.isArray(meeting.agenda) ? meeting.agenda : [];
    const result = String(meeting.id) === '2853' ? entries
      .filter(e => agenda.includes(e.department) && text.includes(e.heard) && e.context.test(text))
      .map(({ heard, official, source }) => ({ heard, official, source })) : [];
    // An isolated alias is insufficient for a correction. When the current agenda
    // lists the organization, let staff confirm it by comparing the original audio.
    const namedOnAgenda = agenda.includes('산업진흥원') || agenda.includes('성남산업진흥원');
    const alias = text.trim().match(/^(산업[ \t]*진웅원)[.!?。？！]?$/u);
    if (alias && namedOnAgenda) {
      result.push({heard:alias[1], official:'산업진흥원', source:industrySource});
    }
    // VOD 5192 browser Small printed 회에. Keep the year and ask for audio review.
    const sameVod = String(meeting.id) === '5192' &&
      meeting.officialPage === 'https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5192';
    const hearing = text.match(/^[ \t]*(?:이어서[ \t]+)?(산업진흥원회에)[ \t]+대한[ \t]+(?:\d{4}[ \t]*년(?:도)?[ \t]+)?행정[ \t]*사무[ \t]*감사를[ \t]+실시하/u);
    if ((sameVod || namedOnAgenda) && hearing) {
      result.push({heard:hearing[1], official:'산업진흥원에', source:industrySource});
    }
    return result;
  }
  const api = Object.freeze({ suggestions });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.CouncilCommitteeTerms = api;
})(typeof window !== 'undefined' ? window : globalThis);
