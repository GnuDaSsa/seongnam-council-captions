/* Exact meeting-term corrections for automatic transcript display and export. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CouncilKoreanCorrections = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  const distinction = /성패|승패|우열|진위|시비|흑백|승부|당락|경중|잘잘못|옳고\s*그름|책임\s*소재|누가\s*(?:옳|맞)|(?:자리|길|경계|몫|구역|구획|영역|순위)\s*(?:을|를|은|는|이|가)?\s*$/u;
  const distinctionAfter = /성패|승패|우열|진위|시비|흑백|승부|당락|경중|잘잘못|옳고\s*그름|책임\s*소재/u;
  const medium = /(?:서면|자료|유인물|설명서|이것|문서|서류|보고서|회의록)(?:으로|로)(?:써)?/u;
  const attachedMedium = /(?:서면|자료|유인물|설명서|이것|문서|서류|보고서|회의록)(?:으로|로)(?:써)?$/u;

  function correctCompletion(text) {
    return text.replace(/중\s*공/gu, (matched, offset, whole) => {
      const before = whole.slice(0, offset).split(/[.!?。？！;\n]/u).pop();
      const after = whole.slice(offset + matched.length).split(/[.!?。？！;\n]/u)[0];
      // Hollow structures, the Chinese government, and heavy industry are unrelated.
      const attached = /[가-힣A-Za-z0-9]/u.test(whole[offset - 1] || '');
      if (/중\s*공\s*(?:슬래브|구조|축|정부|업)/u.test(before + matched + after) ||
          (attached && !/(?:올해|내년|착공|\d{1,4}\s*년(?:도|의)?)$/u.test(before))) return matched;
      const topic = /아직|언제|올해|내년|\d{1,4}\s*년(?:도|의)?|공사|시설|사업|건축|건설|착공/u.test(before);
      const explicitCompletion = /^\s*(?:검사|승인|예정|이후|된\s*다음|을\s*앞두)/u.test(after) ||
        (topic && /^\s*(?:이\s*(?:되|돼|됐|됩|될)|을\s*할\s*수)/u.test(after));
      const pairedWithStart = /착공/u.test(before) && /^\s*(?:까지|예정|[,.!?。？！;]|$)/u.test(after);
      return explicitCompletion || pairedWithStart ? '준공' : matched;
    });
  }

  function correctOfficialInquiry(text) {
    // Join the known administrative term; do not guess similar-sounding subjects.
    const joined = text.replace(/관원\s+질의/gu, '관원질의');
    return joined.replace(/관원\s*질(?:이|을)/gu, (matched, offset, whole) => {
      const before = whole.slice(0, offset).split(/[.!?。？！;\n]/u).pop();
      const after = whole.slice(offset + matched.length).split(/[.!?。？！;\n]/u)[0];
      if (!/(?:회신|답변|답을|답이|행정\s*절차|국토부|법제처|유권|질의|공문|요청)/u.test(before + after)) return matched;
      return matched.endsWith('을') ? '관원질의를' : '관원질의';
    });
  }

  function correctDepartment(text) {
    // VOD 5483, 1264.5–1299.5s: invitation, introduction, and team introduction.
    return text.replace(/(?<![\p{L}\p{M}\p{N}_"'‘“「『])자원[ \t]*수란[ \t]*과(?=장(?:님)?(?:$|[\s,.;!?])|장[ \t]+(?:[가-힣]-?){1,3}[가-힣]입니다|[ \t]+소관[ \t]*팀장을[ \t]+소개)/gu, '자원순환과');
  }

  const sentenceBoundary = /[.!?。？！;\r\n]/u;
  const agendaLead = /^[ \t]*(?:(?:이어서|다음은|먼저|그럼|그러면)[, \t]+)?$/u;
  const auditOrReport = /^(?:에[ \t]+대한(?:[ \t]+\d{4}[ \t]*년(?:도)?)?|의|은|는)?[ \t]+(?:행정[ \t]*사무[ \t]*감사|(?:주요[ \t]*)?업무[ \t]*보고)/u;
  const nameEnding = /^(?:장(?:님)?|에서는|에서|에게|까지|부터|으로|에는|에|의|은|는|이|가|을|를|과|와|도)?(?=$|[^\p{L}\p{M}\p{N}_])/u;
  const spellingDiscussion = /잘못[ \t]*(?:읽|적|쓴|부르)|오인식|오타|철자|발음|표기/u;

  function correctIndustryAgency(text) {
    // The council minutes attest 산업진흥원. 진웅원 is the user-reported variant.
    return text.replace(/(?<![\p{L}\p{M}\p{N}_"'‘“「『])(?:성남[ \t]*)?산업[ \t]*진웅원/gu, (heard, offset, original) => {
      const before = original.slice(0, offset).split(sentenceBoundary).pop();
      const after = original.slice(offset + heard.length).split(sentenceBoundary)[0];
      if (spellingDiscussion.test(before) || spellingDiscussion.test(after)) return heard;
      if (heard.startsWith('성남')) return nameEnding.test(after) ? '성남산업진흥원' : heard;
      return agendaLead.test(before) && auditOrReport.test(after) ? '산업진흥원' : heard;
    });
  }

  function correctReportedTerms(text) {
    return text
      .replace(/(?<![\p{L}\p{N}_"'‘“])공공[ \t]*개발[ \t]*성책가(?=에서)/gu, '공공개발정책과')
      .replace(/(?<![\p{L}\p{N}_"'‘“])용정률(?=(?:을|이|은)?[ \t]+\d[^.!?\r\n]{0,24}%)/gu, '용적률')
      .replace(/(먼저[ \t]+)지리(?=를[ \t]*해[ \t]*주셨)/gu, '$1질의')
      .replace(/(제?[ \t]*[0-9]+[ \t]*판교[ \t]*)테크(?:노|놀)베리(?=[ \t]+타당성)/gu, '$1테크노밸리');
  }

  function correct(input) {
    const original = String(input ?? '');
    let cursor = 0;
    let result = '';
    let previous = -1;
    for (const match of original.matchAll(/가름/gu)) {
      const position = match.index;
      const before = original.slice(0, position);
      const tail = original.slice(position + match[0].length);
      const sentenceBefore = before.split(/[.!?。？！;\n]/u).pop();
      const relativePrevious = previous >= 0 && position - previous <= sentenceBefore.length
        ? previous + 2 - (position - sentenceBefore.length) : 0;
      const clause = sentenceBefore.slice(Math.max(0, relativePrevious));
      const after = tail.split(/[.!?。？！;\n]|(?:보고|답변|설명|브리핑)(?:은|는)/u)[0];
      const isAttached = position > 0 && /[가-힣A-Za-z0-9]/u.test(original[position - 1]);
      const allowedAttachment = attachedMedium.test(sentenceBefore);
      const hasMedium = medium.test(clause);
      const verb = /^[ \t]*(?:하|합|할|한|함|해|했)/u.test(tail);
      const passive = /^[ \t]*(?:되|됩|됐)/u.test(tail);
      const nominalVerb = /^을[ \t]*(?:하|합|할|한|함|해|했)/u.test(tail);
      const terminal = /^[ \t]*(?:[.!?。？！,;]|$)/u.test(tail);
      const eligible = (!isAttached || allowedAttachment) &&
        (verb || (hasMedium && (passive || nominalVerb || terminal))) &&
        !distinction.test(clause) && !distinctionAfter.test(after);
      result += original.slice(cursor, position) + (eligible ? '갈음' : match[0]);
      cursor = position + match[0].length;
      previous = position;
    }
    result += original.slice(cursor);
    result = correctReportedTerms(correctIndustryAgency(correctDepartment(correctOfficialInquiry(correctCompletion(result)))));
    return {text: result, changed: result !== original};
  }
  return Object.freeze({correct});
});
