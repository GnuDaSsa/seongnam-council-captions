/* 명부 기반 의원·집행부 이름 교정 및 자모 퍼지 매칭 (경기도의회·광진구 참고).
 * "이름 + 의원/위원" 호칭 안에서 명단과 유일하게 가까울 때만 대응시킨다. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CouncilNameCorrection = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
  const JUNG = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
  const JONG = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];

  const STRICT_SCORE = 0.34;   // 자모 편집거리 / 명단 이름 자모 수
  // 같은 성의 위원이 한 명뿐일 때만 쓰는 완화 기준. 성을 제외한 음절 중 하나만 달라야 한다.
  // 2026-12-07: 0.60은 "조희원 -> 조우현"(3음절 중 2음절 상이)까지 허용해 오인 위험이 커서 강화했다.
  const RELAXED_SCORE = 0.45;
  const RELAXED_MAX_SYLLABLE_DIFF = 1;
  const STRICT_MARGIN = 0.12;  // 1·2위 최소 격차
  const RELAXED_MARGIN = 0.15;

  // 이름 뒤에 호칭이 붙은 경우만 본다. "의원입니다"·"의원님" 모두 포함한다.
  const HONORIFIC = /([가-힣]{2,4})(\s*)(의원|부위원장|위원장|위원)(?=님|입니다|께서|께|은|는|이|가|,|\.|\s|$)/gu;
  // 호칭 앞에 붙어 이름으로 오인되기 쉬운 일반어
  const NOT_NAME = /^(?:부위원|위원|의원|국회|도의|시의|구의|본|전|현|동료|여러|우리|모든|해당|관계|소속|담당|여야|초선|재선|다선|비례|다른|다음|먼저|질의|질문|지리|치료|발언|보충|추가|존경|선배|동료의원|상임|특별|전체|일부|각|그|이|저)$/u;

  function clean(value) {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function jamo(text) {
    const out = [];
    for (const ch of String(text ?? '')) {
      const code = ch.charCodeAt(0) - 0xAC00;
      if (code < 0 || code >= 11172) continue;
      out.push(CHO[Math.floor(code / 588)], JUNG[Math.floor((code % 588) / 28)]);
      if (code % 28) out.push(JONG[code % 28]);
    }
    return out;
  }

  function distance(a, b) {
    let previous = Array.from({length: b.length + 1}, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const current = [i];
      for (let j = 1; j <= b.length; j++) {
        current[j] = Math.min(
          previous[j] + 1,
          current[j - 1] + 1,
          previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
      previous = current;
    }
    return previous[b.length];
  }

  function normalizeRoster(roster) {
    return [...new Set((Array.isArray(roster) ? roster : [])
      .map(item => clean(typeof item === 'string' ? item : item?.name))
      .filter(name => /^[가-힣]{2,4}$/u.test(name)))];
  }

  function syllableDistance(a, b) {
    if (a.length === b.length) {
      let total = 0;
      for (let i = 0; i < a.length; i++) {
        total += distance(jamo(a[i]), jamo(b[i]));
      }
      return total;
    }
    return distance(jamo(a), jamo(b));
  }

  function differingSyllables(a, b) {
    if (a.length !== b.length) return Infinity;
    let count = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++;
    return count;
  }

  // 명패에 남은 직책이나 일반어만으로 사람을 추정하지 않는다. '이군수'처럼
  // 완전한 이름의 일부가 직책과 같은 경우를 위해 전체 토큰만 검사한다.
  const PLATE_LABEL = /^(?:의회|시의회|성남|성남시|성남시의회|위원회|상임위|의원님|위원님|부?위원장|부?의장|전문위원|의사팀|주무관|담당관|사무국장|군수|(?:국|과|실|팀|부|단|소|원|구|시|센터|본부)장|대표이사|의사|예산|결산|심사|정회|산회|회의|답변|공무원|집행부|담당자)$/u;

  function closePlateSyllable(read, target, cost) {
    if (differingSyllables(read,target)!==1) return false;
    if (cost===1) return true;
    // Two small strokes may change both vowel and coda in the same given-name
    // syllable (규/군, 글/군). Do not relax a surname or an arbitrary substitution.
    if (cost!==2 || read[0]!==target[0]) return false;
    const i=read[1]===target[1] ? 2 : 1;
    const [a,b,c]=jamo(read[i]),[x,y,z]=jamo(target[i]);
    const nearVowel=['ㅏㅑ','ㅓㅕ','ㅐㅒ','ㅔㅖ','ㅗㅛ','ㅜㅠ','ㅡㅜ','ㅡㅗ']
      .some(pair=>pair.includes(b) && pair.includes(y));
    return a===x && nearVowel && (!c || !z || (c==='ㄹ' && z==='ㄴ') || (c==='ㄴ' && z==='ㄹ'));
  }

  /** 명패 판독 전용. 이전 발언자·음성 호명에 가산점을 주지 않는다.
   * allowPartial은 명패 영역에서 반복 확인할 때에만 호출자가 켠다. */
  function matchPlate(heard, roster, options={}) {
    const read=typeof heard==='string' ? heard.normalize('NFC').replace(/\s+/gu,'') : '';
    if (!/^[가-힣]{2,4}$/u.test(read) || NOT_NAME.test(read) || PLATE_LABEL.test(read)) return '';
    const members=(Array.isArray(roster) ? roster : []).map(row=>clean(typeof row==='string'?row:row?.name))
      .filter(name=>/^[가-힣]{2,4}$/u.test(name) && !NOT_NAME.test(name) && !PLATE_LABEL.test(name));
    const omit=options?.excludeNames;
    const excluded=normalizeRoster(omit instanceof Set ? [...omit] : omit);
    if (!members.length || excluded.includes(read)) return '';
    const exact=members.filter(name=>name===read);
    if (exact.length) return exact.length===1 ? read : '';
    const candidates=[...members,...excluded].filter(name=>name.length===3);
    if (read.length===2 && options?.allowPartial===true) {
      const hits=candidates.filter(name=>name.startsWith(read) || name.endsWith(read) || name[0]+name[2]===read);
      return hits.length===1 && members.includes(hits[0]) ? hits[0] : '';
    }
    if (read.length!==3) return '';
    // Keep staff as blocking alternatives. A second changed syllable costs an
    // extra point, so a close single-glyph error outranks a different full name.
    const ranked=candidates.map(name=>{
      const cost=syllableDistance(read,name);
      return {name,cost,score:cost+(differingSyllables(read,name)>1 ? 1 : 0)};
    }).sort((a,b)=>a.score-b.score);
    const [best,next]=ranked;
    if (!best || (next && next.score-best.score<2) || !members.includes(best.name) ||
        !closePlateSyllable(read,best.name,best.cost)) return '';
    return best.name;
  }

  /** 명패 관측 이름(2순위)은 DB 명단(1순위) 안의 이름만 남긴다. 명단 밖 이름은 절대 쓰지 않는다. */
  function preferredMembers(options, members, excluded) {
    return new Set(normalizeRoster(options?.preferredNames)
      .filter(name => members.includes(name) && !excluded.has(name)));
  }

  /** 명패 보강(2순위): DB 자모 점수만으로 유일하게 정해지지 않을 때, 명패에 보인 DB 의원 중
   * 들린 이름과 충분히 가까운 후보가 정확히 한 명이면 그 의원으로 정한다. */
  function nameplateTieBreak(name, scored, preferred) {
    if (!preferred.size || scored.length < 1) return null;
    const best = scored[0], second = scored[1] || {score: Infinity};
    const strictTie = best.score <= STRICT_SCORE && second.score - best.score < STRICT_MARGIN;
    const hits = scored.filter(row => preferred.has(row.member) && row.score <= RELAXED_SCORE &&
      (differingSyllables(name, row.member) <= RELAXED_MAX_SYLLABLE_DIFF || (strictTie && row.score <= STRICT_SCORE)));
    return hits.length === 1 ? hits[0].member : null;
  }

  /** 들린 이름을 명단의 한 사람으로 유일하게 대응시킨다. 모호하면 null.
   * 우선순위: DB 정확 일치 → DB 자모 엄격 일치 → 명패(DB 명단 안) 보강 → DB 같은 성 완화 일치.
   * options.strictOnly: 완화 기준을 쓰지 않는다 (ASR이 이름을 불확실로 표시한 경우 등).
   * options.allowSurname: false이면 한 글자 성씨만으로 대응시키지 않는다.
   * options.preferredNames: 같은 시각 명패에 보인 이름. DB 명단 밖 이름은 무시한다. */
  function matchMember(heard, roster, options = {}) {
    const raw = String(heard ?? '').replace(/[^가-힣]/gu, '');
    const members = normalizeRoster(roster);
    const excluded = new Set(normalizeRoster(options.excludeNames));
    if (!raw || !members.length || NOT_NAME.test(raw) || excluded.has(raw)) return null;
    const preferred = preferredMembers(options, members, excluded);

    // "서은경이 형님"처럼 조사 '이'가 붙어 들린 경우 끝 '이'를 제거한 후보도 본다.
    const candidates = [raw];
    if (raw.length >= 3 && raw.endsWith('이')) {
      const trimmed = raw.slice(0, -1);
      if (trimmed.length >= 2 && !NOT_NAME.test(trimmed) && !excluded.has(trimmed)) candidates.push(trimmed);
    }

    for (const name of candidates) {
      // "조 의원님" 같은 1글자 성씨 호칭: 명시적 공식 호명(allowSurname: true)일 때만 허용
      if (name.length === 1) {
        if (options.allowSurname !== true) continue;
        const hits = members.filter(member => member[0] === name);
        if (hits.length === 1) return hits[0];
        continue;
      }
      if (members.includes(name)) return name;
      const heardJamo = jamo(name);
      if (!heardJamo.length) continue;
      const scored = members.map(member => {
        const target = jamo(member);
        return {member, score: syllableDistance(name, member) / Math.max(target.length, 1)};
      }).sort((a, b) => a.score - b.score);
      const [best, second = {score: Infinity}] = scored;
      const gap = second.score - best.score;
      if (best.score <= STRICT_SCORE && gap >= STRICT_MARGIN) return best.member;
      // 명패는 독립된 시각 근거이므로 strictOnly에서도 DB 후보 사이의 동점만 가른다.
      const corroborated = nameplateTieBreak(name, scored, preferred);
      if (corroborated) return corroborated;
      if (options.strictOnly) continue;
      const sameSurname = members.filter(member => member[0] === name[0]);
      if (sameSurname.length === 1 && sameSurname[0] === best.member &&
          differingSyllables(name, best.member) <= RELAXED_MAX_SYLLABLE_DIFF &&
          best.score <= RELAXED_SCORE && gap >= RELAXED_MARGIN) {
        return best.member;
      }
    }
    return null;
  }

  /** 집행부 직책(및 선택적 성명)을 staffRoster와 유일하게 대조한다. */
  function matchStaff(roleText, staffRoster, heardName = '') {
    const role = clean(roleText).replace(/\s+/g, '');
    const name = String(heardName ?? '').replace(/[^가-힣]/gu, '');
    const roster = (Array.isArray(staffRoster) ? staffRoster : [])
      .filter(row => row && !row.candidateOnly && clean(row.role) && clean(row.name));
    if (!role && !name) return null;

    if (name && roster.length) {
      const byName = roster.filter(row => clean(row.name) === name);
      if (byName.length === 1) {
        const rowRole = clean(byName[0].role).replace(/\s+/g, '');
        if (!role || rowRole === role || rowRole.endsWith(role) || role.endsWith(rowRole)) {
          return {name: clean(byName[0].name), role: clean(byName[0].role), source: byName[0].source || ''};
        }
      }
    }
    if (role && roster.length) {
      const exact = roster.filter(row => clean(row.role).replace(/\s+/g, '') === role);
      if (exact.length === 1) {
        return {name: clean(exact[0].name), role: clean(exact[0].role), source: exact[0].source || ''};
      }
      if (role.length >= 3) {
        const suffix = roster.filter(row => {
          const r = clean(row.role).replace(/\s+/g, '');
          return r.endsWith(role) || role.endsWith(r);
        });
        if (suffix.length === 1) {
          return {name: clean(suffix[0].name), role: clean(suffix[0].role), source: suffix[0].source || ''};
        }
      }
    }
    return role ? {name: '', role, source: ''} : null;
  }

  /** 호칭 패턴 안의 이름만 명단 이름으로 교정한다. 원문은 보존하고 변경 목록을 반환한다. */
  function correct(input, roster, options = {}) {
    const text = String(input ?? '');
    const members = normalizeRoster(roster);
    if (!text || !members.length) return {text, changed: false, changes: []};
    const changes = [];
    const preferredNames = Array.isArray(options?.preferredNames) ? options.preferredNames : [];
    const output = text.replace(HONORIFIC, (matched, heard, space, title, offset) => {
      if (NOT_NAME.test(heard)) return matched;
      if (/[가-힣]/u.test(text[offset - 1] || '')) return matched;
      const official = matchMember(heard, members, {
        allowSurname: false,
        strictOnly: options?.strictOnly === true,
        excludeNames: options?.excludeNames,
        preferredNames,
      });
      if (!official || official === heard) return matched;
      changes.push({heard, official});
      return official + space + title;
    });
    return {text: output, changed: changes.length > 0, changes};
  }

  return Object.freeze({jamo, distance, matchMember, matchPlate, matchStaff, correct, NOT_NAME});
});
