/* Conservative live speaker suggestions. Every result is a review lead, never a verified identity. */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(
      require('./speaker-review.js'),
      require('./nameplate-review.js'),
      require('./speaker-policy.js'),
      require('./name-correction.js')
    );
  } else root.CouncilLiveSpeaker = factory(
    root.CouncilSpeakerReview,
    root.CouncilNameplateReview,
    root.CouncilSpeakerPolicy,
    root.CouncilNameCorrection
  );
})(typeof window === 'undefined' ? globalThis : window, function (speakerReview, nameplateReview, policy, nameCorrection) {
  'use strict';
  const captureTime = nameplateReview?.captureTime || (value => typeof value === 'number' || typeof value === 'string' ? new Date(value).getTime() : NaN);
  const UNCERTAIN = new Set(['low_confidence','severe_uncertainty','repetition','segment_review']);
  const ANSWER_TO_OTHER = /(?:의원님?\s*질의(?:에\s*대해|에\s*대한|하신\s*내용)|(?:질의|질문)\s*답변|답변(?:을|은|드리)|답해\s*드리)/;
  const MIXED_TURN = /[?？]\s*(?:(?:네|예)(?:[.,!\s]|$)|그렇습니다|맞습니다)|(?:있습니다|없습니다|했습니다|하겠습니다)[.]\s*(?:그런데\s*왜|저는요)/;
  const MIXED_HANDOFF = /(?:의원|위원)님[,，\s]+(?:질의|발언|질문|말씀)(?:을|를)?\s*해\s*주(?:십시오|세요|시기\s*바랍니다)[.!。！]\s*(?:(?:네|예)[,，.\s]|[가-힣]{2,4}\s*(?:의원|위원)입니다|(?:과장|국장|실장|소장)님)/u;
  // 2026-12-07 (2878 c0032): Whisper marks speaker changes inside one chunk with "-네, ... -그리고 ...".
  const DASH_TURN = /(?:^|\s)-[가-힣][\s\S]*\s-[가-힣]|[.!?。！？]\s+-[가-힣]/;
  const ROLE_SUFFIXES = ['과장','국장','팀장','부장','소장','센터장','담당관','주무관'];
  const captionRanks=['정책지원관','재난안전관','전문위원','대표이사','본부장','센터장','소통관','공보관','감사관',
    '담당관','주무관','부시장','시장','구청장','이사장','과장','국장','실장','팀장','소장','원장','부장','단장','처장','관장'];
  const blockedStaffNames=Symbol('blocked staff names');
  function officesOnly(meeting) {
    const staff=[meeting.staffRoster,meeting.registeredVodStaffRoster].filter(Array.isArray).flat();
    // Only veto collisions with council members. No staff identity, role or
    // registered speech is available to any of the attribution paths below.
    return {...meeting,staffRoster:[],registeredVodStaffRoster:[],
      [blockedStaffNames]:new Set(staff.map(row=>clean(row?.name)).filter(Boolean))};
  }
  function staffConflict(meeting,name) {
    return meeting[blockedStaffNames]?.has(name) || (meeting.staffRoster || []).some(row=>clean(row?.name)===name);
  }
  function captionRank(value) {
    const compact=officeSpeech(value).replace(/\s/g,'');
    const duty=compact.match(/(?:직무대행|권한대행|직무대리)$/u)?.[0] || '';
    const title=duty ? compact.slice(0,-duty.length) : compact;
    if (/(?:위원장|의장)$/u.test(title)) return '';
    // A generic employee in a reference is not a named speaker in an automatic caption.
    // Keep this out of captionIntro so mentions of employees do not become introductions.
    const rank=captionRanks.find(rank=>title.endsWith(rank)) || (title.endsWith('직원') ? '직원' : '');
    return rank && duty ? rank+' '+duty : rank;
  }
  function captionSpeaker(candidate) {
    if (!candidate || typeof candidate!=='object' || candidate.speakerConfirmed || candidate.confirmed ||
        candidate.source==='minutes_aligned') return candidate;
    const role=captionRank(candidate.role);
    if (!role) {
      if (candidate.name && ((!candidate.role && candidate.registeredVodReference) ||
          candidate.basis==='oath-signature' || /위원회\s*담당$/u.test(candidate.role))) return undefined;
      return candidate;
    }
    const confidence=['low','medium','high'].includes(candidate.confidence) ? candidate.confidence : 'low';
    const answer=candidate.basis==='discussion-answer' && candidate.roleOnly===true && !candidate.name;
    return {name:'',role,roleOnly:true,confidence,method:'발언 내용에 따른 직책 추정',evidence:[],...(answer?{basis:candidate.basis}:{})};
  }
  const INTRO_TITLES = /(?:센터장|담당관|주무관|과장|국장|팀장|부장|소장|위원장|의원|위원)(?:\s+[가-힣]{2,4})?\s*입니다/g;
  const QUOTED = /(?:라고|라며|다고)\s*(?:소개|말씀|하셨|했|전했|답했|말했)|[“「『][^”」』]*(?:입니다|의원|위원)[^”」』]*[”」』]/;
  const CONTINUATION = /^(?:그리고\s*(?:저는|제가)|또\s*(?:저는|제가)|추가로\s*(?:말씀드리면|제가)|이어서\s*(?:제가|말씀드리면))/;
  const TERMINAL = /[.!?。！？]$/;
  const ROLE_MEDIUM = '의원';
  const ADDRESSED_TITLE = /(?:과장|국장|팀장|부장|소장|주무관)님/;
  const CLEAR_QUESTION = /(?:아시겠어요|어떻게\s*생각하세요|대답을\s*안\s*하시네)/;
  const ANSWER_SELF = /(?=.*의원님께서)(?=.*제가)(?=.*(?:대답드리|답변드리))/;
  function clean(value) { return String(value ?? '').replace(/\s+/g,' ').trim(); }
  function idOf(cue) { return cue && cue.id != null ? String(cue.id) : ''; }
  function safeId(id) { return !!id && !['__proto__','constructor','prototype'].includes(id); }
  function textOf(cue) { return clean(cue?.text); }
  function uncertain(cue) {
    const text = textOf(cue);
    return !!cue?.rejected || (Array.isArray(cue?.flags) && cue.flags.some(flag => UNCERTAIN.has(flag))) ||
      MIXED_TURN.test(text) || mixedHandoff(text) || DASH_TURN.test(text) || (text.match(INTRO_TITLES) || []).length > 1;
  }
  function displayCandidate(cue,candidate) {
    if (!candidate || uncertain(cue)) return undefined;
    if (!candidate.name && /직책 자기소개/.test(candidate.method || '')) {
      const role = ROLE_SUFFIXES.find(suffix=>clean(candidate.role).endsWith(suffix));
      return role ? {...candidate,role} : undefined;
    }
    return candidate;
  }
  function number(cue,key) {
    const value = cue?.[key];
    return value == null || value === '' || !Number.isFinite(Number(value)) ? NaN : Number(value);
  }
  function escapeRegExp(value) { return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'); }
  function orderedCues(cues) {
    return cues.map((cue,index)=>({cue,index,id:idOf(cue),start:number(cue,'start')})).filter(row=>safeId(row.id))
      .sort((a,b)=>Number.isFinite(a.start)&&Number.isFinite(b.start)?a.start-b.start||a.index-b.index:a.index-b.index);
  }
  function gapTouches(a,b,gaps) {
    const as=captureTime(a?.observedAt), bs=captureTime(b?.observedAt);
    if (!Number.isFinite(as)||!Number.isFinite(bs)) return false;
    const ae=as+Math.max(0,number(a,'end')-number(a,'start'))*1000;
    const be=bs+Math.max(0,number(b,'end')-number(b,'start'))*1000;
    return gaps.some(g=>{const s=captureTime(g?.start),e=g?.end==null?Infinity:captureTime(g.end);return Number.isFinite(s)&&(e===Infinity||Number.isFinite(e))&&s<Math.max(ae,be)&&e>Math.min(as,bs);});
  }
  function adjacent(previous, cue, gaps, limit, overlap=0) {
    if (!previous || uncertain(previous) || uncertain(cue)) return false;
    const before = number(previous, 'start'), end = number(previous, 'end');
    const start = number(cue, 'start'), after = number(cue, 'end');
    const delta = start - end;
    if (!(end > before && after > start && delta >= -overlap && delta <= limit)) return false;
    const a = captureTime(previous.observedAt), b = captureTime(cue.observedAt);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return !gaps.length;
    // The wall clock can jump when the publisher reconnects even if media time is contiguous.
    const elapsed = (b - a) / 1000;
    return elapsed >= 0 && elapsed <= end - before + limit && !gapTouches(previous, cue, gaps);
  }
  function hasOtherMember(cue,meeting,name) {
    const text=textOf(cue);
    return (meeting.members||[]).map(clean).some(other=>other && other!==name && text.includes(other));
  }
  function staffIntro(cue) {
    const text=textOf(cue);
    if (!text||QUOTED.test(text)) return null;
    const sentence=clean(text.split(/[.!?。！？]/,1)[0]);
    const copula='입니다';
    if (sentence.length>30||!sentence.endsWith(copula)) return null;
    let phrase=sentence.slice(0,-copula.length).trim();
    const firstPerson='저는';
    if (phrase.startsWith(firstPerson+' ')) phrase=phrase.slice(firstPerson.length).trim();
    const words=phrase.split(/\s+/),title=words.at(-1)||'';
    if (words.length>3||words.some(word=>!/^[가-힣]{1,12}$/.test(word))||!ROLE_SUFFIXES.some(suffix=>title.endsWith(suffix))) return null;
    if (/(?:제가|그분|저분|그쪽|저쪽|우리|저희|말씀|담당자는|사람은|분은|분이|현재는|당시에는)/.test(phrase)||words.slice(0,-1).some(word=>/[은는이가을를]$/.test(word))) return null;
    return {name:'',role:phrase,confidence:'medium',method:'직책 자기소개 (원음 확인 필요)',evidence:[idOf(cue)]};
  }
  function electedChairIntro(meeting,cue,ordered,observedName,gaps) {
    const text=textOf(cue), start=number(cue,'start'), end=number(cue,'end');
    if (!text.includes('선출') || text.length>130 || text!==clean(cue.rawText) || uncertain(cue) || QUOTED.test(text) ||
        !Number.isFinite(start) || !Number.isFinite(end) || end-start<2 || end-start>15 ||
        (cue.flags || []).some(flag=>acousticBadFlags.has(flag))) return null;
    const config=policy.chairElection;
    const date=clean(meeting.date || meeting.scheduledAt).slice(0,10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date<=config.registeredOn || date>config.through) return null;
    const instant=Date.parse(date+'T00:00:00Z');
    if (!Number.isFinite(instant) || new Date(instant).toISOString().slice(0,10)!==date ||
        (gaps.length && (!Number.isFinite(captureTime(cue.observedAt)) || gapTouches(cue,cue,gaps)))) return null;
    const intro=text.replace(/\s+/g,'').match(/^(?:동료(?:의원|위원)여러분반갑습니다[.!。！]|안녕하십니까[.!?。！？]?)?(?:이번)?제(\d{1,2})대(전반기|후반기)([가-힣]{2,15}위원회)위원장으로선출된([가-힣]{2,4})(?:의원)?입니다[.!。！]?$/);
    if (!intro || Number(intro[1])!==config.term || intro[2]!==config.half) return null;
    const [, , ,body,name]=intro, elected=config.offices[body];
    if (!elected || elected.name!==name || (observedName && observedName!==name)) return null;
    const session=new RegExp('^(?:성남시의회)?(?:제\\d+회(?:(?:제\\d+차)?(?:정례회|임시회))?)?(?:제\\d+차)?'+body+'$');
    if (!session.test(clean(meeting.title).replace(/\s/g,'')) ||
        (meeting.members?.length && meeting.members.filter(member=>clean(member)===name).length!==1) ||
        staffConflict(meeting,name) ||
        ordered.some(({cue:other})=>other!==cue && number(other,'start')<end && number(other,'end')>start)) return null;
    return {name,role:'위원장',confidence:'low',method:'위원장 선출 자기소개와 앞서 등록된 당선 인사 방송 대조 (원음 확인 필요)',
      evidence:[idOf(cue)],registeredVodReference:{vodId:config.vodId,sourceUrl:config.sourceUrl,
        registeredOn:config.registeredOn,position:elected.position}};
  }
  const spokenOffice = policy.spokenStaffOffices.join('|');
  const officeFirst = new RegExp('^('+spokenOffice+')([가-힣]{2,4})입니다$');
  const nameFirst = new RegExp('^([가-힣]{2,4})('+spokenOffice+')입니다$');
  function attestedOffice(meeting, spokenRole, name) {
    const roster = (meeting.staffRoster || []).filter(row => !row.candidateOnly &&
      /^https:\/\/www\.sncouncil\.go\.kr\/record\/recordView\.do\?key=[a-f0-9]+$/.test(row.source || ''));
    if (roster.some(row => clean(row.role).replace(/\s/g,'') === spokenRole)) return spokenRole;
    const date = meeting.date || (Number.isFinite(Date.parse(meeting.scheduledAt)) ?
      new Date(Date.parse(meeting.scheduledAt) + 9 * 3600_000).toISOString().slice(0,10) : '');
    if (policy.recordedExecutiveOffices.some(row => row.role === spokenRole && clean(meeting.title).includes(row.body) &&
        staffIsoDate(date) > staffIsoDate(row.registeredOn))) return spokenRole;
    // Only the rank is reliable when the two ASR passages repeat the same misspelled department.
    const rank = spokenRole.match(/(?:사업소장|센터장|본부장|담당관|과장|국장|소장)$/)?.[0];
    const sameName = roster.filter(row => row.name === name);
    return rank && sameName.length === 1 && clean(sameName[0].role).endsWith(rank) ? rank : '';
  }
  function calledOfficeOnly(meeting, previous, cue, ordered, gaps) {
    if (!previous || !textOf(cue).includes('입니다') || !adjacent(previous,cue,gaps,8)) return null;
    for (const row of [previous,cue]) {
      if (textOf(row)!==clean(row.rawText) || QUOTED.test(textOf(row)) ||
          (row.flags || []).some(flag=>acousticBadFlags.has(flag))) return null;
    }
    const start=number(cue,'start'), end=number(cue,'end');
    if (end-start<1 || end-start>12) return null;
    const words = textOf(cue), call = textOf(previous);
    const executive = /^(?:안녕하십니까|안녕하세요)[,.!?。！？\s]+([가-힣][가-힣 ]{1,16}?(?:과장|국장|소장|담당관|센터장|본부장))님?\s+([가-힣]{2,4})입니다[.!。！]?$/.exec(words);
    if (executive && !/(?:소개|대신|인용|전해\s*달|라[고며])/.test(call)) {
      const [, office, name] = executive;
      const spokenRole = office.replace(/\s/g,'');
      const role = attestedOffice(meeting, spokenRole, name);
      const lastSentence = (call.split(/[.!?。！？]/).map(clean).filter(Boolean).at(-1) || '').replace(/\s/g,'');
      const request = new RegExp('^(?:이어서|다음은|그러면)?' + name + spokenRole +
        '님(?:나오셔서|나와서)[가-힣]{0,22}(?:말씀|설명|보고)(?:해|하여)주시기바랍니다$');
      if (role && request.test(lastSentence) && !ordered.some(({cue:other}) =>
          other !== cue && number(other,'start') < end && number(other,'end') > start)) {
        return {name:'', role, confidence:'low', method:'직전 발언 요청과 본인 소개에 나온 같은 부서 직책',
          evidence:[idOf(previous),idOf(cue)]};
      }
    }
    const intro=textOf(cue).replace(/^(?:안녕하십니까|안녕하세요)[,.!?。！？\s]+/,'')
      .replace(/^저는\s+/,'').replace(/\s+/g,'')
      .replace(/[.。]소집보고에앞서위원회선임상황을말씀드리겠습니다[.。]?$/,'')
      .replace(/^[가-힣]{2,15}위원회담당(?=주무관)/,'').replace(/[.!。！]$/,'');
    const first=officeFirst.exec(intro), last=first?null:nameFirst.exec(intro);
    if (!first && !last) return null;
    const role=first?first[1]:last[2], name=first?first[2]:last[1];
    const address=new RegExp('^(?:다음은|그러면|이어서|먼저)?(?:의회사무국)?'+name+role+'님?나오셔서(?:보고|설명)해주시기바랍니다[.!。！]?$');
    if (!address.test(textOf(previous).replace(/\s+/g,'')) ||
        ordered.some(({cue:other})=>other!==cue && number(other,'start')<end && number(other,'end')>start)) return null;
    return {name:'',role,confidence:'low',method:'직전 호명과 본인 소개에서 같은 직책 확인 (실명 미확인)',
      evidence:[idOf(previous),idOf(cue)]};
  }
  function historicalStaffIntro(meeting, row, cue, observedName) {
    const name=clean(row.name), body=clean(row.committee).replace(/\s/g,''), role=clean(row.role).replace(/\s/g,'');
    const title=clean(meeting.title).replace(/\s/g,''), duration=cue.end-cue.start;
    if (!/^[가-힣]{2,15}위원회$/.test(body) || !/^[가-힣]{2,4}$/.test(name) ||
        !policy.priorStaff.bases.includes(row.basis) || !policy.priorStaff.offices.includes(row.officialRole) ||
        !/^https:\/\/www\.sncouncil\.go\.kr\/record\/recordView\.do\?key=[a-f0-9]+$/.test(row.source || '') ||
        (observedName && observedName!==name) || !Number.isFinite(duration) ||
        duration<policy.priorStaff.minCueSeconds || duration>policy.priorStaff.maxCueSeconds ||
        textOf(cue)!==clean(cue.rawText) || uncertain(cue) || (cue.flags || []).some(flag=>acousticBadFlags.has(flag)))
      return false;
    const sitting=new RegExp('^(?:성남시의회)?(?:제\\d+회(?:(?:제\\d+차)?(?:정례회|임시회))?)?(?:제\\d+차)?'+body+
      '(?:\\[폐회중\\]|행정사무감사제\\d+일차)?$');
    if (!sitting.test(title)) return false;
    const expectedRole=row.roleBasis==='recorded-self-introduction' ? body+'담당' :
      row.roleBasis==='chair-assigned-role' ? row.officialRole : '';
    if (!expectedRole || role!==expectedRole) return false;
    const words=textOf(cue).replace(/^(?:안녕하십니까|안녕하세요)[,.!?。！？\s]+/,'')
      .replace(/^저는\s+/,'').replace(/[.!。！]$/,'');
    return words.replace(/\s/g,'')===expectedRole+name+'입니다';
  }
  function staffIsoDate(value) {
    if (typeof value!=='string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return NaN;
    const time=Date.parse(value+'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0,10)===value ? time : NaN;
  }
  function registeredStaffText(cue) {
    const text=textOf(cue);
    return text && text===clean(cue.rawText) && !uncertain(cue) &&
      !QUOTED.test(text) && !/["'“”‘’「」『』]/.test(text) &&
      !(cue.flags || []).some(flag=>acousticBadFlags.has(flag)) ? text : '';
  }
  function staffIntroductionGate(ordered,gaps) {
    // Match an actual announcement even when ASR removes the stop before the first name.
    const otherIntroduction=/(?:간부(?:공무원)?|참석(?:자|직원)|직원|공무원|과장|국장|팀장|주무관|전문위원|정책지원관)(?:님)?(?:들)?(?:을|를)?(?:위원님들?께)?(?:먼저)?소개(?:해드리(?:겠습니다|도록하겠습니다)|올리겠습니다|하겠습니다)/;
    const introductionEnd=/(?:이상(?:으로)?)?(?:직원|공무원|간부)?소개(?:를)?마치겠습니다[.!。！]?$/;
    const namedInvitation=/^(?:다음은|그러면|이어서|먼저)?(?:의회사무국)?([가-힣]{2,4})(?:주무관|전문위원)님?(?:나오셔서|나와서)(?:보고|설명)해주시기바랍니다[.!。！]?$/;
    const denied=new Map();
    for (let i=0;i<ordered.length;i++) {
      const cue=ordered[i].cue, text=textOf(cue);
      const parts=registeredStaffText(cue).split(/[.!?。！？]/).map(line=>line.replace(/\s+/g,'')).filter(Boolean);
      if (parts.some(line=>otherIntroduction.test(line))) {
        denied.set(ordered[i].id,'');
        continue;
      }
      if (i===0) continue;
      const afterGreeting=text.replace(/^(?:안녕하십니까|안녕하세요)[,.!?。！？\s]+/,'');
      if (/^저는\s+/.test(afterGreeting)) continue;
      const immediate=ordered[i-1].cue, introTime=number(cue,'start');
      const invited=adjacent(immediate,cue,gaps,8) ?
        namedInvitation.exec(registeredStaffText(immediate).replace(/\s+/g,''))?.[1] : '';
      let next=cue;
      for (let j=i-1;j>=Math.max(0,i-4);j--) {
        const before=ordered[j].cue;
        if (introTime-number(before,'end')>24 || !adjacent(before,next,gaps,8,policy.acousticMaxOverlapSeconds)) break;
        const previous=registeredStaffText(before).replace(/\s+/g,'');
        if (text!==afterGreeting && introductionEnd.test(previous)) break;
        if (otherIntroduction.test(previous)) {
          denied.set(ordered[i].id,invited || '');
          break;
        }
        next=before;
      }
    }
    // A roll call can run for dozens of names. Extend it only across adjacent, standalone list entries.
    const namedOffice = /^(?:[가-힣]{2,4}\s+[가-힣A-Za-z ]{1,24}(?:국장|과장|팀장|소장|관장|담당관|주무관|전문위원|본부장|센터장)|[가-힣A-Za-z ]{1,24}(?:국장|과장|팀장|소장|관장|담당관|주무관|전문위원|본부장|센터장)\s+[가-힣]{2,4})입니다$/;
    const splitOffice=/^(?:안녕하십니까|안녕하세요)[ ,.!?。！？]+[가-힣A-Za-z ]{1,24}(?:국장|과장|팀장|소장|관장|담당관|주무관|전문위원|본부장|센터장)$/;
    const splitName=/^[가-힣]{2,4}입니다[.!?。！？]?$/;
    let inList=false, previous=null, pendingName=false;
    for (const {cue,id} of ordered) {
      const words=clean(cue?.rawText) || textOf(cue);
      const parts=words.split(/[.!?。！？]/).map(clean).filter(Boolean);
      const announced=otherIntroduction.test(words.replace(/\s/g,''));
      const entry=parts.length>0 && parts.every(part=>namedOffice.test(part));
      const follows=inList && adjacent(previous,cue,gaps,8,policy.acousticMaxOverlapSeconds);
      const titleFragment=follows && splitOffice.test(words);
      const listedName=follows && pendingName && splitName.test(words);
      if (announced || (follows && entry) || titleFragment || listedName) denied.set(id,'');
      inList=announced || titleFragment || listedName || (entry && denied.get(id)==='');
      pendingName=titleFragment;
      previous=cue;
    }
    return (cue,name)=>!denied.has(idOf(cue)) || (!!name && denied.get(idOf(cue))===name);
  }
  // An officer reading a list is not each person introduced. This parser sees
  // no roster or speaker state and returns only a rank (or a veto) per item.
  const listNotice=/(간부(?:공무원)?|공무원|직원|과장|팀장)(?:님)?(?:들)?(?:을|를)?(?:먼저)?소개(?:해드리겠습니다|드리겠습니다|하겠습니다|하도록하겠습니다|올리겠습니다)[.!。！]?$/u;
  const listHandoff=/입니다|안녕하|저는|수고하셨|고생하셨|(?:위원장|의장)으로서|말씀드리겠습니다|대리로|나오셔서|발언해|질의|답변해|주시기바랍니다|[?？]/u;
  const councilPlateRole=/^(?:부?위원장|부?의장|위원|의원)$/u;
  const listHost=/^(안녕하십니까[?!.。！？]?|안녕하세요[?!.。！？]?|저는)?([가-힣A-Z]{1,20}?(국장|실장|소장|과장|팀장|본부장|센터장))[가-힣]{2,4}입니다[.!。！]?$/u;
  const listEntry=/^(?:[가-힣]{2,4}|[가-힣]\s*\d\s*[가-힣])\s+([가-힣A-Za-z0-9 ]{0,24}?)(과장|팀장|소장|담당관|센터장)입니다$/u;
  function listedOffices(parts,topic) {
    const explicit=['과장','팀장'].includes(topic);
    const offices=[];
    for (const part of parts) {
      if (/저는|제가|안녕|우리|저희|다음은|이분은|의원|위원|의장|답변|질의|질문|발언|말씀|님|소개|대리|대신|보고드/u.test(part)) return null;
      const item=listEntry.exec(part);
      if (!item || (explicit ? topic!==item[2] : !item[1])) return null;
      offices.push(item[1].replace(/\s/g,'')+item[2].slice(0,-1));
    }
    return offices;
  }
  function officeAnnouncements(cues,observations,gaps,context) {
    const ranks=new Map();
    const before=Array.isArray(context?.before) ? context.before.slice(-12) : [];
    const mentionsList=cue=>typeof cue?.text==='string' && cue.text.includes('소개');
    if (!cues.some(mentionsList) && !before.some(mentionsList)) return ranks;
    const rows=before.concat(cues), current=new Set(cues);
    const words=cue=>typeof cue?.text==='string' ? officeSpeech(cue.text).replace(/\s/g,'') : '';
    const plates=Array.isArray(observations)?observations:[];
    const cuts=plates.filter(row=>row?.sceneCut).map(row=>captureTime(row.capturedAt));
    const interruptions=plates.filter(row=>row?.interrupted && !row.sceneCut)
      .map(row=>captureTime(row.capturedAt)).concat(context?.conflicts || []);
    const members=plates.filter(row=>row && !row.sceneCut &&
      (row.hasMember || row.matchedMembers?.length || row.visibleMembers?.length ||
       (Array.isArray(row.roles) && row.roles.some(role=>councilPlateRole.test(clean(role))))))
      .map(row=>captureTime(row.capturedAt)).concat(context?.memberConflicts || []);
    function memberConflict(cue,previous) {
      const at=captureTime((previous || cue).observedAt);
      const end=captureTime(cue.observedAt)+(number(cue,'end')-number(cue,'start'))*1000;
      return members.some(t=>t>=at && t<end);
    }
    function reliable(cue,previous,list=false) {
      if (typeof cue?.text!=='string' || !cue.text.trim() || (cue.flags!=null && !Array.isArray(cue.flags)) ||
          cue.rejected || cue.provisional || cue.stage==='draft' || cue.speakerConfirmed || cue.speaker?.confirmed ||
          cue.source==='minutes_aligned' || typeof cue.speaker==='string' || (current.has(cue) && context?.confirmed?.(cue)) ||
          (cue.flags || []).some(f=>UNCERTAIN.has(f) || acousticBadFlags.has(f) || ['multi_speaker','mixed_speaker'].includes(f)) ||
          (cue.rawText!=null && (typeof cue.rawText!=='string' || clean(cue.rawText)!==textOf(cue))) ||
          /["'“”‘’「」『』]|대독|대신|인용|라고\s*(?:말|하|소개)/u.test(textOf(cue)) ||
          DASH_TURN.test(textOf(cue)) || MIXED_TURN.test(textOf(cue)) || mixedHandoff(textOf(cue))) return false;
      const time=captureTime(cue.observedAt), start=number(cue,'start'), length=number(cue,'end')-start;
      const at=previous ? captureTime(previous.observedAt) : time;
      if (!Number.isFinite(time) || !Number.isFinite(at) || !(length>0 && length<=20) ||
          gapTouches(previous || cue,cue,gaps) || interruptions.some(t=>t>=at && t<time+length*1000) ||
          (!list && memberConflict(cue,previous))) return false;
      if (!previous) return true;
      const delta=start-number(previous,'end');
      return cue.capture===previous.capture && delta>=-0.15 && delta<=3 &&
        Math.abs((time-at)/1000-(start-number(previous,'start')))<1;
    }
    for (let i=0;i<rows.length;i++) {
      const announcement=rows[i];
      if (!mentionsList(announcement) || !reliable(announcement,null,true)) continue;
      const parts=textOf(announcement).split(/[.!。！]/u).map(clean).filter(Boolean);
      const mark=parts.findIndex(part=>listNotice.test(part.replace(/\s/g,'')));
      if (mark<0) continue;
      const lead=parts.slice(0,mark+1).join('').replace(/\s/g,'');
      const notice=listNotice.exec(lead);
      const initial=listedOffices(parts.slice(mark+1),notice[1]);
      if (!initial || /[?？]|나오셔서|발언해|질의|답변해|주시기바랍니다/u.test(lead)) continue;
      let k=i-1;
      if (k>=0 && /감사(?:의말씀을|를)?드립니다[.!。！]?$/u.test(words(rows[k])) &&
          !listHandoff.test(words(rows[k])) &&
          reliable(rows[k]) && reliable(announcement,rows[k])) k--;
      const host=rows[k], intro=listHost.exec(words(host));
      const invitation=rows[k-1], call=words(invitation);
      const called=intro && reliable(invitation) && reliable(host,invitation) && !uncertain(invitation) &&
        new RegExp(escapeRegExp(intro[2])+'님(?:나오셔서|나와서|(?:총괄)?(?:설명|보고|말씀)해)[^.!?。！？]{0,100}주(?:시기바랍니다|십시오|세요)[.!。！]?$','u').test(call);
      let rank=!listHandoff.test(lead) && intro && (intro[1] || called) && reliable(host) && reliable(rows[k+1],host) ? intro[3] : '';
      if ((rank || initial.length) && current.has(announcement)) ranks.set(announcement,rank);
      const departments=new Set(initial);
      let j=i+1;
      for (;j<rows.length && j<=i+10;j++) {
        const cue=rows[j];
        if (number(cue,'end')-number(announcement,'start')>75 || !reliable(cue,rows[j-1],true)) break;
        // The only multi-title exception is a whole cue made of name-first
        // list entries. It cannot relax uncertain() for any ordinary dialogue.
        const entries=listedOffices(textOf(cue).split(/[.!。！]/u).map(clean).filter(Boolean),notice[1]);
        if (!entries?.length) break;
        // A member on camera vetoes the presenter. The words are still a
        // roll call, so no listed officer may become a new speaker either.
        if (memberConflict(cue,rows[j-1])) rank='';
        for (const item of entries) departments.add(item);
        if (current.has(cue)) ranks.set(cue,rank);
      }
      // A short agenda enumeration needs fresh, explicit subject matter on
      // every cue. Never extend a report to an isolated courtesy or fragment.
      if (!rank || !called || !/총괄(?:설명|보고)/u.test(call) || departments.size<2 || rank!=='국장') continue;
      const department=intro[2].slice(0,-2);
      for (let n=0;n<3 && j+n<rows.length;n++) {
        const cue=rows[j+n], text=words(cue);
        const end=captureTime(cue.observedAt)+(number(cue,'end')-number(cue,'start'))*1000;
        if (!reliable(cue,rows[j+n-1]) || number(cue,'end')-number(host,'start')>105 ||
            cuts.some(t=>t>=captureTime(rows[j].observedAt) && t<end) ||
            /[?？]|(?:의원|위원|장)님|질의|답변|나오셔서|주시기바랍니다|안녕|저는|선포/u.test(text)) break;
        const topics=(text.match(/출연안|동의안|조례안|예산안|승인안|결산안/gu) || []).length;
        if (n===0) {
          // A vowel error on the bureau suffix is acceptable only with the
          // full department stem, the same onset/coda and several agenda items.
          const suffix=text.charCodeAt(department.length)-0xac00, bureau='국'.charCodeAt(0)-0xac00;
          const same=suffix===bureau || (department.length>=3 && Math.floor(suffix/588)===Math.floor(bureau/588) && suffix%28===bureau%28);
          if (topics<2 || !text.startsWith(department) || !same || !text.slice(department.length+1).startsWith('소관')) break;
        }
        if (n===1 && !(topics>=2 && [...departments].filter(d=>text.includes(d)).length>=2)) break;
        if (n===2 && !(topics && /총\d+건/u.test(text) && /제\d+조/u.test(text))) break;
        if (current.has(cue)) ranks.set(cue,rank);
      }
    }
    return ranks;
  }

  function registeredStaffIntro(meeting,cue,previous,ordered,gaps,observedName,mayUsePriorStaff) {
    const rows=meeting.registeredVodStaffRoster;
    if (!Array.isArray(rows) || rows.length!==1) return null;
    const row=rows[0];
    if (!row || row.basis!=='public-registered-vod' || row.candidateOnly!==true ||
        !/^[가-힣]{2,15}위원회$/.test(row.body||'') || !/^[가-힣]{2,4}$/.test(row.name||'') ||
        !policy.priorStaff.offices.includes(row.officialRole) || !/^[1-9]\d{0,7}$/.test(row.vodId||''))
      return null;
    const {body,name,vodId,sourceUrl,registeredOn,position}=row;
    if (!mayUsePriorStaff(cue,name)) return null;
    const scheduled=captureTime(meeting.scheduledAt);
    const liveDate=Number.isFinite(scheduled) ? new Date(scheduled+9*3600000).toISOString().slice(0,10) : '';
    const [first,recorded,registered,day,last]=[row.termStart,row.recordedOn,registeredOn,meeting.date||liveDate,row.termEnd].map(staffIsoDate);
    if (!(first<=recorded && recorded<=registered && registered<day && day<=last && day-recorded<=90*86400000) ||
        (meeting.date && liveDate && meeting.date!==liveDate) || [meeting.id,meeting.vodId,meeting.liveMeetingId].some(id=>String(id)===vodId) ||
        !Number.isFinite(position) || position<0 || position>=86400 ||
        sourceUrl!=='https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no='+vodId+'&position='+Math.floor(position) ||
        row.selfIntroduction!==body+' 담당 '+name+'입니다.' || (observedName && observedName!==name) ||
        (meeting.members || []).includes(name) || (meeting.staffRoster || []).some(item=>item?.name===name)) return null;
    const sitting=new RegExp('^(?:성남시의회)?(?:제\\d+회(?:(?:제\\d+차)?(?:정례회|임시회))?)?(?:제\\d+차)?'+body+
      '(?:\\[폐회중\\]|행정사무감사제\\d+일차)?$');
    const start=number(cue,'start'), end=number(cue,'end'), duration=end-start;
    if (!sitting.test(clean(meeting.title).replace(/\s/g,'')) || start<0 || gapTouches(cue,cue,gaps) ||
        !(duration>=policy.priorStaff.minCueSeconds && duration<=policy.priorStaff.maxCueSeconds) ||
        ordered.some(({cue:other})=>other!==cue && number(other,'start')<end && number(other,'end')>start)) return null;
    const intro=registeredStaffText(cue).replace(/^(?:안녕하십니까|안녕하세요)[,.!?。！？\s]+/,'')
      .replace(/^저는\s+/,'').replace(/[.!。！]$/,'').replace(/\s+/g,'');
    if (intro!==body+'담당'+name+'입니다') return null;
    const call=/^(?:다음은|그러면|이어서|먼저)?의회사무국([가-힣]{2,4})(주무관|전문위원)님?(?:나오셔서|나와서)보고해주시기바랍니다[.!。！]?$/
      .exec(registeredStaffText(previous).replace(/\s+/g,''));
    const hasCall=call && adjacent(previous,cue,gaps,8);
    if (hasCall && (call[1]!==name || call[2]!==row.officialRole)) return null;
    return {name,role:hasCall ? row.officialRole : '',confidence:'low',
      method:'현재 위원회 담당 자기소개와 앞서 등록된 방송 원음 대조 (원음 확인 필요)',
      evidence:hasCall ? [idOf(previous),idOf(cue)] : [idOf(cue)],
      registeredVodReference:{vodId,sourceUrl,registeredOn,position}};
  }
  function spokenOfficeMatches(spoken, role) {
    if (spoken===role) return true;
    return spoken.endsWith('사업소장') && role.endsWith('사업소장') && role.length===spoken.length &&
      [...role].filter((letter,index)=>letter!==spoken[index]).length===1;
  }
  function rosterStaffIntro(meeting, cue, observedName, mayUsePriorStaff=()=>true) {
    if (uncertain(cue)) return null;
    const text = textOf(cue);
    if (QUOTED.test(text)) return null;
    const match = text.match(/^(?:(?:안녕하십니까|안녕하세요|네|예|저는)[,.!?\s]+){0,3}([A-Za-z가-힣\s]{1,24})\s+([가-힣]{2,4})입니다[.!?\s]*$/);
    if (!match) return null;
    const spokenRole = match[1].replace(/\s/g,''), name = match[2];
    if ((meeting.members || []).map(clean).includes(name)) return null;
    const roster = Array.isArray(meeting.staffRoster) ? meeting.staffRoster : [];
    const matches = roster.filter(row => {
      if (!mayUsePriorStaff(cue,name) || (row?.candidateOnly && !historicalStaffIntro(meeting,row,cue,observedName))) return false;
      const role = clean(row?.role).replace(/\s/g,'');
      return row && clean(row.name) === name && row.source && (spokenOfficeMatches(spokenRole,role) ||
        (role.startsWith('성남문화재단') && role.slice('성남문화재단'.length) === spokenRole));
    });
    if (matches.length !== 1 || roster.filter(row => clean(row?.name) === name).length !== 1) return null;
    return {name,role:clean(matches[0].role),confidence:'low',
      method:matches[0].candidateOnly ? '현재 자기소개와 이전 위원회 담당 기록 대조 (원음 확인 필요)' :
        '명시적 자기소개와 공식 명부 직책·성명 대조 (원음 확인 필요)',evidence:[idOf(cue)]};
  }
  function splitStaffIntro(meeting, cue, previous, gaps, mayUseStaff) {
    if (!/^[가-힣]{2,4}입니다[.!]?$/.test(textOf(cue)) ||
        !adjacent(previous, cue, gaps, policy.splitIntroSeconds)) return null;
    const prefix = textOf(previous);
    if (!/^(?:(?:안녕하십니까|안녕하세요|저는)[,.!?\s]+)[가-힣\s]{1,24}$/.test(prefix)) return null;
    const joined = rosterStaffIntro(meeting, {...cue, text: prefix + ' ' + textOf(cue)}, undefined, mayUseStaff);
    return joined && {...joined, evidence: [idOf(previous), idOf(cue)],
      method: '연속된 두 자막의 자기소개와 공식 명부 직책·성명 대조 (원음 확인 필요)'};
  }
  function rosterAppointmentAnswer(meeting, cue, previous, candidate, gaps) {
    if (!previous || uncertain(cue) || uncertain(previous) || cue.flags?.includes('name') || QUOTED.test(textOf(cue))) return null;
    const q = textOf(previous), text = textOf(cue);
    const question = q.match(/^(사업소장|센터장|담당관|주무관|과장|국장|팀장|부장|소장)님\s*(?:그\s*자리에\s+오신\s*지\s+얼마나\s+되셨어요|언제\s+부임하셨습니까)[?？]$/);
    const answer = text.match(/^(?:지난\s*)?(\d{1,2})월\s*(\d{1,2})일(?:날|\s*자로)?\s*(?:발령받았습니다|부임했습니다)[.!]?$/);
    if (!question || !answer || !candidate || candidate.name || candidate.role !== question[1]) return null;
    if (!adjacent(previous, cue, gaps, policy.handoffSeconds)) return null;
    const date = cue.observedAt && new Date(cue.observedAt);
    if (!date || !Number.isFinite(date.getTime())) return null;
    const meetingDay = new Date(date.getTime() + 9 * 3600000).toISOString().slice(0,10);
    const expected = `${meetingDay.slice(0,4)}-${answer[1].padStart(2,'0')}-${answer[2].padStart(2,'0')}`;
    if (expected > meetingDay) return null;
    const roster = Array.isArray(meeting.staffRoster) ? meeting.staffRoster : [];
    const matches = roster.filter(row => row?.source && clean(row.role).replace(/\s/g,'').endsWith(question[1]) && row.appointedOn === expected);
    if (matches.length !== 1 || roster.filter(row => clean(row?.name) === clean(matches[0].name)).length !== 1) return null;
    return {name:clean(matches[0].name),role:clean(matches[0].role),confidence:'low',method:'직전 직책 질문·발령 답변과 공식 명부 인사일 대조 (원음 확인 필요)',evidence:[idOf(previous),idOf(cue)]};
  }
  function petitionPresentation(meeting, ordered, i, gaps, visible) {
    const cue=ordered[i].cue, words=registeredStaffText(cue).replace(/\s/g,'');
    if (!clean(meeting.title).includes('위원회') || !words.includes('제안설명')) return null;
    const prior=i ? registeredStaffText(ordered[i-1].cue).replace(/\s/g,'') : '';
    const split=/^청원에(?:대하여|대해(?:서)?)제안설명(?:을)?드리겠습니다[.!].{2,55}서명청원한$/.test(prior) &&
      adjacent(ordered[i-1].cue,cue,gaps,policy.petition.splitSeconds);
    const replyStart=split ? i-1 : i;
    const full=split ? prior+words : words;
    const explanation=full.replace(/^(?:안녕하십니까|안녕하세요|네|예)[,.!?。！？]+/,'');
    if (!/^(?:본의원은|본청원은|청원에대(?:해서|하여|해))/.test(explanation) ||
        !/청원에(?:대하여|대해(?:서)?)제안설명(?:을)?드리겠습니다(?:[.!]?|[.!]본청원은[가-힣A-Za-z0-9]{2,70}[.]?)$/.test(explanation) ||
        /[?？]|대리|대신|대독|인용|질의|집행부|검토의견/.test(explanation)) return null;
    // Allow one short greeting which starts the same petition. Never skip an unrelated turn.
    const greeting=/^(?:안녕하십니까|안녕하세요)[?.!,。！？]?(?:본청원(?:은|에)?[가-힣]?[.]{0,3})?$/;
    const introduction=replyStart ? registeredStaffText(ordered[replyStart-1].cue).replace(/\s/g,'') : '';
    const callIndex=greeting.test(introduction) ? replyStart-2 : replyStart-1;
    if (callIndex<1) return null;
    const sequence=ordered.slice(callIndex-1,i+1).map(item=>item.cue);
    if (number(cue,'end')-number(sequence[0],'start')>policy.petition.maxSeconds) return null;
    const call=/^(?:그러면|다음은)?([가-힣]{2,4})(?:의원|위원)님(?:나오셔서|나와서)제안설명(?:을)?해주시기바랍니다[.!]?$/
      .exec(registeredStaffText(sequence[1]).replace(/\s/g,''));
    if (!call || !uniqueMember(meeting,call[1])) return null;
    const name=call[1];
    const agenda=registeredStaffText(sequence[0]);
    const introduced=new RegExp(escapeRegExp(name)+'\\s*(?:의원|위원)님께서\\s*(?:발의|발휘|소개)한\\s+(.{5,100}?)\\s*청원을\\s*상[정장]합니다[.!]?$').exec(agenda);
    if (!introduced || /(?:대신|대리|대독|인용)/.test(agenda)) return null;
    for (let j=0;j<sequence.length;j++) {
      const current=sequence[j], prior=sequence[j-1];
      if (hasOtherMember(current,meeting,name) || (j>=2 && visible.has(idOf(current)) && visible.get(idOf(current))!==name)) return null;
      if (j===0) continue;
      const elapsed=(captureTime(current.observedAt)-captureTime(prior.observedAt))/1000;
      if (!Number.isFinite(elapsed) || Math.abs(elapsed-(number(current,'start')-number(prior,'start')))>policy.acousticMaxClockDriftSeconds ||
          !adjacent(prior,current,gaps,j===2 ? policy.petition.podiumWaitSeconds : policy.petition.maxPauseSeconds)) return null;
    }
    const topics=[...new Set((introduced[1].match(/[가-힣A-Za-z0-9]+/g) || [])
      .map(word=>word.replace(/(?:에관한|에대한|에서|의|에)$/,''))
      .filter(word=>word.length>=3 && !policy.petition.commonWords.includes(word)))];
    if (topics.length<2 || !topics.some(word=>word.length>=4) || topics.join('').length<policy.petition.minTopicLength ||
        !topics.every(word=>explanation.includes(word))) return null;
    return {name,role:'의원',confidence:'low',method:'청원 상정·의원 호명과 같은 청원명의 제안설명 대조 (원음 확인 필요)',
      evidence:sequence.map(idOf)};
  }
  function oathSignature(meeting, ordered, i, gaps, visibleName) {
    const cue=ordered[i].cue, signature=registeredStaffText(cue);
    const ending=/^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s+성남시\s+([가-힣A-Za-z ]{2,25})\s+([가-힣]{2,4})[.]?$/.exec(signature);
    if (!ending || i<2 || !(meeting.label+' '+meeting.title).includes('행정사무감사') ||
        (cue.flags || []).includes('name')) return null;
    const [,year,month,day,office,name]=ending;
    const date=year+'-'+month.padStart(2,'0')+'-'+day.padStart(2,'0');
    const recorded=captureTime(cue.observedAt), planned=captureTime(meeting.scheduledAt);
    if (!Number.isFinite(recorded) || !Number.isFinite(planned) || (visibleName && visibleName!==name) ||
        [recorded,planned].some(t=>new Date(t+9*3600000).toISOString().slice(0,10)!==date) ||
        (meeting.members || []).includes(name)) return null;
    const roster=(meeting.staffRoster || []).filter(row=>row?.name===name);
    if (roster.length!==1) return null;
    const row=roster[0], role=office.replace(/\s/g,'');
    if (row.candidateOnly || clean(row.role).replace(/\s/g,'')!==role ||
        !/^https:\/\/www\.sncouncil\.go\.kr\/record\/recordView\.do\?key=[a-f0-9]+$/.test(row.source || '') ||
        !(staffIsoDate(row.appointedOn)<=staffIsoDate(date))) return null;
    const compact=other=>registeredStaffText(other).replace(/\s/g,'');
    const last=ordered[i-1].cue, lastWords=compact(last);
    if (!/선서합니다[.!]?$/.test(lastWords)) return null;
    const firstIndex=lastWords.startsWith('선서본인은') ? i-1 : i-2;
    if (firstIndex<1) return null;
    const evidence=ordered.slice(firstIndex-1,i+1).map(item=>item.cue);
    const oath=evidence.slice(1,-1).map(compact).join('');
    if (!oath.startsWith('선서본인은') || !oath.includes('행정사무감사') || !oath.includes('거짓없이') ||
        evidence.some(other=>(other.flags || []).some(flag=>flag!=='number'))) return null;
    const call=new RegExp('^(?:그러면|다음은)?'+escapeRegExp(name)+
      '([가-힣A-Za-z]{2,20}?)님(?:과각과장님)?(?:께서는|은|는)?(?:앞으로)?나오셔서선서(?:를)?(?:하여|해)주시기바랍니다[.!]?$').exec(compact(evidence[0]));
    if (!call || !spokenOfficeMatches(call[1],role)) return null;
    for (let j=1;j<evidence.length;j++) {
      const prior=evidence[j-1], current=evidence[j];
      const drift=(captureTime(current.observedAt)-captureTime(prior.observedAt))/1000-
        (number(current,'start')-number(prior,'start'));
      if (!Number.isFinite(drift) || Math.abs(drift)>policy.acousticMaxClockDriftSeconds ||
          !adjacent(prior,current,gaps,j===1 ? policy.oath.podiumWaitSeconds : policy.oath.maxPauseSeconds)) return null;
    }
    if (number(cue,'end')-number(evidence[0],'start')>policy.oath.maxSeconds ||
        ordered.some(item=>item.cue!==cue && number(item.cue,'start')<number(cue,'end') &&
          number(item.cue,'end')>number(cue,'start'))) return null;
    return {name,role:row.role,confidence:'low',basis:'oath-signature',method:'감사 선서 직후 날짜·직책·서명 낭독과 공식 명부 대조 (원음 확인 필요)',
      evidence:evidence.map(idOf)};
  }
  function memberIntro(cue,meeting,previous) {
    const text=textOf(cue);
    if (!text||QUOTED.test(text)) return null;
    const spoken = spokenMember(text);
    if (spoken && uniqueMember(meeting, spoken)) {
      const name = spoken;
      const evidence=[idOf(cue)];
      const call=new RegExp(escapeRegExp(name)+'\\s*(?:의원|위원)님?\\s*(?:질의|질문|발언|말씀)');
      if (previous && call.test(textOf(previous))) evidence.unshift(idOf(previous));
      return {name,role:ROLE_MEDIUM,confidence:cue.flags?.includes('name')?'low':'medium',method:evidence.length>1?'직접 호명 뒤 동일 의원 자기소개 (원음 확인 필요)':'명부 의원의 명시적 자기소개 (원음 확인 필요)',evidence};
    }
    return null;
  }
  function uniqueMember(meeting, name) {
    return (meeting.members || []).filter(member => clean(member) === name).length === 1 &&
      !staffConflict(meeting,name);
  }
  function addressedMemberIntro(cue, meeting) {
    const text=textOf(cue);
    if (uncertain(cue) || cue.flags?.includes('name') || QUOTED.test(text)) return null;
    const match=text.match(/^(?:(?:네|예|안녕하세요|안녕하십니까)[,.!?\s]+){0,2}(?:과장|국장|소장|팀장|센터장|담당관)님[,.\s]+([가-힣]{2,4})입니다[.!?](?:\s|$)/);
    if (!match) return null;
    const name=match[1], members=Array.isArray(meeting.members) ? meeting.members.map(clean) : [];
    if (members.filter(value=>value===name).length!==1 || staffConflict(meeting,name)) return null;
    const rest=text.slice(match[0].length);
    if (/(?:의원|위원|과장|국장|소장|팀장|센터장|담당관)\s*[가-힣]{2,4}입니다|[가-힣]{2,4}\s*(?:의원|위원|과장|국장|소장)입니다|라고\s*(?:말|소개|했)/.test(rest)) return null;
    return {name,role:'의원',confidence:'low',method:'직책 호칭 뒤 이름 자기소개와 회의 의원 명부 대조 (원음 확인 필요)',evidence:[idOf(cue)]};
  }
  function calledMemberIntro(cue, previous, meeting, gaps) {
    if (!previous || uncertain(cue) || uncertain(previous)) return null;
    const text=textOf(cue), call=textOf(previous);
    if (QUOTED.test(text) || QUOTED.test(call)) return null;
    const intro=text.match(/^(?:(?:네|예|안녕하세요|안녕하십니까|저는)[,.!?\s]+){0,3}([가-힣]{2,4})입니다[.!?\s]*$/);
    if (!intro) return null;
    const name=intro[1], members=Array.isArray(meeting.members) ? meeting.members.map(clean) : [];
    if (members.filter(value=>value===name).length!==1 || staffConflict(meeting,name)) return null;
    const callPattern=new RegExp('^(?:(?:네|예|다음은)[,.!?\\s]+){0,2}'+escapeRegExp(name)+'\\s*(?:의원|위원)님[,\\s]*(?:말씀|질의|질문|발언)\\s*(?:해\\s*(?:주십시오|주시기\\s*바랍니다|주세요)|하시기\\s*바랍니다)[.!?\\s]*$');
    if (!callPattern.test(call) || !adjacent(previous, cue, gaps, policy.calledIntroSeconds)) return null;
    return {name,role:'의원',confidence:'low',method:'명부 의원 호명 직후 같은 이름 자기소개 (원음 확인 필요)',evidence:[idOf(previous),idOf(cue)]};
  }
  // A direct question about somebody's identity can also elicit “이름입니다”.
  // Only a floor invitation immediately followed by a roster name can seed a turn.
  function openFloorIntroduction(meeting, previous, cue, gaps) {
    if (!previous || !adjacent(previous, cue, gaps, policy.calledIntroSeconds)) return null;
    const invitation = textOf(previous), reply = textOf(cue);
    if (QUOTED.test(invitation) || QUOTED.test(reply) || cue.flags?.includes('name')) return null;
    const lastSentence = invitation.split(/[.!。！]/).map(clean).filter(Boolean).at(-1) || '';
    const invite = /^(?:(?:네|예|또|다음|혹시|그럼|그러면)[,\s]*)*(?:(?:더\s*)?질의(?:하실|하시는)\s*(?:의원|위원)님(?:들)?|다른\s*(?:의원|위원)님(?:들)?)(?:은|는|이)?\s*(?:더\s*)?(?:없으(?:십니까|시죠)|(?:안\s*)?계(?:십니까|시죠)|있으십니까)[?？.!\s]*$/;
    if (!invite.test(lastSentence)) return null;
    const answer = reply.match(/^(?:(?:네|예|안녕하십니까|안녕하세요|짧게|저는)[,.!?\s]+){0,2}([가-힣]{2,4})입니다[.!\s]*$/);
    if (!answer || !uniqueMember(meeting, answer[1])) return null;
    return {name:answer[1],role:'의원',confidence:'low',method:'질의 신청 직후 밝힌 본인 이름과 회의 명부 대조',evidence:[idOf(previous),idOf(cue)]};
  }
  function roleTurn(cue,previous,byId,gaps,meeting) {
    const text=textOf(cue);
    if (!text||uncertain(cue)||hasOtherMember(cue,meeting,'')) return null;
    const words=text.replace(/\s/g,'');
    const assurance=/^(?:(?:그?지금까지|지금|그런데|그러면|저기|저|우리|아니|그리고)[,.]?){0,3}(?:과장|국장|소장|팀장|센터장|담당관)님[,.]?(?:저(?:한테|에게)|위원회에)(?:하신|해주신|주신)말씀[가-힣0-9]{1,50}(?:장담|확답)(?:하실|할)수있(?:어요|습니까|나요|으세요)[?.!？]?$/;
    const asksForAssurance=assurance.test(words) && !/저는|제가|라고|대신|["“”‘’]/.test(words) &&
      registeredStaffText(cue)===text;
    if (asksForAssurance || (ADDRESSED_TITLE.test(text)&&CLEAR_QUESTION.test(text))) {
      return {name:'',role:'질의자',confidence:'low',method:'직책을 호칭하고 질문한 cue (실명 미확인)',evidence:[idOf(cue)]};
    }
    if (!ANSWER_SELF.test(text)) return null;
    if (previous&&ADDRESSED_TITLE.test(textOf(previous))&&CLEAR_QUESTION.test(textOf(previous))) {
      if (adjacent(previous, cue, gaps, policy.handoffSeconds)) {
        const role=(textOf(previous).match(ADDRESSED_TITLE)||[])[0]?.replace(/님$/,'');
        if (role) return {name:'',role,confidence:'low',method:'직책을 호칭한 질문 뒤 바로 이어진 답변 cue (실명 미확인)',evidence:[idOf(previous),idOf(cue)]};
      }
    }
    return {name:'',role:'답변자',confidence:'low',method:'의원님의 말씀을 지칭하고 제가 답변하는 cue (실명 미확인)',evidence:[idOf(cue)]};
  }
  function validate(candidate,id,byId,previous,gaps,meeting) {
    const cue=byId.get(id);
    if (!candidate||!cue||uncertain(cue)||!textOf(cue)||QUOTED.test(textOf(cue))) return null;
    const evidence=[...new Set((candidate.evidence||[]).map(String))].filter(key=>byId.has(key));
    if (!evidence.includes(id)) evidence.push(id);
    if (evidence.some(key=>uncertain(byId.get(key)))) return null;
    const name=clean(candidate.name);
    if (name && !uniqueMember(meeting, name)) return null;
    if (evidence.length>1) {
      const source=byId.get(evidence[0]);
      if (source!==previous || !adjacent(source,cue,gaps,policy.handoffSeconds)) return null;
      if (name && meeting.staffLabelsOnly===true && source.capture==='player' && clean(source.rawText) &&
          textOf(source)!==clean(source.rawText) && TURN_CALL_RE.test(textOf(source))) return null;
      if (ANSWER_TO_OTHER.test(textOf(source))) return null;
      if (name && hasOtherMember(cue,meeting,name)) return null;
    }
    else if (name && hasOtherMember(cue,meeting,name)) return null;
    return {name,role:clean(candidate.role),confidence:['high','medium'].includes(candidate.confidence)?candidate.confidence:'low',method:clean(candidate.method),evidence};
  }
  function crossesVisualBoundary(boundaries,from,to) {
    return boundaries.some(time=>time>Math.min(from,to)&&time<=Math.max(from,to));
  }
  function visibleNames(meeting,cues,observations,gaps,boundaries=[]) {
    if (!nameplateReview?.observations||!Array.isArray(observations)||!observations.length) return new Map();
    try {
      const rows=nameplateReview.observations(meeting,{cues,gaps},{meetingId:String(meeting.id),observations});
      const cueTimes=boundaries.length ? new Map(cues.map(cue=>[String(cue.id),captureTime(cue.observedAt)])) : null;
      return new Map(rows.filter(row=>row.cueId&&row.names?.length===1 &&
        (!cueTimes || !crossesVisualBoundary(boundaries,cueTimes.get(String(row.cueId)),row.time)))
        .map(row=>[String(row.cueId),row.names[0]]));
    } catch (_) { return new Map(); }
  }
  // A roster name and an audible question/answer are separate evidence. A seat in
  // a split screen can corroborate the questioner, but never identifies a reply.
  const SELF_NAME = /^(?:(?:네|예|안녕하십니까|안녕하세요|저는|[가-힣]{1,8}님)[,.!?\s]+){0,3}([가-힣]{2,4})\s*(?:의원|위원)입니다(?:[.!,?\s]|$)/;
  // A courtesy or first-person opening can be a sentence of its own before the introduction.
  const INTRO_LEAD = /^(?:(?:네|예)[,\s]+)?(?:(?:[가-힣]{1,8}님\s+)?(?:수고하십니다|고생\s*많으십니다)|제가\s+(?:간단히\s+)?(?:준비했습니다|말씀드리겠습니다))\s*[.!。]\s*/;
  function spokenMember(text) { return text.replace(INTRO_LEAD, '').match(SELF_NAME)?.[1]; }
  const TITLED = /(센터장|담당관|주무관|과장|국장|팀장|부장|소장)님/g;
  const QUESTION = /(?:아닙니까|맞습니까|있습니까|없습니까|아시나요|아십니까|인가요|아닌가요|했나요|되나요|되셨어요|계시죠|지요|이죠|신가요|주실래요|(?:과장|국장|소장|팀장)님이세요)[?？.\s]*$/;
  const EXPLICIT_QUESTION = /(?:습니까|입니까|딥니까|아시나요|아닌가요|했나요|되나요|있나요|없나요|건가요|거예요|되셨어요|신가요|아니에요|어떠세요)[?？]$|(?:언제|어디|어떻|어떠|어떻게|왜|뭐가|무엇|얼마|누가|몇|어느).{0,65}(?:어요|아요|해요|돼요|세요)[?？]$/;
  const AUDIT_QUESTION = /(?:질의|질문)(?:를|을)?\s*드리겠습니다[.\s]*$|^(?:네[,.]?\s*)?제가\s*(?:여쭤볼게요|질문드리겠습니다|질의하겠습니다)[.!\s]/;
  const RESPONSE = /^(?:(?:네|예)[,.!\s]*(?:맞습니다|그렇습니다|들었습니다|알겠습니다|의원님|위원님|그 부분은)|(?:(?:최근|현재)(?:에는|는)\s*)?(?:있습니다|없습니다)[.!\s]*$|(?:지난|작년|올해|오는|내년|\d).{0,70}(?:발령받았습니다|부임했습니다|알고 있습니다)|그(?:건|것은)\s*아닙니다|아직까지는\s*(?:안|못)|저희(?:가|는|도)\s)/;
  const TRANSFER = /(?:다음.{0,16}(?:위원|의원)|(?:위원|의원)님.{0,12}질의해\s*주|보충\s*질의하실|질의를?\s*(?:마치|마치겠)|(?:정회|산회|감사\s*중지)를?\s*(?:선포|선언))/;
  function nearRosterName(a,b) {
    if (a.length!==3 || b.length!==3 || a[0]!==b[0] || a===b) return false;
    const one=a.normalize('NFD'),two=b.normalize('NFD');
    return one.length===two.length && [...one].filter((ch,i)=>ch!==two[i]).length===1;
  }
  function dialogueTurns(meeting,ordered,result,observations,gaps,boundaries=[]) {
    const roster=Array.isArray(meeting.members)?meeting.members:[];
    const personal=Array.isArray(observations) && observations.some(row=>row?.personalPlate===true);
    const plates=(Array.isArray(observations)?observations:[]).filter(row=>row && row.boundary!==true)
      .map(row=>({time:captureTime(row.capturedAt),names:row.matchedMembers}))
      .filter(p=>Number.isFinite(p.time)&&Array.isArray(p.names)).sort((a,b)=>a.time-b.time);
    const interjection = /위원장님|잠깐만요|제가\s*(?:한\s*말씀|끼어)/;
    let floor=null, lastQuestion=null, prior=null;
    for (const [idx,{cue,id}] of ordered.entries()) {
      const t=textOf(cue),at=captureTime(cue.observedAt), start=number(cue,'start');
      if (!Number.isFinite(at)) floor=null;
      const interrupted=prior && !adjacent(prior,cue,gaps,policy.dialogueBreakSeconds);
      const delta=prior?start-number(prior,'end'):Infinity;
      const lifetime=personal || cue.capture==='player' || cue.capture==='tab' ? policy.turnBreakSeconds*1000 : policy.floorLifetimeMs;
      if (interrupted || TRANSFER.test(t) || (floor && (at < floor.at || at-floor.at>lifetime || hasOtherMember(cue,meeting,floor.name)))) { floor=null; lastQuestion=null; }
      const previous=prior; prior=cue;
      if (uncertain(cue)||QUOTED.test(t)||interjection.test(t)||TRANSFER.test(t)) { floor=null; lastQuestion=null; continue; }
      const spoken=spokenMember(t);
      const beforeLast=lastQuestion; lastQuestion=null;
      // If ASR itself flags a staff name, use the spoken office title until the
      // official's name can be checked independently.
      const staff=t.match(/^(?:(?:네|예|안녕하십니까)[,.!\s]+)?([가-힣]{1,10}(?:과장|국장|팀장|소장|담당관|주무관))\s+[가-힣]{2,4}입니다(?:[.!,?\s]|$)/);
      if (staff && cue.flags?.includes('name')) {
        result[id]={name:'',role:staff[1],confidence:'low',method:'직책 자기소개. 인식한 실명은 확인 필요',evidence:[id]};
        continue;
      }
      if (spoken) {
        floor=null;
        const exact=roster.includes(spoken);
        const matches=exact?[spoken]:roster.filter(name=>nearRosterName(spoken,name));
        if (matches.length!==1 || !uniqueMember(meeting,matches[0])) continue;
        const name=matches[0];
        let nextTurn=Infinity;
        for (let j=idx+1;j<ordered.length;j++) {
          const future=ordered[j].cue, when=captureTime(future.observedAt);
          if (!Number.isFinite(when)||when-at>policy.plateSearchMs) break;
          if (TRANSFER.test(textOf(future))||spokenMember(textOf(future))||
              !adjacent(ordered[j-1].cue,future,gaps,policy.dialogueBreakSeconds)) { nextTurn=when; break; }
        }
        // A seat alone cannot identify a voice. For a close phonetic match in an
        // explicit introduction, accept one close reading or two independent ones.
        const near=plates.filter(p=>p.time >= at-policy.plateNearIntroMs && p.time-at<=policy.plateSearchMs && p.time<nextTurn &&
          !crossesVisualBoundary(boundaries,at,p.time) &&
          !gaps.some(g=>captureTime(g.start)<Math.max(at,p.time) && (g.end==null || captureTime(g.end)>Math.min(at,p.time))));
        const unique=near.every(p=>p.names.length===1&&p.names[0]===name);
        const repeated=unique&&near.length>1&&near.at(-1).time-near[0].time>=policy.independentPlateMs;
        const close=unique && near.some(p=>Math.abs(p.time-at)<=policy.plateNearIntroMs);
        if (exact || repeated || close) {
          if (Number.isFinite(at)) floor={name,id,at};
          if (!result[id]) result[id]={name,role:'의원',confidence:exact?'medium':'low',method:exact?'명부 이름과 자기소개 일치':'자기소개에서 ‘'+spoken+'’로 인식. 위원회 명부와 '+(repeated?'인접 시간대 반복 판독':'자기소개 전후 15초 내 판독')+' 명패 ‘'+name+'’를 대조한 추정',evidence:[id]};
        } else if (!result[id]) result[id]={name:'',role:'의원',confidence:'low',method:'의원 자기소개. 인식한 이름과 명부가 달라 실명 보류',evidence:[id]};
        lastQuestion={id,role:'',intro:true};
        continue;
      }
      const titles=[...t.matchAll(TITLED)].map(match=>match[1]);
      const address=titles.at(-1)||'';
      const explicit=EXPLICIT_QUESTION.test(t);
      const question=explicit||QUESTION.test(t)||AUDIT_QUESTION.test(t);
      if (question && (explicit||address||floor) && !/(?:의원|위원)님/.test(t) && !/(?:라고|라며|냐고).{0,12}(?:묻|말|물)/.test(t)) {
        const seen=floor && !crossesVisualBoundary(boundaries,floor.at,at)
          ? plates.filter(p=>p.time<=at && at-p.time<=policy.plateBeforeQuestionMs && p.time>=floor.at-policy.plateNearIntroMs &&
            !crossesVisualBoundary(boundaries,at,p.time)) : [];
        const matches=seen.length && seen.every(p=>p.names.length===1&&p.names[0]===floor.name);
        if (!result[id]||result[id].role==='질의자') {
          const named=Boolean(floor && matches && !hasOtherMember(cue,meeting,floor.name));
          result[id]={name:named?floor.name:'',role:named?'의원':'질의자',confidence:'low',
            method:named?'앞선 자기소개, 같은 이름의 명패 관측, 담당자에게 이어지는 질의 표현':'질문 종결 또는 담당자 호칭이 있는 질의 표현. 실명 미확인',
            evidence:named?[floor.id,id]:[id]};
        }
        lastQuestion={id,role:address,intro:false};
        continue;
      }
      if (!result[id] && previous && !interrupted && beforeLast && delta>=0 && delta<=policy.responseSeconds && RESPONSE.test(t) &&
          !t.includes('?') && (!beforeLast.intro || /(?:위원|의원)님/.test(t))) {
        result[id]={name:'',role:beforeLast.role||'답변자',confidence:'low',
          method:'직전 질의 또는 자기소개에 바로 이어진 응답 표현. 실명 미확인',evidence:[beforeLast.id,id]};
      }
    }
  }
  const acousticStops = /["“”‘’「」『』]|(?:라며|라고|다고)\s*(?:하셨|했|소개|말씀|전했|답했|말했|읽)|[?？.!。！]\s*(?:네|예|아니요|아닙니다)(?:[\s,.!？?]|$)|위원장님|잠깐만요|수고하셨습니다|답변해\s*주|질의해\s*주/;
  const acousticBadFlags = new Set(['uncertain','mixed','overlap','interrupted','audio_gap','invalid_time_value']);
  function acousticCue(cue, gaps,profile) {
    const duration=number(cue,'end')-number(cue,'start');
    return !uncertain(cue) && Array.isArray(cue.flags) && !cue.flags.some(f=>acousticBadFlags.has(f)) &&
      typeof cue.rawText==='string' && cue.rawText===cue.text && Number.isFinite(captureTime(cue.observedAt)) &&
      duration>=profile.minSeconds-0.001 && duration<=15.001 && !gapTouches(cue,cue,gaps) &&
      !acousticStops.test(textOf(cue)) && !QUOTED.test(textOf(cue)) && !TRANSFER.test(textOf(cue));
  }
  function introducedQuestions(meeting,ordered,result,gaps,visible) {
    const titles=new Set(['과장','국장','소장','팀장','실장','센터장','담당관','공보관','감사관','대표이사',
      ...(meeting.staffRoster || []).map(row=>clean(row.role).replace(/\s/g,''))]);
    const isQuestion=text=>EXPLICIT_QUESTION.test(text) || AUDIT_QUESTION.test(text) || /(?:십니까|신가요|맞으세요|계세요)[?？]$/.test(text);
    function address(cue) {
      const m=/^(?:(?:네|예)[,\s]+)?([A-Za-z가-힣]{1,16})님(?=[은는,.\s])/.exec(textOf(cue));
      return m && titles.has(m[1]) ? m[1] : '';
    }
    function eligible(cue,identity) {
      const prior=result[idOf(cue)],seen=visible.get(idOf(cue)),text=textOf(cue);
      return !uncertain(cue) && !(cue.flags || []).some(flag=>acousticBadFlags.has(flag)) &&
        !QUOTED.test(text) && !ANSWER_TO_OTHER.test(text) && !TRANSFER.test(text) &&
        !/의원님|위원님|대신|답변드리|잠깐만|그분이|라고\s*(?:묻|물|말)/.test(text) &&
        !hasOtherMember(cue,meeting,identity.name) && (!seen || seen===identity.name) &&
        (!prior || prior.name===identity.name || (!prior.name && prior.role==='질의자'));
    }
    for (let i=1;i<ordered.length;i++) {
      const intro=ordered[i-1].cue, first=ordered[i].cue, identity=result[idOf(intro)];
      if (!identity?.name || spokenMember(textOf(intro))!==identity.name || !uniqueMember(meeting,identity.name) ||
          (visible.has(idOf(intro)) && visible.get(idOf(intro))!==identity.name) ||
          (intro.flags || []).some(flag=>acousticBadFlags.has(flag)) ||
          !adjacent(intro,first,gaps,policy.continuationSeconds) || !eligible(first,identity)) continue;
      const title=address(first), text=textOf(first);
      if (!title || !/(?:저희가|저희는|저는|제가|여쭤|질의드|질문드)/.test(text) ||
          (text.match(/[가-힣]/g) || []).length<policy.introducedQuestionMinLetters) continue;
      const evidence=[idOf(intro),idOf(first)];
      let question=null;
      if (!isQuestion(text)) {
        question=ordered[i+1]?.cue;
        if (!question || !/(?:는데|인데|던데|거든요)[,.…\s]*$/.test(text) ||
            !adjacent(first,question,gaps,policy.continuationSeconds) || !eligible(question,identity) ||
            number(question,'end')-number(first,'start')>policy.introducedQuestionMaxSpanSeconds ||
            !new RegExp('^(?:지금\\s+)?(?:그\\s+)?'+escapeRegExp(title)+'님(?:은|는|이|께서는|[,.\\s])').test(textOf(question)) ||
            !isQuestion(textOf(question))) continue;
        evidence.push(idOf(question));
      }
      const method='실명 자기소개 직후 같은 직책을 부르며 이어진 질의 (원음 확인 필요)';
      for (const cue of question ? [first,question] : [first])
        if (!result[idOf(cue)]?.name) result[idOf(cue)]={name:identity.name,role:'의원',confidence:'low',method,evidence};
    }
  }
  function districtIntroPattern() {
    const {districts,dongs,numberedDongs,parties}=policy.districtIntro;
    const places=[...districts,...dongs].map(escapeRegExp);
    for (const [stem,digits] of Object.entries(numberedDongs)) {
      const number='['+digits+']';
      places.push(escapeRegExp(stem)+'\\s*'+number+'\\s*(?:동|지\\s*'+number+'\\s*등)');
    }
    const place='(?:'+places.join('|')+')';
    const separator='(?:\\s*[,·ㆍ]\\s*|(?:과|와)\\s*|\\s+및\\s+|\\s+)';
    const party=parties.map(label=>[...label].map(escapeRegExp).join('\\s*')).join('|');
    return new RegExp('^(?:(?:안녕하십니까|안녕하세요)[,.!?。！？\\s]+)?(?:저는\\s+)?(?:성남시\\s+)?'+
      place+'(?:'+separator+place+'){0,2}(?:을|를)\\s+지역구로\\s+(?:하는|둔)\\s+(?:(?:'+party+')\\s+)?'+
      '([가-힣]{2,4})\\s*(?:의원|위원)\\s*입니다[.!。！]?$');
  }
  const districtPattern=districtIntroPattern();
  function districtIntro(meeting,cue) {
    const text=textOf(cue);
    if (!text || text.length>110 || uncertain(cue) || (cue.flags || []).some(flag=>acousticBadFlags.has(flag)) ||
        (cue.rawText!=null && clean(cue.rawText)!==text) || QUOTED.test(text)) return null;
    const name=districtPattern.exec(text)?.[1];
    if (!name || !uniqueMember(meeting,name) || hasOtherMember(cue,meeting,name)) return null;
    return {name,role:'의원',confidence:'low',method:'지역구를 밝힌 자기소개와 회의 명부 실명 대조 (원음 확인 필요)',evidence:[idOf(cue)]};
  }
  const districtIntroShape=/지역구로.{0,45}(?:의원|위원)\s*입니다/;
  function acousticSeed(meeting,cue,mayUsePriorStaff=()=>true) {
    const district=districtIntro(meeting,cue);
    if (district) return {name:district.name,role:district.role};
    const text=textOf(cue);
    const match=/^(?:(?:안녕하십니까|안녕하세요|네|예)[,.!?。！？\s]+){0,2}(?:저는\s+)?([A-Za-z가-힣 ]{3,36})\s*입니다(?=$|[.!。！])/.exec(text);
    if (!match) return null;
    const spoken=match[1].replace(/\s/g,''), rest=text.slice(match[0].length);
    if (/(?:[가-힣]{2,4}\s*(?:의원|위원|과장|국장|주무관)|(?:의원|위원|과장|국장|주무관)\s+[가-힣]{2,4})\s*입니다/.test(rest)) return null;
    const names=[];
    for (const name of meeting.members || []) {
      if (uniqueMember(meeting,name) && [name+'의원',name+'위원','의원'+name,'위원'+name].includes(spoken))
        names.push({name,role:'의원'});
    }
    const staff=meeting.staffRoster || [];
    for (const row of staff) {
      const name=clean(row?.name), role=clean(row?.role), title=role.replace(/\s/g,'');
      if (!/^[가-힣]{2,4}$/.test(name) || !title || (meeting.members || []).includes(name) ||
          staff.filter(r=>clean(r?.name)===name).length!==1 ||
          !/^https:\/\/www\.sncouncil\.go\.kr\/record\/recordView\.do\?key=[a-f0-9]+$/.test(row.source || '')) continue;
      if (!mayUsePriorStaff(cue,name) || (row.candidateOnly && !historicalStaffIntro(meeting,row,cue))) continue;
      if ([title+name,name+title].includes(spoken)) names.push({name,role});
    }
    return names.length===1 ? names[0] : null;
  }
  function acousticProof(value,continuation) {
    const keys=continuation?['policy','sessionId','anchorId','previousId']:['policy','sessionId'];
    return value && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===keys.length &&
      keys.every(key=>Object.hasOwn(value,key)) && typeof value.sessionId==='string' && /^[a-f0-9]{32}$/.test(value.sessionId) &&
      typeof value.policy==='string' && Object.hasOwn(policy.acousticProfiles,value.policy) && (!continuation || [value.anchorId,value.previousId].every(id=>typeof id==='string' && safeId(id) && id.length<=100));
  }
  function acousticTurns(meeting,ordered,result,gaps,visible,mayUsePriorStaff) {
    let active=null;
    for (const {id,cue} of ordered) {
      const proof=cue.audioAnchor || cue.audioContinuation;
      if (!acousticProof(proof,!cue.audioAnchor) || (cue.audioAnchor && cue.audioContinuation)) { active=null; continue; }
      const profile=policy.acousticProfiles[proof.policy];
      if (!acousticCue(cue,gaps,profile)) { active=null; continue; }
      const existing=result[id], observedName=visible.get(id);
      if (cue.audioAnchor) {
        active=null;

        const identity=acousticSeed(meeting,cue,mayUsePriorStaff);
        if (!identity || (existing?.name && existing.name!==identity.name) || (observedName && observedName!==identity.name)) continue;
        if (!existing?.name) result[id]={...identity,confidence:'low',method:'자기소개와 회의 명부 대조 (원음 확인 필요)',evidence:[id]};
        active={...identity,policy:proof.policy,sessionId:proof.sessionId,anchorId:id,anchorStart:number(cue,'start'),previous:cue};
        continue;
      }
      const text=textOf(cue), words=text.split(/\s+/).length, letters=(text.match(/[가-힣]/g) || []).length;
      const short=number(cue,'end')-number(cue,'start')<profile.shortBelowSeconds;
      const substantive=short ? letters>=profile.shortMinLetters && words>=profile.shortMinWords &&
        !/^(?:네|예|아니요)[,.!?\s]+(?:잘\s*)?(?:맞습니다|알겠습니다|그렇습니다|감사합니다|동의합니다)/.test(text) :
        words>=2 && letters>=policy.acousticMinKoreanLetters;
      if (!active || proof.policy!==active.policy || proof.sessionId!==active.sessionId ||
          proof.anchorId!==active.anchorId || proof.previousId!==idOf(active.previous) ||
          (existing?.name && existing.name!==active.name) || (observedName && observedName!==active.name) ||
          (existing?.role && existing.role!==active.role && !(active.role==='의원' && existing.role==='질의자')) ||
          hasOtherMember(cue,meeting,active.name) || (meeting.staffRoster || []).some(r=>r.name && r.name!==active.name && text.includes(r.name)) ||
          !substantive || districtIntroShape.test(text) ||
          /(?:의원|위원)님/.test(text) || /^(?:(?:네|예|안녕하십니까|안녕하세요|저는)[,.!?\s]+){0,3}(?:[가-힣]{2,4}\s*(?:의원|위원|과장|국장)|(?:의원|위원|과장|국장)\s*[가-힣]{2,4})\s*입니다/.test(text)) {
        active=null; continue;
      }
      const before=active.previous, start=number(cue,'start'), delta=Math.round((start-number(before,'end'))*1000)/1000;
      const clockDelta=(captureTime(cue.observedAt)-captureTime(before.observedAt))/1000;
      if (delta < -policy.acousticMaxOverlapSeconds || delta > policy.acousticMaxGapSeconds ||
          Math.abs(clockDelta-(start-number(before,'start'))) > policy.acousticMaxClockDriftSeconds ||
          number(cue,'end')-active.anchorStart > policy.acousticMaxAgeSeconds || gapTouches(before,cue,gaps)) {
        active=null; continue;
      }
      if (!existing?.name) result[id]={name:active.name,role:active.role,confidence:'low',
        method:'같은 회의 기준 발언과 연속 음성 대조 (원음 확인 필요)',evidence:[...new Set([active.anchorId,proof.previousId,id])]};
      active.previous=cue;
    }
  }
  const podiumCall = /^(?:(?<outgoing>[가-힣]{2,4})\s*(?:의원|위원)님\s*수고하셨습니다[.!。]\s*)?(?:(?:다음은|그러면)\s+)?(?<next>[가-힣]{2,4})\s*(?:의원|위원)님\s*(?:나오셔서|나와서)\s*(?:[5오]분\s*(?:자유)?\s*)?발언(?:을)?\s*해\s*주시기\s*바랍니다[.!?\s]*$/;
  const podiumExit = /경청해\s*주셔서\s*감사|이상(?:으로)?\s*(?:[5오]분\s*)?(?:발언|보고|설명).*마치|(?:의원|위원)님\s*수고하셨습니다|(?:정회|산회|휴회)를?\s*선포|위원장님|의장님[,.! ]+잠깐|잠깐만요|답변\s*드리겠|질의(?:에|하신)|의원님께서|보충\s*(?:질의|설명)/;
  // A plenary greeting can address the chair by name before the member introduces themselves.
  // Both utterances must carry the original spoken name, with matching recording and wall clocks.
  // Validate the complete spoken place list against the city dictionary. A shared
  // stem may be omitted in “이매 1, 2동”. ASR can spell a Sino-Korean syllable as a digit.
  function spokenDistrictList(words) {
    const {dongs,numberedDongs}=policy.districtIntro;
    const parts=words.replace(/\s/g,'').split(/[,·ㆍ]/);
    if (!parts.length || parts.length>4) return false;
    let shared='';
    const seen=new Set();
    for (let i=0;i<parts.length;i++) {
      let place=parts[i];
      const short=/^([1-9])동$/.exec(place);
      if (short && shared) place=shared+place;
      else place=place.replace(/^([1-9])(?=[가-힣])/,(_,n)=>'일이삼사오육칠팔구'[Number(n)-1]);
      const numbered=/^([가-힣]+)([1-9])(동?)$/.exec(place);
      if (numbered) {
        const [,stem,n,suffix]=numbered;
        if (!Object.hasOwn(numberedDongs,stem) || !numberedDongs[stem].includes(n) ||
            (!suffix && !/^[1-9]동$/.test(parts[i+1] || ''))) return false;
        shared=stem;
        place=stem+n+'동';
      } else {
        if (!dongs.includes(place)) return false;
        shared='';
      }
      if (seen.has(place)) return false;
      seen.add(place);
    }
    return true;
  }
  function plenaryTopicReference(meeting, name, call, cue) {
    if (!Array.isArray(meeting.members) || meeting.members.length || !/본회의$/.test(clean(meeting.title))) return null;
    const kstDay = value => {
      const time = captureTime(value);
      return Number.isFinite(time) ? new Date(time+9*3600_000).toISOString().slice(0,10) : '';
    };
    const date = kstDay(meeting.scheduledAt);
    if (!date || (meeting.date != null && meeting.date!==date) ||
        kstDay(call.observedAt)!==date || kstDay(cue.observedAt)!==date) return null;
    const election = policy.chairElection;
    const terms = [meeting.term,meeting.councilTerm,meeting.memberRoster?.term].filter(value=>value!=null);
    if (!(election.registeredOn<date && date<=election.through) || terms.some(term=>Number(term)!==election.term) ||
        [...(meeting.staffRoster||[]), ...(meeting.registeredVodStaffRoster||[])].some(row=>clean(row?.name)===name)) return null;
    const activity = policy.plenaryTopicActivity;
    const age = row => (staffIsoDate(date)-staffIsoDate(row.publishedOn))/86400_000;
    const sources = activity.sources.filter(row=>row.name===name && row.term===election.term && age(row)>0 &&
      age(row)<=activity.maxDays && election.offices[row.office]?.name===name);
    if (!sources.length || new Set(sources.map(row=>row.office)).size!==1) return null;
    return {
      registeredVodReference:{vodId:election.vodId,sourceUrl:election.sourceUrl,registeredOn:election.registeredOn,
        position:election.offices[sources[0].office].position},
      officialActivityReferences:sources.map(row=>({sourceUrl:row.url,publishedOn:row.publishedOn})),
    };
  }
  function plenaryGreetingIntro(meeting, previous, cue, gaps, visibleName) {
    if (!previous || !/본회의/.test(clean(meeting.title)) ||
        !adjacent(previous, cue, gaps, policy.podium.callMaxSeconds)) return null;
    const call = textOf(previous), words = textOf(cue);
    if (previous.rawText !== call || cue.rawText !== words || words.length > 180 ||
        [previous, cue].some(row => !Array.isArray(row.flags) || row.flags.some(flag => acousticBadFlags.has(flag))) ||
        /["'“”‘’「」『』?？]/.test(words) || QUOTED.test(words)) return null;
    const callClock = captureTime(previous.observedAt), introClock = captureTime(cue.observedAt);
    const elapsed = (introClock - callClock) / 1000;
    if (!Number.isFinite(elapsed) || Math.abs(elapsed - (cue.start - previous.start)) > policy.acousticMaxClockDriftSeconds ||
        previous.end - previous.start < policy.podium.minCallSeconds ||
        cue.end - cue.start > policy.podium.maxCueSeconds || cue.end - cue.start < policy.podium.minSeedSeconds) return null;
    const invitation = call.replace(/발언하여\s*주시기/, '발언해 주시기').match(podiumCall)?.groups;
    if (!invitation || (visibleName && visibleName !== invitation.next) ||
        (invitation.outgoing && (!uniqueMember(meeting, invitation.outgoing) || invitation.outgoing === invitation.next))) return null;
    const topic=/^([가-힣\d\s,·ㆍ]{2,45})\s+([가-힣]{2,4})\s+의원입니다[.。]\s*(?:오늘\s+저는|저는\s+오늘)\s+([^.!?。！？]{6,65})[.。]?$/.exec(words);
    if (topic) {
      if (topic[2]!==invitation.next || !spokenDistrictList(topic[1]) || hasOtherMember(cue,meeting,invitation.next) ||
          (meeting.staffRoster||[]).some(row=>clean(row.name) && topic[3].includes(clean(row.name))) ||
          /(?:의원|위원|과장|국장|시장|의장|선생|대표)님|대독|대신|인용|전해\s*드|입니다|말씀하|답변해|주시기|질문해|라고\s*(?:했|말)/.test(topic[3])) return null;
      const hasMember=uniqueMember(meeting,invitation.next);
      const reference = hasMember || invitation.outgoing ? null : plenaryTopicReference(meeting,invitation.next,previous,cue);
      if (!hasMember && !reference) return null;
      return {name:invitation.next,role:'의원',confidence:'low',basis:'plenary-first-person-topic',...reference,
        method:reference ?
          '직전 호명·본인 실명을 사전 의정활동 공고와 같은 대수의 공식 당선 영상으로 대조 (원음 확인 필요)' :
          '직전 호명과 지역구 뒤의 본인 실명이 일치하고 같은 자막에서 첫 발언을 시작함 (원음 확인 필요)',
        evidence:[idOf(previous),idOf(cue)]};
    }
    const intro = /^존경하는\s+([^.!?。！？]{4,135}여러분)[,\s]+([가-힣 ·ㆍ,]{1,65}지역구(?:로\s*(?:하는|둔))?\s*(?:시\s*)?[의위]원)\s+([가-힣]{2,4})입니다[.!。！]?$/.exec(words);
    if (!intro || !uniqueMember(meeting,invitation.next) || intro[3] !== invitation.next || /(?:소개|대신|인용|말씀을?\s*전|발언을?\s*전|입니다)/.test(intro[1] + intro[2])) return null;
    // Another member may occur only as an explicitly addressed office in the greeting.
    for (const entry of meeting.members) {
      const person = clean(entry);
      if (!person || person === invitation.next) continue;
      if (intro[2].includes(person)) return null;
      for (const match of intro[1].matchAll(new RegExp(escapeRegExp(person), 'g'))) {
        if (!/^\s*(?:부?의장|위원장|의원|위원)님/.test(intro[1].slice(match.index + person.length))) return null;
      }
    }
    return {name:invitation.next, role:'의원', confidence:'low',basis:'plenary-called-introduction',
      method:'본회의 발언 요청과 지역구 자기소개에서 같은 실명을 확인 (원음 확인 필요)',
      evidence:[idOf(previous), idOf(cue)]};
  }
  const podiumRefs = Object.freeze({call:[],intro:['callId'],confirm:['callId','anchorId'],match:['callId','anchorId','confirmationId']});
  function podiumProof(value) {
    if (!value || typeof value!=='object' || Array.isArray(value) || value.policy!==policy.podium.profile ||
        typeof value.sessionId!=='string' || !/^[a-f0-9]{32}$/.test(value.sessionId) ||
        typeof value.stage!=='string' || !Object.hasOwn(podiumRefs,value.stage)) return false;
    const refs=podiumRefs[value.stage];
    return ['policy','sessionId','stage',...refs].every(key=>Object.hasOwn(value,key)) &&
      Object.keys(value).length===3+refs.length && refs.every(key=>typeof value[key]==='string' &&
      value[key].length<=100 && safeId(value[key])) && new Set(refs.map(key=>value[key])).size===refs.length;
  }
  function podiumTurns(meeting,ordered,result,gaps,visible) {
    const config=policy.podium;
    if (!clean(meeting.title).includes('본회의') || !ordered.some(({cue})=>cue.audioPodium)) return;
    let floor=null;
    for (const {cue,id} of ordered) {
      const text=textOf(cue), start=number(cue,'start'), end=number(cue,'end');
      const proof=cue.audioPodium, stage=proof?.stage, observed=captureTime(cue.observedAt);
      const cleanAudio=Array.isArray(cue.flags) && !uncertain(cue) && !cue.flags.some(flag=>acousticBadFlags.has(flag)) &&
        !QUOTED.test(text) && !/["“”‘’「」『』]/.test(text) && Number.isFinite(observed) &&
        Number.isFinite(start) && end>start && !gapTouches(cue,cue,gaps);
      if (!cleanAudio || (proof && (!podiumProof(proof) || cue.rawText!==cue.text || end-start>config.maxCueSeconds+.001))) {
        floor=null; continue;
      }
      const call=text.match(podiumCall)?.groups;
      if (call || stage==='call') {
        floor=null;
        if (call && stage==='call' && uniqueMember(meeting,call.next) &&
            (!call.outgoing || (call.outgoing!==call.next && uniqueMember(meeting,call.outgoing))) &&
            end-start>=config.minCallSeconds-.001)
          floor={name:call.next,sessionId:proof.sessionId,callId:id,callEnd:end,previous:cue};
        // The named person is the addressee. This evidence never labels the chair's cue.
        continue;
      }
      if (!floor) continue;
      const previous=floor.previous, prevStart=number(previous,'start');
      const sincePrevious=start-number(previous,'end'), elapsed=(observed-captureTime(previous.observedAt))/1000;
      if (sincePrevious < -config.maxOverlapSeconds-.001 ||
          Math.abs(elapsed-(start-prevStart))>policy.acousticMaxClockDriftSeconds ||
          gapTouches(previous,cue,gaps) || (proof && (proof.sessionId!==floor.sessionId || proof.callId!==floor.callId)) ||
          (floor.anchorId ? sincePrevious>config.maxCueGapSeconds+.001 || start-floor.supportedEnd>config.maxCueGapSeconds+.001 ||
            end-floor.anchorStart>config.maxFloorSeconds+.001 :
            start-floor.callEnd>config.callMaxSeconds+.001) ||
          podiumExit.test(text) || TRANSFER.test(text)) { floor=null; continue; }
      floor.previous=cue;
      const identity=acousticSeed(meeting,cue), existing=result[id], observedName=visible.get(id);
      if (identity || stage==='intro') {
        if (stage!=='intro' || floor.anchorId || identity?.name!==floor.name || identity.role!=='의원' ||
            end-start<config.minSeedSeconds-.001 || hasOtherMember(cue,meeting,floor.name) ||
            (existing?.name && existing.name!==floor.name) || (observedName && observedName!==floor.name)) { floor=null; continue; }
        floor.anchorId=id; floor.anchorStart=start; floor.supportedEnd=end;
        if (!existing?.name) result[id]={...identity,confidence:'low',method:'본회의 의장 호명과 발언자의 자기소개 대조 (원음 확인 필요)',evidence:[floor.callId,id]};
        continue;
      }
      if (districtIntroShape.test(text)) { floor=null; continue; }
      if (!floor.anchorId) {
        if (proof || !/^(?:네|예|감사합니다|안녕하십니까)[.!?\s]*$/.test(text)) floor=null;
        continue;
      }
      if ((observedName && observedName!==floor.name) || (existing?.name && existing.name!==floor.name) ||
          (existing?.role && existing.role!=='의원' && existing.role!=='질의자') || hasOtherMember(cue,meeting,floor.name) ||
          (meeting.staffRoster || []).some(row=>row.name && row.name!==floor.name && text.includes(row.name)) ||
          acousticStops.test(text) || ANSWER_TO_OTHER.test(text)) { floor=null; continue; }
      if (!proof) continue;
      const confirmation=stage==='confirm';
      const enoughText=(text.match(/[가-힣]/g) || []).length>=(confirmation?11:12) && text.split(/\s+/).length>=3;
      if (!enoughText || proof.anchorId!==floor.anchorId || end-start<(confirmation?config.minSeedSeconds:config.minMatchSeconds)-.001 ||
          (confirmation ? floor.confirmationId || start-floor.anchorStart>config.confirmationMaxSeconds+.001 :
            stage!=='match' || !floor.confirmationId || proof.confirmationId!==floor.confirmationId ||
            text===floor.confirmationText)) { floor=null; continue; }
      floor.supportedEnd=end;
      if (confirmation) { floor.confirmationId=id; floor.confirmationText=text; }
      if (!existing?.name) result[id]={name:floor.name,role:'의원',confidence:'low',
        method:'본회의 호명·자기소개와 같은 회의의 연설 음성 대조 (원음 확인 필요)',
        evidence:[...new Set([floor.callId,floor.anchorId,floor.confirmationId,id])]};
    }
  }
  function acknowledgedClosing(meeting,ordered,result,gaps,visible) {
    if (!clean(meeting.title).includes('본회의')) return;
    const handover=/^([가-힣]{2,4})(?:의원|위원)님수고(?:많이)?하셨습니다[.!。](?:다음은([가-힣]{2,4})(?:의원|위원)님(?:나오셔서|나와서)(?:발언해|발언하여|발견해)주시기바랍니다|이것으로[5오]분(?:자유)?발언이모두끝났습니다)[.!。]?$/;
    let floor;
    for (let i=0;i<ordered.length;i++) {
      const {id,cue}=ordered[i], known=result[id], text=textOf(cue);
      if (known?.basis==='plenary-called-introduction') {
        floor={cue,known,end:number(cue,'end'),priorUncontested:true};
        continue;
      }
      if (!floor) continue;
      const gapFromIntro=(captureTime(cue.observedAt)-captureTime(floor.cue.observedAt))/1000;
      const start=number(cue,'start'), end=number(cue,'end'), delta=start-floor.end;
      if (![gapFromIntro,start,end,delta].every(Number.isFinite) || end<=start || gapFromIntro<0 ||
          gapFromIntro>policy.completedSpeech.maxSeconds || delta>policy.completedSpeech.maxSilenceSeconds ||
          Math.abs(gapFromIntro-(start-number(floor.cue,'start')))>policy.acousticMaxClockDriftSeconds ||
          (cue.flags||[]).some(flag=>acousticBadFlags.has(flag))) { floor=null; continue; }
      const ack=handover.exec(text.replace(/\s/g,''));
      if (ack) {
        const prior=ordered[i-1], name=floor.known.name;
        const valid=row=>row?.rawText===textOf(row) && Array.isArray(row.flags) &&
          !row.flags.some(f=>acousticBadFlags.has(f)) && !uncertain(row);
        const closing=textOf(prior?.cue).replace(/\s/g,'');
        if (ack[1]===name && (!ack[2] || (ack[2]!==name && uniqueMember(meeting,ack[2]))) &&
            prior && floor.priorUncontested && delta>=0 && !result[prior.id] && valid(cue) && valid(prior.cue) &&
            /^(?:끝까지)?경청해주셔서감사합니다[.!。]?$/.test(closing) &&
            (!visible.has(prior.id) || visible.get(prior.id)===name) &&
            adjacent(prior.cue,cue,gaps,policy.completedSpeech.maxSilenceSeconds) && !gapTouches(floor.cue,cue,gaps)) {
          result[prior.id]={name,role:'의원',confidence:'low',basis:'plenary-acknowledged-close',
            method:'앞선 호명·본인 자기소개와 사회자의 후속 실명 인사가 일치해 마지막 인사말을 추정',
            evidence:[...new Set([...floor.known.evidence,prior.id,id])]};
        }
        floor=null;
      } else if ((known?.name && known.name!==floor.known.name) || known?.role==='의사진행자' ||
          /(?:의원|위원)님\s*(?:수고|나오셔서|나와서)|(?:정회|산회|휴회)를?\s*선포|(?:마이크|발언대).{0,12}(?:다시|켜\s*주)|잠깐만요/.test(text)) {
        floor=null;
      } else {
        floor.priorUncontested=delta>=0;
        floor.end=Math.max(floor.end,end);
      }
    }
  }
  function proceduralRole(meeting,cue,gaps) {
    const body=/(?:[가-힣]+위원회|본회의)/.exec(clean(meeting.title))?.[0];
    const words=textOf(cue);
    if (!body || !words || clean(cue.rawText)!==words || uncertain(cue) ||
        (cue.flags || []).some(flag=>acousticBadFlags.has(flag)) || gapTouches(cue,cue,gaps) ||
        /[?？“”‘’"'「」『』]|의사록|회의록|연습|예시|인용|낭독|집행부에서는|답변드리|과거에는|지난번에는/.test(words) ||
        QUOTED.test(words)) return;
    const text=words.replace(/\s/g,'').replace(/[.!。！]+$/u,'');
    const opening=/^(?:좌석|자석)을정돈해주시기바랍니다[.,]?성원이되었(?:으므로|음으로)제\d+회성남시의회/.test(text) &&
      (text.endsWith(body+'를개의하겠습니다') || text.endsWith(body+'를계획하겠습니다'));
    const agenda=/^(?:먼저|다음(?:은|으로)|그러면의사일정|의사일정제)/.test(text) &&
      /조례|청원|동의안|결의안|예산안|승인안/.test(text) && text.endsWith('상정합니다') && !/[.!。！]/.test(text);
    const decision=/^(?:(?:다른의견|이의)(?:이|가)?(?:없으시므로|없으므로|없으시면)|없으시면)/.test(text) &&
      /조례안|청원|동의안|결의안|예산안|승인안/.test(text) && /(?:되었|됐)음을선포합니다$/.test(text) && !/[.!。！]/.test(text);
    if (opening || agenda || decision) return {name:'',role:'의사진행자',confidence:'medium',
      method:'회의 개의·안건 상정·의결을 직접 알린 문장 (실명 미확인)',evidence:[idOf(cue)]};
  }
  function committeeVoteRole(meeting,cue,gaps) {
    const words = textOf(cue);
    if (!['player','tab'].includes(cue.capture) || !/[가-힣]+위원회/u.test(clean(meeting.title)) ||
      !Number.isFinite(captureTime(cue.observedAt)) || !(number(cue,'end')>number(cue,'start')) ||
      !words || clean(cue.rawText)!==words || uncertain(cue) || (cue.flags || []).some(flag=>acousticBadFlags.has(flag)) ||
      gapTouches(cue,cue,gaps) || QUOTED.test(words) ||
      /[?？“”‘’"'「」『』]|의사록|회의록|연습|예시|인용|낭독|예를\s*들|가령|가정|당시|그때|과거|지난\s*(?:회의|번|표결)|(?:라고|라며)\s*(?:했|하였|말|전하)/u.test(words)) return;
    const text=words.replace(/\s/g,'').replace(/[.!。！]+$/u,'');
    if (/[.!。！]/u.test(text)) return;
    const formalAction=/(?:표결을(?:(?:실시|진행|개시)(?:하도록)?|하도록)?하겠습니다|표결에부치겠습니다)$/u;
    const formalOpening=/^(?:(?:그러면|그럼|지금부터|이제)[,，]?){0,2}(?:(?:본|해당|이)?(?:안건|삭감안|수정안|예산안|동의안)(?:에대한|을대상으로)|가부(?:를)?결정(?:을위한|하기위해))?표결(?:을|에)/u;
    const dividedOpinion=/(?:의견이(?:나뉘어|나뉘어져|나누어져|나눠져|갈려)있(?:으므로|어서)|의견이일치하지않(?:으므로|아)|이견이있(?:으므로|어)|이의가있(?:으므로|어))[,，]?/u;
    const ballot = formalAction.test(text) && (formalOpening.test(text) || dividedOpinion.test(text)) ||
      dividedOpinion.test(text) && /가(?:부|구)결정을위한표결의폐결을하도록하겠습니다$/u.test(text);
    const voteCall = /^(?:(?:먼저|그러면|그럼)[,，]?)?(?:(?:본(?:안건|삭감안|수정안|예산안|동의안)|해당(?:안건|삭감안)|원안)에(?:대하여|대해)?)?(?:찬성|반대)하(?:시는|실)(?:의원|위원)님(?:들)?(?:은|께서는)?[,，]?(?:거수(?:하여|해)|손을들어)(?:주시기바랍니다|주십시오)$/u.test(text) ||
      /^본사과만에대하여찬상하시는의원님은그수하여주시기바랍니다$/u.test(text);
    if (ballot || voteCall) return {name:'',role:'의사진행자',confidence:'medium',basis:'committee-vote-procedure',
      method:'표결 실시를 알리거나 위원에게 거수를 요청한 진행 문구 (실명 미확인)',evidence:[idOf(cue)]};
  }
  const personalTitleSuffixes = ['본부장','센터장','담당관','실장','과장','국장','팀장','소장','부장','단장','주무관','대표이사','원장'];
  const personalExactTitles = ['소통관','공보관','감사관','재난안전관'];
  const personalTitleWords = [...personalTitleSuffixes,...personalExactTitles].join('|');
  const personalAddress = /^(?:(?:네|예|자|그러면|그럼|저기)[,，.\s]+){0,2}((?:AI\s*)?[가-힣]+(?:\s+[가-힣]+){0,2}?)님[,，\s]+(.+)$/u;
  const personalHandoff = /^(?:(?:이\s*부분(?:은|에\s*대해)|이\s*질문(?:에|에는))\s*)?(?:답변|설명)(?:을)?\s*(?:한번\s*)?해\s*(?:주십시오|주시기\s*바랍니다|주세요)[.!。！]?$/u;
  const personalQuestionEnd = /(?:인가요|나요|가요|신가요|세요|어떠세요)$/u;
  const personalAnswerEnd = /(?:습니다|입니다|맞습니다|아닙니다|겠습니다|해요|있어요|없어요|됐어요|했어요|예요|이에요|거예요)[.!。！]?$/u;
  const personalQuoted = /["“”‘’「」『』]|(?:라고|라며|냐고|다고)\s*(?:묻|말|질문|답변|하셨|했습|해\s*달)/u;
  const personalStaffAddress = new RegExp(`(?:${personalTitleWords})님`,'u');
  function officeSpeech(value) {
    return clean(value).replace(/(?:A\s*I|에이\s*아이)(?=\s*[가-힣])/giu,'AI');
  }
  function personalTitle(value) {
    const title = officeSpeech(value).replace(/\s/g,'');
    return /^(?:AI)?[가-힣]{2,24}$/u.test(title) && !/(?:위원장|의장)$/u.test(title) &&
      (personalExactTitles.includes(title) || personalTitleSuffixes.some(suffix=>title.endsWith(suffix))) ? title : '';
  }
  function samePersonalTitle(left,right) {
    return left===right || personalTitleSuffixes.some(suffix=>(left===suffix && right.endsWith(suffix)) || (right===suffix && left.endsWith(suffix)));
  }
  function personalQuestionEnding(words) {
    if (/죠[?？]$/u.test(words.trimEnd())) return true;
    const ending=words.replace(/[?？.。!！]+$/u,'').trim();
    // The final ㅂ can belong to the preceding syllable, as in 이어집니까.
    return personalQuestionEnd.test(ending) || ending.normalize('NFD').endsWith('ᆸ니까'.normalize('NFD'));
  }
  function addressForPersonalQuestion(cue,rankOnly=false) {
    const text = textOf(cue);
    if (uncertain(cue) || QUOTED.test(text) || personalQuoted.test(text) || TRANSFER.test(text)) return null;
    const direct = officeSpeech(text).match(personalAddress), title = direct && (rankOnly ? captionRank(direct[1]) : personalTitle(direct[1]));
    if (!title) return null;
    const words = direct[2];
    if (personalStaffAddress.test(words) || /(?:위원장|의원|위원)님|대신|아니\s*그게/u.test(words) ||
        /[?？].+\S/u.test(words)) return null;
    if (personalHandoff.test(words)) return {title,question:false};
    return words.replace(/[^가-힣\p{N}]/gu,'').length >= 6 && personalQuestionEnding(words) ? {title,question:true} : null;
  }
  const personalReplyCue = /^(?:네|예|맞습니다|그렇습니다|아닙니다)[,，.\s]|(?:말씀하신|질의하신|질문하신|물으신|지적하신|답변\s*드리|설명\s*드리|보고\s*드리|죄송합니다|저희가|저희는|저희\s*(?:부서|과|국|시|쪽|사업소|진흥원|공사|재단|공단)|편성했|반영했|추진하고|검토하고|검토하겠|확인하겠|제출하겠|조치하겠|말씀드리겠|운영하고|진행하고)/u;
  function personalAnswer(text,cue,soloIntro) {
    if (uncertain(cue) || QUOTED.test(text) || personalQuoted.test(text) || TRANSFER.test(text) || personalStaffAddress.test(text) ||
        TURN_MEMBER_SPEECH_RE.test(text) ||
        /[?？]|위원장님|잠깐만요|대신\s*(?:제가|저희가)|라고\s*답|여쭤보|(?:질의|질문)(?:를|을)?\s*(?:드리겠|하겠)/u.test(text) ||
        text.split(/[.。!！]+/u).some(personalQuestionEnding)) return false;
    const substance = text.replace(/^(?:네|예|맞습니다|그렇습니다)[,，.\s]+/u,'');
    return (soloIntro || (substance.replace(/[^가-힣\p{N}]/gu,'').length >= 6 && personalReplyCue.test(text))) && personalAnswerEnd.test(text);
  }
  const captionIntro=new RegExp('^((?:AI)?[가-힣]{0,20}?(?:'+captionRanks.join('|')+')(?:직무대행|권한대행|직무대리)?)([가-힣]{2,4})?입니다(?:[.。!！]|$)','u');
  function adjacentOfficeRank(meeting,previous,cue,gaps) {
    const text=registeredStaffText(cue);
    if (!previous || !/(?:위원회\s*담당|년\s*\d{1,2}월)/u.test(text)) return '';
    const before=registeredStaffText(previous).replace(/\s/g,'');
    const signature=/^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s+성남시\s+([가-힣A-Za-z ]{2,25})\s+[가-힣]{2,4}[.]?$/u.exec(text);
    if (signature && /선서합니다[.!。！]?$/u.test(before) && adjacent(previous,cue,gaps,policy.oath.maxPauseSeconds)) {
      const stamp=captureTime(cue.observedAt);
      const day=signature[1]+'-'+signature[2].padStart(2,'0')+'-'+signature[3].padStart(2,'0');
      if (Number.isFinite(stamp) && new Date(stamp+9*3600000).toISOString().slice(0,10)===day) return captionRank(signature[4]);
      return '';
    }
    const call=/^(?:다음은|그러면|이어서|먼저)?의회사무국[가-힣]{2,4}(주무관|전문위원)님?(?:나오셔서|나와서)(?:보고|설명)해주시기바랍니다[.!。！]?$/u.exec(before);
    const contact=/^(?:안녕하십니까[,.!?。！？]?|안녕하세요[,.!?。！？]?)?([가-힣]{2,15}위원회)담당[가-힣]{2,4}입니다[.!。！]?$/u.exec(text.replace(/\s/g,''));
    return call && contact && clean(meeting.title).replace(/\s/g,'').includes(contact[1]) &&
      adjacent(previous,cue,gaps,8) ? call[1] : '';
  }
  function captionOfficeTurns(meeting,ordered,result,gaps,mayUseStaff) {
    let previous=null;
    for (const [index,{id,cue}] of ordered.entries()) {
      const prior=previous;
      previous=null;
      const text=textOf(cue);
      if (uncertain(cue) || QUOTED.test(text) || personalQuoted.test(text) ||
          (cue.flags || []).some(flag=>acousticBadFlags.has(flag)) || gapTouches(cue,cue,gaps)) continue;
      if (/(?:간부|참석자|직원|공무원)(?:들)?(?:을|를)?\s*소개/u.test(text)) {
        if (captionRank(result[id]?.role)) delete result[id];
        continue;
      }
      const ask=addressForPersonalQuestion(cue,true);
      if (ask) {
        if (!result[id]) result[id]={name:'',role:'질의자',confidence:'low',method:'직책을 직접 부른 질의',evidence:[id]};
        previous={cue,role:ask.title};
        continue;
      }
      if (!mayUseStaff(cue) || result[id]?.name || result[id]?.role==='의사진행자') continue;
      const start=officeSpeech(text).replace(/^(?:(?:안녕하십니까|안녕하세요|네|예|저는)[,.!?。！？\s]+){0,3}/u,'');
      // Test the sentence before joining split syllables. '국장 소관입니다'
      // and '과장된 이야기입니다' describe something, not the current speaker.
      const first=start.split(/[.!?。！？]/u)[0];
      const narrative=/(?:은|는)\s+|대신|소개|인용|그분|이분|담당자는|우리|저희|님|과장된|^(?:이상은|이것은|이곳은|여기는|다음은|현재는|제가|오늘)/u.test(first);
      const words=start.replace(/(?<=[가-힣])-(?=[가-힣]입니다)/gu,'').replace(/\s/g,'');
      const intro=!narrative && captionIntro.exec(words);
      const description=intro && /^(?:된|소관|보고|중심|자리|업무|의견|설명|관련|권한|소속|담당|책임|사항|요청|말씀|답변|제안|대상|직책)/u.test(intro[2] || '');
      if ((narrative || description) && /직책 자기소개/u.test(result[id]?.method || '')) {
        delete result[id];
        continue;
      }
      const spoken=intro && !description && captionRank(intro[1]);
      // '시장' can also mean a market, as in '모란시장입니다'.
      const rank=(spoken && (spoken!=='시장' || /^(?:성남)?시장$/u.test(intro[1])) && spoken) ||
        adjacentOfficeRank(meeting,ordered[index-1]?.cue,cue,gaps);
      if (rank) {
        result[id]={name:'',role:rank,confidence:'medium'};
      } else if (prior && (!result[id] || result[id].role==='답변자' ||
          (prior.role.endsWith(result[id].role) && /^직전 질의 또는 자기소개/u.test(result[id].method))) &&
          adjacent(prior.cue,cue,gaps,policy.handoffSeconds) &&
          (personalAnswer(text,cue,false) || /^(?:네|예)[,，.\s]+(?:맞습니다|그렇습니다|아닙니다)[.!。！]?$/u.test(text))) {
        result[id]={name:'',role:prior.role,confidence:'low'};
      }
    }
  }
  function personalPlateIndex(observations) {
    const rows = (Array.isArray(observations) ? observations : []).filter(row=>row?.personalPlate===true);
    if (!rows.length) return null;
    const plates = rows.filter(row=>!row.interrupted).map(row=>({
      time:captureTime(row.capturedAt),split:row.split===true,
      conflictingMatch:Array.isArray(row.visibleMembers) && Array.isArray(row.matchedMembers) &&
        row.matchedMembers.some(name=>!row.visibleMembers.includes(name)),
      verifiedSolo:row.usable===true || (row.boundary!==true && row.matchedMembers?.length===1),
      verifiedName:(row.usable===true || (row.usable==null && row.boundary===false)) &&
        !row.boundary && !row.sceneCut && Array.isArray(row.matchedMembers) && row.matchedMembers.length===1 ? row.matchedMembers[0] : '',
      members:Array.isArray(row.visibleMembers) ? row.visibleMembers : (Array.isArray(row.matchedMembers) ? row.matchedMembers : []),
      hasMember:row.hasMember===true || !!row.visibleMembers?.length || !!row.matchedMembers?.length,
      roles:Array.isArray(row.roles) ? row.roles : []
    })).filter(row=>Number.isFinite(row.time)).sort((a,b)=>a.time-b.time);
    const interruptions = rows.filter(row=>row.interrupted===true).map(row=>captureTime(row.capturedAt)).filter(Number.isFinite);
    const evidence = new Map();
    return {interruptions, plates, forCue(cue) {
      if (!evidence.has(cue)) {
        const at=captureTime(cue.observedAt), end=at+1000*(number(cue,'end')-number(cue,'start'));
        evidence.set(cue,end>at ? {at,end,plates:coveredPersonalPlates(plates,at,end)} : null);
      }
      return evidence.get(cue);
    }};
  }
  function coveredPersonalPlates(plates, at, end) {
    let low=0, high=plates.length;
    while (low<high) {
      const mid=Math.floor((low+high)/2);
      if (plates[mid].time<at) low=mid+1; else high=mid;
    }
    let last=low;
    while (last<plates.length && plates[last].time<end) last++;
    return plates.slice(low,last);
  }
  function splitMemberRoles(row,cue) {
    // A vice chair can also be presiding. Use such a plate only on the
    // specific question addressing the other visible office, never to carry a name.
    if (!row.roles.some(role=>/^(?:부위원장|위원|의원)$/u.test(role))) {
      return row.roles.length<=1 && !row.roles.some(role=>/위원장|의장/u.test(role));
    }
    if (!cue || row.roles.length!==2) return false;
    const text=textOf(cue),asked=addressForPersonalQuestion(cue);
    if (!asked?.question || text.includes(row.members[0]) || TURN_CHAIR_RE.test(text) ||
        /위원장|의장|(?:의원|위원)님|대리\s*진행|대행|(?:의사|회의)\s*진행|대독/u.test(text)) return false;
    const office=row.roles.map(personalTitle).find(Boolean);
    return !!office && samePersonalTitle(asked.title,office);
  }
  // Only the latest uninterrupted run can anchor a split-screen question.
  // Two sightings on opposite sides of a cut are not ten seconds of evidence.
  function sustainedSplitName(indexed, covered, gaps, independentMs, nearMs, cue, pairedRank='') {
    if (!covered || indexed.plates.length<2) return '';
    const {at,end}=covered;
    let from=end-(policy.turnPlateWindowMs || 90_000);
    for (const t of indexed.interruptions) {
      if (t<from || t>=end) continue;
      if (t>=at) return '';
      from=t+1;
    }
    for (const gap of gaps) {
      // Backlog skips audio chunks while the camera reader continues sampling.
      if (gap?.reason==='backlog' || !(captureTime(gap?.start)<end)) continue;
      const until=gap?.end==null ? Infinity : captureTime(gap.end);
      if (until>at) return '';
      if (until>from) from=until;
    }
    const rows=coveredPersonalPlates(indexed.plates,from,end);
    const latest=rows.at(-1);
    if (!latest || latest.time<at-nearMs) return '';
    const name=latest.members[0];
    let first=latest.time;
    for (let i=rows.length-1;i>=0;i--) {
      const row=rows[i];
      if (!row.split || row.conflictingMatch || row.members.length!==1 || row.members[0]!==name ||
          (pairedRank ? splitOfficeRank(row)!==pairedRank : !splitMemberRoles(row,cue)) || first-row.time>15_000) {
        if (row.time>=at) return '';
        break;
      }
      first=row.time;
    }
    return latest.time-first>=independentMs ? name : '';
  }
  function splitOfficeRank(row) {
    if (!row?.split || row.roles.length>2) return '';
    const offices=row.roles.filter(role=>!['부위원장','위원','의원'].includes(role));
    return offices.length===1 ? captionRank(offices[0]) : '';
  }
  // Camera may open a split shot just after the answer starts. The shot's
  // only office can label that reply, never a person or a subsequent turn.
  function earlyAnswerRank(prior,questioner,cue,cut,end,observations,gaps) {
    if (!questioner?.name || questioner.role!=='의원' || prior.capture!=='player' || cue.capture!=='player' ||
        cue.speakerConfirmed || cue.source==='minutes_aligned' || prior.speakerConfirmed || prior.source==='minutes_aligned' ||
        !adjacent(prior,cue,gaps,policy.handoffSeconds)) return '';
    const question=registeredStaffText(prior),answer=registeredStaffText(cue);
    if (!question || (!/(?:[브프]리핑|설명|답변)(?:을)?\s*(?:좀\s*)?해\s*주(?:시죠|세요|십시오)[.。!！]?$/u.test(question) &&
        !(businessIssue.test(question) && personalQuestionEnding(question)))) return '';
    if (!/^(?:(?:네|예)[,，.\s]+)?저희(?:가|는|\s*부서)/u.test(answer) ||
        !/(?:예산|추경|사업비|지원금)/u.test(answer) ||
        !/(?:상정|편성|집행|반영|지급|신청)(?:을|를)?\s*(?:(?:하지\s*)?못\s*)?(?:했|하였|하고\s*있|하겠)/u.test(answer) ||
        /[?？]|님|(?:위원|의원)입니다|여쭤|질의|말씀하시는|대신/u.test(answer) || TRANSFER.test(answer) ||
        visualMixed.test(answer) || TURN_CHAIR_RE.test(answer)) return '';
    const indexed=personalPlateIndex(observations);
    if (!indexed || indexed.interruptions.some(t=>t>=cut && t<end)) return '';
    const seen=coveredPersonalPlates(indexed.plates,cut,end);
    if (seen.length<3 || seen[0].time-cut>2000 || end-seen.at(-1).time>6500 ||
        seen.at(-1).time-seen[0].time<(policy.independentPlateMs || 10_000)) return '';
    const role=splitOfficeRank(seen[0]);
    if (!role || seen.some((row,i)=>row.members.length!==1 || row.members[0]!==questioner.name ||
        splitOfficeRank(row)!==role || (i>0 && row.time-seen[i-1].time>6500))) return '';
    const called=addressForPersonalQuestion(prior,true)?.title;
    return (called && called!==role) || (!called && personalStaffAddress.test(question)) ? '' : role;
  }
  const visualMixed=/[?？]\s*(?:[-–]\s*)?저희(?:가|는|도|\s*부서)|(?:있습니다|하겠습니다|했습니다)[.。]\s*[^.!?。！？]{1,90}(?:설명|말씀)하시는\s*(?:거죠|건가요)/u;
  const committeeView=/(?:상임위|위원회|예결위).{0,80}(?:예산|심사|의결|어떤.{0,15}(?:부족|미흡|문제))|우리(?:가|는).{0,30}결정.{0,45}(?:심사|예산)/u;
  const budgetComparison=/^(?=.*(?:예산|출연|지원금|사업비))(?=.*\d[\d,.]*\s*(?:억|만\s*원))(?=.*(?:감액|증액|삭감|줄었|늘었))(?=.*(?:보다|대비|작년|지난해))/u;
  const businessIssue=/(?:사업|예산|집행|지원|규모|대상|확대|참여|계획|편성|운영|실적|증액|감액|효과|지급|산출|기준|선정|시행|계약|정책|홍보|추진|공사|비용|일정)/u;
  const splitResponse=/(?:저희(?:가|는|도|\s*(?:부서|과|국|시))|(?:네|예)[,，.\s]+(?:앞으로|다음부터)).{0,100}?(?:준비|추진|반영|편성|검토|접수|확인|점검|처리|관리|조치|운영|협의|시행|노력|진행|제출|일)(?:을|를)?\s*(?:하고\s*있|하도록\s*하|했|하였|하겠|해\s*왔)/u;
  const notBusinessSpeaker=/(?:위원장|의장)님|(?:의원|위원)님(?!들(?:을)?\s*위해)|나오셔서|대행|대리\s*진행|의사\s*진행|대신|보고\s*드리|선서|(?:심사|회의)(?:를)?\s*(?:시작|진행|마치)|(?:말씀|설명|보고|발언|답변)(?:을)?\s*해\s*주시겠/u;
  // An opinion about what the chair should consider at budget reconciliation,
  // not a chair announcing the start of that procedure.
  const budgetRecommendation=/^(?:우리|추후|이번|향후|나중에|예산안?){0,3}[계개]수조정(?:때|시|에서|할때)[^.!?。！？]{0,75}위원장님(?:이|께서)[^.!?。！？]{0,30}(?:참고|참조|반영|고려|검토)(?:하셨|해주셨)으면좋겠(?:다는생각을합니다|다고생각합니다)[.。!！]?이상입니다[.。!！]?$/u;
  const measureSubject=/(?:예산|경비|(?:건립|공사|설계|시설|관리|운영|지원|사업)비|단가|비용|금액|총액|잔액|규모|비율|비중|집행률|증감률|인원|인력|인구|대상자|참여자|수량|건수|횟수|개소|가구|세대)/u;
  const measuredValue=/\d[\d,.]*(?:천|백)?(?:억원?|만원?|천원|원|명|곳|개소?|건|회|대|%|퍼센트|가구|세대)/u;
  const amountReply=new RegExp(measuredValue.source+'(?:정도|가량)?(?:입니다|됩니다|이었습니다|였습니다)[.。!！]?','u');
  function measureQuestion(words) {
    if (!/[?？]$/u.test(words) || !(measureSubject.test(words) || businessIssue.test(words))) return false;
    return /(?:어느(?:정도|수준|규모)|얼마|몇)[^.!?。！？]{0,28}[?？]$/u.test(words) ||
      /(?:대비|보다|전년|지난해|작년)[^.!?。！？]{0,30}(?:증가|감소|증액|감액|차이|늘|줄|높|낮|많|적)/u.test(words) ||
      (measuredValue.test(words) && /(?:맞|되|인가|입니까|이죠|이었)[^.!?。！？]{0,12}[?？]$/u.test(words));
  }
  const projectPurpose=/(?:하는|위한|지원|개선|추진|목적의)(?:사업|계획|내용)(?:입니다|으로|이고|인데)/u;
  function explanatoryAside(words) {
    return projectPurpose.test(words) && /^[^?？]+(?:지않(?:았)?습니까|잖아요)[?？](?!네|예|아니|맞습니다)[^?？]{5,}$/u.test(words);
  }
  function ambiguousSplitSpeech(text) {
    // A survey question recounted by the speaker and a short "-잖아요"
    // rejoinder are not independent proof that the member has the floor.
    return (!/[?？]/u.test(text) && /잖아요[.。!！]?$/u.test(text)) || amountReply.test(text.replace(/\s/g,'')) ||
      /(?:여쭤|물어)\s*(?:봤|보았)|물었습니다|[?？].{0,50}(?:\.{3}|…)\s*(?:제가|저는|저희)|^(?:(?:네|예)[,，.。\s]+)?(?:맞습니다|그렇습니다|아닙니다)[,，.。!\s].*[?？]/u.test(text) ||
      personalOtherIntro.test(text) || explanatoryAside(text.replace(/\s/g,''));
  }
  // Corroborate individual questions only. A late OCR result may cover the
  // preceding question in this shot, but must never open a general turn.
  function splitBusinessQuestions(meeting,ordered,result,indexed,gaps,assign) {
    if (!/위원회/u.test(clean(meeting.title))) return;
    const title=new RegExp('('+personalTitleWords+')님','gu');
    function question({id,cue}) {
      const text=textOf(cue),known=result[id];
      if (!/[?？]|어떻게/u.test(text) || cue.capture!=='player' || cue.speakerConfirmed || cue.speaker?.confirmed ||
          cue.source==='minutes_aligned' || cue.provisional || cue.stage==='draft' || cue.audioContinuation ||
          (known && known.role!=='질의자' && !known.method?.startsWith('분할 화면 명패')) ||
          cue.flags?.some(f=>f==='multi_speaker'||f==='mixed_speaker') || !registeredStaffText(cue) ||
          !cleanPersonalMemberCue(cue) || visualMixed.test(text) || TURN_CHAIR_RE.test(text) ||
          notBusinessSpeaker.test(text) || text.match(TURN_ANSWER_RE) || ambiguousSplitSpeech(text) ||
          (meeting.members||[]).some(name=>text.includes(name))) return null;
      const words=text.replace(/\s/g,'');
      const calls=[...words.matchAll(title)],covered=indexed.forCue(cue);
      if (!covered || calls.length>1 || (words.match(/님/gu)||[]).length!==calls.length) return null;
      if (/(?:^|[.!?。！？])(?:네|예|아니요|맞습니다|그렇습니다|아닙니다)[,，.!?。！？]|저희|답변드|질의하신|보고드|수고하셨|이상입니다|진행하겠|발언권|께서|있습니다|했습니다|하겠습니다/u.test(words)) return null;
      // ASR sometimes punctuates a direct request for the calculation as a statement.
      const called=calls.length ? captionRank(calls[0][1]) : '';
      const calculation=!!called && /^님(?:은|도|,|，)?(?:어떤|무슨|어떻게)[^.!?。！？]{0,25}(?:통계|산출|계산|조사|수치|금액|자료|근거).{0,80}어떻게[^.!?。！？]{0,16}(?:하셨어요|주셨어요|하셨나요)[.。?？]?$/u.test(words.slice(calls[0].index+calls[0][1].length));
      if (!calculation && !measureQuestion(words) && (/말씀하신/u.test(words) || !/(?:어떤|어떠한|어떻게|언제|어디|왜|누구|얼마|몇|무엇|뭘|이유|근거)[^.!?。！？]{0,55}[?？]/u.test(words) ||
          !(businessIssue.test(words) || /평가|절차|매각|부지|심사|조치|입찰/u.test(words)) ||
          !/(?:[?？]|[?？][^.!?。！？]{1,90}죠[.。]?)$/u.test(words))) return null;
      return {id,cue,at:covered.at,end:covered.end,called,calculation};
    }
    function verify(run) {
      const first=run[0],last=run.at(-1);
      if (last.end-first.at>40000 || gapTouches(first.cue,last.cue,gaps)) return;
      // A five-second question may end just before the second OCR sample.
      const seen=coveredPersonalPlates(indexed.plates,first.at,last.end+1250);
      if (seen.length<2 || seen[0].time-first.at>7000 || last.end-seen.at(-1).time>7000 ||
          gaps.some(g=>captureTime(g?.start)>=last.end && captureTime(g.start)<=seen.at(-1).time) ||
          indexed.interruptions.some(t=>t>=first.at && (t<last.end || t<=seen.at(-1).time))) return;
      const readings=seen.filter(p=>p.members.length),name=readings[0]?.members[0];
      if (readings.length<2 || !uniqueMember(meeting,name) || readings.at(-1)!==seen.at(-1) ||
          readings.at(-1).time<last.at || readings[0].time>=last.end ||
          run.some(r=>result[r.id]?.name && result[r.id].name!==name)) return;
      const ranks=new Set(seen.flatMap(p=>p.roles)),rank=captionRank([...ranks][0]);
      if (ranks.size>1 || (ranks.size && !rank) || run.some(r=>r.called && rank && r.called!==rank)) return;
      let missed=0;
      for (const [i,p] of seen.entries()) {
        if (!p.split || p.conflictingMatch || p.members.length>1 || p.roles.length>1 || (i && p.time-seen[i-1].time>7200)) return;
        if (p.members.length ? p.members[0]!==name : p.hasMember || (p.time>readings[0].time && ++missed>1)) return;
      }
      const elapsed=readings.at(-1).time-readings[0].time;
      const paired=rank && readings.every(p=>p.roles.length===1);
      if (!paired && run.some(r=>r.calculation)) return;
      const quick=paired && !missed && readings[0].time<first.end && elapsed>=4200;
      if (!quick && (readings.length<3 || elapsed<(policy.independentPlateMs||10000))) return;
      if (readings[0].time>=first.end && (readings[0].time-first.end>6500 ||
          (readings[0].time-first.end>1250 && (!paired || !seen[0].roles.length)))) return;
      const method=paired ? '분할 화면 의원·직책 명패 반복 관측과 구체적 사업 질의 일치 (추정)' :
        '지속된 분할 화면 의원 명패와 연속 사업 질의 일치 (추정)';
      for (const row of run) assign({...row,name,basis:'split-plate-question'},run.map(r=>r.id),method);
    }
    const recent=[];
    for (const item of ordered) {
      const row=question(item);
      if (!row || (recent.length && !adjacent(recent.at(-1).cue,row.cue,gaps,1,0.1))) recent.length=0;
      if (!row) continue;
      recent.push(row);
      if (recent.length>3) recent.shift();
      for (let i=recent.length-1;i>=0;i--) verify(recent.slice(i));
    }
    // One unbroken answer to a measured question, with the same executive
    // rank on both sides. A number repeated by the member is not an answer.
    for (const [i,{id,cue}] of ordered.entries()) {
      const prior=ordered[i-1],asked=result[prior?.id];
      if (asked?.basis!=='split-plate-question' || result[id] || cue.capture!=='player' ||
          cue.speakerConfirmed || cue.speaker?.confirmed || cue.source==='minutes_aligned' || cue.provisional || cue.stage==='draft' ||
          cue.flags?.some(f=>f==='mixed_speaker'||f==='multi_speaker') || !adjacent(prior.cue,cue,gaps,1,0.1)) continue;
      const words=registeredStaffText(cue).replace(/\s/g,''),questionWords=textOf(prior.cue).replace(/\s/g,'');
      if (!measureQuestion(questionWords) || !measureSubject.test(words) || /[?？]|님|의원|위원|제생각/u.test(words) ||
          !amountReply.test(words) || !/^(?:(?:네|예)[,，.。]?)?[^.!。！]{3,70}(?:입니다|됩니다|이었습니다|였습니다)[.。!！]?$/u.test(words)) continue;
      const before=indexed.forCue(prior.cue),now=indexed.forCue(cue);
      if (!now || now.plates.length<2 || indexed.interruptions.some(t=>t>=before.at && t<now.end)) continue;
      const rank=splitOfficeRank(now.plates[0]);
      if (!rank || now.plates.at(-1).time-now.plates[0].time<4200 ||
          coveredPersonalPlates(indexed.plates,before.at,now.end).some(p=>p.conflictingMatch || p.members.length!==1 ||
            p.members[0]!==asked.name || p.roles.length!==1 || splitOfficeRank(p)!==rank)) continue;
      result[id]={name:'',role:rank,confidence:'low',method:'수량 질의 직후 직접 답변과 분할 화면 직책 대조 (추정)',evidence:[prior.id,id]};
    }
  }
  // This pass may upgrade a specific cue, never start a new open-ended floor.
  // A detected nameplate alone is insufficient in either a solo or split view.
  function visualDialogue(meeting,ordered,result,indexed,gaps) {
    const span=policy.independentPlateMs || 10_000;
    const recalledQuestion=/(?:질의를?|질문을?|지리를)\s*드린\s*(?:거고요|겁니다|것입니다|것이고요|거예요|거죠)(?:[,，.。!\s]+|$)/u;
    const officeMention=new RegExp('(?:'+personalTitleWords+'|전문위원)(?:께서|이|은|가|님|의|[,，.\\s]|$)','u');
    function asksForFollowup(text) {
      // A misheard '지리' is not a question on its own. Require the same
      // speaker to refer to their question and request a specific deliverable.
      const first=/^(?:(?:네|예|아까|그래서|그러니까)[,.\s]+){0,2}(?:저도|제가|저는|본\s*(?:의원|위원)(?:이|은)?)\s+/u.exec(text);
      if (!first) return false;
      const body=text.slice(first[0].length);
      if (officeMention.test(body) || /[?？]|님|위원장|의장|의원|위원(?:이|은|께서)|동료|선배|그분|께서|답변|대답|인용|대독|저희|질의하신|말씀하신/u.test(body) ||
          /(?:회의|의사|질문|질의)(?:을|를)?\s*진행|(?:제가|직접)[^.!?。！？]{0,16}(?:운영|담당|보고|설명|제출|맡고)|[.。!！]\s*(?:네|예)[,，.\s]/u.test(body)) return false;
      const recalled=recalledQuestion.exec(body);
      if (!recalled || recalled.index>44 || /[.!?。！？]/u.test(body.slice(0,recalled.index))) return false;
      const rest=body.slice(recalled.index+recalled[0].length);
      const detail=/(?:어떠한|어떤|어떻게|얼마|언제|어디|몇)[^.!?。！？]{3,56}(?:는지|인지)|(?:연도별|부서별|사업별|계약|사업비|예산|정산|집행|운영|지원|지급|추진)[^.!?。！？]{0,26}(?:내역|근거|현황|실적|목록|결과|자료)/u.exec(rest);
      return !!detail && /(?:제출|(?:추후|별도|정리|서면|나중|향후)[^.!?。！？]{0,30}보고)(?:을|를)?\s*(?:부탁\s*(?:드립니다|드리겠습니다|합니다)|해\s*주(?:세요|십시오|시기\s*바랍니다))[.!。！]?$/u.test(rest.slice(detail.index+detail[0].length));
    }
    const adjacentView=(a,b)=>a && b && a.name===b.name && a.role===b.role &&
      adjacent(a.cue,b.cue,gaps,policy.handoffSeconds) &&
      !crossesVisualBoundary(indexed.interruptions,a.at,b.end);
    const assignMember=(row,evidence,method)=>{
      if (result[row.id] && (result[row.id].name || result[row.id].role!=='질의자')) return;
      result[row.id]={name:row.name,role:'의원',confidence:'low',method,evidence,...(row.basis ? {basis:row.basis} : {})};
    };
    splitBusinessQuestions(meeting,ordered,result,indexed,gaps,assignMember);
    function closingBudgetOpinion(prior,cue,covered) {
      if (!prior || !/위원회/u.test(clean(meeting.title)) || covered.plates.length<2 ||
          !adjacent(prior.cue,cue,gaps,2,0.1) || gapTouches(prior.cue,cue,gaps)) return '';
      const lead=registeredStaffText(prior.cue).replace(/\s/g,''),body=registeredStaffText(cue).replace(/\s/g,'');
      if (!budgetRecommendation.test(body) || /[.!?。！？]/u.test(lead) ||
          !/(?:저희|우리)(?:상임위(?:원회)?|위원회|예결위)에서[^.!?。！？]{0,56}(?:다뤄|다루|심사|논의|심의)[^.!?。！？]{0,25}(?:고|또|서|만)$/u.test(lead)) return '';
      const joined=lead+body,other=joined.replace(/(?:의원장|위원장)님[,，]|위원장님(?:이|께서)|(?:의원|위원)님들/gu,'');
      if ([prior.cue,cue].some(c=>c.capture!=='player' || c.speakerConfirmed || c.speaker?.confirmed ||
          c.source==='minutes_aligned' || c.provisional || c.stage==='draft' || !cleanPersonalMemberCue(c) ||
          c.flags?.some(f=>f==='multi_speaker' || f==='mixed_speaker')) ||
          (result[prior.id] && result[prior.id].role!=='질의자') || TURN_CHAIR_RE.test(joined.replace(/계수조정/gu,'')) ||
          /[?？]|위원장|의장|님|답변|보고|설명드리|저희부서|집행부|대리|대행|선포|진행하|수고하셨|질의하실|발언하시/u.test(other) ||
          other.match(TURN_ANSWER_RE) || personalOtherIntro.test(other) || officeMention.test(other) ||
          meeting.members?.some(member=>joined.includes(member))) return '';
      const before=indexed.forCue(prior.cue);
      if (!before?.plates.length || indexed.interruptions.some(t=>t>=before.at && t<covered.end)) return '';
      const seen=coveredPersonalPlates(indexed.plates,before.at,covered.end),name=seen[0]?.members[0];
      if (!name || !uniqueMember(meeting,name) || seen[0].time-before.at>6500 || covered.end-seen.at(-1).time>6500 ||
          seen.at(-1).time-seen[0].time<Math.max(span,10000) || seen.some((p,i)=>!p.split || p.roles.length ||
            p.members.length!==1 || p.members[0]!==name || (i && p.time-seen[i-1].time>6500))) return '';
      return name;
    }
    const views=ordered.map(({id,cue},i)=>{
      const text=textOf(cue),covered=indexed.forCue(cue);
      if (!covered || cue.capture==='tab' || cue.speakerConfirmed || cue.source==='minutes_aligned') return null;
      if (budgetRecommendation.test(text.replace(/\s/g,''))) {
        const prior=ordered[i-1],name=closingBudgetOpinion(prior,cue,covered);
        if (name) assignMember({id,name},[prior.id,id],'연속 분할 화면 명패와 위원회 심의·계수조정 의견 종결 일치 (추정)');
        return null;
      }
      const recalled=recalledQuestion.test(text);
      // A short "제가 질의를 드린..." can also trigger the generic split
      // question scorer. A recollection needs the full follow-up test below.
      if (recalled && result[id]?.method?.startsWith('분할 화면 명패')) delete result[id];
      const followup=recalled && asksForFollowup(text),raw=clean(cue.rawText);
      const spellingOnly=followup && raw!==text && raw.replace(/지리를(?=\s*드린)/u,'질의를')===text;
      if (!registeredStaffText(spellingOnly ? {...cue,text:raw} : cue) || gapTouches(cue,cue,gaps) || personalQuoted.test(text) ||
          visualMixed.test(text) || TRANSFER.test(text) || TURN_CHAIR_RE.test(text) || notBusinessSpeaker.test(text) ||
          crossesVisualBoundary(indexed.interruptions,covered.at,covered.end)) return null;
      const {at,end}=covered;
      const nearby=coveredPersonalPlates(indexed.plates,at-6500,end);
      const latest=nearby.at(-1),name=latest?.members[0];
      if (!name || !uniqueMember(meeting,name) || (meeting.members || []).some(member=>text.includes(member))) return null;
      const role=splitOfficeRank(latest);
      if (role) {
        if (sustainedSplitName(indexed,covered,gaps,span,6500,null,role)!==name) return null;
      } else {
        if (covered.plates.length<2 || latest.time-nearby[0].time<span || latest.time<end-6500 ||
            nearby.some(row=>!row.verifiedSolo || row.split || row.roles.length || row.members.length!==1 || row.members[0]!==name) ||
            crossesVisualBoundary(indexed.interruptions,nearby[0].time,end)) return null;
      }
      return {id,cue,text,at,end,name,role,followup};
    });
    for (const [i,row] of views.entries()) {
      if (!row) continue;
      const {id,text}=row,prior=views[i-1],next=views[i+1];
      if (!row.role) {
        const followsComparison=adjacentView(prior,row) && budgetComparison.test(prior.text) &&
          /(?:[브프]리핑|설명)(?:을)?\s*(?:좀\s*)?해\s*주시죠[.。!！]?$/u.test(text);
        if ((committeeView.test(text) || budgetComparison.test(text) || followsComparison) &&
            !/저희|(?:예|네)[,，.\s]+(?:맞습니다|그렇습니다)|답변|보고|준비하고|검토하고|추진하고/u.test(text) &&
            !text.match(TURN_ANSWER_RE)) {
          assignMember(row,followsComparison?[prior.id,id]:[id],'지속된 단독 명패와 위원회 심사·예산 질의 문맥 일치 (추정)');
        }
        continue;
      }
      if (row.followup) {
        const seen=indexed.forCue(row.cue).plates;
        if (seen.length>=2 && seen.at(-1).time-seen[0].time>=span && seen.at(-1).time>=row.end-6500) {
          assignMember(row,[id],'지속된 분할 화면 명패와 본인 질의에 이은 구체적 자료 제출·보고 요청 일치 (추정)');
        }
        continue;
      }
      if (splitResponse.test(text) && !/[?？]|님|질의하겠|여쭤/u.test(text)) {
        if (!result[id]) result[id]={name:'',role:'답변자',confidence:'low',
          method:'분할 화면과 집행부의 직접적인 사업 수행 표현 (직책 미확인)',evidence:[id]};
        continue;
      }
      if (!adjacentView(row,next) || !splitResponse.test(next.text) || /[?？]|님|여쭤/u.test(next.text) ||
          !businessIssue.test(text) || !personalQuestionEnding(text) || /[?？].+\S|저희|답변|질의하실/u.test(text)) continue;
      // A long question can start with a vocative late in the preceding cue.
      const lead=adjacentView(prior,row) && /(?:도록|위해|위해서|경우|대한|있게|때문에|하는|관련해)$/u.test(prior.text) &&
        !/[?？]|저희|답변/u.test(prior.text) && /님[,，\s]/u.test(prior.text) ? prior : null;
      const combined=lead ? lead.text+' '+text : text;
      const calls=[...combined.matchAll(/(?:^|[.!。！]\s*)([가-힣A-Za-z]{2,18})님[,，\s]/gu)];
      const called=calls.length===1 ? captionRank(calls[0][1]) : '';
      if ((combined.match(/님/gu)||[]).length!==calls.length || calls.length>1 || (calls.length && !called)) continue;
      const conflict=called && called!==row.role;
      const evidence=[lead?.id,id,next.id].filter(Boolean);
      if (!conflict || lead) {
        const method='지속된 분할 화면 의원 명패와 구체적인 사업 질의·직후 답변 대조 (추정)';
        if (lead) assignMember(lead,evidence,method);
        assignMember(row,evidence,method);
      }
      for (const reply of [next,views[i+2]]) {
        if (reply!==next && (!adjacentView(next,reply) || !splitResponse.test(reply.text) || /[?？]|님|여쭤/u.test(reply.text))) break;
        const before=result[reply.id];
        if (before?.name || (before && before.role!=='답변자' && !captionRank(before.role))) continue;
        result[reply.id]={name:'',role:conflict ? '답변자' : row.role,confidence:'low',
          method:conflict ? '호칭과 화면 직책이 달라 답변자로만 추정' : '사업 질의 뒤 집행부 답변과 지속된 직책 명패 대조',
          evidence:[id,reply.id]};
      }
    }
  }
  // A member recounting the chair's past refusal is not granting the floor.
  function personalChairAction(text) {
    const account=/(?:위원장|의장)님?(?:께서|이|은)[^.!?。！？]{1,90}발언권을(?:제한|차단|박탈|거부)(?:하시고|하시며|하셨|한|했|하였)/u;
    if (budgetRecommendation.test(text.replace(/\s/g,''))) return TURN_CHAIR_RE.test(text.replace(/계수\s*조정/gu,''));
    return TURN_CHAIR_RE.test(account.test(text.replace(/\s/g,'')) ? text.replace(/발언권을/u,'') : text);
  }
  function personalStatement(words) {
    return /^(?:(?:네|예|위원장님|저는|제가|본(?:의원|위원)(?:이|은)?|먼저|오늘|지금|오전|오후|회의|시작|진행|에|이|을|를|앞서(?:서)?|[,，.。])){0,14}의사진행발언(?:을|권을)?(?:신청|요청)(?:했|하였|드렸)습니다(?:[.!。！]|$)/u.test(words) ||
      /(?:^|[.!。！])(?:네|예|저는|그러나|다만)?[,，]?본(?:의원|위원)(?:은|이|의|으로서)[^.!?。！？]{0,65}(?:의견|입장|견해|생각|판단|주장|우려|제안|촉구|반대|찬성)(?:을|를|은|이|에|으로|합니다|드립니다)/u.test(words);
  }
  // This evidence is local to a single shot and never seeds the general
  // question/answer model. Every continuation needs its own verified frame.
  function soloMemberSpeech(meeting,ordered,result,indexed,gaps) {
    if (!/위원회/u.test(clean(meeting.title))) return;
    let prior=null;
    for (const {id,cue} of ordered) {
      const previous=prior;
      prior=null;
      if (cue.capture!=='player' || cue.speakerConfirmed || cue.speaker?.confirmed || cue.source==='minutes_aligned' ||
          cue.provisional || cue.stage==='draft' || cue.flags?.some(f=>f==='multi_speaker' || f==='mixed_speaker') ||
          (!previous && !/(?:의사\s*진행\s*발언|본\s*(?:의원|위원))/u.test(textOf(cue)))) continue;
      const text=registeredStaffText(cue), words=text.replace(/\s/g,'');
      const anchor=personalStatement(words);
      if ((!anchor && !previous) || words.length<10 || !cleanPersonalMemberCue(cue) ||
          personalChairAction(text) || personalOtherIntro.test(text) ||
          personalStaffAddress.test(words.replace(/위원장님(?=께서|[,，]?(?:그리고)?동료(?:의원|위원)여러분)/gu,'')) ||
          visualMixed.test(text) || ANSWER_TO_OTHER.test(text) || text.match(TURN_ANSWER_RE) ||
          /[?？]|저희|집행부에서는|(?:위원장|의장)으로서|나오셔서|발언하시|하라고|주시기바랍니다|대독|대신|대리진행|(?:답변|보고|설명)드리|수고하셨|선포합니다|상정합니다|마치겠습니다/u.test(words) ||
          /(?:발언|의견|질의|말씀|질문|토론)(?:을|를)?(?:듣|받|청해|허용|허락|넘기|시작)(?:겠|도록|하겠|해주)|회의를?진행하겠/u.test(words)) continue;
      const covered=indexed.forCue(cue), seen=covered?.plates;
      const name=seen?.[0]?.verifiedName;
      if (!name || !uniqueMember(meeting,name) || gapTouches(cue,cue,gaps) ||
          (result[id] && (result[id].name ? result[id].name!==name || !['의원','위원'].includes(result[id].role) : result[id].role!=='질의자'))) continue;
      const {at,end}=covered, first=seen[0].time, last=seen.at(-1).time;
      const samePlate=p=>!p.split && !p.roles.length && p.verifiedName===name && p.members.length===1 && p.members[0]===name;
      if (first-at>6500 || end-last>6500 || indexed.interruptions.some(t=>t>=at && t<end) ||
          seen.some((p,i)=>!samePlate(p) || (i && p.time-seen[i-1].time>6500))) continue;
      const continuing=previous && previous.name===name && adjacent(previous.cue,cue,gaps,2,0.1) &&
        first>previous.last && first-previous.last<=6500 && !indexed.interruptions.some(t=>t>=previous.last && t<at) &&
        coveredPersonalPlates(indexed.plates,previous.last,at).every(samePlate);
      if (!continuing && (!anchor || last-first<5000)) continue;
      // A possessive reference to a colleague's argument is not an invitation.
      const reference=/(?:의원|위원)님?의[^.!?。！？]{0,24}(?:발언|의견|주장|질의|요청)/u.test(words);
      if (/(?:의원|위원)님(?!의)/u.test(words) || meeting.members.some(member=>words.includes(member) &&
          (!reference || member===name || !new RegExp(escapeRegExp(member)+'(?:의원|위원)님?의','u').test(words)))) continue;
      if (!anchor && !reference &&
          !/(?:회의(?:록|에서|가|에|말미)|의사진행|발언권|찬반토론|반대의견|삭감의견|위원회|동료위원|안건|의회의|의정활동|위원들)/u.test(words)) continue;
      const origin=anchor ? id : previous.origin;
      if (!result[id]?.name) result[id]={name,role:'의원',confidence:'low',
        method:'단독 화면의 반복 명패와 본인 의사진행 발언·의견 개진 문맥 일치 (추정)',
        evidence:origin===id ? [id] : [origin,id]};
      prior={name,cue,last,origin};
    }
  }

  function personalPlateTitle(plates, solo) {
    let observed='';
    for (const row of plates) {
      if (row.hasMember && !row.roles.length) return '';
      if (!row.roles.length) continue;
      const role=row.roles.length===1 && personalTitle(row.roles[0]);
      if (!role || (solo && (row.split || row.hasMember)) || (observed && !samePersonalTitle(observed,role))) return '';
      if (role.length>observed.length) observed=role;
    }
    return observed;
  }
  function personalStaffTitles(ordered,result,indexed,gaps) {
    const {interruptions} = indexed, dialogues = [];
    const questions = ordered.map(({cue})=>addressForPersonalQuestion(cue));
    for (const [index,{id,cue}] of ordered.entries()) {
      if (questions[index]) {
        if (!result[id] && !gapTouches(cue,cue,gaps)) result[id]={name:'',role:'질의자',confidence:'low',
          method:'한 직책을 직접 호칭한 질문·답변 요청 (실명 미확인)',evidence:[id]};
        continue;
      }
      const existing = result[id], prior = ordered[index-1], question = questions[index-1], called = question?.title;
      const weakReply = existing && !existing.name && (existing.role==='답변자' ||
        /^(?:직전 질의 또는 자기소개에 바로 이어진 응답 표현|직책을 호칭한 질문 뒤 바로 이어진 답변 cue)/u.test(existing.method));
      const text = textOf(cue);
      const spoken = officeSpeech(text).match(/^(?:(?:네|예|저는)[,，.\s]+){0,2}((?:AI\s*)?[가-힣]+(?:\s+[가-힣]+){0,2}?)\s*입니다(?:[.!。！]|$)/u);
      const introduced = spoken ? personalTitle(spoken[1]) : '';
      // Preserve stronger evidence. An explicitly spoken office and matching plate
      // may expand a generic rank (e.g. 국장) without inferring a person's name.
      if (existing && !weakReply && !(introduced && !existing.name &&
          samePersonalTitle(existing.role,introduced) && /직책 자기소개/u.test(existing.method || ''))) continue;
      if (!personalAnswer(text,cue,!called && introduced)) continue;
      const covered = indexed.forCue(cue);
      if (!covered || gapTouches(cue,cue,gaps) || crossesVisualBoundary(interruptions,covered.at,covered.end)) continue;
      const read = personalPlateTitle(covered.plates,!called);
      if (called) {
        const before = captureTime(prior.cue.observedAt);
        if (!read || !samePersonalTitle(called,read) || !Number.isFinite(before) ||
          !adjacent(prior.cue,cue,gaps,policy.handoffSeconds) || crossesVisualBoundary(interruptions,before,covered.end)) continue;
        const role = called.length>read.length ? called : read;
        result[id]={name:'',role,confidence:'low',
          method:'직책을 부른 질문 뒤 이어진 답변과 화면 명패 직책 일치 (실명 미확인)',evidence:[prior.id,id]};
        if (question.question) dialogues.push({question:prior,answer:{id,cue},role});
      } else if (read && !personalStaffAddress.test(textOf(prior?.cue))) {
        const firstPerson = /^(?:네|예)[,，.\s]+(?:제가|저희가|저희는)\s/u.test(text) ||
          /^(?:제가|저희가|저희는)\s/u.test(text) && /(?:질의하신|질문하신|물으신|답변\s*드리|말씀하신)/u.test(text);
        if ((introduced && samePersonalTitle(introduced,read)) || (!introduced && firstPerson)) {
          result[id]={name:'',role:introduced && introduced.length>read.length ? introduced : read,confidence:'low',
            method:'단일 화면의 명패와 직접 답변·직책 자기소개를 대조한 직책 (실명 미확인)',evidence:[id]};
        }
      }
    }
    return dialogues;
  }
  const personalMemberIntro = /^(?:(?:네|예|안녕하십니까|안녕하세요)[,，.!?\s]+){0,2}(?:(?:저는|제가)\s+([가-힣]{2,4})\s*(?:의원|위원)?|([가-힣]{2,4})\s*(?:의원|위원)|(?:의원|위원)\s+([가-힣]{2,4}))\s*입니다(?:[.!。！\s]|$)/u;
  const personalOtherIntro = new RegExp(String.raw`(?:의원|위원|${personalTitleWords})(?:\s+[가-힣]{2,4})?\s*입니다`,'u');
  function personalSpokenMember(meeting, text) {
    const intro = text.match(personalMemberIntro) || text.match(SELF_NAME);
    if (!intro) return '';
    const rest=text.slice(intro[0].length).trim();
    if (personalOtherIntro.test(rest) || /^(?:네|예|맞습니다|그렇습니다)(?:[,，.!?\s]|$)/u.test(rest)) return '';
    const spoken = intro[1] || intro[2] || intro[3];
    if (uniqueMember(meeting,spoken)) return spoken;
    const length=[...spoken].length;
    const matches = [...new Set(meeting.members || [])].filter(name=>typeof name==='string' && length>=3 && name.length===length &&
      name[0]===spoken[0] && [...name].filter((letter,index)=>letter!==spoken[index]).length===1);
    return matches.length===1 && uniqueMember(meeting,matches[0]) ? matches[0] : '';
  }
  function namedPersonalPlate(meeting, plates, dialogue) {
    let name='', role='';
    for (const row of plates) {
      if (!row.hasMember && !row.roles.length) continue;
      const observed = row.members.length===1 ? row.members[0] : '';
      if (!observed || row.roles.length>1 || !uniqueMember(meeting,observed) || (name && name!==observed)) return null;
      if (dialogue) {
        const titled = row.roles.length===1 && personalTitle(row.roles[0]);
        if (!row.split || !titled || (role && !samePersonalTitle(role,titled))) return null;
        if (titled.length>role.length) role=titled;
      }
      name=observed;
    }
    return name ? {name,role} : null;
  }
  function cleanPersonalMemberCue(cue) {
    const text = textOf(cue);
    return !uncertain(cue) && !QUOTED.test(text) && !personalQuoted.test(text) && !TRANSFER.test(text) &&
      !/대신\s*(?:말씀|읽|제가|저희가)|인용|낭독|잠깐만요/u.test(text);
  }
  function personalMemberNames(meeting,ordered,result,indexed,gaps,dialogues) {
    for (const {id,cue} of ordered) {
      if (result[id]?.name || (result[id]?.role && result[id].role!=='의원' && result[id].role!=='질의자') ||
        !cleanPersonalMemberCue(cue) || ANSWER_TO_OTHER.test(textOf(cue))) continue;
      const spoken = personalSpokenMember(meeting,textOf(cue));
      if (!spoken || hasOtherMember(cue,meeting,spoken)) continue;
      const covered = indexed.forCue(cue);
      if (!covered || gapTouches(cue,cue,gaps) || crossesVisualBoundary(indexed.interruptions,covered.at,covered.end) ||
        namedPersonalPlate(meeting,covered.plates,false)?.name!==spoken) continue;
      result[id]={name:spoken,role:'의원',confidence:'low',
        method:'의원 자기소개와 같은 시각의 공식 명부 명패 일치로 추정',evidence:[id]};
    }
    for (const {question,answer,role} of dialogues) {
      if (result[question.id]?.name || (result[question.id]?.role && result[question.id].role!=='질의자') ||
        !cleanPersonalMemberCue(question.cue) || !cleanPersonalMemberCue(answer.cue) ||
        personalOtherIntro.test(textOf(question.cue)) || personalOtherIntro.test(textOf(answer.cue))) continue;
      const before = indexed.forCue(question.cue), after = indexed.forCue(answer.cue);
      if (!before || !after || after.at<before.end-100) continue;
      const asked = namedPersonalPlate(meeting,before.plates,true), replied = namedPersonalPlate(meeting,after.plates,true);
      if (!asked || !replied || asked.name!==replied.name || !samePersonalTitle(asked.role,replied.role) ||
        !samePersonalTitle(asked.role,role) || !samePersonalTitle(replied.role,role) ||
        hasOtherMember(question.cue,meeting,asked.name) || hasOtherMember(answer.cue,meeting,asked.name)) continue;
      result[question.id]={name:asked.name,role:'의원',confidence:'low',
        method:'직책을 부른 질문과 답변에 같은 의원·직책 명패가 표시되어 질의자를 추정',evidence:[question.id,answer.id]};
    }
  }
  // ── Gwangjin + Gyeonggi Meeting Structure Turn Model (L1-L4) ──
  // Tracks committee chair calls, member Q&A turns and executive reports/answers.
  // P0 (2026-12-07): a member's real name is given only to a non-weak question inside an
  // uninterrupted, unexpired turn opened by an explicit call or self-introduction. Weak or
  // ambiguous cues fall back to role-only ('질의자') or abstain (name '').
  const TURN_CALL_RE = /(?:^|[^가-힣])([가-힣]{1,4})\s*(?:이\s*)?(?:의원|위원|형)님?[,.\s]*(?:(?:먼저|추가로|추가|보충|계속|계속해서|마저)\s*)?(?:(?:질의|지리|치료|질문|발언|말씀)(?:을|를)?\s*(?:해\s*주|하시(?:기|고|죠|라|러|어|오|십시오|ㄹ|는\s*걸로)|하(?:세요|십시오|시죠|는\s*걸로)|주(?:세요|십시오|시기|시고)|부탁)|(?:추가(?:로)?\s*(?:하실\s*)?(?:말씀|질의|질문)|더\s*하실\s*(?:말씀|질의))\s*(?:있으십니까|있으시죠|있으세요|계십니까))/;
  const TURN_CALL_ALT_RE = /(?:다음은|이어서|그러면)\s+(?:우리\s+)?([가-힣]{1,4})\s*(?:이\s*)?(?:의원|위원)님(?:[,.\s]+(?:(?:먼저|추가|보충)\s*)?(?:질의|지리|치료|질문|발언|말씀(?!에\s*이어|하신))|[.,?\s]*$)/;
  const TURN_SPONSOR_PRESENT_RE = /(?:^|[^가-힣])([가-힣]{2,4})\s*(?:이\s*)?(?:의원|위원)님\s*나오셔서.{0,120}?(?:제안\s*설명|심사\s*보고|청원.{0,24}설명|설명(?:을|를)?\s*해\s*주)/;
  const TURN_CALL_TAIL_RE = /(?:질의|지리|치료)(?:하시라요|하시러|하실\s*(?:의원|위원)님)[.,\s]+([가-힣]{1,4})\s*(?:이\s*)?(?:의원|위원|형)님[.,?\s]*$/;
  const TURN_CALL_BARE_TAIL_RE = /(?:수고(?:많이)?하셨습니다|다음은|이어서)[.,\s]+([가-힣]{2,4})\s*(?:이\s*)?(?:의원|위원|형)?님[.,?\s]*$/;
  const TURN_END_RE = /(?:^|[^가-힣])([가-힣]{1,4})\s*(?:이\s*)?(?:의원|위원|형)님?[,.\s]*(?:수고|고생)(?:\s*많이)?\s*하셨습니다/;
  // 2026-12-07 (2878 c0050): "조 의원, 의원님, 고맙습니다." The chair thanks the member by name as the
  // final sentence. The name must resolve to the DB roster (and to the current member inside a named turn).
  const TURN_END_THANKS_RE = /(?:^|[.!?]\s+)(?:(?:예|네)[,.\s]+)?([가-힣]{1,4})\s*(?:이\s*)?(?:의원|위원|부의장|위원장)님?(?:[,.\s]+(?:의원|위원)님)?[,.\s]*(?:고맙습니다|감사합니다|(?:수고|고생)(?:\s*많이)?\s*하셨습니다)[.!]?\s*$/;
  // Short procedural follow-up right after a closing ("없습니까?", "또 없으십니까?").
  const TURN_CHAIR_FOLLOWUP_RE = /^(?:(?:예|네)[,.\s]*)?(?:(?:또|더)\s*)?(?:질의\s*)?(?:없습니까|없으십니까|없으시죠|없으세요|없으신가요)[?？.!]?$/;
  // 2026-12-07 (2878 c0052): a 15s Whisper chunk merges the chair's bare formal call ("서운경 의원님.")
  // with the called member's opening ("실장님.") and an official's acknowledgement ("네.").
  const TURN_MERGED_CALL_RE = /^\s*(?:(?:예|네|그럼|그러면|다음은?)[,.\s]+)?([가-힣]{2,4})\s*(?:의원|위원)님[.!?]\s+(.+)$/;
  const TURN_MERGED_CITE_RE = /^(?:말씀|질의하신|질문하신|지적하신|언급|저희|제가\s*(?:답변|말씀))/;
  // "조희원님." / "예, 서은경 위원님." / "예, 우리 이상호 위원님."
  const TURN_BARE_CALL_RE = /^\s*(?:((?:예|네|그럼|그러면|다음은?)[,.\s]+))?(?:우리\s+)?([가-힣]{2,4})\s*(?:이\s*)?(의원|위원|형)?님[.?]?\s*$/;
  // Procedural chair phrasing only. A member's "다른 대안은 없으십니까?" is a question, not a chair cue.
  const TURN_CHAIR_RE = /(?:또\s*)?(?:질의하실|지리하실|지리하시|질의해\s*주시기\s*바랍니다|질의해\s*주십시오)|수고하셨습니다\.?\s*(?:또|다른|다음)|감사를\s*(?:마치|실시|속개|속기|중지)|자리에\s*앉아|의석을\s*정돈|(?:정회|산회|속개|휴회)(?:하고자|를\s*선포|을\s*선포|하겠)|원활한\s*(?:회의|의사)\s*진행을\s*위하|선서를?\s*(?:해|하여)|다음은\s*\d+쪽|요구\s*목록|질의와\s*토론(?:을\s*)?(?:하실|할)\s*(?:의원|위원)|(?:질의|질문|발언)(?:하실|할|하시는)\s*(?:의원|위원)(?:님)?(?:들)?.{0,8}(?:없으시죠|없으십니까|없으시면|계십니까|계시죠|계시면|있으십니까|안\s*계)|(?:다른|또\s*다른|추가|더)\s*(?:질의|의견|하실\s*의견|질문)(?:이|은|는|가)?\s*(?:있으십니까|없으십니까|있습니까|없습니까|없으세요|없으시죠|계십니까)|(?:이의|다른\s*의견)(?:이|은|는|가)?\s*(?:있으십니까|없으십니까|없으시죠|있습니까|없습니까|없으시면)|질의와\s*토론을\s*종결|(?:원안|수정)\s*가결|(?:가결|채택|부결)(?:되었음을|되었습니다)|선포합니다|상정합니다|의사일정\s*제?\d+항|본\s*안건에\s*대하여|마이크\s*(?:를\s*)?켜|발언권을|옆에서\s*얘기하지|(?:자[,\s]+)?조용히\s*하(?:세요|십시오|시기)|자제해\s*주(?:세요|십시오|시기)|말씀하지\s*마시|(?:간단히|간략히|짧게)\s*(?:답변|말씀|설명|정리|마무리)(?:해\s*주|부탁)|(?:시간\s*관계상|마무리해\s*주|정리해\s*주)(?:세요|십시오|시기)|(?:다음\s*부서|다음으로\s*넘어가|계속\s*진행하겠|심사를\s*계속|계수\s*조정)|^(?:(?:예|네)[,\s]*)?(?:또|더)\s*(?:다른\s*)?(?:의원|위원)님(?:들)?\s*(?:계십니까|안\s*계십니까|없으십니까|없으시죠|있으십니까)?[?？.]?$/;
  // A bare "수고하셨습니다." is a chair transition only right after a closing remark or another chair cue.
  const TURN_BARE_THANKS_RE = /^(?:(?:예|네)[,.\s]*)?(?:수고|고생)(?:\s*많이)?\s*하셨습니다[.!]?$/;
  const TURN_MEMBER_CLOSING_RE = /(?:^|[\s,.])이상입니다[.!]?$|이상\s*(?:으로\s*)?(?:제\s*)?(?:질의|질문|발언)?(?:를|을)?\s*마치(?:겠습니다|도록)|(?:제\s*)?(?:질의|질문)(?:를|을|는)?\s*마치겠습니다/;
  const TURN_REPORT_FINISH_RE = /(?:이상(?:으로)?\s*(?:.*?)?(?:설명|보고)(?:을|를)?\s*마치(?:겠습니다|도록)|경청해\s*주셔서\s*감사합니다|(?:^|[\s,.])이상입니다[.!]?$)/;
  const REPORT_APPROVAL_REQUEST = /(?:가결|의결|승인)(?:을|를)?\s*(?:해|하여)\s*주(?:실\s*것을|시기를?)\s*(?:요청|부탁|당부)\s*드립니다[.!。！]?$/u;
  const REPORT_CONCLUSION = /(?:^|[.!。！]\s*)이상(?:으로)?\s*[^.!?。！？]{0,48}(?:설명|보고)(?:을|를)?\s*마치(?:겠습니다|도록\s*하겠습니다)(?:[.!。！]?\s*감사합니다)?[.!。！]?$/u;
  const TURN_REPORT_START_RE = /(?:나오셔서|나와서|나와\s*주시기|나와\s*주십시오).{0,80}?(?:설명|보고|말씀)(?:을|를)?\s*(?:해|하여|드리)|다음은\s+[^.]{0,30}(?:과장|국장|소장|본부장|센터장|담당관|공보관|감사관|소통관|팀장|주무관|전문위원)님|(?:과장|국장|소장|본부장|센터장|담당관|팀장|주무관)님\s*(?:자리로\s*)?(?:나와\s*주|나오셔서|나와서)/;
  const TURN_REPORT_END_RE = /(?:과장|국장|소장|본부장|센터장|담당관|공보관|감사관|소통관|팀장|주무관|전문위원)님[,.\s]{0,6}수고(?:많이)?하셨습니다/;
  const TURN_DEPT_END_RE = /(?:감사를|보고를|설명을|안건\s*심사를)\s*마치겠습니다|(?:정회|산회|감사\s*중지)(?:를|을)?\s*(?:선포|하겠)/;
  const TURN_OFFICIAL_TITLE_RE = /([가-힣]{0,8}?(?:사업소장|본부장|센터장|담당관|공보관|감사관|소통관|재난안전관|전문위원|주무관|실장|국장|과장|소장|원장|부장|팀장))(?:님)?/g;
  // Question framing only. A title mentioned inside a statement ("팀장님이 현장에 나가 있습니다") is not a question.
  const TURN_ASK_RE = /(?:요|까|죠|나요|가요|어요|세요|니까|습니까|래요|데요)\?|\?$|해\s*주(?:세요|십시오|시기\s*바랍니다|시고)|검토해\s*주|시정해\s*주|제출해\s*주|신경\s*(?:좀\s*)?써|제가\s*(?:보기에|볼\s*때|들은|여쭤|질의|질문)|본\s*의원|하시는\s*거예요|잖아요|이상입니다|여기까지\s*하겠|않을까|말이\s*안\s*되|바랍니다\.?$|한\s*가지\s*더|여쭤보고\s*싶|질의(?:하겠|드리겠)|(?:인가요|건가요|맞나요|있나요|없나요|되나요|할까요|될까요|어떨까요|않겠어요|해야\s*되나|어떻게\s*생각|궁금한데|궁금합니다)(?=[.!\s]|$)/g;
  // "제가 알기로는" is ambiguous: a member challenging an answer (VOD 5552 12:09) or an official answering
  // a direct question (2878 c0074). It counts as question framing only when it does not reply to a '?' question.
  const TURN_ASK_KNOW_RE = /제가\s*알기로/;
  // Vocative address of an official at the start of a sentence ("과장님, ..." / "네, 국장님.").
  const TURN_VOCATIVE_RE = /(?:^|[.!?]\s+)(?:(?:네|예|아니|그럼|그러면|그리고|근데|그런데|자|저기|우리)[,\s]+)*[가-힣]{0,8}?(?:과장|국장|소장|팀장|부장|센터장|담당관|공보관|감사관|소통관|사업소장)님(?=[,.!?\s]|$)/g;
  const TURN_ANSWER_RE = /(?:네|예)[,.\s]+저희(?:가|는)|저희\s*(?:부서|시|과|국|쪽|사업소|소관|진흥원|공사|재단|공단|측|입장)|(?:답변|설명|보고|검토|확인|제출|조치|반영|추진|시정|보완|개선|협의|노력|준비|별도로|추후)(?:\s*해)?\s*(?:드리|하|하도록\s*하)겠습니다|^(?:네|예)[,.\s]*(?:위원|의원)님|^(?:네|예)[,.\s]+(?:그렇습니다|아닙니다|말씀드리면|별도로)|(?:위원|의원)님(?:께서|이)?\s*(?:말씀|지적|질의|죄송|궁금)|확인해서|확인\s*후|답변드리|대답드리|죄송합니다|양해해\s*주|발령받았습니다|부임했습니다|대신\s*(?:답변|말씀|설명)|(?:설명|말씀|답변)\s*드려도|보충\s*설명|^(?:네|예)[,\s]*드리겠습니다|(?:추진하고|검토하고|운영하고|진행하고)\s*있습니다\.?$/g;
  // Unmistakable council-member framing that must never be labeled as executive staff ('과장'/'실장'/etc.).
  const TURN_MEMBER_SPEECH_RE = /본\s*(?:의원|위원)|질의를?\s*(?:드리|하)|질문을?\s*(?:드리|하)|여쭤보|선배[·\s]*동료\s*(?:의원|위원)|존경하는\s*(?:(?:\d+만\s*)?성남\s*)?시민|제안\s*설명|집행부(?:에|가|는|에서)?\s*(?:요구|촉구|지적|임무)|(?:요구|촉구)합니다/;
  // Second-person address to a council member ("위원님, ...", "서은경 위원님, ...") used by chair/officials, not by the member themselves.
  const TURN_ADDRESS_MEMBER_RE = /(?:^|[.!?]\s+)(?:(?:네|예|자|그럼|그러면|잠깐만요|잠시만요)[,.\s]+)*(?:[가-힣]{1,4}\s*)?(?:의원|위원)님(?:들)?(?=[,.!?\s]|$)/;
  const BOGUS_OFFICIAL_TITLES = new Set(['여과장','교과장','성과장','결과장','효과장','통과장','초과장','경과장','인과장','사과장','일과장']);
  const TURN_GREETING_RE = /^(?:안녕하십니까|안녕하세요)[?？.!]?$/;
  const TURN_SHORT_ACK_RE = /^(?:네|예|아니요|아니오|맞아요|그렇죠|네,\s*네|예,\s*예)[.!?,\s]*$/;
  const TURN_BRIEF_VOCATIVE_ACK_RE = /^(?:(?:네|예|아니)[,.\s]+)?[가-힣]{0,8}?(?:과장|국장|소장|팀장|부장|센터장|담당관|공보관|감사관|소통관|사업소장)님(?:[,.\s]*(?:고생\s*많으십니다|감사합니다|안녕하세요|안녕하십니까))?[.!?,\s]*$/;
  const TURN_BARE_CLOSING_RE = /^(?:(?:네|예)[,.\s]+)?이상입니다[.!?,\s]*$/;
  const TURN_REQUEST_REPLY_RE = /(?:답변|설명|대답|말씀|브리핑)(?:을|를)?\s*(?:좀\s*)?(?:(?:해|하여)\s*주(?:시기\s*바랍니다|세요|십시오|시죠)|부탁(?:드리겠습니다|드립니다))[.。!！\s]*$/u;
  const REQUESTED_EXPLANATION = /^(?:(?:네|예)[,，.\s]+)?저희(?:가|는)\s+[^?？]{6,}(?:습니다|입니다|이고요)[.!。！]?$/u;
  const FUTURE_ACTION_REPLY = /^(?:네|예)[,，.\s]+(?:앞으로|(?:향후|추후)에?|다음부터|다음에)는?\s+[^?？]{4,}하겠습니다[.!。！]?$/u;
  const QUESTION_OR_CHALLENGE = /[?？]$|(?:잖아요|아닙니까|않습니까)(?:[,，\s]+(?:그러면|그럼|이거))?[.!。！]?$/u;
  const RECEIVED_REPLY = /^(?:(?:네|예)[,，.\s]+)?(?:잘\s*)?알겠습니다(?:[,，.\s]+(?:하여튼|아무튼)(?:\s*간)?)?[.!。！]?$/u;
  function mixedHandoff(text) {
    if (MIXED_HANDOFF.test(text)) return true;
    if (!/[.!?。！？]\s*\S/u.test(text) || !/(?:설명|보고|브리핑|답변|대답|말씀|앞으로|향후|추후|다음)/u.test(text)) return false;
    const phrases=text.split(/(?<=[.!?。！？])\s*/u);
    let finished=false;
    for (let i=1;i<phrases.length;i++) {
      const previous=phrases[i-1], next=phrases[i];
      finished ||= REPORT_CONCLUSION.test(previous);
      if (finished && TURN_REPORT_END_RE.test(next)) return true;
      if (TURN_REQUEST_REPLY_RE.test(previous) && (TURN_GREETING_RE.test(next) ||
          /^(?:(?:네|예)[,，.\s]|저희(?:가|는)\s|답변\s*드리)/u.test(next))) return true;
      if (QUESTION_OR_CHALLENGE.test(previous) && FUTURE_ACTION_REPLY.test(next)) return true;
    }
    return false;
  }
  // Another speaker asking for the floor inside the current turn. Humble forms are the answering official.
  const TURN_FLOOR_REQUEST_RE = /(?:말씀|발언|질의|질문|한\s*?마디|얘기|의견)(?:을|를)?\s*(?:좀\s*|한번\s*|한\s*번\s*|만\s*|잠깐\s*)*(?:해도|드려도)\s*(?:될까요|되겠습니까|되겠어요|돼요|괜찮)|정회.{0,12}요청|의사\s*진행\s*발언|위원장님[,.\s]*(?:잠깐|저\s|의사|발언)|제가\s*(?:끼어|잠깐\s*말씀)/;
  const TURN_OFFICIAL_FLOOR_RE = /드려도|설명|보충|답변/;
  const TURN_CITE_MEMBER_RE = /([가-힣]{2,4})\s*(?:의원|위원)님(?:이|께서)?\s*(?:말씀|질의|질문|지적|언급|얘기)/g;

  function fallbackMatchMember(heard, roster, options = {}) {
    const raw = String(heard ?? '').replace(/[^가-힣]/gu, '');
    const members = [...new Set((Array.isArray(roster) ? roster : []).map(clean).filter(Boolean))];
    if (!raw || !members.length) return null;
    if (members.includes(raw)) return raw;
    if (raw.length === 1) {
      if (options.allowSurname !== true) return null;
      const hits = members.filter(m => m[0] === raw);
      return hits.length === 1 ? hits[0] : null;
    }
    const trimmed = raw.length >= 3 && raw.endsWith('이') ? raw.slice(0, -1) : raw;
    if (members.includes(trimmed)) return trimmed;
    if (options.exactOnly) return null;
    const near = members.filter(m => nearRosterName(trimmed, m));
    return near.length === 1 ? near[0] : null;
  }

  function matchRosterMember(heard, meeting, options = {}) {
    const members = Array.isArray(meeting?.members) ? meeting.members : [];
    if (!members.length) return null;
    const excludeNames = meeting[blockedStaffNames] ? [...meeting[blockedStaffNames]] :
      (meeting?.staffRoster || []).map(row => row?.name).filter(Boolean);
    let matched = null;
    if (options.exactOnly) {
      // Informal address ("형님") never goes through fuzzy or surname-only matching.
      const raw = String(heard ?? '').replace(/[^가-힣]/gu, '');
      const trimmed = raw.length >= 3 && raw.endsWith('이') ? raw.slice(0, -1) : raw;
      matched = [raw, trimmed].find(name => name.length >= 2 && members.map(clean).includes(name) && !excludeNames.includes(name)) || null;
    } else if (nameCorrection?.matchMember) {
      matched = nameCorrection.matchMember(heard, members, {...options, excludeNames});
    } else {
      matched = fallbackMatchMember(heard, members.filter(name => !excludeNames.includes(clean(name))), options);
    }
    return matched && uniqueMember(meeting, matched) ? matched : null;
  }

  // Honorific used right after the called name: formal (의원님/위원님) or informal (형님).
  function callHonorific(match) {
    if (!match) return '';
    const whole = match[0], name = match[1] || '';
    const tail = name ? whole.slice(whole.lastIndexOf(name) + name.length) : whole;
    if (/^\s*(?:이\s*)?(?:의원|위원)/.test(tail)) return 'formal';
    if (/^\s*(?:이\s*)?형님/.test(tail)) return 'informal';
    return '';
  }

  function extractExecutiveTitle(text) {
    let found = '';
    for (const match of text.matchAll(TURN_OFFICIAL_TITLE_RE)) {
      const title = clean(match[1]);
      if (!title || /위원/.test(title) || BOGUS_OFFICIAL_TITLES.has(title)) continue;
      found = title;
    }
    return found;
  }

  function matchExecutiveRole(roleText, meeting, heardName = '') {
    if (!roleText) return null;
    if (meeting.staffLabelsOnly===true) return {name:'',role:captionRank(roleText) || roleText};
    if (nameCorrection?.matchStaff) {
      const matched = nameCorrection.matchStaff(roleText, meeting?.staffRoster, heardName);
      if (matched) return matched;
    }
    return {name: '', role: roleText, source: ''};
  }

  function idleTurnState() {
    return {mode: 'idle', member: '', officialRole: '', officialName: '', lastSide: ''};
  }

  // 2026-12-07 (2878 c0016-c0019, c0055): Whisper hallucinates the committee name alone ("경제환경위원회.",
  // "예산, 경제환경위원회."). Such a cue carries no speaker evidence and must not move the turn state.
  function committeeEcho(meeting, text) {
    const spoken = clean(text).replace(/^(?:예산|예)\s*[,.]?\s*/, '').replace(/[\s.,!?·。！？]/g, '');
    if (!spoken) return false;
    const names = [meeting?.committee, meeting?.title, ...(clean(meeting?.title).match(/[가-힣]+위원회/g) || [])]
      .map(value => clean(value).replace(/\s/g, '')).filter(Boolean);
    return names.includes(spoken);
  }

  function meetingTurnModel(meeting, ordered, result, observations, gaps, visible, mayUsePriorStaff, ocrConflicts = new Set(), boundaries = [], personalIndex = null, listRanks = null) {
    if (ordered.some(({cue}) => cue.audioPodium)) return idleTurnState();
    const isPlenary = clean(meeting?.title).includes('본회의');
    const roster = Array.isArray(meeting?.members) ? meeting.members : [];
    const hasAnyRoster = roster.length > 0 || (Array.isArray(meeting?.staffRoster) && meeting.staffRoster.length > 0);
    const isCouncilBody = hasAnyRoster || /(?:위원회|본회의|의회|임시회|정례회|행정사무감사)/.test(clean(meeting?.title));
    const turnBreak = policy.turnBreakSeconds || 45;
    const maxAge = Number.isFinite(policy.turnMaxAgeSeconds) && policy.turnMaxAgeSeconds > 0 ? policy.turnMaxAgeSeconds : Infinity;
    const independentMs = Number.isFinite(policy.independentPlateMs) ? policy.independentPlateMs : 10_000;
    const safeVisible = visible instanceof Map ? visible : new Map();
    const evidenceById=new Map(ordered.map(({id,cue})=>[id,cue]));
    let memberProof=null,officialProof=null;
    function staleProof(proof,cue) {
      if (!proof) return true;
      const elapsed=captureTime(cue.observedAt)-captureTime(proof.observedAt);
      return elapsed>turnBreak*1000 || elapsed<0 || number(cue,'start')-number(proof,'start')>turnBreak;
    }

    const state = {
      mode: 'idle',
      member: '',
      memberEvidence: '',
      memberMethod: '',
      officialRole: '',
      officialName: '',
      officialEvidence: '',
      expectAnswer: false,
      lastSide: '',
      lastCue: null,
      lastText: '',
      lastActiveStart: NaN,
      lastActiveEnd: NaN,
      turnStart: NaN,
      turnAnchor: NaN,
      justCalled: false,
      interrupted: false,
      closing: false,
      expired: false,
      plateConflict: false,
      sightings: [],
      lastNamedQ: '',
      hasAskedQuestion: false,
      strongAnswerAnchor: false,
      recentSelfIntroAt: -Infinity,
    };

    function resetTurn() {
      state.mode = 'idle';
      state.member = '';
      state.memberEvidence = '';
      state.memberMethod = '';
      state.expectAnswer = false;
      state.lastSide = '';
      state.turnStart = NaN;
      state.turnAnchor = NaN;
      state.justCalled = false;
      state.interrupted = false;
      state.closing = false;
      state.expired = false;
      state.plateConflict = false;
      state.sightings = [];
      state.lastNamedQ = '';
      state.hasAskedQuestion = false;
      state.strongAnswerAnchor = false;
      if (isPlenary) {
        state.officialRole = '';
        state.officialName = '';
        state.officialEvidence = '';
      }
    }
    function resetAll() {
      resetTurn();
      state.officialRole = '';
      state.officialName = '';
      state.officialEvidence = '';
    }
    function openTurn(member, evidence, method, start) {
      resetTurn();
      memberProof=evidenceById.get(evidence);
      state.mode = 'turn';
      state.member = member || '';
      state.memberEvidence = evidence;
      state.memberMethod = method;
      state.turnStart = start;
      state.turnAnchor = start;
    }
    function advance(cue, text, start, end) {
      state.lastCue = cue;
      state.lastText = text;
      if (Number.isFinite(start)) state.lastActiveStart = start;
      if (Number.isFinite(end)) state.lastActiveEnd = Math.max(Number.isFinite(state.lastActiveEnd) ? state.lastActiveEnd : end, end);
    }
    // Verified nameplate sightings (nameplateReview, one covering cue) inside the current turn.
    function plateSighting(id, cue, start) {
      const name = safeVisible.get(id);
      if (!name || state.mode !== 'turn') return;
      const at = captureTime(cue.observedAt);
      state.sightings.push({name, at: Number.isFinite(at) ? at : (Number.isFinite(start) ? start * 1000 : NaN)});
    }
    function independentSightings(name) {
      const times = state.sightings.filter(s => s.name === name && Number.isFinite(s.at)).map(s => s.at);
      return times.length >= 2 && Math.max(...times) - Math.min(...times) >= independentMs;
    }
    function memberNameAllowed(id) {
      if (!state.member || state.interrupted || state.closing || state.expired || state.plateConflict) return false;
      const seen = safeVisible.get(id);
      return !seen || seen === state.member;
    }
    // 2순위 근거: 이 cue와 같은 시각에 확인된 명패 이름(검증된 cue 대응 명패 + 개인 화면 명패).
    // DB 명부(1순위) 안의 이름만 남기며, matchMember에서는 DB 후보 사이의 동점을 가를 때만 쓰인다.
    function cuePreferredNames(id, cue) {
      const names = new Set();
      const seen = safeVisible.get(id);
      if (seen) names.add(clean(seen));
      const covered = personalIndex?.forCue ? personalIndex.forCue(cue) : null;
      if (covered && !crossesVisualBoundary(personalIndex.interruptions || [], covered.at, covered.end)) {
        for (const row of covered.plates) for (const name of row.members) names.add(clean(name));
      }
      return [...names].filter(name => name && uniqueMember(meeting, name));
    }
    function askHits(text) {
      const replyingToQuestion = state.lastSide === 'Q' && /[?？]$/.test(clean(state.lastText));
      return (text.match(TURN_ASK_RE) || []).length + (TURN_ASK_KNOW_RE.test(text) && !replyingToQuestion ? 1 : 0) +
        (TURN_REQUEST_REPLY_RE.test(text) ? 1 : 0);
    }

    for (const {cue, id} of ordered) {
      const text = textOf(cue);
      const start = number(cue, 'start');
      const end = number(cue, 'end');
      let existing = result[id];
      if (listRanks?.has(cue)) {
        resetAll();
        advance(cue,'',start,end);
        continue;
      }
      const personal=personalIndex || cue.capture==='player' || cue.capture==='tab';
      if (personal) {
        // Conflicting plates can veto an inherited label. Choosing another
        // speaker still requires the independent question/identity checks below.
        const seen=personalIndex?.forCue(cue)?.plates.filter(row=>row.members.length===1 &&
          (row.verifiedSolo || row.split) && uniqueMember(meeting,row.members[0])) || [];
        const conflicts=name=>seen.some(row=>row.members[0]!==name);
        if (state.member && (staleProof(memberProof,cue) || conflicts(state.member))) resetTurn();
        if (existing?.name && roster.includes(existing.name) && existing.evidence?.length>1 &&
            conflicts(existing.name) && spokenMember(text)!==existing.name) {
          delete result[id];
          existing=undefined;
        }
        if (state.member && seen.some(row=>row.verifiedSolo && !row.split && !row.roles.length)) memberProof=cue;
        if (state.officialName && staleProof(officialProof,cue)) state.officialName='';
      }
      if (!existing && committeeEcho(meeting, text)) continue;

      // Break continuity across capture gaps, clock reversals (start going backward), or long silences.
      // Normal sliding-window ASR chunks can overlap previous.end by 1-3s while start stays monotonic.
      if (state.lastCue) {
        const mediaGap = Number.isFinite(start) && Number.isFinite(state.lastActiveEnd) ? start - state.lastActiveEnd : 0;
        const clockReversal = Number.isFinite(start) && Number.isFinite(state.lastActiveStart) && start < state.lastActiveStart - 0.5;
        const prevAt = captureTime(state.lastCue.observedAt), currAt = captureTime(cue.observedAt);
        const visualBreak = boundaries.length > 0 && state.memberMethod === '자기소개 기반 질의 턴' &&
          Number.isFinite(prevAt) && Number.isFinite(currAt) && crossesVisualBoundary(boundaries, prevAt, currAt);
        if (gapTouches(state.lastCue, cue, gaps) || mediaGap > turnBreak || clockReversal || visualBreak) resetAll();
      }

      // Overlapping, mixed, interrupted or gap-touching audio can carry two voices: drop the turn entirely.
      if (meeting.staffLabelsOnly===true && visualMixed.test(text)) {
        delete result[id];
        resetAll();
        advance(cue,'',start,end);
        continue;
      }
      if ((cue.flags || []).some(flag => acousticBadFlags.has(flag)) || mixedHandoff(text)) {
        resetAll();
        advance(cue, '', start, end);
        continue;
      }

      // Text-detected mixed Q/A inside one chunk always abstains on that cue.
      // It ends a self-intro floor, while an explicit chair-called turn only clears lastSide.
      if (MIXED_TURN.test(text) || DASH_TURN.test(text)) {
        if (state.memberMethod === '자기소개 기반 질의 턴') resetTurn();
        else {
          state.lastSide = '';
          state.lastNamedQ = '';
        }
        advance(cue, '', start, end);
        continue;
      }

      if (!text || uncertain(cue) || QUOTED.test(text) || (cue.audioContinuation && !existing)) {
        state.lastSide = '';
        state.lastCue = cue;
        state.lastText = '';
        if (Number.isFinite(start)) state.lastActiveStart = start;
        if (Number.isFinite(end)) state.lastActiveEnd = Math.max(Number.isFinite(state.lastActiveEnd) ? state.lastActiveEnd : end, end);
        continue;
      }

      // Without a fresh introduction or plate, even uninterrupted personal ASR can miss a handoff.
      if (state.mode === 'turn' && state.member && Number.isFinite(start) && Number.isFinite(state.turnAnchor) &&
          start - state.turnAnchor > maxAge) {
        state.expired = true;
      }

      // Sync high-precision explicit identifications already placed in result[id].
      // An OCR-conflicted self-introduction or a plenary podium speech must not seed a committee Q&A turn.
      if (existing) {
        if (existing.name && !ocrConflicts.has(id) && !isPlenary &&
            !/^plenary-/.test(existing.basis || '') && roster.includes(existing.name) && existing.role !== '위원장') {
          if (state.mode !== 'turn' || state.member !== existing.name || state.interrupted || state.closing || state.expired) {
            openTurn(existing.name, id, '자기소개 기반 질의 턴', start);
          } else if (!personal || spokenMember(text)===existing.name || safeVisible.get(id)===existing.name ||
              existing.evidence?.length===1) {
            state.turnAnchor = start;
            memberProof=cue;
          }
          state.memberEvidence = id;
          state.lastSide = 'Q';
          if (/자기소개/.test(existing.method || '') || spokenMember(text) === existing.name) {
            state.recentSelfIntroAt = Number.isFinite(start) ? start : 0;
          }
        } else if (existing.role && !['의원', '질의자', '의사진행자', '위원장', '답변자'].includes(existing.role) && mayUsePriorStaff(cue, existing.name)) {
          state.officialRole = existing.role;
          state.officialName = existing.name || '';
          if (state.officialName) officialProof=cue;
          state.officialEvidence = id;
          if (state.mode === 'turn') state.lastSide = 'A';
          else if (state.mode === 'report') state.lastSide = 'R';
        } else if (existing.role === '답변자') {
          state.lastSide = 'A';
        }
      }

      // Track addressed or introduced executive titles (never inside a roll call).
      if (mayUsePriorStaff(cue)) {
        const titleFound = extractExecutiveTitle(text);
        if (titleFound) {
          const matchedStaff = matchExecutiveRole(titleFound, meeting);
          if (matchedStaff) {
            const isGenericDowngrade = state.officialRole && state.officialRole.length > matchedStaff.role.length &&
              state.officialRole.endsWith(matchedStaff.role);
            if (!isGenericDowngrade) {
              const roleChanged = matchedStaff.role !== state.officialRole;
              state.officialRole = matchedStaff.role;
              // Only bind a staff name automatically when a specific (non-generic) role uniquely matches staffRoster.
              if (matchedStaff.name && titleFound.length >= 3) {
                state.officialName = matchedStaff.name;
                officialProof=cue;
                state.officialEvidence = id;
              } else if (roleChanged) {
                state.officialName = '';
              }
            }
          }
        }
      }

      // Bill-sponsor / committee-review / petition presentations ("OOO 의원님 나오셔서 제안 설명 / 심사 보고 해 주시기 바랍니다").
      // Distinct from plenary 5-minute speeches ("나오셔서 발언해 주시기 바랍니다"), which remain handled by podiumTurns/acknowledgedClosing.
      const sponsorMatch = TURN_SPONSOR_PRESENT_RE.exec(text);
      if (sponsorMatch) {
        const sponsor = matchRosterMember(sponsorMatch[1], meeting,
          {allowSurname: false, strictOnly: (cue.flags || []).includes('name'), preferredNames: cuePreferredNames(id, cue)});
        const editedOrGapped = (clean(cue.rawText) && clean(cue.rawText) !== text) || gapTouches(cue, cue, gaps);
        if (!existing && isCouncilBody && !editedOrGapped) {
          result[id] = {
            name: '',
            role: '의사진행자',
            confidence: 'medium',
            method: '위원장·의사진행자 제안설명 호명 문구 (실명 미확인)',
            evidence: [id],
          };
        }
        if (sponsor && !editedOrGapped && !/청원/.test(text + ' ' + state.lastText)) {
          openTurn(sponsor, id, '위원장 제안설명 호명 기반 발언 턴', start);
          state.mode = 'member_present';
          state.justCalled = true;
        } else {
          resetTurn();
        }
        state.lastSide = 'C';
        advance(cue, text, start, end);
        continue;
      }

      // Podium speeches ("나오셔서 발언해 주시기 바랍니다") are handled by plenaryGreetingIntro/podiumTurns.
      if (podiumCall.test(text)) {
        resetTurn();
        state.lastSide = 'C';
        advance(cue, text, start, end);
        continue;
      }

      // Chair requesting an executive to answer a member's question ("OOO 의원님 질의에 대해 과장님 답변해 주십시오").
      if (ANSWER_TO_OTHER.test(text) && /(?:답변해\s*주|답해\s*주|말씀해\s*주)/.test(text)) {
        if (!existing) {
          result[id] = {
            name: '',
            role: '의사진행자',
            confidence: 'medium',
            method: '집행부 답변 요청 진행 문구 (실명 미확인)',
            evidence: [id],
          };
        }
        state.expectAnswer = true;
        state.justCalled = false;
        state.lastSide = 'C';
        advance(cue, text, start, end);
        continue;
      }

      // L1: Detect explicit call, bare call, turn end, report start/end, chair procedural cues.
      const preferredNames = cuePreferredNames(id, cue);
      const callMatch = !ANSWER_TO_OTHER.test(text) && !/(?:질문|질의)드리겠|여쭤보/.test(text) &&
        (TURN_CALL_RE.exec(text) || TURN_CALL_TAIL_RE.exec(text) || TURN_CALL_ALT_RE.exec(text) || TURN_CALL_BARE_TAIL_RE.exec(text));
      const endMatch = TURN_END_RE.exec(text);
      const reportStart = !callMatch && TURN_REPORT_START_RE.test(text);
      const reportEnd = TURN_REPORT_END_RE.test(text);
      const deptEnd = TURN_DEPT_END_RE.test(text);
      const bareThanks = TURN_BARE_THANKS_RE.test(text) && (state.closing || state.lastSide === 'C' || state.mode !== 'turn');
      // Named thanks-closing: the resolved DB member must be the current turn's member when one is named.
      const thanksMatch = !callMatch && !endMatch && TURN_END_THANKS_RE.exec(text);
      const thanked = thanksMatch &&
        matchRosterMember(thanksMatch[1], meeting, {allowSurname: true, strictOnly: (cue.flags || []).includes('name'), preferredNames});
      const thanksClosing = Boolean(thanked) && !(state.mode === 'turn' && state.member && thanked !== state.member);
      const chairFollowUp = TURN_CHAIR_FOLLOWUP_RE.test(text) && (state.mode === 'idle' || state.lastSide === 'C' || state.closing);
      const existingChair = existing && (existing.role === '의사진행자' || existing.role === '위원장');
      // Asking for approval is not a declaration. A presenter can close their
      // own report without taking the chair. Require an open report for the role.
      const closesReport = REPORT_CONCLUSION.test(text);
      if (!callMatch && !reportStart && !reportEnd && !existingChair && state.mode!=='member_present' &&
          (closesReport || REPORT_APPROVAL_REQUEST.test(text))) {
        if (!existing && state.mode==='report' && mayUsePriorStaff(cue) && !gapTouches(cue,cue,gaps) &&
            !personalQuoted.test(text) && !/[?？]/u.test(text)) {
          result[id] = {name:'',role:state.officialRole || '집행부(보고)',confidence:'low',
            method:'제안 설명 중 의결 요청 또는 보고 마무리 문구 (실명 미확인)',
            evidence:[...new Set([state.officialEvidence,id].filter(Boolean))]};
        }
        if (closesReport) resetAll();
        advance(cue,text,start,end);
        continue;
      }
      const isChairCue = Boolean(callMatch || endMatch || reportStart || reportEnd || deptEnd || bareThanks ||
        thanksClosing || chairFollowUp || (meeting.staffLabelsOnly===true && cue.capture==='player' ?
          personalChairAction(text) : TURN_CHAIR_RE.test(text)) || existingChair);

      // Merged chair call + called member's opening in one chunk ("서운경 의원님. 실장님. 네.").
      // Opens the called member's turn; the mixed cue itself abstains.
      if (!callMatch && !existing && !isChairCue) {
        const merged = TURN_MERGED_CALL_RE.exec(text);
        if (merged && !TURN_MERGED_CITE_RE.test(clean(merged[2]))) {
          const who = matchRosterMember(merged[1], meeting,
            {allowSurname: false, strictOnly: (cue.flags || []).includes('name'), preferredNames});
          if (who && (state.mode === 'idle' || state.lastSide === 'C' || who !== state.member)) {
            openTurn(who, id, '위원장 호명 기반 질의 턴', start);
            state.justCalled = true;
            state.lastSide = 'C';
            advance(cue, text, start, end);
            continue;
          }
        }
      }

      // Bare call ("조희원님.", "예, 서은경 위원님.") only when idle or right after a chair cue (not mid-Q&A where officials say "예, OOO 위원님.").
      if (!callMatch && !existing && (state.mode === 'idle' || (state.mode === 'turn' && state.lastSide === 'C'))) {
        const bare = TURN_BARE_CALL_RE.exec(text);
        if (bare) {
          const [, prefix, heard, title] = bare;
          const formal = title === '의원' || title === '위원';
          const who = title !== '형' && (!prefix || formal) &&
            matchRosterMember(heard, meeting, {allowSurname: false, strictOnly: !formal, preferredNames});
          const sameMember = who && prefix && state.mode === 'turn' && who === state.member && state.lastSide !== 'C';
          if (who && !sameMember) {
            result[id] = {
              name: '',
              role: '의사진행자',
              confidence: 'low',
              method: '단독 호명 진행 문구 (실명 미확인)',
              evidence: [id],
            };
            openTurn(who, id, '단독 호명 기반 질의 턴', start);
            state.justCalled = true;
            state.lastSide = 'C';
            advance(cue, text, start, end);
            continue;
          }
        }
      }

      if (isChairCue) {
        const editedOrGapped = (clean(cue.rawText) && clean(cue.rawText) !== text) || gapTouches(cue, cue, gaps);
        // A generic unnamed '질의자' guess ("없습니까?") yields to an explicit closing/follow-up chair cue.
        const genericQuestioner = existing && !existing.name && existing.role === '질의자' && (thanksClosing || chairFollowUp);
        if ((!existing || genericQuestioner) && isCouncilBody && !editedOrGapped) {
          result[id] = {
            name: '',
            role: '의사진행자',
            confidence: 'medium',
            method: '위원장·의사진행자 진행·호명 문구 (실명 미확인)',
            evidence: [id],
          };
        }
        const inTurnSummons = reportStart && state.mode === 'turn' && !endMatch && !reportEnd && !deptEnd;
        if (callMatch) {
          // Closings in the same utterance come first; the call then opens the next member's turn.
          // Informal/corrupted honorifics ("형님") end the previous turn without establishing a new named speaker.
          const honorific = callHonorific(callMatch);
          const who = honorific === 'informal'
            ? null
            : matchRosterMember(callMatch[1], meeting, {allowSurname: honorific === 'formal', strictOnly: honorific !== 'formal' || (cue.flags || []).includes('name'), preferredNames});
          // An ASR correction or a fuzzy match cannot start a named floor on
          // its own. The independent call/plate check runs after scene isolation.
          const needsPlate=meeting.staffLabelsOnly===true && cue.capture==='player' && who &&
            (editedOrGapped || clean(callMatch[1])!==who);
          openTurn(needsPlate ? '' : who || '', id, who && !needsPlate ? '위원장 호명 기반 질의 턴' : '질의 턴 (호명 이름 미확인)', start);
          state.justCalled = Boolean(who);
        } else if (inTurnSummons) {
          // An official summoned to answer inside a member's turn: keep the turn, expect an answer.
          state.justCalled = false;
          state.expectAnswer = true;
        } else if (reportStart && hasAnyRoster) {
          resetTurn();
          state.mode = 'report';
          state.officialEvidence = id;
          state.turnStart = start;
        } else {
          // Any other procedural chair cue ends the current member turn.
          resetTurn();
          if (reportEnd || deptEnd) {
            state.officialRole = '';
            state.officialName = '';
            state.officialEvidence = '';
          }
        }
        state.lastSide = 'C';
        advance(cue, text, start, end);
        continue;
      }

      const unclearSplit=meeting.staffLabelsOnly===true && cue.capture==='player' &&
        (ambiguousSplitSpeech(text) || !personalIndex?.forCue(cue)?.plates.length);
      // A turn opened purely from visual nameplate observation must end as soon as the camera cuts away,
      // another member or the chair appears on screen, or the member's plate stops appearing.
      if (state.mode === 'turn' && state.member && personalIndex &&
          (state.memberMethod === '분할 화면 명패(10초+)·DB 대조 기반 질의 턴' || state.memberMethod === '단독 화면 명패·DB 대조 기반 질의 턴')) {
        const coveredNow = personalIndex.forCue ? personalIndex.forCue(cue) : null;
        if (state.memberMethod === '분할 화면 명패(10초+)·DB 대조 기반 질의 턴') {
          if (unclearSplit || sustainedSplitName(personalIndex,coveredNow,gaps,independentMs,15_000)!==state.member) resetTurn();
        } else if (coveredNow && Array.isArray(personalIndex.plates) && personalIndex.plates.length) {
          const cueAt = coveredNow.at, cueEnd = coveredNow.end;
          const nearby = personalIndex.plates.filter(row => row.time >= cueAt - 15_000 && row.time <= cueEnd);
          const ownPlates = nearby.filter(row => row.members.length === 1 && row.members[0] === state.member);
          const lastOwn = ownPlates.length ? ownPlates[ownPlates.length - 1].time : -Infinity;
          const otherOrChair = nearby.some(row => row.time >= cueAt - 6_500 && (
            row.members.some(m => m !== state.member) || (row.roles || []).some(r => /위원장|의장/.test(r))
          ));
          const cameraCut = nearby.some(row => row.time > lastOwn && row.time <= cueEnd && !row.split && !row.members.length && !row.roles.length);
          const plateStale = lastOwn < cueAt - 15_000;
          if (otherOrChair || cameraCut || plateStale) resetTurn();
        }
      }

      plateSighting(id, cue, start);
      // L3: Verified nameplates only fill an unassigned turn, with two sightings >= independentPlateMs apart.
      // They never override an explicit call or self-introduction; a conflict withholds the name.
      let plateCorroborated = false;
      if (state.mode === 'turn' && state.sightings.length) {
        const names = [...new Set(state.sightings.map(s => s.name))];
        if (!state.member && names.length === 1 &&
            uniqueMember(meeting, names[0]) && independentSightings(names[0]) && !state.interrupted) {
          state.member = names[0];
          memberProof=cue;
          state.memberMethod = '질의 턴 중 독립 명패 관측 2회 보강';
          state.memberEvidence = state.memberEvidence || id;
          state.turnAnchor = start;
          state.expired = false;
        } else if (state.member && names.some(name => name !== state.member && independentSightings(name))) {
          state.plateConflict = true;
        }
        if (state.member && safeVisible.get(id) === state.member) plateCorroborated = true;
      }

      // Mid-turn recovery (DB 1순위 -> 명패 2순위):
      // Runs before generic unnamed '질의자' handling so an addressed question ("과장님, ...인가요?")
      // during a sustained solo/split member plate also opens the turn and upgrades to the member's name.
      if ((!existing || (!existing.name && existing.role === '질의자')) &&
          !(meeting.staffLabelsOnly===true && cue.capture==='player' && personalStatement(text.replace(/\s/g,''))) &&
          (state.mode === 'idle' || (state.mode === 'turn' && !state.member && !state.interrupted)) && !state.expectAnswer && personalIndex) {
        let plateMember = '', plateMethod = '';
        const covered = personalIndex.forCue ? personalIndex.forCue(cue) : null;
        if (covered && covered.plates.length && !crossesVisualBoundary(personalIndex.interruptions || [], covered.at, covered.end)) {
          const soloValid = covered.plates.every(row => row.verifiedSolo && !row.split && !row.roles.length && row.members.length === 1);
          const names = [...new Set(covered.plates.map(row => row.members[0]))];
          if (soloValid && names.length === 1 && uniqueMember(meeting, names[0])) {
            plateMember = names[0];
            plateMethod = '단독 화면 명패·DB 대조 기반 질의 턴';
          }
        }
        if (!plateMember && !unclearSplit) {
          const splitName=sustainedSplitName(personalIndex,covered,gaps,independentMs,6_500,cue);
          if (splitName && uniqueMember(meeting,splitName)) {
            plateMember = splitName;
            plateMethod = '분할 화면 명패(10초+)·DB 대조 기반 질의 턴';
          }
        }
        const addressesMember = TURN_ADDRESS_MEMBER_RE.test(text) && !/존경하는|동료/.test(text);
        const selfAddressedPlate = Boolean(plateMember) && new RegExp(escapeRegExp(plateMember) + '\\s*(?:이\\s*)?(?:의원|위원)님').test(text);
        if (plateMember && !hasOtherMember(cue, meeting, plateMember) && !selfAddressedPlate && !addressesMember) {
          const askCount = askHits(text) + (addressForPersonalQuestion(cue)?.question ? 1 : 0);
          const ansCount = TURN_MEMBER_SPEECH_RE.test(text) ? 0 : (text.match(TURN_ANSWER_RE) || []).length;
          if (askCount >= 1 && !ansCount && !TURN_MEMBER_CLOSING_RE.test(text) &&
            !TURN_BRIEF_VOCATIVE_ACK_RE.test(text) && !personalQuoted.test(text)) {
            openTurn(plateMember, id, plateMethod, start);
            state.hasAskedQuestion = true;
          }
        }
      }

      // Skip already-attributed cues except upgrading generic role-only '질의자' when we have a confirmed turn member.
      if (existing) {
        if (!existing.name && existing.role === '질의자' && state.mode === 'turn' && memberNameAllowed(id)) {
          result[id] = {
            name: state.member,
            role: '의원',
            confidence: plateCorroborated ? 'medium' : 'low',
            method: `${state.memberMethod} · 직책 호칭 질의 (원음 확인 필요)`,
            evidence: [...new Set([state.memberEvidence, id].filter(Boolean))],
          };
          state.lastSide = 'Q';
          state.lastNamedQ = state.member;
          state.hasAskedQuestion = true;
        }
        state.justCalled = false;
        advance(cue, text, start, end);
        continue;
      }

      // Skip ultra-short non-word hesitation fillers ("음...", "어...") without erasing state.lastText.
      if (/^(?:음+|어+|아+|그+|저+)[.!?,\s~…]*$/.test(text)) continue;

      // L4: Committee member bill-sponsor / petition presentation mode.
      if (state.mode === 'member_present') {
        // The petition-specific path requires a corresponding agenda and verified subject.
        if (/청원|대리|대신|대독/.test(text)) {
          resetTurn();
          advance(cue, text, start, end);
          continue;
        }
        if (memberNameAllowed(id)) {
          result[id] = {
            name: state.member,
            role: '의원',
            confidence: plateCorroborated ? 'medium' : 'low',
            method: `${state.memberMethod} (원음 확인 필요)`,
            evidence: [...new Set([state.memberEvidence, id].filter(Boolean))],
          };
          state.lastSide = 'Q';
          state.lastNamedQ = state.member;
        }
        if (TURN_REPORT_FINISH_RE.test(text)) resetTurn();
        advance(cue, text, start, end);
        continue;
      }

      // If chair explicitly requested an executive answer without an active member turn.
      if (state.expectAnswer && state.mode === 'idle') {
        if (!mayUsePriorStaff(cue)) {
          state.expectAnswer = false;
        } else {
          const ansHits = (text.match(TURN_ANSWER_RE) || []).length;
          if (ansHits > 0 || !text.includes('?')) {
            result[id] = {
              name: '',
              role: state.officialRole || '집행부(답변)',
              confidence: 'low',
              method: '위원장 답변 요청 직후 집행부 답변 추정 (실명 미확인)',
              evidence: [...new Set([state.officialEvidence, id].filter(Boolean))],
            };
            state.lastSide = 'A';
          }
          state.expectAnswer = false;
        }
        advance(cue, text, start, end);
        continue;
      }

      // L4: Report mode attribution.
      if (state.mode === 'report') {
        // A greeting ending with a question mark neither identifies a speaker
        // nor cancels the invitation to present that precedes an introduction.
        if (TURN_GREETING_RE.test(text)) {
          advance(cue,text,start,end);
          continue;
        }
        const askCount = askHits(text) + (text.match(TURN_VOCATIVE_RE) || []).length;
        const ansHits = TURN_MEMBER_SPEECH_RE.test(text) ? 0 : (text.match(TURN_ANSWER_RE) || []).length;
        if ((askCount > ansHits && text.includes('?')) || TURN_MEMBER_SPEECH_RE.test(text)) {
          resetTurn();
        } else {
          if (mayUsePriorStaff(cue)) {
            result[id] = {
              name: state.officialName || '',
              role: state.officialRole || '집행부(보고)',
              confidence: state.officialName ? 'low' : 'medium',
              method: '보고 요청 이후 이어진 집행부 보고 구간 (원음 확인 필요)',
              evidence: [...new Set([state.officialEvidence, id].filter(Boolean))],
            };
            state.lastSide = 'R';
          }
          if (TURN_REPORT_FINISH_RE.test(text)) resetTurn();
          advance(cue, text, start, end);
          continue;
        }
      }

      // L4: Active questioning turn (member Q <-> executive A).
      if (state.mode === 'turn') {
        const justCalled = state.justCalled;
        state.justCalled = false;
        const floorRequest = !justCalled && TURN_FLOOR_REQUEST_RE.exec(text);
        const officialFloor = floorRequest && TURN_OFFICIAL_FLOOR_RE.test(floorRequest[0]);
        if (floorRequest && !officialFloor) {
          // Another member (or the chair) takes the floor: abstain here and withhold names until a new call.
          state.interrupted = true;
          state.lastSide = '';
          advance(cue, text, start, end);
          continue;
        }

        const briefVocativeAck = TURN_BRIEF_VOCATIVE_ACK_RE.test(text);
        const bareClosing = TURN_BARE_CLOSING_RE.test(text);
        if (state.lastSide === 'A' && RECEIVED_REPLY.test(text)) {
          // A brief acknowledgement after an answer could be from the member
          // or the chair. It cannot continue the answering official's voice.
          state.lastSide = '';
          state.lastNamedQ = '';
          state.strongAnswerAnchor = false;
          advance(cue,text,start,end);
          continue;
        }
        if (briefVocativeAck) {
          // A brief acknowledgement ("네, 과장님.") does not identify a voice; keep turn open but abstain here.
          advance(cue, text, start, end);
          continue;
        }
        if (bareClosing && state.lastSide === 'A') {
          // Bare "이상입니다." right after an executive answer is ambiguous between official and member.
          state.closing = true;
          state.lastSide = '';
          state.lastNamedQ = '';
          advance(cue, text, start, end);
          continue;
        }

        const isReplacementReply = /대신\s*(?:답변|말씀|설명)|^답변드리겠/.test(text);
        const isOfficialSelfIntro = /(?:과장|국장|팀장|부장|실장|소장|본부장|센터장|담당관|주무관)(?:이|가)?\s+[가-힣]{2,4}입니다/.test(text);
        const isMemberSpeech = TURN_MEMBER_SPEECH_RE.test(text);
        const rawAsk = askHits(text);
        const vocHits = (TERMINAL.test(text) || rawAsk > 0) ? (text.match(TURN_VOCATIVE_RE) || []).length : 0;
        let askScore = rawAsk + vocHits;
        let ansScore = isMemberSpeech ? 0 : (text.match(TURN_ANSWER_RE) || []).length;
        const requestedReply = !state.interrupted && state.lastSide==='Q' && !isMemberSpeech && !askScore &&
          ((TURN_REQUEST_REPLY_RE.test(state.lastText) && REQUESTED_EXPLANATION.test(text)) ||
           (QUESTION_OR_CHALLENGE.test(state.lastText) && FUTURE_ACTION_REPLY.test(text))) &&
          !personalQuoted.test(text) && adjacent(state.lastCue,cue,gaps,policy.handoffSeconds);
        if (requestedReply) ansScore++;
        // Citing a named member ("아까 장일남 위원님께서 말씀하신") is neutral: neither a question nor an answer.
        const cited = [...text.matchAll(TURN_CITE_MEMBER_RE)].map(match => matchRosterMember(match[1], meeting, {allowSurname: false, strictOnly: true})).filter(Boolean);
        if (cited.length) ansScore = Math.max(0, ansScore - cited.length);
        if (isReplacementReply || officialFloor || isOfficialSelfIntro) ansScore += 4;
        if (TURN_GREETING_RE.test(text)) ansScore += 2;
        // A member does not address themselves ("서은경 위원님") or address committee members in second person ("위원님, ...").
        const selfAddressed = (Boolean(state.member) && new RegExp(escapeRegExp(state.member) + '\\s*(?:이\\s*)?(?:의원|위원)님').test(text)) ||
          (TURN_ADDRESS_MEMBER_RE.test(text) && !cited.length && !/존경하는|동료/.test(text));

        let side = '';
        let weak = false;
        if (isReplacementReply || officialFloor) {
          side = 'A';
        } else if (askScore > ansScore) {
          side = 'Q';
        } else if (ansScore > askScore) {
          side = 'A';
        } else if (cited.length > 0) {
          // Neutral third-person citation of another member ("아까 장일남 위원님께서 말씀하신..."): abstain.
          side = '';
        } else if (state.lastSide === 'C') {
          // Parliamentary rule: first utterance right after chair's explicit call is the called member.
          if (!TURN_SHORT_ACK_RE.test(text)) {
            side = 'Q';
            weak = !justCalled;
          }
        } else if (text.length <= 8 && TURN_SHORT_ACK_RE.test(text) && state.lastSide === 'A') {
          side = 'Q';
          weak = true;
        } else if (state.lastSide === 'Q') {
          // Never blindly flip Q -> A (과장/실장) on a '?' ending when there is zero executive answer evidence;
          // a member frequently continues their own declarative statement after a rhetorical or multi-chunk question.
          if (!/[?？]$/u.test(state.lastText.trim()) && !TURN_REQUEST_REPLY_RE.test(state.lastText) && !FUTURE_ACTION_REPLY.test(text)) {
            side = 'Q';
            weak = true;
          }
        } else if (state.lastSide === 'A') {
          if (state.lastText.trim().endsWith('?')) {
            side = 'Q';
            weak = true;
          } else if (state.strongAnswerAnchor && !isMemberSpeech && adjacent(state.lastCue, cue, gaps, 12)) {
            side = 'A';
            weak = true;
          }
        }

        if (side === 'Q') {
          state.strongAnswerAnchor = false;
          if (askScore > ansScore) state.hasAskedQuestion = true;
          // If the same member immediately follows a premature closing remark with a clear question
          // before any chair cue, allow reopening the turn.
          if (state.closing && askScore > ansScore && !TURN_MEMBER_CLOSING_RE.test(text)) {
            state.closing = false;
          }
          // Preserve the confirmed member name across uninterrupted declarative questioning monologues
          // (never right after a '?' cue where the executive may be answering, and only for explicit chair/plate turns).
          const formalTurn = state.memberMethod === '위원장 호명 기반 질의 턴' ||
            state.memberMethod === '단독 화면 명패·DB 대조 기반 질의 턴' ||
            state.memberMethod === '분할 화면 명패(10초+)·DB 대조 기반 질의 턴';
          const afterQuestionMark = /[?？]$/.test(clean(state.lastText));
          const monologueCont = weak && formalTurn && state.lastSide === 'Q' && !afterQuestionMark &&
            Boolean(state.member) && state.lastNamedQ === state.member && state.hasAskedQuestion &&
            !TURN_SHORT_ACK_RE.test(text) && !/^(?:네|예|아닙니다|그렇습니다|맞습니다)[,.\s]/.test(text);
          const continued = monologueCont || (weak && state.lastSide === 'Q' && Boolean(state.member) && state.lastNamedQ === state.member &&
            CONTINUATION.test(text) && adjacent(state.lastCue, cue, gaps, policy.continuationSeconds));
          const nameAllowed = !selfAddressed && memberNameAllowed(id) && (!weak || continued);
          const why = state.interrupted ? '다른 발언자 개입 후' : state.closing ? '질의 종료 발언 후' :
            state.expired ? '턴 유효시간 경과' : state.plateConflict ? '명패 관측과 호명 불일치' :
            selfAddressed ? '질의자 본인 호칭 포함' : weak ? '약한 턴 연속 추정' : '호명 이름 미확인';
          if (selfAddressed) {
            // Someone else is speaking about the member; do not label it as the member's question.
            state.lastSide = 'Q';
            state.lastNamedQ = '';
          } else {
            result[id] = {
              name: nameAllowed ? state.member : '',
              role: nameAllowed ? '의원' : '질의자',
              confidence: nameAllowed ? (plateCorroborated ? 'medium' : (weak ? 'low' : 'medium')) : 'low',
              method: nameAllowed
                ? `${state.memberMethod} · ${weak ? '턴 연속 질의' : justCalled && askScore <= ansScore ? '호명 직후 첫 발언' : '질의 표현 일치'}${plateCorroborated ? ' · 명패 일치' : ''} (원음 확인 필요)`
                : `질의 턴 발언 추정 (실명 미확인: ${why})`,
              evidence: [...new Set([nameAllowed ? state.memberEvidence : '', id].filter(Boolean))],
            };
            state.lastSide = 'Q';
            state.lastNamedQ = nameAllowed ? state.member : '';
          }
          if (TURN_MEMBER_CLOSING_RE.test(text)) state.closing = true;
        } else if (side === 'A' && mayUsePriorStaff(cue) && !(weak && state.interrupted) && (!weak || state.strongAnswerAnchor)) {
          const role = state.officialRole || '집행부(답변)';
          const name = state.officialName && !isReplacementReply && !requestedReply && !weak ? state.officialName : '';
          result[id] = {
            name,
            role,
            confidence: weak ? 'low' : 'medium',
            method: requestedReply ? '질의·설명 요청 직후 이어진 집행부 답변 표현 (실명 미확인)' :
              weak ? '질의 턴 직전 화자 교대 답변 추정 (원음 확인 필요)' : '질의 턴 집행부 답변 패턴 일치 (원음 확인 필요)',
            evidence: [...new Set([state.officialEvidence || state.memberEvidence,
              (requestedReply || weak) && idOf(state.lastCue), id].filter(Boolean))],
          };
          state.lastSide = 'A';
          // An explicit promise of future action ends the response. A following
          // evaluation must carry its own speaker evidence.
          if (!weak) state.strongAnswerAnchor = !FUTURE_ACTION_REPLY.test(text);
          state.lastNamedQ = '';
        } else if (side) {
          state.lastSide = side;
          if (side !== 'A') state.strongAnswerAnchor = false;
          state.lastNamedQ = '';
        } else {
          state.lastSide = '';
          state.strongAnswerAnchor = false;
          state.lastNamedQ = '';
        }
      }

      advance(cue, text, start, end);
    }
    return state;
  }

  function publicTurnState(state) {
    if (!state) return idleTurnState();
    return {
      mode: state.mode,
      member: state.member && !state.interrupted && !state.closing && !state.expired && !state.plateConflict ? state.member : '',
      officialRole: state.officialRole,
      officialName: state.officialName,
      lastSide: state.lastSide,
    };
  }

  function summarizeTurnState(meeting, cues, observations = [], gaps = []) {
    if (!meeting || !Array.isArray(cues) || !cues.length) return idleTurnState();
    return publicTurnState(attributeWithState(meeting, cues, observations, gaps).state);
  }

  // Old recordings sometimes repeat an automatic name long after the chair
  // gives the floor away. A direction is negative evidence only: it cannot
  // assign a name to a caption, or establish that the invitee actually spoke.
  const legacyEnd=/^(?:(?:네|예))?(?:(?:이상입니다|(?:이상으로)?(?:제)?(?:질의|질문|발언)(?:을|를)?마치겠습니다)|(?:[가-힣]{2,4}(?:위원|의원)님)?(?:수고|고생)(?:많이)?하셨습니다)$/u;
  const legacyCall=/^(?:네|예|자|그럼|그러면|다음은?|다음으로|이어서|우리|먼저|안계시면){0,4}([가-힣]{2,4})(?:의원|위원)님?(?:(?:의원|위원)님?)?(.+)$/u;
  const legacyDirection=/^(?:먼저|추가로?|보충|계속해서|계속|마저|나오셔서|나오셔|나와서){0,2}(?:질의|지리|질문|발언|말씀)(?:을|를)?(?:하십시오|하십시요|하세요|하시죠|하시겠습니까|하시(?:기|길)바랍니다|(?:해|하여)주(?:십시오|세요|시죠|시기바랍니다))$/u;
  const legacyAside=/^먼저(?:하라고하시죠|하시겠대요?)$/u;
  function guardSpeakerRows(rows,members) {
    if (!Array.isArray(rows)) return [];
    const counts=new Map();
    for (const value of Array.isArray(members) ? members : []) {
      const name=typeof value==='string' ? value.replace(/\s/g,'') : '';
      if (/^[가-힣]{2,4}$/u.test(name)) counts.set(name,(counts.get(name)||0)+1);
    }
    const known=name=>counts.get(name)===1 ? name : '';
    const blocked=new Map();
    let previous=null, last=null, pending=null, residual=null, closed=false;
    return rows.map((row,index)=>{
      if (!row || typeof row!=='object') return row;
      const start=number(row,'start'), end=number(row,'end');
      const now={index,start,end:end>=start ? end : start,at:captureTime(row.observedAt)};
      function near(then,maxRows=6,seconds=policy.turnBreakSeconds) {
        if (!then || index-then.index>maxRows) return false;
        if (Number.isFinite(start) && Number.isFinite(then.start) &&
            (start<then.start-1 || start-then.end>seconds)) return false;
        const elapsed=(now.at-then.at)/1000;
        return !Number.isFinite(elapsed) || (elapsed>=-1 && elapsed<=seconds+(then.end-then.start || 0));
      }
      if (row.resetSpeakerContext || !near(previous)) {
        blocked.clear();
        last=pending=residual=null;
        closed=false;
      }
      const label=clean(row.speaker).replace(/\s/g,'');
      const name=known(label) || known(label.match(/^([가-힣]{2,4})(?:의원|위원)$/u)?.[1]) ||
        known(label.match(/^(?:의원|위원)([가-힣]{2,4})$/u)?.[1]);
      const preserve=row.preserveSpeaker===true || row.speakerConfirmed===true || row.source==='minutes_aligned';
      const parts=textOf(row).replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu,'#')
        .replace(/[\s,，]/gu,'').split(/[.!?。！？…]+/u).filter(Boolean);
      let target='', aside='', call=false, mixed=false;
      let ended=closed && near(previous,1,policy.handoffSeconds);
      for (let i=0;i<parts.length;i++) {
        const part=parts[i], address=legacyCall.exec(part);
        const quoted=/^(?:라고|라며|라는|이라고|이렇게말)/u.test(parts[i+1] || '');
        if (!quoted && address && known(address[1]) && legacyDirection.test(address[2])) {
          call=true;
          target=address[1];
        } else if (!quoted && ended && address && known(address[1]) && legacyAside.test(address[2])) {
          aside=address[1];
        } else if (!quoted) {
          const intro=part.replace(/^(?:네|예|안녕하십니까|안녕하세요|저는){0,3}/u,'');
          const self=known(intro.match(/^([가-힣]{2,4})(?:의원|위원)입니다$/u)?.[1]) ||
            known(intro.match(/^(?:의원|위원)([가-힣]{2,4})입니다$/u)?.[1]);
          if (self) {
            mixed ||= !!target && target!==self;
            target=self;
          }
        }
        ended=legacyEnd.test(part) && !quoted;
      }
      closed=ended;
      previous=now;
      // An indirect suggestion after a closing can end a stale label, but
      // cannot identify the next speaker or restore an earlier identity.
      if (aside && !target && near(last) && last.name!==aside) blocked.set(last.name,now);
      if (preserve && name && !call) target=name;
      // If only the chair line was mislabeled, a correctly recognized
      // invitee ends that error. The previous proposer can still answer.
      if (!call && pending?.mislabel && name===pending.name && near(pending,3,30)) blocked.delete(pending.mislabel);
      if (target) {
        const prior=near(last) ? last.name : '';
        const mislabel=call && !preserve && name!==target && !near(blocked.get(name)) ? name : '';
        if (!call && prior && prior!==target) blocked.set(prior,now);
        if (name && name!==target) blocked.set(name,now);
        blocked.delete(target);
        if (residual?.name===target) residual=null;
        pending=call ? {...now,name:target,prior,mislabel} : null;
        last={...now,name:target};
      }
      if (!name) return row;
      const contrary=pending && near(pending,3,30) && pending.name!==name && (!pending.prior || pending.prior===name);
      if (!call) pending=null;
      // Repeated automatic errors can span many anonymous questions and
      // replies. Anonymous rows are not independent proof of a return.
      const recurring=residual?.repeated && residual.name===name;
      if (!preserve && (call || mixed || contrary || recurring || near(blocked.get(name)))) {
        if (name!==target) {
          blocked.set(name,now);
          residual={name,repeated:residual?.name===name};
        }
        return {...row,speaker:'발언자 미확인'};
      }
      residual=null;
      last={...now,name};
      return row;
    });
  }

  // A complete floor instruction names its recipient, not its speaker. Verify
  // the original utterance as well as any name-only display correction.
  const floorInstruction=/^(?:(?:예|네|자|다음은?|그러면|이어서|먼저|우리|또|다른(?:의원|위원)님|수고하셨습니다)[,，.。]*){0,6}([가-힣]{2,4})(?:의원|위원)님[,，.。]*(?:먼저|추가로?|보충|계속해서)?(?:질의|지리|질문|발언|말씀)(?:을|를)?(?:해주(?:십시오|세요|시기바랍니다)|하시(?:기바랍니다|죠)|하시길바랍니다|하십시오|하세요)[.!。！]?$/u;
  function isFloorCall(text) { return floorInstruction.test(clean(text).replace(/\s/g,'')); }
  // A budget comparison can span several ASR chunks. Each chunk needs its
  // own repeated observations. Never carry an identity out of this check.
  function observedOpinions(meeting,ordered,observations,gaps,result,eligible,cuts,stops) {
    let plates;
    const consistent=(seen,split)=>{
      if (seen.length<2 || seen.at(-1).time-seen[0].time<4200) return null;
      const name=seen[0].members[0],rank=split ? splitOfficeRank(seen[0]) : '';
      if (!name || !uniqueMember(meeting,name) || (split && !rank) || seen.some((p,i)=>
          p.conflictingMatch || p.split!==split || p.members.length!==1 || p.members[0]!==name ||
          (i && p.time-seen[i-1].time>7000) || (split ? p.roles.length!==1 || splitOfficeRank(p)!==rank :
            p.roles.length || p.verifiedName!==name))) return null;
      return {name,rank};
    };
    const apply=(row,evidence)=>{
      if (result[row.id] && (result[row.id].name || result[row.id].role!=='질의자')) return;
      result[row.id]={name:row.name,role:'의원',confidence:'low',basis:'continuous-plate-opinion',
        method:'반복된 의원 명패와 본인 의견·예산 비교 문맥 일치 (추정)',evidence};
    };
    const recent=[];
    for (const {id,cue} of ordered) {
      const words=textOf(cue).replace(/\s/g,'');
      const amounts=words.match(/\d[\d,.]*(?:천|백|십)?(?:억|만|천원|원)/gu)||[];
      const concern=/(?:안타깝|아쉽|유감|우려|걱정)/u.test(words) && /제가|저는|본의원/u.test(words) &&
        (businessIssue.test(words) || /재단|기관|상권|주민|복지|기금/u.test(words));
      if ((!amounts.length && !concern) || !eligible(cue) || !registeredStaffText(cue) || !cleanPersonalMemberCue(cue) ||
          (result[id] && (result[id].name || result[id].role!=='질의자')) || gapTouches(cue,cue,gaps) ||
          TURN_CHAIR_RE.test(words) || words.match(TURN_ANSWER_RE) || amountReply.test(words) ||
          /[?？]|님|저희|답변|보고드|말씀하신|지적하신|인용|대독|대행|위원장|이상입니다|(?:^|[.。!！])(?:네|예)[,，.。]|(?:집행|편성|확보|반영|검토|운영)(?:했|하겠|하였|하고있)/u.test(words) ||
          meeting.members.some(m=>words.includes(m))) { recent.length=0; continue; }
      const at=captureTime(cue.observedAt),end=at+1000*(number(cue,'end')-number(cue,'start'));
      if (!(end>at) || stops.some(t=>t>=at && t<end)) { recent.length=0; continue; }
      plates??=personalPlateIndex(observations)?.plates || [];
      const seen=coveredPersonalPlates(plates,at,end),changes=cuts.filter(t=>t>=at && t<end);
      const judgment=amounts.length && /저는|제가|본의원/u.test(words) &&
        /(?:어떻게|왜|얼마나|무엇|가능|충분|부족|어렵)/u.test(words) &&
        /(?:라고|다고)(?:봅니다|보거든요|생각)|제(?:의견|생각)/u.test(words);
      if (changes.length) {
        recent.length=0;
        const cut=changes[0];
        if (!judgment || changes.length!==1 || !seen.some(p=>p.time<cut) || !seen.some(p=>p.time>=cut) ||
            [...cuts,...stops].some(t=>t>=at-6500 && t<at)) continue;
        const before=coveredPersonalPlates(plates,at-6500,cut),after=coveredPersonalPlates(plates,cut,end);
        if (cut-before.at(-1).time>6500 || after[0].time-cut>6500 || end-after.at(-1).time>6500 ||
            gaps.some(g=>captureTime(g?.end)>before[0].time && captureTime(g?.start)<at)) continue;
        const left=consistent(before,true),right=consistent(after,false);
        if (left && right && left.name===right.name) apply({id,...right},[id]);
        continue;
      }
      const view=seen.length && consistent(seen,seen[0].split);
      if (!view || seen[0].time-at>6500 || end-seen.at(-1).time>6500) { recent.length=0; continue; }
      const row={id,cue,words,amounts,...view};
      if (!view.rank) {
        recent.length=0;
        if (concern || judgment) apply(row,[id]);
        continue;
      }
      const prev=recent.at(-1);
      if (prev && (prev.name!==view.name || prev.rank!==view.rank || !adjacent(prev.cue,cue,gaps,1,0.1) ||
          !prev.amounts.some(amount=>amounts.includes(amount)) ||
          !consistent(coveredPersonalPlates(plates,prev.at,end),true) ||
          [...cuts,...stops].some(t=>t>=prev.at && t<at))) recent.length=0;
      recent.push({...row,at});
      if (recent.length>3) recent.shift();
      const alternative=/(?:되면|하면|한다면|이라면|라도)/u.test(words) &&
        /(?:얼마나|어떻게|될까|어떨까)/u.test(words) && /생각(?:을|이)?(?:좀)?(?:합|해|했|듭)/u.test(words);
      if ((!alternative && !judgment) || seen.at(-1).time-seen[0].time<10000) continue;
      apply(row,[id]);
      if (!alternative || recent.length<2 || !/(?:대신|안하고|말고|줄여|돌려|바꿔)/u.test(prev.words)) continue;
      apply(prev,[prev.id,id]);
      const lead=recent.at(-3);
      if (lead && end-lead.at<=42000 && /(?:알고있|알기로|봤습|파악했)/u.test(lead.words) &&
          measureSubject.test(lead.words) && lead.amounts.some(amount=>amounts.includes(amount))) apply(lead,[lead.id,prev.id,id]);
    }
  }
  function exchangePanel(meeting,seen,allowSingle=false) {
    const name=seen[0]?.members[0],ranks=seen[0]?.roles.map(captionRank).sort()||[];
    if (!name || !uniqueMember(meeting,name) || !ranks.length || ranks.length>2 ||
        ranks.some(r=>!r) || (!allowSingle && seen.at(-1).time-seen[0].time<4200) ||
        seen.some((p,i)=>!p.split || p.conflictingMatch || p.members.length!==1 || p.members[0]!==name ||
          p.roles.map(captionRank).sort().join()!==ranks.join() || (i && p.time-seen[i-1].time>7200))) return null;
    return {name,ranks};
  }
  // Directly addressing the officer and announcing an inquiry supplies the
  // second source of evidence. A greeting or a visible pair alone does not.
  function openingExchange(meeting,ordered,plates,gaps,result,eligible,boundaries) {
    let exchange=null;
    for (const {id,cue} of ordered) {
      const prior=exchange;
      exchange=null;
      const text=textOf(cue);
      if ((!prior && !text.includes('님')) || !eligible(cue) || !registeredStaffText(cue) ||
          !cleanPersonalMemberCue(cue) || TURN_CHAIR_RE.test(text) || visualMixed.test(text) ||
          personalOtherIntro.test(text) || gapTouches(cue,cue,gaps) || meeting.members.some(name=>text.includes(name))) continue;
      const at=captureTime(cue.observedAt),end=at+1000*(number(cue,'end')-number(cue,'start'));
      if (!(end>at) || boundaries.some(t=>t>at && t<end)) continue;
      const words=text.replace(/\s/g,''),known=result[id];
      const direct=personalAddress.exec(officeSpeech(text).replace(/님[.。]/u,'님,'));
      if (direct && !/(?:위원|의원|위원장|의장)님|저희|답변|보고드|대신|인용|말씀하신|[?？](?:예|네)/u.test(words) &&
          !direct[2].includes('님') && (businessIssue.test(words) || measureSubject.test(words)) &&
          /(?:궁금|의문)[^.!?。！？]{0,28}(?:확인|여쭤|여쭙|묻)|(?:질문|질의|문의)(?:을|를)?드리겠|여쭤보겠/u.test(words)) {
        const seen=coveredPersonalPlates(plates,at,end),pair=exchangePanel(meeting,seen,true);
        if (!pair || pair.ranks.length!==1 || seen[0].time-at>6500 || known?.name && known.name!==pair.name) continue;
        const rank=pair.ranks[0],called=captionRank(direct[1]);
        // One extra final consonant in a short spoken title is common in ASR.
        // Never use this tolerance to infer a person's name or to rewrite text.
        const extra=called.length===2 && rank.length===2 && called.normalize('NFD').replace(/[\u11a8-\u11c2]/u,'')===rank.normalize('NFD');
        if (called!==rank && !extra) continue;
        if (!known || known.role==='질의자') result[id]={name:pair.name,role:'의원',confidence:'low',basis:'split-plate-question',
          method:'직책 호칭·질의 의사와 분할 화면 의원 명패 대조 (추정)',evidence:[id]};
        if (result[id]?.name===pair.name) exchange={id,cue,end,rank,name:pair.name};
        continue;
      }
      if (!prior || !adjacent(prior.cue,cue,gaps,2,0.1) || boundaries.some(t=>t>=prior.end && t<=at)) continue;
      const seen=coveredPersonalPlates(plates,Math.min(at,prior.end),end);
      const pair=exchangePanel(meeting,seen,true);
      if (seen.length && (!pair || pair.name!==prior.name || pair.ranks.length!==1 || pair.ranks[0]!==prior.rank)) continue;
      if (!prior.ack && !prior.reply && /^(?:네|예)[.。!！]?$/u.test(words)) {
        exchange={...prior,cue,end,ack:true};
        continue;
      }
      if (!pair || !seen.some(p=>p.time>=at) || (/[?？]/u.test(words) && !explanatoryAside(words)) ||
          /님|질의|여쭤|부탁|제가보기|의견|말씀드리/u.test(words) ||
          known?.name || (known && !['답변자','집행부(답변)',prior.rank].includes(known.role))) continue;
      const purpose=projectPurpose.test(words);
      const implementation=/(?:계획|수립|추진|시행|정비|운영|설치|개선)[^.!?。！？]{0,55}(?:하려고|하고자|할예정|할계획|하도록|하겠습니다|중입니다)/u.test(words);
      if (prior.reply ? !implementation : !(purpose || splitResponse.test(text))) continue;
      result[id]={name:'',role:prior.rank,roleOnly:true,confidence:'low',basis:'discussion-answer',
        method:'질의 개시 직후 사업 목적·집행 설명과 동일 직책 명패 대조 (추정)',evidence:[prior.id,id]};
      if (!prior.reply && purpose) exchange={...prior,cue,end,reply:true};
    }
  }
  // A review can be divided into the figures, the speaker's own analysis,
  // and the conclusion. Require all three kinds of evidence, not just figures.
  function reviewExchange(meeting,ordered,plates,gaps,result,eligible,cuts,stops) {
    const recent=[],fragments=[];
    function mark(rows,panel) {
      if (!panel || rows.some(r=>result[r.id] && result[r.id].role!=='질의자' && result[r.id].name!==panel.name)) return;
      const evidence=rows.map(r=>r.id);
      for (const row of rows) if (!row.contextOnly && !result[row.id]?.name) {
        result[row.id]={name:panel.name,role:'의원',confidence:'low',basis:'continuous-plate-opinion',
          method:'연속 분할 명패와 자료 검토·본인 의견 대조 (추정)',evidence};
      }
    }
    // Small ASR chunks can split a noun phrase or a sentence ending between
    // OCR samples. Check the full span once the speaker reaches a judgment.
    function fragment(row) {
      const {cue,words,at,end,source,personal,critique}=row;
      const prev=fragments.at(-1);
      if (prev && (!adjacent(prev.cue,cue,gaps,.45,.1) || fragments.length>=8 || end-fragments[0].at>32000 ||
          [...cuts,...stops].some(t=>t>=prev.end && t<=at))) fragments.length=0;
      const financial=source || measureSubject.test(words) || /보유|회계|기금|원금|예탁|합계|합산/u.test(words);
      const continuation=fragments.length && !/[.。!！]$/u.test(prev.words) &&
        /^(?:[가-힣]{1,4}(?:거든요|더라고요|는데요|어요|았어요)|(?:이제)?저희도[^.!。！]{1,12}(?:했|썼|봤|들었)거든요)[.。]?$/u.test(words);
      // A recognizer can punctuate a single cut-off syllable at a packet
      // boundary. Allow a short adverbial lead-in only, never a complete reply.
      const clipped=end-at<=2600 && /(?:게|도|며|고)\s+[가-힣][.。]$/u.test(cue.text) &&
        !/[요죠다네예][.。]$/u.test(words);
      const link=/^(?:근데|그런데|하지만|그래서|그러면|반면에)[^.!。！]{0,14}(?:\.{3}|…)?$/u.test(clipped?words.slice(0,-1):words);
      if (end-at>8500 || personalReplyCue.test(words) || /(?:제가|저는|본의원|본위원)(?:요|죠)[.。]?$/u.test(words) || /(?:저희도|부서에서).{0,20}(?:사업|시행|반영|조치|추진|집행|검토)|^(?:예|네|맞습니다|그렇습니다|아닙니다)(?:[,.。]|$)/u.test(words) ||
          !(financial || personal || continuation || link || measuredValue.test(words) || /비교|대조|분석|산출|정리/u.test(words))) {
        fragments.length=0; return;
      }
      if (!fragments.length && !measuredValue.test(words)) return;
      row.contextOnly ||= (continuation && (prev.contextOnly || words.includes('저희도'))) ||
        clipped || (link && !financial && !personal) || /�|\.{3}|…/u.test(words);
      fragments.push(row);
      if (!critique || row.contextOnly || fragments.length<4) return;
      const first=fragments[0],middle=fragments.slice(1,-1);
      const own=middle.findIndex(r=>r.personal);
      if (own<0 || !middle.slice(own,own+2).some(r=>r.source) ||
          !/비교|대조|분석|정리|검토|산출|살펴|확인/u.test(middle.slice(own,own+2).map(r=>r.words).join('')) ||
          !(first.amount || middle.slice(0,own).some(r=>measureSubject.test(r.words)))) return;
      const seen=coveredPersonalPlates(plates,first.at,end);
      if (seen.length>=3 && seen[0].time-first.at<=5200 && end-seen.at(-1).time<=5200) {
        mark(fragments,exchangePanel(meeting,seen));
      }
      fragments.length=0;
    }
    for (const {id,cue} of ordered) {
      // Low-confidence fragments can supply context but cannot receive a name.
      const weak=cue.flags?.includes('low_confidence');
      const heard=weak?{...cue,flags:cue.flags.filter(f=>f!=='low_confidence')}:cue;
      const text=eligible(heard)?registeredStaffText(heard):'',words=text.replace(/\s/g,'');
      const at=captureTime(cue.observedAt),end=at+1000*(number(cue,'end')-number(cue,'start'));
      const prev=recent.at(-1);
      if (prev && (!adjacent(prev.cue,cue,gaps,1,0.1) || cuts.some(t=>t>=prev.end && t<=at) ||
          stops.some(t=>t>=prev.end && t<=at))) recent.length=0;
      if (recent.length===4) recent.shift();
      if (!text || !(end>at) || gapTouches(cue,cue,gaps) || !cleanPersonalMemberCue(heard) ||
          TURN_CHAIR_RE.test(text) || TURN_MEMBER_CLOSING_RE.test(text) || personalOtherIntro.test(text) ||
          text.match(TURN_ANSWER_RE) || visualMixed.test(text) || ANSWER_TO_OTHER.test(text) ||
          // A staff budget report can immediately precede a member's analysis
          // on the same split screen. Do not link across an execution report.
          /(?:계상|책정|편성|집행|신청|지급|반영|배정|교부|산정|요청)(?:했(?:습니|고|으며|는데)|하(?:였|겠|고있)|합니|한(?:상태|사항|내용|것|바)입니)|(?:지금|방금)?(?:말씀|설명|안내)해주신/u.test(words) ||
          /[?？]|님|저희(?:가|는|부서)|보고드|답변|제출하|추진하겠|말씀하셨|말씀하신|(?:^|[.。!！])(?:예|네)[,，.。!！]/u.test(words) ||
          meeting.members.some(m=>words.includes(m)) || stops.some(t=>t>=at && t<end)) {
        recent.length=0; fragments.length=0; continue;
      }
      const changes=cuts.filter(t=>t>at && t<end);
      const seen=coveredPersonalPlates(plates,at,end);
      const amount=measuredValue.test(words) && (measureSubject.test(words) || businessIssue.test(words));
      const source=/자료|표|내역|수치|계산|통계|금액|숫자|차액|규모/u.test(words);
      const personal=/(?:제가|저는|제생각|본의원|본위원)/u.test(words);
      const analysis=personal && (source && /정리|분석|검토|산출|대조|비교|확인|살펴/u.test(words) ||
        /(?:얼마나|어떻게|제대로|과연)[^.!。！]{1,40}(?:는지|인지)/u.test(words));
      const critique=(source || amount) && /(?:모르겠|불분명|불투명|납득|의문|이상하|잘못|맞지않|겠죠|잖아)/u.test(words);
      if (changes.length) { recent.length=0; fragments.length=0; }
      else fragment({id,cue:heard,at,end,words,source,personal,amount,critique,contextOnly:weak});
      // At most one frame-clock tick at the start, with no pre-cut reading.
      if (weak || !seen.length || seen[0].time-at>6500 || end-seen.at(-1).time>6500 ||
          changes.length>1 || changes[0]>at+250 || seen[0].time<changes[0]) { recent.length=0; continue; }
      if (!amount && !analysis && !critique && !(source && recent.length)) { recent.length=0; continue; }
      recent.push({id,cue,at,end,amount,analysis,critique});
      const first=recent[0];
      if (recent.length<3 || !first.amount || end-first.at>48000 ||
          !recent.some(r=>r.analysis) || !recent.some(r=>r.critique)) continue;
      const panel=exchangePanel(meeting,coveredPersonalPlates(plates,first.at,end));
      mark(recent,panel);
    }
  }
  // Link a specific criticism to a request for an explanation. Role evidence
  // can stand on its own. Identity needs a separate, current introduction or call.
  function discussionTurns(meeting,ordered,observations,gaps,result,eligible,boundaries) {
    const plates=personalPlateIndex(observations)?.plates || [];
    const impact=/낭비|손실|손해|무산|허비|부실|낙후|지연|사라졌|없어졌|날[아라](?:갔|간|가)|문제점|안된|잘못|소용없|효과가?없|흔적도없이/u;
    const evaluation=/어떻게(?:생각|판단|평가|보시)(?:해(?:요)?|하세요|합니까|하십니까|하시는지|십니까|나요|시는지|하시나요)?(?:[?？.。!！,，]|$)|(?:이유|경위|원인|대책)(?:가|이|은|는)?(?:뭡니까|뭐죠|뭔가요|무엇입니까)/u;
    const request=/(?:설명|답변)(?:을|를)?(?:좀)?해주(?:십시오|세요|시죠|시기바랍니다)|(?:어떻게|왜|무슨|언제|이게|그게|이렇게)[^.!?。！？]{0,40}(?:겁니까|건가요|맞습니까|맞아요|할거예요|되죠|됩니까|건데요)[?？.。]?$/u;
    const responsibility=/(?:주체|주관|주최|담당|책임)[^.!?。！？]{0,16}(?:누구|어디|어느|누가)[^.!?。！？]{0,15}[?？]$/u;
    const perspective=/(?:제가|본의원|본위원|우리위원회)[^.!?。！？]{0,20}(?:삭감|증액|심의|의결|질의|주문|지적|건의|당부)|(?:저의|제|우리)지역구|(?:해야|계속할|필요)[^.!?。！？]{0,18}(?:되나|있나|할까|맞나)[^.!?。！？]{0,15}(?:생각|의문)|(?:안되겠|곤란하겠|바꿔야|고쳐야)[^.!?。！？]{0,12}(?:싶|생각|봅)/u;
    const stream=[];
    let prev=null,proof=null,exchange=null;
    function reset() { prev=null; proof=null; exchange=null; }
    function mark(row,anchor) {
      const existing=result[row.id];
      if (existing && (existing.name || existing.role!=='질의자' || existing.basis==='discussion-question')) return;
      const name=proof && row.at>=proof.at && row.end-proof.at<=45000 ? proof.name : '';
      result[row.id]={name,role:name?'의원':'질의자',basis:'discussion-question',confidence:'low',
        method:name?'확인된 의원의 연속 지적과 질의 (추정)':'현안 지적과 인접한 평가·설명 요청 (실명 미확인)',
        evidence:[...new Set([name && proof.id,anchor,row.id].filter(Boolean))]};
    }
    // A short question and its direct answer can each contain just one OCR
    // sample. Verify their shared view without opening a persistent floor.
    function confirmExchange(question,answer) {
      if (!question?.direct || (answer && !answer.response)) return;
      const known=result[question.id],priorAnswer=answer && result[answer.id];
      if ((known && known.role!=='질의자' && !known.name) || priorAnswer?.name ||
          (priorAnswer && !['답변자','집행부(답변)'].includes(priorAnswer.role) && !captionRank(priorAnswer.role))) return;
      const end=answer?.end??question.end;
      if (end-question.at>28000 || (answer && (!answer.seen.length || !adjacent(question.cue,answer.cue,gaps,1,0.1)))) return;
      const seen=coveredPersonalPlates(plates,question.at,end);
      if (!question.seen.length && answer && question.end-question.at<=5000) {
        const before=coveredPersonalPlates(plates,question.at-5500,question.at).at(-1);
        if (before && !boundaries.some(t=>t>=before.time && t<=question.at) &&
            !gaps.some(g=>captureTime(g?.start)<question.at && (g?.end==null || captureTime(g.end)>before.time))) seen.unshift(before);
      }
      const panel=exchangePanel(meeting,seen);
      if (!panel || (known?.name && known.name!==panel.name) || seen[0].time>=question.end ||
          seen[0].time-question.at>6500 || end-seen.at(-1).time>6500) return;
      const {name,ranks}=panel;
      const evidence=answer?[question.id,answer.id]:[question.id];
      if (!known?.name) result[question.id]={name,role:'의원',basis:'split-plate-question',confidence:'low',
        method:'연속된 분할 화면 명패와 질의·발언 순서 대조 (추정)',evidence};
      if (!answer || captionRank(priorAnswer?.role)) return;
      const called=addressForPersonalQuestion(question.cue,true)?.title ||
        captionRank(question.words.match(TURN_OFFICIAL_TITLE_RE)?.[0]);
      const stable=ranks.length===1 && (!called || called===ranks[0]) && !/불일치|달라/u.test(priorAnswer?.method||'');
      result[answer.id]={name:'',role:stable?ranks[0]:'답변자',roleOnly:true,basis:'discussion-answer',
        confidence:'low',method:stable?'직후 집행부 응답과 동일 직책 반복 관측 (추정)':'질의 직후 응답 표현 (직책 미확인)',evidence};
    }
    for (const {id,cue} of ordered) {
      const at=captureTime(cue.observedAt),end=at+1000*(number(cue,'end')-number(cue,'start'));
      const known=result[id],text=eligible(cue)?registeredStaffText(cue):'',words=text.replace(/\s/g,'');
      if (!text || !(end>at) || gapTouches(cue,cue,gaps) || boundaries.some(t=>t>at && t<end) ||
          TRANSFER.test(text) || TURN_CHAIR_RE.test(text) || TURN_MEMBER_CLOSING_RE.test(text) ||
          personalQuoted.test(text) || visualMixed.test(text) || /[?？](?:네|예|저희|맞습니다|그렇습니다)|수고하셨|대신답변|인용|대독/u.test(words) ||
          known?.role==='의사진행자') { reset(); continue; }
      if (prev && (!adjacent(prev.cue,cue,gaps,2,0.1) || boundaries.some(t=>t>=prev.end && t<=at))) reset();
      const seen=coveredPersonalPlates(plates,at,end);
      const conflict=name=>coveredPersonalPlates(plates,prev?.end??at,end).some(p=>p.conflictingMatch || (p.hasMember && (p.members.length!==1 || p.members[0]!==name)) ||
        p.roles.some(r=>/위원장|의장/u.test(r)));
      if (proof && (end-proof.at>45000 || conflict(proof.name) || meeting.members.some(m=>words.includes(m)))) proof=null;
      const spoken=spokenMember(text);
      const verified=known?.name && (spoken===known.name || known.basis==='called-plate-question');
      if (verified && uniqueMember(meeting,known.name) && !conflict(known.name)) {
        proof={id,at,name:known.name};
        exchange=null;
      }
      if (spoken) { prev={id,cue,at,end,seen}; continue; }
      if (exchange && end-exchange.at>40000) exchange=null;
      const topic=measuredValue.test(words) || businessIssue.test(words) || /공사|민원|시설|안전|현장|교통|피해|주민|행사|축제|세금/u.test(words);
      const fault=impact.test(words);
      const assessment=topic && (/(?:되면|한다면|을경우)[^.!?。！？]{0,45}(?:할수도|바꿀수|있잖|낫지)|(?:예산|사업|행사|비용)[^.!?。！？]{0,20}차라리[^.!?。！？]{0,20}(?:안하|하지않|말아|낫)/u.test(words) ||
        (measuredValue.test(words) && /(?:누구|무엇)(?:을|를)위한|(?:목적|취지|효과)[^.!?。！？]{0,20}(?:모르|없|잘못)/u.test(words)));
      const viewpoint=perspective.test(words) || assessment;
      const prompt=evaluation.test(words) || request.test(words) || responsibility.test(words) || viewpoint;
      const reply=!!text.match(TURN_ANSWER_RE) || /저희(?:가|는|부서)|답변드리|검토하겠|조치하겠|처리하겠|(?:제가|저는|우리부서)[^.!?。！？]{0,20}(?:맡|담당|소관|집행|추진|편성|검토)[^.!?。！？]{0,55}(?:하겠습니다|하고있습니다|했습니다)/u.test(words);
      const ack=/^(?:네|예)[,，.。]?(?:네|예|그렇습니다|맞습니다|알겠습니다)[.。!！]?$/u.test(words);
      const row={id,cue,at,end,seen,topic,fault,words};
      const address=words.replace(/(?:위원장|의장)님(?:께서|이|은)(?=[^.!?。！？]{0,24}(?:축사|인사말|참석|방문))/gu,'');
      if (((reply||ack) && (prompt || /[?？]/u.test(words))) ||
          (/(?:위원|의원)님|위원장|의장님/u.test(address) && !reply)) { reset(); continue; }
      if (exchange && (reply || (ack && exchange.side==='question')) && !known?.name && (ack || personalAnswerEnd.test(words))) {
        if (!known || ['집행부(답변)','답변자'].includes(known.role) && !/불일치|달라/u.test(known.method||'')) {
          const evidence=[...prev.seen,...seen],ranks=new Set(evidence.flatMap(p=>p.roles));
          const rank=ranks.size===1 ? captionRank([...ranks][0]) : '';
          const stable=!ack && rank && seen.some(p=>p.roles.length) && evidence.filter(p=>p.roles.length).length>=2 &&
            (!exchange.called || exchange.called===rank);
          result[id]={name:'',role:stable?rank:'답변자',roleOnly:true,basis:'discussion-answer',confidence:'low',
            method:stable?'직전 질의에 답하는 표현과 직책 명패 일치 (추정)':'질의 직후 응답 표현 (직책 미확인)',evidence:[prev.id,id]};
        }
        exchange.side='answer';
      } else if (!reply && !ack && prompt && (topic || viewpoint || (prev?.topic && prev.fault) || exchange)) {
        if (!exchange && prev?.backfill) mark(prev,id);
        mark(row,id);
        exchange={side:'question',at,id,called:captionRank(words.match(TURN_OFFICIAL_TITLE_RE)?.[0])};
      } else if (!reply && exchange?.side==='question' && fault && at-exchange.at<=16000) {
        mark(row,exchange.id);
      } else {
        exchange=null;
        if (!verified && !(topic && fault)) proof=null;
      }
      if (!ack && !personalOtherIntro.test(text) && !meeting.members.some(name=>words.includes(name)) &&
          !/(?:위원|의원)님|의장님|위원장|대리진행|[?？].+[.。]/u.test(words)) {
        const independent=prompt && (!viewpoint || topic);
        row.direct=!reply && !ambiguousSplitSpeech(text) && cleanPersonalMemberCue(cue) &&
          !/말씀하시는|질의하신|다시(?:한번)?말씀|(?:질의|질문)(?:를|을)?드린/u.test(words) &&
          (result[id]?.basis==='discussion-question' && independent ||
           (known?.role==='질의자' || known?.role==='의원') && (independent || personalQuestionEnding(text)));
        row.response=reply && !prompt && personalAnswer(text,cue,false);
        if (row.direct && independent) confirmExchange(row);
        if (row.response) confirmExchange(prev,row);
      }
      const formal=/[가-힣]니다(?:[,，.。!！]|$)/u.test(words);
      row.backfill=topic && fault && !reply && !ack && !formal;
      if (!reply && !ack && (!formal || assessment) && !known?.name && (!known || known.role==='질의자') &&
          seen.length && seen.every(p=>p.split && !p.hasMember && !p.roles.some(role=>/위원장|의장/u.test(role))) &&
          !/(?:보고드|인사드|안녕하|소관|저희|[?？].{2,}|^[-–]|[-–](?:네|예))/u.test(words)) {
        row.prior=prev?.plain && !boundaries.some(t=>t>=prev.end && t<=at) ? prev : null;
        row.plain=true;
        row.link=/(?:는데|지만|면서|면|거나|하고|해서|니까|다가|위해|에대해|싶은|하는것은|일단|그래서|도록|하기|지금|다는)[.。]?$/u.test(words);
        row.continuation=/^(?:또|그리고|그래서|그러니까|그런데|근데|이런|이렇게|그게|여기에|거기에|그부분)/u.test(words);
        row.emphasis=/(?:잖아|거든|말이야|아니야|아니에요|안돼|안되|문제|봐요|해야지)/u.test(words);
        row.challenge=/^(?:아|아니|참)?[,，]?(?:이게|이건|그게|이것이)(?:대체|도대체)?(?:뭐야|뭡니까|뭐예요|뭐죠|말이됩니까)[?？.。!！]?$/u.test(words);
        if (row.prior) row.prior.next=row;
        if (result[id]?.basis==='discussion-question') stream.push(row);
      }
      prev=row;
    }
    // The supporting fragments carry a role only, never a person's name.
    proof=null;
    for (const anchor of stream) for (const direction of ['prior','next']) {
      let here=anchor;
      for (let n=0;n<2;n++) {
        const next=here[direction];
        if (!next || Math.max(anchor.end,next.end)-Math.min(anchor.at,next.at)>36000) break;
        const [a,b]=direction==='prior'?[next,here]:[here,next];
        const tail=a.words.replace(/[.。]$/u,'');
        const repeated=Array.from({length:11},(_,i)=>i+6).some(n=>tail.length>=n && b.words.startsWith(tail.slice(-n)));
        const objection=direction==='next' && (b.challenge && b.next?.topic && a.topic || a.challenge && b.topic && a.prior===anchor);
        if (a.words===b.words || !(objection || a.link && (a.topic || b.topic || b.continuation || b.emphasis) ||
            (a.topic && b.topic && repeated) || (direction==='next' && b.continuation && b.topic && (b.emphasis || b.fault)))) break;
        mark(next,anchor.id);
        here=next;
      }
    }
  }
  function corroboratedFloor(meeting,cues,observations,gaps,result) {
    if (!/위원회/u.test(clean(meeting.title)) || !Array.isArray(meeting.members) || !Array.isArray(observations)) return;
    const ordered=orderedCues(cues);
    if (new Set(ordered.map(row=>row.id)).size!==cues.length) return;
    const cuts=[],stops=[];
    for (const row of observations) if (row?.personalPlate && (row.sceneCut || row.interrupted)) {
      (row.sceneCut ? cuts : stops).push(captureTime(row.capturedAt));
    }
    let plates;
    const eligible=c=>c.capture==='player' && !c.speakerConfirmed && !c.speaker?.confirmed && c.source!=='minutes_aligned' &&
      !c.provisional && c.stage!=='draft' && !c.audioContinuation && !uncertain(c) &&
      !c.flags?.some(f=>acousticBadFlags.has(f) || f==='mixed_speaker' || f==='multi_speaker');
    if (observations.length) observedOpinions(meeting,ordered,observations,gaps,result,eligible,cuts,stops);
    const compact=s=>clean(s).replace(/\s/g,'');
    function memberSpeech(c,first) {
      if (!eligible(c) || !cleanPersonalMemberCue(c)) return false;
      const text=textOf(c),words=compact(text),raw=compact(c.rawText);
      if (words!==raw && words!==raw.replace(/(국장|과장|실장|팀장)인께/gu,'$1님께')) return false;
      if (first && /^(?:(?:네|예|먼저)[,，.。]*)?(?:위원장님[,，.。]*)?(?:발언기회를?주셔서)?(?:감사합니다|고맙습니다)[.。!！]?$/u.test(words)) return true;
      if (visualMixed.test(text) || personalOtherIntro.test(text) || text.match(TURN_ANSWER_RE) ||
          TURN_CHAIR_RE.test(text) || TURN_MEMBER_CLOSING_RE.test(text) || ANSWER_TO_OTHER.test(text) ||
          meeting.members.some(m=>words.includes(m)) ||
          /(?:위원|의원)님|의장님|위원장님|저희|보고드|답변드|발언하시|수고하셨|고생하셨|알겠습니다|맞습니다|그렇습니다|아닙니다|하셨습니다|(?:라고|다고)(?:말씀|요청)|조치하겠|검토하겠|[?？](?:네|예)[,，.。]/u.test(words)) return false;
      const request=/(?:부탁|질문|질의|문의|요청|건의|제안|당부)(?:을|를)?(?:좀)?(?:드리|드릴|드립니다|하겠|합니다)|여쭤|여쭙|묻고싶|질문이있|바랍니다|주(?:십시오|세요|시죠|시기바랍니다|셨으면)|(?:제|한)말씀(?:만)?드리/u;
      const opinion=/의견(?:을|이|입니다)|(?:라고|다고|다는)(?:생각|봅니다)|제생각|제가(?:보기|생각)|아쉽|우려|(?:찬성|반대)합니다/u;
      return request.test(words) || opinion.test(words) || personalQuestionEnding(words) ||
        /(?:어떻게|왜|어떤|어디|누구|언제|얼마|무엇)[^.!?。！？]{0,32}(?:죠|거예요|건지요|신지요)[?？.。]?$/u.test(words) ||
        (first && /^(?:(?:네|예|먼저)[,，.。]*)?[가-힣]{0,8}(?:과장|국장|실장|팀장)님[,，.。!！]?$/u.test(words));
    }
    for (const [i,{id,cue}] of ordered.entries()) {
      const displayed=compact(cue.text),call=floorInstruction.exec(displayed);
      if (!call || !eligible(cue) || gapTouches(cue,cue,gaps)) continue;
      const raw=compact(cue.rawText),heard=floorInstruction.exec(raw);
      if (!heard || raw.replace(heard[1],call[1])!==displayed) continue;
      const name=matchRosterMember(heard[1],meeting,{allowSurname:false,strictOnly:true});
      if (!name || (call[1]!==heard[1] && call[1]!==name)) continue;
      const start=captureTime(cue.observedAt);
      if (!Number.isFinite(start) || (result[id] && result[id].role!=='의사진행자')) continue;
      // The complete direction identifies the chair's role, not any person.
      result[id]={name:'',role:'의사진행자',confidence:'medium',basis:'chair-floor-call',
        method:'위원회 명부와 발언 순서 지시 대조',evidence:[id]};
      plates??=personalPlateIndex(observations)?.plates || [];
      let from=start,previous=cue,lastPlate;
      for (let j=i+1;j<ordered.length;j++) {
        const {id:next,cue:c}=ordered[j],first=j===i+1,known=result[next];
        if ((known && known.role!=='질의자' && !(known.name===name && known.method?.startsWith('위원장 호명'))) ||
            !adjacent(previous,c,gaps,first?4:2,0.1) || !memberSpeech(c,first)) break;
        const at=captureTime(c.observedAt),end=at+1000*(number(c,'end')-number(c,'start'));
        if (!(end>at) || stops.some(t=>t>=from && t<end)) break;
        const changes=cuts.filter(t=>t>=from && t<end);
        if (changes.length && (!first || changes.length>1 || changes[0]>at+6500)) break;
        // Require the called name in the actual utterance and after the switch.
        // Multiple executive titles alongside the member are not competing names.
        const seen=coveredPersonalPlates(plates,first?at:from,end);
        const own=seen.filter(p=>p.time>=Math.max(at,changes[0]??at) && p.members[0]===name);
        if (!own.length || (lastPlate && own[0].time-lastPlate>7500) || seen.some(p=>p.conflictingMatch ||
            p.members.length>1 || (p.hasMember && p.members[0]!==name) ||
            p.roles.some(role=>!['위원','의원'].includes(role) && !captionRank(role)))) break;
        result[next]={name,role:'의원',confidence:'low',basis:'called-plate-question',
          method:'직전 호명·현재 의원 명패와 본인 발언 문맥 일치 (추정)',evidence:[id,next]};
        previous=c;
        lastPlate=own.at(-1).time;
        from=end;
      }
    }
    discussionTurns(meeting,ordered,observations,gaps,result,eligible,[...cuts,...stops]);
    if (observations.length) {
      plates??=personalPlateIndex(observations)?.plates??[];
      openingExchange(meeting,ordered,plates,gaps,result,eligible,[...cuts,...stops]);
      reviewExchange(meeting,ordered,plates,gaps,result,eligible,cuts,stops);
    }
  }

  function attribute(meeting,cues,observations=[],gaps=[],officeContext) {
    return attributeWithState(meeting,cues,observations,gaps,officeContext).result;
  }
  function attributeWithState(meeting,cues,observations=[],gaps=[],officeContext) {
    // Treat malformed caption input as an interruption, not evidence, without
    // aborting attribution for the rest of a live session.
    const malformed=cue=>typeof cue?.text!=='string' || (cue.flags!=null && !Array.isArray(cue.flags));
    if (meeting?.staffLabelsOnly===true && Array.isArray(cues) && cues.some(malformed)) {
      cues=cues.map(cue=>malformed(cue) ? {...cue,text:'',rawText:'',flags:['interrupted'],rejected:true} : cue);
    }
    const listRanks=meeting?.staffLabelsOnly===true && Array.isArray(cues)
      ? officeAnnouncements(cues,observations,Array.isArray(gaps)?gaps:[],officeContext) : null;
    const out=sceneAttribution(meeting,cues,observations,gaps,listRanks);
    if (meeting?.staffLabelsOnly===true && Array.isArray(cues)) {
      corroboratedFloor(officesOnly(meeting),cues,observations,Array.isArray(gaps)?gaps:[],out.result);
    }
    // Apply rank labels after all scene-local decisions. These labels are
    // never used as input to another speaker decision, including the next cue.
    if (listRanks?.size) {
      const ids=new Set(cues.map(idOf));
      if (ids.size!==cues.length) return out;
      for (const [cue,role] of listRanks) {
        const id=idOf(cue);
        if (!safeId(id) || out.result[id]?.name || out.result[id]?.role==='의사진행자' || councilPlateRole.test(out.result[id]?.role)) continue;
        if (role) out.result[id]=captionSpeaker({role,confidence:'low'});
        else delete out.result[id];
      }
    }
    return out;
  }
  function sceneAttribution(meeting,cues,observations,gaps,listRanks) {
    const result={};
    if (!meeting||!Array.isArray(cues)||!speakerReview?.guesses) return {result,state:null};
    const ordered=orderedCues(cues),byId=new Map();
    for (const row of ordered) { if (byId.has(row.id)) return {result,state:null}; byId.set(row.id,row.cue); }
    // Isolate every source of inferred names, including chair calls, future OCR
    // corroboration and adjacent text, before running any attribution rule.
    const isCut=row=>row?.personalPlate===true && row.sceneCut===true;
    const cuts=(Array.isArray(observations)?observations:[]).filter(isCut)
      .map(row=>captureTime(row.capturedAt)).filter(Number.isFinite).sort((a,b)=>a-b);
    if (cuts.length) {
      const scenes=new Map(),earlyReplies=[];
      function sceneAt(time) {
        let low=0,high=cuts.length;
        while (low<high) {
          const mid=(low+high)>>>1;
          if (cuts[mid]<=time) low=mid+1; else high=mid;
        }
        return low;
      }
      for (const [i,{id,cue,start}] of ordered.entries()) {
        const at=captureTime(cue.observedAt),end=at+Math.round((number(cue,'end')-start)*1000);
        const index=sceneAt(at);
        // Cues and shots use half-open intervals. A mixed or unclocked cue
        // cannot seed either side. Manual and official labels stay on the source cue.
        if (!(end>at)) continue;
        if (end>cuts[index]) {
          if (meeting.staffLabelsOnly===true && i && cuts[index]-at<=1600 &&
              !(cuts[index+1]<end) && end-cuts[index]>=10_000) {
            if (!scenes.has(index+1)) scenes.set(index+1,{rows:[],plates:[]});
            earlyReplies.push({id,cue,prior:ordered[i-1],index,end});
          }
          continue;
        }
        if (!scenes.has(index)) scenes.set(index,{rows:[],plates:[]});
        scenes.get(index).rows.push(cue);
      }
      for (const row of observations) {
        const at=captureTime(row?.capturedAt);
        if (!isCut(row) && Number.isFinite(at)) scenes.get(sceneAt(at))?.plates.push(row);
      }
      let state=null;
      for (const [index,{rows,plates}] of scenes) {
        if (!rows.length) continue;
        const scene=sceneAttribution(meeting,rows,plates,gaps,listRanks);
        Object.assign(result,scene.result);
        if (index===cuts.length) state=scene.state;
      }
      for (const {id,cue,prior,index,end} of earlyReplies) {
        const role=earlyAnswerRank(prior.cue,result[prior.id],cue,cuts[index],end,
          scenes.get(index+1).plates,Array.isArray(gaps)?gaps:[]);
        if (role) result[id]=captionSpeaker({role,confidence:'low'});
      }
      return {result,state};
    }
    if (meeting.staffLabelsOnly===true) meeting=officesOnly(meeting);
    const safeGaps=Array.isArray(gaps)?gaps:[],raw=speakerReview.guesses(meeting,cues);
    // A personal playback interruption ends its visual evidence without undoing earlier observations.
    const boundaries=(Array.isArray(observations)?observations:[]).filter(row=>row?.boundary===true)
      .map(row=>captureTime(row.capturedAt)).filter(Number.isFinite);
    const visible=visibleNames(meeting,cues,observations,safeGaps,boundaries),ocrConflicts=new Set();
    const mayUsePriorStaff=staffIntroductionGate(ordered,safeGaps);
    for (let ix=0;ix<ordered.length;ix++) {
      const {id,cue}=ordered[ix],candidate=raw[id],previous=ix?ordered[ix-1].cue:null;
      const vote = committeeVoteRole(meeting,cue,safeGaps);
      if (vote) { result[id]=vote; continue; }
      if (clean(meeting.title).includes('본회의') && podiumCall.test(textOf(cue)) && !uncertain(cue) &&
          !(cue.flags || []).some(flag=>acousticBadFlags.has(flag))) {
        result[id]={name:'',role:'의사진행자',confidence:'medium',method:'본회의에서 다음 발언자를 부르는 진행 문구 (실명 미확인)',evidence:[id]};
        continue;
      }
      const staff=staffIntro(cue);
      if (staff) {
        if (!uncertain(cue) && mayUsePriorStaff(cue)) result[id]=displayCandidate(cue,staff);
        continue;
      }
      const intro=memberIntro(cue,meeting,previous);
      if (intro) {
        if (uncertain(cue)) continue;
        if (intro.evidence.length>1) {
          if (!adjacent(previous,cue,safeGaps,policy.handoffSeconds)) {
            intro.evidence=[id];
            intro.method='의원 명시적 자기소개 (원음 확인 필요)';
          }
        }
        const seen=visible.get(id);
        if (seen===intro.name) intro.method+='; 명패 시각 대응 관측과 의원이름 일치 (단일 화면, 수동 확인 필요)';
        else if (seen&&seen!==intro.name) { intro.method+='; 명패 시각 대응 관측과 의원이름 불일치 (단일 화면, 수동 확인 필요)'; ocrConflicts.add(id); }
        result[id]=intro; continue;
      }
      const roleSuggestion=roleTurn(cue,previous,byId,safeGaps,meeting);
      if (roleSuggestion) { result[id]=roleSuggestion; continue; }
      if (!candidate) continue;
      const isStaffRole = ROLE_SUFFIXES.some(role=>clean(candidate.role).endsWith(role));
      if (isStaffRole && !mayUsePriorStaff(cue,candidate.name)) continue;
      const target=validate(candidate,id,byId,previous,safeGaps,meeting);
      if (!target) continue;
      const seen=visible.get(id);
      if (target.name&&seen===target.name) {
        if (target.confidence==='low') target.confidence='medium';
        target.method+='; 명패 시각 대응 관측과 의원이름 일치 (단일 화면, 수동 확인 필요)';
      } else if (target.name&&seen&&seen!==target.name) continue;
      result[id]=target;
    }
    const continued=new Set();
    for (let i=0;i<ordered.length-1;i++) {
      const prior=ordered[i],next=ordered[i+1],base=result[prior.id];
      if (!base?.name || continued.has(prior.id) || ocrConflicts.has(prior.id) ||
          (result[next.id] && result[next.id].role !== '질의자')) continue;
      const text = textOf(next.cue), before = textOf(prior.cue);
      const joined = CONTINUATION.test(text) && !TERMINAL.test(before);
      const question = base.role === '의원' && spokenMember(before) === base.name &&
        /^(?:저는|저도|제가)\s/.test(text) && /(?:여쭤(?:보|봅)|질의(?:드리|하)|질문(?:드리|하))/.test(text);
      if ((!joined && !question) || /(?:위원|의원)님|답변|대신|위원장|잠깐/.test(text) ||
          !adjacent(prior.cue,next.cue,safeGaps,policy.continuationSeconds) || hasOtherMember(next.cue,meeting,base.name) ||
          ANSWER_TO_OTHER.test(text) || QUOTED.test(text) || (visible.has(next.id) && visible.get(next.id)!==base.name)) continue;
      const method = question ? '직전 실명 자기소개에 이어진 본인의 질의 표현 (원음 확인 필요)' : '앞 발언과 연속형 연결 표현이 있는 인접 발언 (수동 확인 필요)';
      result[next.id]={name:base.name,role:base.role,confidence:'low',method,evidence:[...new Set([...base.evidence,next.id])]};
      continued.add(next.id);
    }
    dialogueTurns(meeting,ordered,result,observations,safeGaps,boundaries);
    for (let i=0;i<ordered.length;i++) {
      const {cue,id}=ordered[i], previous=i ? ordered[i-1].cue : null;
      if (result[id]?.basis==='committee-vote-procedure') continue;
      const elected=electedChairIntro(meeting,cue,ordered,visible.get(id),safeGaps);
      const registered=!ocrConflicts.has(id) && registeredStaffIntro(meeting,cue,previous,ordered,safeGaps,visible.get(id),mayUsePriorStaff);
      const official = elected || rosterStaffIntro(meeting,cue,visible.get(id),mayUsePriorStaff) || registered ||
        splitStaffIntro(meeting,cue,previous,safeGaps,mayUsePriorStaff) ||
        rosterAppointmentAnswer(meeting,cue,previous,result[id],safeGaps) ||
        oathSignature(meeting,ordered,i,safeGaps,visible.get(id)) || petitionPresentation(meeting,ordered,i,safeGaps,visible) ||
        addressedMemberIntro(cue,meeting) ||
        calledMemberIntro(cue,previous,meeting,safeGaps) || openFloorIntroduction(meeting,previous,cue,safeGaps) ||
        plenaryGreetingIntro(meeting,previous,cue,safeGaps,visible.get(id));
      if (official) result[id]=official;
      else {
        const district=districtIntro(meeting,cue);
        if (district && !ocrConflicts.has(id) && (!visible.has(id) || visible.get(id)===district.name))
          result[id]=district;
        if (meeting.staffLabelsOnly!==true && !result[id] && mayUsePriorStaff(cue)) {
          const office=calledOfficeOnly(meeting,previous,cue,ordered,safeGaps);
          if (office) result[id]=office;
        }
      }
    }
    introducedQuestions(meeting,ordered,result,safeGaps,visible);
    acousticTurns(meeting,ordered,result,safeGaps,visible,mayUsePriorStaff);
    podiumTurns(meeting,ordered,result,safeGaps,visible);
    acknowledgedClosing(meeting,ordered,result,safeGaps,visible);
    for (const {id,cue} of ordered) {
      if (result[id]) continue;
      const role=proceduralRole(meeting,cue,safeGaps);
      if (role) result[id]=role;
    }
    const personalIndex=personalPlateIndex(observations);
    if (personalIndex) {
      const dialogues=personalStaffTitles(ordered,result,personalIndex,safeGaps);
      personalMemberNames(meeting,ordered,result,personalIndex,safeGaps,dialogues);
    }
    if (meeting.staffLabelsOnly===true) captionOfficeTurns(meeting,ordered,result,safeGaps,mayUsePriorStaff);
    const turnBoundaries=(Array.isArray(observations)?observations:[])
      .filter(row=>(row?.boundary===true && row?.personalPlate!==true) || row?.interrupted===true)
      .map(row=>captureTime(row.capturedAt)).filter(Number.isFinite);
    const state=meetingTurnModel(meeting,ordered,result,observations,safeGaps,visible,mayUsePriorStaff,ocrConflicts,turnBoundaries,personalIndex,listRanks);
    // Apply approved office spellings to unnamed suggestions only after all
    // identity decisions. Corrected labels never enter the roster or turn state.
    if (policy.officeCorrections) {
      for (const {id,cue} of ordered) {
        const suggestion=result[id];
        if (!suggestion?.role || suggestion.name || cue.speakerConfirmed || cue.speaker?.name ||
            typeof cue.speaker==='string' || cue.source==='minutes_aligned') continue;
        if (Object.hasOwn(policy.officeCorrections,suggestion.role)) {
          result[id]={...suggestion,role:policy.officeCorrections[suggestion.role]};
        }
      }
    }
    if (meeting.staffLabelsOnly===true) {
      if (personalIndex) {
        visualDialogue(meeting,ordered,result,personalIndex,safeGaps);
        soloMemberSpeech(meeting,ordered,result,personalIndex,safeGaps);
      }
      for (const [id,guess] of Object.entries(result)) {
        const label=captionSpeaker(guess);
        if (label) result[id]=label;
        else delete result[id];
      }
      state.officialName='';
      state.officialRole=captionRank(state.officialRole) || state.officialRole;
    }
    return {result,state};
  }
  function registeredVodHref(reference) {
    const {vodId,sourceUrl,registeredOn,position}=reference || {};
    const page='https://cast.sncouncil.go.kr/vod/vod_view.jsp';
    const maxSeconds=86400;
    if (typeof vodId!=='string' || !/^[1-9]\d{0,7}$/.test(vodId) ||
        typeof sourceUrl!=='string' || !sourceUrl.startsWith(page+'?') || sourceUrl.length>200 ||
        typeof registeredOn!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(registeredOn) ||
        !Number.isFinite(position) || position<0 || position>maxSeconds) return '';
    const day=new Date(registeredOn+'T00:00:00Z');
    if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0,10)!==registeredOn) return '';
    const params=sourceUrl.slice(page.length+1).split('&');
    const idParam='pk_vod_no='+vodId;
    const sourcePosition=params.find(param=>param!==idParam);
    if (!params.includes(idParam) || params.length>2 ||
        (params.length===2 && (!/^position=\d{1,5}(?:\.\d+)?$/.test(sourcePosition) ||
          Number(sourcePosition.slice('position='.length))>maxSeconds))) return '';
    return page+'?pk_vod_no='+vodId+'&position='+Math.floor(position);
  }
  return Object.freeze({attribute,isFloorCall,summarizeTurnState,captionSpeaker,displayCandidate,guardSpeakerRows,acousticProof,podiumProof,registeredVodHref,policyVersion:policy.version});
});
