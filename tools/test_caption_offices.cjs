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

const report = [
  '미래성장국장님 나오셔서 간부 공무원 소개하시고 총괄 설명해 주시기 바랍니다.',
  '안녕하십니까? 미래성장국장 강하늘입니다.',
  '위원 여러분께 감사의 말씀을 드립니다. 심사에 앞서 담당 과장을 소개해 드리겠습니다.',
  '이보람 산업지원과장입니다. 지 1영 기획 지원 과장입니다.',
  '한가름 지역경제과장입니다.',
  '송다은 창업지원과장입니다.',
  '미래성장국 소관 안건은 기업지원 출연안과 보증기금 출연안.',
  '지역경제과의 창업 조례안과 창업지원과의 민간위탁 동의안.',
  '일부 개정조례안 등 총 4건입니다. 지방재정법 제18조에 따라 사전 의견을',
  '구하는 사항입니다.',
  '고맙습니다.',
  '국장님께 질의하실 위원님 계시면 질의해 주시기 바랍니다.'
];
const shot=(seconds,extra={})=>({capturedAt:new Date(Date.parse('2026-12-15T00:00:00Z')+seconds*1000).toISOString(),
  personalPlate:true,interrupted:true,sceneCut:true,boundary:true,matchedMembers:[],roles:[],...extra});
test('only an explicit presenter introduces the listed officers, never transfer a name or floor across a shot',()=>{
  for(const plates of [[],[16,17.5,18,24,32.7,40.7,41,79.99].map(t=>shot(t))]) {
    const cues=rows(report), out=api.attribute(meeting,cues,plates);
    for(let i=1;i<=8;i++) {
      const who=out['c'+i];
      assert.deepEqual([who?.role,who?.name,who?.roleOnly],['국장','',true],'presenter c'+i);
    }
    assert.equal(out.c9,undefined); assert.equal(out.c10,undefined);
    assert.equal(out.c11?.role,'의사진행자');
    assert.doesNotMatch(JSON.stringify(out),/강하늘|한가름|송다은/);
    assert.equal(api.summarizeTurnState(meeting,cues.slice(0,6),plates).officialName,'');
  }
});

test('an announcement vetoes a listed title without a verified presenter; a fresh greeting or actual handoff is independent',()=>{
  for(const announce of ['담당 팀장을 소개하도록 하겠습니다.','팀장을 소개드리겠습니다.','담당 팀장을 소개해 드리겠습니다.']) {
    const cues=rows([announce,'김산하 기획팀장입니다.','장하나 지원팀장입니다.']);
    for(const plates of [[],[shot(8),shot(16)]]) {
      const out=api.attribute(meeting,cues,plates);
      assert.ok(!out.c1 && !out.c2,announce);
    }
  }
  const start=['안녕하십니까? 재정지원과장 문보람입니다.','팀장을 소개하도록 하겠습니다.'];
  const one=api.attribute(meeting,rows([...start,'김하늘 세정팀장입니다.']),[shot(16)]);
  assert.equal(one.c1?.role,'과장'); assert.equal(one.c2?.role,'과장');
  for(const greeting of ['안녕하십니까? 세정팀장 김하늘입니다.','저는 세정팀장 김하늘입니다.']) {
    const handoff=api.attribute(meeting,rows([...start,greeting]),[shot(16)]);
    assert.equal(handoff.c2?.role,'팀장');
  }
  const assigned=api.attribute(meeting,rows([...start,'세정팀장님 나오셔서 보고해 주시기 바랍니다.','안녕하십니까? 세정팀장 김하늘입니다.']),[shot(16)]);
  assert.equal(assigned.c2?.role,'의사진행자');
  assert.equal(assigned.c3?.role,'팀장');
});

test('a report list stops at contradictory evidence and cannot turn an ordinary fragment into a report',()=>{
  const cuts=[shot(24)];
  for(const delta of [{flags:['mixed']},{flags:['low_confidence']},{speakerConfirmed:true,speaker:{name:'직접 지정'}},
    {source:'minutes_aligned'},{text:'김가나 의원입니다. 질의하겠습니다.'},{text:'“한가름 지역경제과장입니다”라고 했습니다.'},
    {text:'기획팀장입니다. 저희가 직접 답변하겠습니다.'},{capture:'tab'}]) {
    const cues=rows(report); Object.assign(cues[3],delta);
    assert.notEqual(api.attribute(meeting,cues,cuts).c3?.role,'국장',JSON.stringify(delta));
  }
  for(const marker of [shot(22,{sceneCut:false}),shot(26,{sceneCut:false,interrupted:false,matchedMembers:['김가나']})]){
    assert.notEqual(api.attribute(meeting,rows(report),[...cuts,marker]).c3?.role,'국장');
  }
  for (const role of ['의원','위원','의장','부의장','위원장','부위원장','과장']) {
    const marker=shot(26,{sceneCut:false,interrupted:false,roles:[role]});
    assert.equal(api.attribute(meeting,rows(report),[...cuts,marker]).c3?.role==='국장',role==='과장',role);
  }
  const gap=[{start:shot(23).capturedAt,end:shot(24.5).capturedAt}];
  assert.notEqual(api.attribute(meeting,rows(report),cuts,gap).c3?.role,'국장');
  const cues=rows(report);cues[6].text=cues[6].rawText='환경안전국 소관 예산안과 개정조례안입니다.';
  assert.notEqual(api.attribute(meeting,cues,cuts).c6?.role,'국장');
});

test('a presentation call is usable only if clean, timely, addressed to that office and immediately connected to the introduction',()=>{
  const plain=rows(report); plain[1].text=plain[1].rawText='미래성장국장 강하늘입니다.';
  const cuts=[shot(24)];
  assert.equal(api.attribute(meeting,plain,cuts).c3?.role,'국장');
  for(const delta of [{rejected:true},{flags:['mixed']},{flags:['segment_review']},{speakerConfirmed:true},
    {source:'minutes_aligned'},{start:-24,end:-16},{observedAt:shot(-100).capturedAt},
    {text:'미래성장국장님께 말씀드렸습니다. 다른 분이 나오셔서 총괄 설명해 주시기 바랍니다.'}]) {
    const changed=[{...plain[0],...delta,rawText:delta.text || plain[0].text},...plain.slice(1)];
    assert.notEqual(api.attribute(meeting,changed,cuts).c3?.role,'국장',JSON.stringify(delta));
    const greeting=[changed[0],...rows(report).slice(1)];
    assert.notEqual(api.attribute(meeting,greeting,cuts).c6?.role,'국장',JSON.stringify(delta));
  }
  assert.notEqual(api.attribute(meeting,plain,cuts,[{start:shot(7).capturedAt,end:shot(8).capturedAt}]).c3?.role,'국장');
  assert.notEqual(api.attribute(meeting,plain,[...cuts,shot(7,{sceneCut:false})]).c3?.role,'국장');
  const partial=plain.slice(3);
  for(const delta of [{text:23},{flags:{}},{flags:'name'}]) {
    const before=[{...plain[0],...delta},...plain.slice(1,3)];
    assert.notEqual(api.attribute(meeting,partial,cuts,[],{before}).c3?.role,'국장');
    assert.notEqual(api.attribute(meeting,[...before,...partial],cuts).c3?.role,'국장');
  }
  const switched=rows(report);
  switched[6].text=switched[6].rawText='미래성장과 소관 예산안과 개정조례안입니다.';
  assert.notEqual(api.attribute(meeting,switched,cuts).c6?.role,'국장');
  assert.notEqual(api.attribute(meeting,rows(report),[...cuts,shot(50)]).c6?.role,'국장');
});

test('a conflicting council plate withholds both the presenter and listed staff until the list actually ends',()=>{
  const cues=rows([report[1],'담당 과장을 소개해 드리겠습니다.','한가름 지역경제과장입니다.',
    '이보람 기획예산과장입니다.','박민지 기업지원과장입니다.',
    '기업지원과장님 나오셔서 보고해 주시기 바랍니다.','안녕하십니까. 기업지원과장 박민지입니다.']);
  const cuts=[shot(16),shot(24),shot(32),shot(40)];
  for(const plate of [{matchedMembers:['김가나']},{visibleMembers:['김가나']},{hasMember:true},
    ...['위원','의원','위원장','부위원장','의장','부의장'].map(role=>({roles:[role]}))]) {
    const out=api.attribute(meeting,cues,[...cuts,shot(18,{sceneCut:false,interrupted:false,...plate})]);
    assert.equal(out.c1?.role,'국장');
    for(const id of ['c2','c3','c4']) assert.equal(out[id],undefined,id+JSON.stringify(plate));
    assert.equal(out.c5?.role,'의사진행자'); assert.equal(out.c6?.role,'과장');
  }
  const later=api.attribute(meeting,cues,[...cuts,shot(25,{sceneCut:false,interrupted:false,roles:['의장']})]);
  assert.equal(later.c2?.role,'국장');
  assert.ok(!later.c3 && !later.c4);
  const history={before:cues.slice(0,3),memberConflicts:[Date.parse(shot(18).capturedAt)]};
  const next=api.attribute(meeting,cues.slice(3),cuts.slice(1),[],history);
  assert.ok(!next.c3 && !next.c4);
  const stopped=api.attribute(meeting,cues.slice(3),cuts.slice(1),[],{before:history.before,conflicts:history.memberConflicts});
  assert.equal(stopped.c3?.role,'과장','an actual interruption ends the old list');
  const joined=rows([report[1],'담당 과장을 소개하겠습니다. 조하늘 경제정책과장입니다.','서하늘 공원과장입니다.']);
  const inline=api.attribute(meeting,joined,[shot(16),shot(12,{sceneCut:false,interrupted:false,roles:['의원']})]);
  assert.ok(!inline.c1 && !inline.c2);
});

test('another introduction, a title being addressed or a reply is not a continuation of an officer list',()=>{
  for(const intro of ['지역경제과장 한가름입니다. 담당 팀장을 소개하겠습니다.',
    '위원장입니다. 간부 공무원을 소개하겠습니다.','저는 세정과장입니다. 담당 팀장을 소개하겠습니다.']) {
    const cues=rows([report[1],intro,'김지은 지역경제팀장입니다.']);
    for(const cuts of [[],[shot(8),shot(16)]]) {
      const result=api.attribute(meeting,cues,cuts);
      assert.notEqual(result.c1?.role,'국장',intro);
      assert.notEqual(result.c2?.role,'국장',intro);
    }
  }
  for(const text of ['답변은 지역경제과장입니다.','의원님 담당과장입니다.','위원장 지역경제과장입니다.',
    '답변드릴 지역경제과장입니다.','질의는 지역경제과장입니다.','과장님 지역경제과장입니다.','발언은 담당과장입니다.']) {
    const cues=rows([report[1],report[2],text]);
    assert.notEqual(api.attribute(meeting,cues,[shot(16)]).c2?.role,'국장',text);
  }
  const list=rows(['안녕하십니까? 세정과장 이하늘입니다.','담당 팀장을 소개하겠습니다.','한가름 팀장입니다.']);
  assert.notEqual(api.attribute(meeting,list,[shot(16)]).c2?.role,'팀장');
  for (const lead of ['지역경제과장 한가름입니다!', '국장님 수고하셨습니다.', '위원장으로서']) {
    const list=rows([report[1],lead+' 위원 여러분께 감사드립니다.','재정지원 팀장들을 소개하겠습니다.','김지은 세정팀장입니다.']);
    for(const cuts of [[],[shot(16),shot(24)]]) {
      const out=api.attribute(meeting,list,cuts);
      assert.notEqual(out.c2?.role,'국장',lead);
      assert.notEqual(out.c3?.role,'국장',lead);
    }
  }
});
test('a notice with an attached first item accepts only a complete list and respects manual checks even without cuts',()=>{
  const cues=rows([report[1],'위원 여러분께 감사드립니다.',
    '총괄 설명에 앞서 공무원을 소개하겠습니다. 김보람 재정지원 과장입니다.',
    '이하늘 지역경제과장입니다.','미래산업과장은 교육 중으로 다른 부서에서 대신 참석했습니다.']);
  const out=api.attribute(meeting,cues);
  assert.equal(out.c2?.role,'국장'); assert.equal(out.c3?.role,'국장'); assert.equal(out.c4,undefined);
  const locked=api.attribute(meeting,cues,[],[],{confirmed:c=>c===cues[0]});
  assert.ok(!locked.c2 && !locked.c3);
  cues[2].text=cues[2].rawText+=' 누구신가요?';
  assert.notEqual(api.attribute(meeting,cues).c2?.role,'국장');
});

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

// A VOD match borrows an utterance from the official record for a personal
// caption. Only the explicit official record itself retains staff identities.
test('all known staff titles in the public VOD samples produce office-only personal speaker labels',()=>{
  const folder=require('node:path').join(__dirname,'../dist/data/vod-transcripts');
  const titles=new Set();
  for(const file of require('node:fs').readdirSync(folder).filter(f=>/^\d+\.json$/u.test(f))){
    const ref=JSON.parse(readFileSync(require('node:path').join(folder,file),'utf8'));
    for(const turn of ref.turns || []){
      if (!turn.name || !turn.role || /(?:위원장(?:대리)?|의장|의원|^위원)$/u.test(turn.role)) continue;
      const candidate={name:turn.name,role:turn.role,officialReference:{vodId:ref.meetingId,cueIds:[turn.id]}};
      const label=api.captionSpeaker(candidate);
      assert.equal(label?.name,'',turn.role);
      assert.equal(label?.roleOnly,true,turn.role);
      assert.equal(label.officialReference,undefined);
      if(turn.role.endsWith('직원')) assert.equal(label.role,'직원');
      const official={...candidate,source:'minutes_aligned'};
      assert.equal(api.captionSpeaker(official),official);
      titles.add(turn.role);
    }
  }
  assert.ok(titles.has('세정과직원') && titles.has('의회사무국직원'));
  assert.equal(run(['이분은 우리 시 신규 직원입니다.']).c0?.roleOnly,undefined);
});

test('a description, department assignment or an exaggerated claim is not an office introduction',()=>{
  for (const text of ['그 말씀은 과장된 이야기입니다.', '제가 알기에는 국장 소관입니다.', '오늘 회의는 과장 보고입니다.',
    '시는 팀장 중심입니다.', '이분은 홍보과장입니다.', '업무를 담당하는 부서는 자원순환과장입니다.', '과장 소관입니다.',
    '팀장 자리입니다.', '과장된 설명입니다.', '예산과장 업무입니다.', '실장 의견입니다.', '그분은 부시장입니다.']) {
    assert.ok(!run([text]).c0?.roleOnly,text);
  }
  for (const [text,rank] of [['안녕하십니까. 자원순환과장 장미-라입니다.','과장'],
    ['맑은물관리사업소장입니다.','소장'], ['저는 AI 혁신국장입니다.','국장'],['임시회 전문위원 한가름입니다.','전문위원']]) {
    const label=run([text]).c0;
    assert.deepEqual([label?.name,label?.role],['',rank],text);
  }
});

test('archive TXT and HWPX share rank-only automatic labels, preserving raw words and withholding risky turns',()=>{
  const document={getElementById:()=>({addEventListener(){}}),addEventListener(){}};
  const window={CouncilLiveSpeaker:api};
  const js=readFileSync(require.resolve('../dist/archive-library.js'),'utf8');
  vm.runInNewContext(js.replace('function documentLines(meeting, minutes) {','window.documentLines=function(meeting, minutes) {'),{window,document});
  const time='2026-12-15T00:00:00Z';
  const lines=window.documentLines({id:'1',scheduledAt:time,lastCapturedAt:time,status:'ended'},{
    cues:[{speaker:{name:'한가름',role:'미래산업과장'},text:'미래산업과장 한가름입니다.'},
      {speaker:{role:'국장',roleOnly:true},text:'두 번째 발언'},
      {speaker:{name:'김가나',role:'의원'},text:'세 번째 발언'},
      {speaker:{role:'국장',roleOnly:true},flags:['mixed'],text:'네. 답변을.'}]});
  const heads=lines.filter(v=>v.startsWith('['));
  assert.match(heads[0],/\] 과장$/u);
  assert.match(heads[1],/\] 국장$/u);
  assert.match(heads[2],/\] 김가나 의원 · 자동 추정$/u);
  assert.match(heads[3],/\] 발언자 미확인$/u);
  assert.ok(lines.includes('미래산업과장 한가름입니다.'));
});
