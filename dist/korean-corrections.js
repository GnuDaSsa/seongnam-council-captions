/* Exact meeting-term corrections for automatic transcript display and export. */
(function (root, factory) {
  const commonJS = typeof module !== 'undefined' && module.exports;
  const api = factory(() => {
    if (!commonJS) return root.CouncilNameCorrection;
    try {
      return require('./name-correction.js');
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  });
  if (commonJS) module.exports = api;
  else root.CouncilKoreanCorrections = api;
})(typeof window !== 'undefined' ? window : globalThis, function (getNameCorrection) {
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

  // Limit corrections to the formula actually being spoken. Never supply a
  // missing number, a person's name or a clause from the agenda.
  function correctCommitteeTerms(text) {
    if (spellingDiscussion.test(text) || /["'‘’“”「」『』]/u.test(text)) return text;
    // tools/vod_caption_filter.py, round 8. Keep each match within one caption line.
    const filtered = text
      .replace(/^자작을(?=[ \t]*정돈(?:해|하여)[ \t]*주시)/u, '좌석을')
      .replace(/위원회를[ \t]*개회(?=하겠습니다)/gu, '위원회를 개의')
      .replace(/우리[ \t]+위원의(?=[ \t]+소집에[ \t]+관)/gu, '우리 위원회')
      .replace(/(\d+[ \t]*차[ \t]*정례)에(?=[ \t]*관련[ \t]*[가-힣]+위원회)/gu, '$1회')
      .replace(/근본[ \t]+회기의(?=[ \t]+위원님들께서[ \t]+심사)/gu, '금번 회기에')
      .replace(/회의[ \t]+진행[ \t]+중에(?=[ \t]+앞서)/gu, '회의 진행에')
      .replace(/(?<![\p{L}\p{N}_])(안건|의안|조례안)[ \t]+\1(?=과[ \t]+일정)/gu, '$1')
      .replace(/조례안에(?=[ \t]+개정[ \t]*취지)/gu, '조례안의')
      .replace(/(?<![\p{L}\p{N}_])정의(?=[ \t]+요청을[ \t]+(?:좀[ \t]+)?드리)/gu, '정회')
      .replace(/(?<![\p{L}\p{N}_])정의(?=[ \t]+시간은[ \t]+알아서[ \t]+마치)/gu, '정회')
      .replace(/거점[ \t]*배수출(?=[ \t]*시설)/gu, '거점 배출')
      .replace(/닌미(?=[ \t]*현상)/gu, '님비')
      .replace(/조례[ \t]+계정(?=에[ \t]+담아)/gu, '조례 개정');
    const numbers = value => (value.match(/\p{Nd}+/gu) || []).join('|');
    return (numbers(filtered) === numbers(text) ? filtered : text)
      .replace(/(성원이[ \t]+)되었음으로(?=[ \t]+제[ \t]*\d+회)/gu, '$1되었으므로')
      .replace(/(제[ \t]*\d+회[ \t]+성남시의회)의?(?=[ \t]+제[ \t]*\d+(?:자|차)[ \t]+정(?:래회|례회|내외))/gu, '$1')
      .replace(/(성남시의회[ \t]+제[ \t]*\d+)(?:자|차)[ \t]+(?:정래회의?|정내외)(?=[ \t]|$|[.])/gu, '$1차 정례회')
      .replace(/(제[ \t]*\d+)(?:자|차)([ \t]+(?:의회운영|행정교육|경제환경|문화복지체육|도시건설|예산결산특별|윤리특별)위원회를[ \t]+)계획하겠습니다(?=[.!]|$)/gu, '$1차$2개의하겠습니다')
      .replace(/의회사무구(?=[ \t]+[가-힣]{2,8}위원회[ \t]+담당)/gu, '의회사무국')
      .replace(/(회의[ \t]*규칙[ \t]+제[ \t]*\d+조)회(?=[ \t]+규정에[ \t]+의)/gu, '$1의')
      .replace(/(개정[ \t]*조례)한(?=[ \t]+등[ \t]+총[ \t]*\d+건)/gu, '$1안')
      .replace(/(\d{4}[ \t]*)회개년도(?=[ \t]+결산)/gu, '$1회계연도')
      .replace(/(세입[ \t]*세출[ \t]+및[ \t]+기금)결상([ \t]+)승인한(?=[ \t]+예비|$)/gu, '$1결산$2승인안')
      .replace(/(결산[ \t]+)승인한(?=[ \t]+예비[ \t]*심사)/gu, '$1승인안')
      .replace(/생활[ \t]*(?:패기물|배기물)(?=[ \t]*(?:배출자|수거[ \t]*용기|처리[ \t]*시설))/gu, '생활폐기물')
      .replace(/(전문위원[ \t]+검토)보구(?=는|를|서|로|[ \t]|$)/gu, '$1보고')
      .replace(/(?<![가-힣])지리하실(?=[ \t]+(?:의원|위원)님)/gu, '질의하실')
      .replace(/(질의하실[ \t]+(?:의원|위원)님[ \t]+계시면[ \t]+)지리(?=해[ \t]*주시기[ \t]+바랍니다(?:[.。!！]|$))/gu, '$1질의')
      .replace(/(?<![가-힣])지리(?=를[ \t]+드(?:린|리겠|렸|립니다|리면|릴))/gu, '질의')
      .replace(/(?<![가-힣])예산한(?=[ \t]+심사를[ \t]+(?:다[ \t]+했|어떻게|어떤|마쳤|진행))/gu, '예산안')
      .replace(/(\d{4}년도[ \t]+)예산한(?=[ \t]+심사)/gu, '$1예산안');
  }

  function correctAgendaWording(text) {
    // Only the agenda formulas attested in VOD 5443 and 5548. Leave a
    // discussion of the transcription itself and quoted text untouched.
    if (spellingDiscussion.test(text) || /["'‘’“”「」『』]/u.test(text)) return text;
    return text
      .replace(/(성남산업진흥원)소관(?=[ \t]+\d{4}년도[ \t]+행정사무처리상황)/gu, '$1 소관')
      .replace(/(\d{4}년도[ \t]+)행정사무감사(?:기획|계획)[ \t]*변경의[ \t]*권(?=[을은][ \t])/gu, '$1행정사무감사계획 변경의 건')
      .replace(/(행정사무감사계획 변경의 건은[ \t]+)원한(?=[ \t]+가결(?:되|하))/gu, '$1원안')
      .replace(/(행정사무감사계획 변경의 건을[ \t]+)배우에[ \t]+드린[ \t]+자료대로[ \t]+원한[ \t]+가결하고[ \t]+자는데(?=[ \t]+다른[ \t]+의견[ \t]+있으십니까(?:[?？]|$))/gu, '$1배부해 드린 자료대로 원안 가결하고자 하는데')
      .replace(/(행정사무감사계획 변경의 건은[ \t]+원안[ \t]+가결)되어[ \t]+숨을(?=[ \t]+선포합니다(?:[.。!！]|$))/gu, '$1되었음을')
      .replace(/(자원순환과[ \t]+)소간(?=[ \t]+\d{4}년도[ \t]+제\d{1,2}(?:회|의)[ \t]+추가경정예산안)/gu, '$1소관')
      .replace(/(?<![\p{L}\p{N}_"'‘“])(제[ \t]*\d{1,2})의(?=[ \t]+추가경정예산안)/gu, '$1회')
      .replace(/(?<![\p{L}\p{N}_"'‘“])행정사무처리상황[ \t]*(?:청치권|정직권)(?=을[ \t]+(?:일괄[ \t]*)?상정(?:합니다|하겠습니다|하였|했|할))/gu, '행정사무처리상황 청취 건');
  }

  // Keep the staff references, amounts and times as heard. A common noun
  // is corrected only as part of the corresponding committee formula.
  function correctHearingTerms(text, options) {
    if (spellingDiscussion.test(text) || /["'‘’“”「」『』]|인용/u.test(text)) return text;
    let value=text
      .replace(/(?<![가-힣])(국장|과장|실장|팀장)인께(?=[ \t]+[^.!?。！？\r\n]{0,20}(?:(?:부탁|질문|질의|요청|건의)(?:을|를)?[ \t]*드(?:리|릴|립)|여쭤|여쭙))/gu,'$1님께')
      .replace(/((?:의원|위원)님?[,， \t]+)(?:(?:의원|위원)[,， \t]+)?지리(?=하십시오(?:[.。!！]|$)|해[ \t]*주(?:십시오|시기[ \t]+바랍니다)(?:[.。!！]|$))/gu,'$1질의')
      .replace(/(이상으로[ \t]+)지리(?=를[ \t]+마치겠습니다(?:[.。!！]|$))/gu,'$1질의')
      .replace(/(?<![가-힣])정해(?=를[ \t]+선포(?:합니다|하겠습니다)(?:[.。!！]|$))/gu,'정회')
      .replace(/(?<![A-Za-z])(?:AI[,，][ \t]*){0,4}AI[,，]?[ \t]*반도책과(?=장|[ \t]|[.,]|$)/gu,'AI반도체과')
      .replace(/(다음[ \t]+)반도책과[ \t]+(?=AI반도체과[ \t]+질의)/gu,'$1')
      .replace(/태크아트(?=가|로|의|를|[ \t]+페스티벌)/gu,'테크아트')
      .replace(/(양보다[ \t]+)지레의(?=[ \t]+신경을[ \t]+써)/gu,'$1질에')
      .replace(/(?<![가-힣])포롬(?=은[ \t]+각국|[ \t]+개최)/gu,'포럼')
      .replace(/(교통[ \t]*)포롬(?=[ \t]+개최)/gu,'$1포럼')
      .replace(/(회의(?:가|를)[ \t]+)속계(?=되|된|하|했)/gu,'$1속개')
      .replace(/(?<![가-힣])메몰(?=되면[ \t]+안[ \t]+돼)/gu,'매몰')
      .replace(/(?<![가-힣])개발[ \t]+도산국(?=에|을|의|이|과|[ \t]|[.,]|$)/gu,'개발도상국');
    // The same excerpt can supply an unambiguous spelling for a repeated
    // event name. A standalone probable acronym is insufficient evidence.
    if (/\bU\.?[ \t]*N\.?[ \t]*포럼/u.test(value))
      value=value.replace(/(\bU\.?[ \t]*N\.?[ \t]*)프로농(?=[ \t]+(?:예산|개최))/gu,'$1포럼');
    if (options?.innovationBureau) value=value.replace(/(?<![\p{L}\p{N}])AI역신국(?=[ \t]+소관[ \t]+(?:예산|심사|업무))/gu,'AI혁신국');
    if (options?.marketFoundation) value=value.replace(/(?<![가-힣])((?:성남시?)?상권)할성화재단(?=(?:의|은|이|을|에서|에|과|도)?(?:$|[ \t.,!?。！？]))/gu,'$1활성화재단');
    if (options?.industryAgenda) value=value.replace(/(?<![가-힣])택가트(?=[ \t]+페스티벌)/gu,'테크아트');
    if (options?.budgetReview) {
      value=value
        .replace(/((?:예산|금액|총액|규모|비용)(?:이|가|은|는)?[ \t]+)자금아치(?=[ \t]+\d[\d,.]*[ \t]*(?:억|만|조|원))/gu,'$1자그마치')
        .replace(/(예산|전액)사감(?=내용|되|된|한|했|으로|을|[ \t]|[.,]|$)/gu,'$1 삭감')
        .replace(/(예산(?:을|이|의)?[ \t]+|전액[ \t]+)사감(?=하|되|된|내역|내용|요청|으로|한|했|[ \t]+(?:요청|여부|대상|의견|사유))/gu,'$1삭감')
        .replace(/((?:\d[\d,]*[ \t]*(?:[억만천백조]?[ \t]*원)?|[억만천백조][ \t]*원|(?:의원|위원)님의)[ \t]+)사감(?=[ \t]+요청(?:하|했|을|드|이|[ \t]+발언))/gu,'$1삭감');
      if (!/(?:개인적|기숙사|생활관|사감[ \t]*(?:교사|선생|님)|악감정)/u.test(value)) {
        if (/사감[ \t]+요청[^.!?]{0,20}반대[ \t]*의견/u.test(value))
          value=value.replace(/(?<![가-힣])사감(?=[ \t]+요청(?:했|을))/gu,'삭감');
        if (/사감[ \t]+이야기[^.!?]*사감할[ \t]+수/u.test(value))
          value=value.replace(/(?<![가-힣])사감(?=[ \t]+이야기|할[ \t]+수|이[ \t]+됩)/gu,'삭감');
      }
      if (/(?:본[ \t]*의원|의원님들|위원님들)/u.test(value) && /위원장님?이?[ \t]+(?:참조|참고)/u.test(value))
        value=value.replace(/(?<![가-힣])개수조정(?=[ \t]+때[ \t]+(?:우리|위원장님))/gu,'계수조정');
      // Do not change the count of physical items into a budget hearing.
      value=value.replace(/(?<![가-힣])개수조정(?=할[ \t]+때|[ \t]+과정에서)/gu,
        (phrase,offset,source)=> /(?:예결위?|예산안?|삭감|계수)(?:이|가|을|를)?(?:[ \t]+끝나고|[ \t]+요청하겠습니다\.)?[ \t]+$/u.test(source.slice(Math.max(0,offset-28),offset)) ?
          '계수조정' : phrase);
    }
    if (options?.industryAgenda) value=value.replace(/(?<![가-힣])미대산업가가(?=[ \t]+자꾸)/gu,'미래산업과가')
      .replace(/(?<![가-힣])미래산업가(?=가[ \t]+(?:왜[ \t]+필요|해야[ \t]+할[ \t]+역할|\d+여?억|정말)|는[ \t]+(?:무슨[ \t]+일을|자꾸)|[ \t]+어떤[ \t]+업무)/gu,'미래산업과');
    return value;
  }

  function captureTime(value) {
    if (typeof value === 'number') return value;
    return typeof value === 'string' ? Date.parse(value) : NaN;
  }

  function meetingOptions(meeting, observations = [], cue) {
    const members = meeting?.members;
    const staff = meeting?.staffRoster;
    const excludeNames = Array.isArray(staff) ? staff.map(row => row?.name).filter(Boolean) : [];
    const options = {members, excludeNames, preferredNames: []};
    const agenda=[meeting?.title,meeting?.body,...(Array.isArray(meeting?.agenda)?meeting.agenda:[])].join(' ').replace(/\s/g,'');
    if (/예산결산특별위원회|추가경정예산안|예산안종합심사/u.test(agenda)) options.budgetReview=true;
    if (/AI혁신국|미래산업과/u.test(agenda)) options.industryAgenda=true;
    if (agenda.includes('AI혁신국')) options.innovationBureau=true;
    if (agenda.includes('상권활성화재단')) options.marketFoundation=true;
    if (!Array.isArray(members) || !members.length || !Array.isArray(observations) || !observations.length ||
        cue?.capture === 'tab') return options;

    const start = cue ? captureTime(cue.observedAt) : -Infinity;
    const duration = cue ? (cue.end - cue.start) * 1000 : Infinity;
    if (cue && (!Number.isFinite(start) || !Number.isFinite(duration) || duration <= 0)) return options;
    const end = cue ? start + duration : Infinity;
    const roster = new Set(members.map(member => typeof member === 'string' ? member : member?.name));
    const preferredNames = new Set();
    for (const row of observations) {
      if (!row || row.usable === false || row.split || row.interrupted || row.boundary || row.roles?.length ||
          !Array.isArray(row.matchedMembers) || row.matchedMembers.length !== 1) continue;
      const captured = captureTime(row.capturedAt);
      const [name] = row.matchedMembers;
      if (Number.isFinite(captured) && captured >= start && captured < end && typeof name === 'string' && roster.has(name)) {
        preferredNames.add(name);
      }
    }
    options.preferredNames = [...preferredNames];
    return options;
  }

  function minutesCueSource(cue) {
    const source = cue.flags?.includes('segment_review')
      ? cue.rawText || '[원문 없음 · 재확인 필요]' : cue.text || cue.rawText || '';
    return cue.stage === 'draft' && typeof cue.displayText === 'string' &&
      cue.displayText.replace(/\s/gu, '') === String(source).replace(/\s/gu, '') ? cue.displayText : source;
  }

  function correct(input, options = {}) {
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
    result = correctAgendaWording(correctReportedTerms(correctIndustryAgency(correctDepartment(correctOfficialInquiry(correctCompletion(result))))));
    result = correctHearingTerms(correctCommitteeTerms(result),options);
    const changed = result !== original;
    if (Array.isArray(options?.members) && options.members.length) {
      const nameCorrection = getNameCorrection();
      if (typeof nameCorrection?.correct === 'function') {
        const names = nameCorrection.correct(result, options.members, {
          excludeNames: options.excludeNames,
          preferredNames: options.preferredNames
        });
        return {text: names.text, changed: changed || names.changed};
      }
    }
    return {text: result, changed};
  }
  return Object.freeze({correct, meetingOptions, minutesCueSource});
});
