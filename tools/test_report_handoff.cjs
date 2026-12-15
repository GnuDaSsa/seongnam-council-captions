const test=require('node:test');
const assert=require('node:assert/strict');
const {attribute}=require('../dist/live-speaker.js');

// Constructed turns based on the handoffs in 5548 and 5633, not video timestamps.
const committee={id:'sequence',title:'경제환경위원회',members:['김가나','박다라'],staffRoster:[]};
const time=sec=>new Date(Date.parse('2026-11-23T05:12:00Z')+sec*1000).toISOString();
function read(lines,gaps=[],changes={}) {
  const rows=lines.map((text,index)=>({
    id:'c'+index,text,rawText:text,start:index*8,end:(index+1)*8,flags:[],observedAt:time(index*8),
    ...changes[index]
  }));
  return attribute(committee,rows,[],gaps);
}
const report=[
  '지역경제과장님 나오셔서 조례안에 대한 제안 설명을 해 주시기 바랍니다.',
  '지역경제과장 한가름입니다.'
];
test('an executive approval request and report closing are not a chair declaration',()=>{
  for(const appeal of [
    '지역 경제 활성화를 위해 원안 가결하여 주실 것을 요청드립니다.',
    '제출한 안을 원안대로 의결해 주실 것을 부탁드립니다.'
  ]) {
    for(const finish of ['이상으로 조례안 제안 설명을 마치겠습니다.','이상 안건 설명을 마치겠습니다.']) {
      const out=read([...report,appeal,finish,'과장님 수고하셨습니다.']);
      assert.equal(out.c0?.role,'의사진행자');
      assert.equal(out.c1?.role,'지역경제과장');
      for(const id of ['c2','c3']) assert.deepEqual([out[id]?.name,out[id]?.role],['','지역경제과장']);
      assert.equal(out.c4?.role,'의사진행자');
      assert.equal(read([appeal]).c0,undefined);
      assert.equal(read([finish]).c0,undefined);
    }
  }
  assert.equal(read(['이의가 없으시므로 조례안은 원안 가결되었음을 선포합니다.']).c0?.role,'의사진행자');
});
test('a request to brief the committee opens the answer and leaves a brief acknowledgment unnamed',()=>{
  const lines=[
    '예, 박다라 위원님.',
    '과장님, 먼저 사업의 진행 상황을 위원님들을 위해 브리핑 좀 해 주시죠.',
    '저희가 매년 편성하던 사업비를 이번에는 예산안에 반영하지 못했습니다.',
    '그래서 다음 추경에 반영할 예정이고요.',
    '그러면 사업을 연기하신 거예요?',
    '예, 그렇습니다.',
    '네, 알겠습니다. 하여튼 간.',
    '왜 심사를 미리 받지 않았나요?',
    '네, 앞으로는 관련 일정을 조정해서 하겠습니다.'
  ];
  const out=read(lines);
  for(const id of ['c1','c4','c7']) assert.deepEqual([out[id]?.name,out[id]?.role],['박다라','의원'],id);
  for(const id of ['c2','c3','c8']) assert.deepEqual([out[id]?.name,out[id]?.role],['','과장'],id);
  // A bare affirmative identifies an answer, not a new office or person.
  assert.deepEqual([out.c5?.name,out.c5?.role],['','답변자']);
  assert.equal(out.c6,undefined);
  const interrupted=read(lines.slice(0,3),[{start:time(15.9),end:time(16.2),reason:'capture-stop'}]);
  assert.equal(interrupted.c2,undefined);
  const unsure=read(lines.slice(0,3),[],{2:{flags:['low_confidence']}});
  assert.equal(unsure.c2,undefined);
  assert.equal(read([lines[2]]).c0,undefined);
});
test('a direct call identifies the following member question, never a mixed line or the official reply',()=>{
  const call='네, 김가나 의원님 발언해 주십시오.';
  const question='국장님, 올해 사업비를 줄인 이유는 무엇인가요?';
  const response='네, 저희가 계약 내역을 다시 검토하겠습니다.';
  const out=read([call,question,response]);
  assert.deepEqual([out.c0?.name,out.c0?.role],['','의사진행자']);
  assert.deepEqual([out.c1?.name,out.c1?.role],['김가나','의원']);
  assert.deepEqual([out.c2?.name,out.c2?.role],['','국장']);
  assert.equal(read([call+' 예, '+question]).c0,undefined);
  assert.equal(read([call,question+' '+response]).c1,undefined);
  assert.equal(read([call,'-'+question+' -'+response]).c1,undefined);
});
test('a mixed floor change cuts off the previous named speaker',()=>{
  const out=read([
    '김가나 위원님 질의해 주세요.',
    '과장님, 예산안 반영 시점이 언제인가요?',
    '박다라 의원님 발언해 주십시오. 네, 올해 결산 관련해서 묻겠습니다.',
    '내년 예산에는 왜 반영이 안 되었나요?'
  ]);
  assert.equal(out.c1?.name,'김가나');
  assert.equal(out.c2,undefined);
  assert.equal(out.c3?.name || '','');
});

test('an action pledge ends the answer instead of making the official the next critic',()=>{
  const lines=[
    '김가나 의원님 질의해 주십시오.',
    '과장님, 사업 전에 예산 심사를 마쳐야 하지 않습니까?',
    '네, 앞으로는 일정을 조정해서 하겠습니다.',
    '그런데 이건 잘못된 겁니다.',
    '이렇게 하면 내년에 사업을 처음부터 다시 해야 되잖아요.',
    '예, 다음에는 미리 확인해서 하겠습니다.'
  ];
  const out=read(lines);
  assert.equal(out.c1?.name,'김가나');
  assert.deepEqual([out.c2?.name,out.c2?.role],['','과장']);
  assert.equal(out.c3,undefined);
  assert.equal(out.c4?.name,'김가나');
  assert.deepEqual([out.c5?.name,out.c5?.role],['','과장']);
  assert.equal(read(lines,[{start:time(39.5),end:time(41)}]).c5,undefined);
  assert.equal(read([lines[5]]).c0,undefined);
});

test('a presenter greeting is not a question and approval plus closure does not identify the chair',()=>{
  const appeal='제출한 내용대로 의결해 주실 것을 부탁드립니다.';
  const close='이상으로 사업 설명을 마치겠습니다.';
  const rows=[report[0],'안녕하십니까?',report[1],appeal+' '+close];
  const out=read(rows);
  assert.equal(out.c1,undefined);
  assert.deepEqual([out.c3?.name,out.c3?.role],['','지역경제과장']);
  assert.equal(read([appeal+' '+close]).c0,undefined);
});

test('a single chunk spanning presentation and chair or question and reply stays unassigned',()=>{
  const prefix=['박다라 위원님 질의해 주세요.','과장님, 이 예산 내역을 여쭤봐도 될까요?'];
  for(const mixed of [
    '진행 상황에 대해 브리핑 좀 해 주시죠. 저희가 올해는 신청을 못했습니다.',
    '이 사업에 대해 설명해 주세요. 네, 별도로 보고드리겠습니다.',
    '지금 신청하면 예산이 부족하잖아요, 그러면. 네, 향후에는 일정을 조정하도록 하겠습니다.',
  ]) assert.equal(read([...prefix,mixed]).c2,undefined,mixed);
  const mixed='이상으로 설명을 마치겠습니다. 감사합니다. 과장님 수고하셨습니다.';
  assert.equal(read([...report,mixed]).c2,undefined);
  const invitation='다음은 한가름 지역경제과장님 나오셔서 시의 입장을 말씀해 주시기 바랍니다.';
  assert.equal(read([invitation+' 안녕하십니까. 지역경제과장 한가름입니다.']).c0,undefined);
  assert.equal(read([invitation+' 안녕하세요.']).c0,undefined);
});

test('display-only office spelling does not create a staff identity or change reviewed labels',()=>{
  const text='안녕하십니까. 자원수란과장 한가름입니다.';
  const source='https://www.sncouncil.go.kr/record/recordView.do?key=abc';
  const row=Object.freeze({id:'r',text,rawText:text,start:0,end:8,flags:[],observedAt:time(0)});
  const run=(role,extra={})=>attribute({...committee,staffRoster:[{name:'한가름',role,source}]},
    [Object.freeze({...row,...extra})]).r;
  const inferred=run('자원순환과장');
  assert.deepEqual([inferred?.name,inferred?.role,inferred?.evidence],['','자원순환과장',['r']]);
  const exact=run('자원수란과장');
  assert.deepEqual([exact?.name,exact?.role],['한가름','자원수란과장']);
  const reviewed=Object.freeze({name:'',role:'직접 확인한 직책'});
  const after=run('자원순환과장',{speakerConfirmed:true,speaker:reviewed});
  assert.equal(after?.role,'자원수란과장');
  assert.equal(reviewed.role,'직접 확인한 직책');
  assert.equal(row.rawText,text);
});
