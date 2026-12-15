const assert=require('node:assert/strict');
const test=require('node:test');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const api=require('../dist/live-speaker.js');
const office={name:'한가름',role:'지역경제과장',source:'https://www.sncouncil.go.kr/record/recordView.do?key=3'};
const meeting={title:'예산결산특별위원회',staffLabelsOnly:true,members:['김가나','박다라'],staffRoster:[office]};
const rows=lines=>lines.map((text,i)=>({id:'c'+i,text,rawText:text,flags:[],start:i*8,end:(i+1)*8,
  observedAt:new Date(Date.parse('2026-12-15T00:00:00Z')+i*8000).toISOString(),capture:'player'}));
const run=(lines,m=meeting)=>api.attribute(m,rows(lines));

test('caption labels remove personal details and retain the longest relevant office suffix',()=>{
  for (const [role,rank] of [['의회사무국장','국장'],['AI혁신국장','국장'],['자원순환과장','과장'],['소통관','소통관'],
    ['공보관','공보관'],['법무담당관','담당관'],['총괄팀장','팀장'],['수석전문위원','전문위원'],['주무관','주무관'],
    ['재단대표이사','대표이사'],['관리본부장','본부장'],['교통사업소장','소장'],['평생교육원장','원장']]) {
    const candidate=Object.freeze({name:'한가름',role,method:'한가름 소개',source:'한가름 명단',evidence:['한가름'],
      registeredVodReference:{name:'한가름'},confidence:'medium'});
    const label=api.captionSpeaker(candidate);
    assert.deepEqual([label.name,label.role,label.roleOnly],['',rank,true],role);
    assert.ok(!JSON.stringify(label).includes('한가름'));
    assert.deepEqual(api.captionSpeaker(label),label);
  }
  for(const role of ['의원','위원','위원장','부위원장','의장','부의장','질의자','의사진행자','답변자','발언자 미확인']) {
    const candidate={name:'김가나',role};
    assert.equal(api.captionSpeaker(candidate),candidate);
  }
  for(const candidate of [undefined,{...office,speakerConfirmed:true},{...office,source:'minutes_aligned'}]) {
    assert.equal(api.captionSpeaker(candidate),candidate);
  }
  assert.equal(api.captionSpeaker({name:'한가름',role:'',registeredVodReference:{vodId:'1'}}),undefined);
});

test('automatic labels never call the staff matcher or read staff biographies',()=>{
  const window={CouncilSpeakerReview:require('../dist/speaker-review.js'),CouncilNameplateReview:require('../dist/nameplate-review.js'),
    CouncilSpeakerPolicy:require('../dist/speaker-policy.js'),CouncilNameCorrection:{...require('../dist/name-correction.js'),
      matchStaff(){assert.fail('staff identity matcher must not run');}}};
  vm.runInNewContext(readFileSync(require.resolve('../dist/live-speaker.js'),'utf8'),{window});
  const staff={name:'한가름',get role(){assert.fail('office must come from the speech');},
    get selfIntroduction(){assert.fail('registered biography must not be read');}};
  const safe={...meeting,staffRoster:[staff],registeredVodStaffRoster:[staff]};
  const list=rows(['지역경제과장님 나오셔서 제안 설명을 해 주시기 바랍니다.','지역경제과장 한가름입니다.','조례안의 주요 내용을 설명드리겠습니다.']);
  const out=window.CouncilLiveSpeaker.attribute(safe,list);
  assert.equal(out.c0.role,'의사진행자');
  assert.equal(out.c1.role,'과장');
  assert.equal(out.c2.role,'과장');
  assert.ok(!JSON.stringify(out).includes('한가름'));
  const state=window.CouncilLiveSpeaker.summarizeTurnState(safe,list);
  assert.deepEqual([state.officialRole,state.officialName],['과장','']);
  assert.equal(run(['지역경제과장 한가름입니다.'],{...meeting,staffLabelsOnly:false}).c0.name,'한가름');
});

test('self-introductions work without a staff list and a spoken title is never assigned to the person asking',()=>{
  for (const [title,rank] of [['AI혁신국장','국장'],['자원순환과장','과장'],['소통관','소통관'],
    ['법무담당관','담당관'],['전문위원','전문위원'],['지원본부장','본부장'],['재단 대표이사','대표이사']]) {
    const intro=run(['안녕하십니까. '+title+' 한가름입니다.'],{...meeting,staffRoster:[]});
    assert.equal(intro.c0?.role,rank,title);
    assert.equal(intro.c0?.name,'');
    const question=title+'님, 내년에도 이 사업을 계속 추진하실 건가요?';
    const out=run(['김가나 의원입니다.',question,'네, 저희가 계속 추진하고 있습니다.']);
    assert.equal(out.c0.name,'김가나');
    assert.equal(out.c1.name,'김가나',title);
    assert.deepEqual([out.c2?.name,out.c2?.role],['',rank],title);
    const noMember=run([question,'네, 그렇습니다.']);
    assert.equal(noMember.c0?.role,'질의자');
    assert.equal(noMember.c1?.role,rank);
  }
});

test('staff lists only veto names shared with a council member and never establish an identity',()=>{
  for(const roster of ['staffRoster','registeredVodStaffRoster']) {
    const settings={...meeting,[roster]:[{name:'김가나',role:'국장'}]};
    const out=run(['김가나 의원입니다.','국장님, 언제 자료를 제출하실 건가요?'],settings);
    assert.ok(!out.c0?.name);
    assert.ok(!out.c1?.name);
  }
  assert.equal(run(['한가름입니다.']).c0,undefined);
  assert.equal(run(['지역경제과장 한가름입니다. 네, 담당국장 김다라입니다.']).c0,undefined);
  assert.equal(run(['“과장 한가름입니다”라고 소개했습니다.']).c0,undefined);
  assert.equal(run(['과장님, 올해도 추진하나요?', '그러면 내년도 예산도 늘어나는 건가요?']).c1?.role,'질의자');
});

test('a dated oath signature or committee report invitation gives a rank without a staff registry',()=>{
  const settings={title:'도시건설위원회',label:'행정사무감사',staffLabelsOnly:true};
  const oath=['양심에 따라 이에 선서합니다.','2026년 12월 15일 성남시 푸른 도시 사업소장 한가름'];
  const report=['의회 사무국 한가름 주무관 나오셔서 보고해 주시기 바랍니다.', '안녕하십니까. 도시건설위원회 담당 한가름입니다.'];
  for (const m of [settings,{...settings,staffRoster:[office],registeredVodStaffRoster:[office]}]) {
    for (const [lines,rank] of [[oath,'소장'],[report,'주무관']]) {
      const result=run(lines,m).c1;
      assert.deepEqual([result?.name,result?.role,result?.roleOnly],['',rank,true]);
      assert.ok(!JSON.stringify(result).includes('한가름'));
      assert.equal(run([lines[1]],m).c0,undefined);
      assert.equal(run([lines[0],'잠시 준비해 주시기 바랍니다.',lines[1]],m).c2?.roleOnly,undefined);
    }
  }
  assert.ok(!run([oath[0],oath[1].replace('15일','12일')],settings).c1?.roleOnly);
  assert.ok(!run([report[0],report[1].replace('도시건설','경제환경')],settings).c1?.roleOnly);
});

test('acting staff keep their capacity, and references to public markets are not mayor introductions',()=>{
  const acting={name:'한가름',role:'성남문화재단감사실장직무대행'};
  const normalized=api.captionSpeaker(acting);
  assert.deepEqual([normalized.name,normalized.role,normalized.roleOnly],['','실장 직무대행',true]);
  assert.deepEqual(api.captionSpeaker(normalized),normalized);
  assert.equal(run(['성남문화재단 감사실장 직무대행 한가름입니다.']).c0?.role,'실장 직무대행');
  for(const text of ['모란시장입니다.','이곳은 수산 시장입니다.','이것은 인공지능 시장 전망입니다.',
    '간부 소개를 드리겠습니다. 지역경제과장 한가름입니다.']) {
    assert.ok(!run([text]).c0?.roleOnly,text);
  }
  assert.equal(run(['성남시장 한가름입니다.']).c0?.role,'시장');
  assert.equal(run(['부시장 한가름입니다.']).c0?.role,'부시장');
  assert.equal(run(['시장님, 내년에도 이 사업을 추진하십니까?', '네, 그렇습니다.']).c1?.role,'시장');
});
