const test=require('node:test');
const assert=require('node:assert/strict');
const {attribute}=require('../dist/live-speaker.js');
const {observation}=require('../dist/live-nameplate-ocr.js');

// Constructed handoffs, not labels for real footage. All input times are seconds.
const meeting={id:'test',title:'예산결산특별위원회',members:['김가나','박다라'],staffRoster:[]};
const time=t=>new Date(Date.parse('2026-12-15T00:30:00Z')+1000*t).toISOString();
const cue=(id,text,start=48,end=54,flags=[])=>({id,text,rawText:text,start,end,flags,observedAt:time(start),capture:'player'});
const plate=(t,name='박다라',role='국장',split=true)=>({
  capturedAt:time(t),matchedMembers:[],visibleMembers:name ? [name] : [],hasMember:!!name,
  split,roles:role ? [role] : [],boundary:true,personalPlate:true
});
const first=cue('first','국장님, 사업비 산출 근거가 무엇인가요?',12,18);
const second=cue('second','국장님, 이 예산은 내년에도 필요한가요?');
const earlier=[2,8,14].map(t=>plate(t,'김가나'));
const later=[35,42,49].map(t=>plate(t));
const assess=(plates,gaps=[],rows=[first,second])=>attribute(meeting,rows,plates,gaps);

test('recognizes a sustained new plate after a prior member in the same 90s, only for a question',()=>{
  const result=assess([...earlier,...later]);
  assert.equal(result.first?.name,'김가나');
  assert.equal(result.second?.name,'박다라');
  assert.match(result.second.method,/분할 화면/);
  assert.equal(assess([...earlier,...later.slice(1)]).second?.name || '','');
  assert.equal(assess([...earlier,...later],[],[first, {...second,text:'네, 저희가 사업을 추진하고 있습니다.'}]).second?.name || '','');
});

test('does not bridge cutaways, ambiguity, chair frames, a stale sample, or a capture interruption',()=>{
  for(const samples of [
    [plate(3),plate(49)],
    [plate(36),plate(42,'','',false),plate(49)],
    [plate(36),plate(42,'','국장',false),plate(49)],
    [plate(36),plate(42,'김가나'),plate(49)],
    [plate(36),{...plate(42),visibleMembers:['김가나','박다라']},plate(49)],
    [plate(36),plate(42,'박다라','위원장'),plate(49)],
    [plate(36),{...plate(42),interrupted:true},plate(49)],
    [plate(36),plate(49),plate(50,'','국장',false)],
    [plate(36),plate(49),plate(50,'김가나')],
    [plate(36),plate(49),{...plate(50),interrupted:true}]
  ]) assert.equal(assess(samples).second?.name || '','',JSON.stringify(samples));
  assert.equal(assess(later,[{start:time(43),end:time(44),reason:'capture-stop'}]).second?.name || '','');
  assert.equal(assess(later,[{start:time(43),end:time(44),reason:'backlog'}]).second?.name,'박다라');
});

test('a request for explanation does not lend the questioner’s name to the answer',()=>{
  const request=cue('request','국장님, 이 예산 산출 근거를 설명해 주세요.',48,54);
  for(const text of ['이 예산은 2024년부터 반영한 예산입니다.','네, 저희가 별도로 검토하겠습니다.','네, 그렇게 하도록 하겠습니다.']) {
    const out=assess([...later,plate(56)],[],[request,cue('reply',text,54,60)]);
    assert.equal(out.request?.name,'박다라');
    assert.equal(out.reply?.name || '','',text);
  }
});

test('only credible unambiguous plates can establish a new member turn',()=>{
  const weak={...plate(49,'김가나','',false),usable:false};
  assert.equal(assess([weak]).second?.name || '','');
  const ambiguous=observation(meeting,[{text:'김가나 박다라',confidence:91},{text:'박다라',confidence:94}],true,time(49));
  assert.deepEqual(ambiguous.matchedMembers,[]);
  const chair=observation(meeting,[{text:'위원장 박다라',confidence:91}],true,time(49));
  assert.ok(chair.roles.includes('위원장'));
  assert.equal(assess(later,[],[cue('second','이상입니다.')]).second?.name || '','');
});

test('matches agency roles to the reply and does not invent the addressee’s name',()=>{
  for(const [spoken,written,expected] of [
    ['AI혁신국장','A I 혁신국장','AI혁신국장'],
    ['에이아이 혁신 국장','AI 혁신 국장','AI혁신국장'],
    ['부장','부 장','부장'], ['단장','단 장','단장'], ['주무관','주 무 관','주무관'],
    ['대표이사','대표이사','대표이사'], ['상권활성화재단 대표이사','대표이사','상권활성화재단대표이사'],
    ['원장','성남산업진흥원장','성남산업진흥원장']
  ]) {
    const read=observation(meeting,[{text:written,confidence:94}],true,time(56));
    assert.ok(read.roles.length,spoken);
    const question=cue('ask',spoken+'님, 내년에도 사업을 진행하실 건가요?');
    const answer=cue('answer','네, 저희가 계속 추진하고 있습니다.',54.2,61);
    const out=assess([{...plate(56),roles:read.roles}],[],[question,answer]);
    assert.deepEqual([out.ask?.name,out.ask?.role],['','질의자'],spoken);
    assert.deepEqual([out.answer?.name,out.answer?.role],['',expected],spoken);
    const intro=cue('intro','저는 '+expected+'입니다.');
    const self=assess([plate(49,'',expected,false)],[],[intro]);
    assert.deepEqual([self.intro?.name,self.intro?.role],['',expected],spoken);
  }
});

test('conflicting roles, quoted speech and mixed answers stay unassigned',()=>{
  const q=cue('ask','AI혁신국장님, 내년에도 이어지는 사업인가요?');
  const a=cue('answer','네, 저희가 계속 추진하고 있습니다.',54.2,61);
  for(const [question,reply,role] of [
    [q,a,'재정경제국장'], [q,{...a,flags:['low_confidence']},'AI혁신국장'],
    [q,{...a,text:'이번에는 줄이나요? 네, 저희가 별도로 검토하겠습니다.'},'AI혁신국장'],
    [{...q,text:'“AI혁신국장님, 내년에도 이어지는 사업인가요?”라고 물었습니다.'},a,'AI혁신국장']
  ]) assert.notEqual(assess([plate(56,'박다라',role)],[],[question,reply]).answer?.role,'AI혁신국장');
});
