'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {attribute,isFloorCall}=require('../dist/live-speaker.js');
const meeting={title:'예산결산특별위원회',staffLabelsOnly:true,members:['남가람','민나래','남하늘']};
const at=t=>new Date(Date.parse('2026-12-15T05:54:00Z')+Math.round(t*1000)).toISOString();
const cue=(id,start,end,text,extra={})=>({id,start,end,text,rawText:text,observedAt:at(start),flags:[],capture:'player',...extra});
const plate=(t,name='남가람',roles=['국장','과장'])=>({personalPlate:true,capturedAt:at(t),split:true,boundary:true,
  usable:false,matchedMembers:[],visibleMembers:name?[name]:[],roles,hasMember:!!name});
const cut=t=>({personalPlate:true,capturedAt:at(t),sceneCut:true,interrupted:true,boundary:true});
const intro='이어서 남가람 위원님 질의해 주시기 바랍니다.';
const close=cue('close',3,17,'예, 알겠습니다. 이상입니다. 수고하셨습니다.');
const call=cue('call',17,23,intro,{rawText:intro.replace('가람','가란'),flags:['name']});
const ask=cue('ask',23,31,'의원은 국장인께 한 가지만 부탁드리겠습니다.');
const run=(rows,obs=[cut(22.5),plate(24)],gaps=[],m=meeting)=>attribute(m,rows,obs,gaps);

test('the public prefilter accepts a full invitation but no quote, fragment or combined turn',()=>{
  for (const text of [intro,call.rawText,'다른 의원님, 남가람 의원님 질의해 주십시오.']) assert.equal(isFloorCall(text),true);
  for (const text of [null,'남가람 의원님',intro+' 네, 감사합니다.','“'+intro+'”라고 했습니다.']) assert.equal(isFloorCall(text),false);
});

test('a real chair call can be checked against the new member plate across a camera switch',()=>{
  for(const text of [intro,call.rawText,'다른 의원님, 남가란 의원님 발언해 주십시오.']) {
    const prior={...call,text,rawText:text===intro?call.rawText:text};
    for(const t of [22.5,23,24.5]) for(const roles of [[],['국장'],['국장','과장']]) {
      const out=run([close,prior,ask],[plate(19,'민나래'),cut(t),plate(25,'남가람',roles)]);
      assert.equal(out.call?.role,'의사진행자');
      assert.ok(!out.call?.name);
      assert.equal(out.ask?.name,'남가람',text+' '+t);
      assert.equal(out.ask?.basis,'called-plate-question');
      assert.deepEqual(out.ask.evidence,['call','ask']);
    }
  }
});

test('a verified invitation accepts plain requests, introductions, thanks and opinions without a business keyword',()=>{
  for(const text of ['먼저 국장님께 한 가지 부탁드립니다','감사합니다. 한 말씀 드리겠습니다.',
    '위원장님, 발언 기회를 주셔서 감사합니다.', '국장님, 한 말씀만 드리겠습니다.',
    '저는 이 안에 찬성합니다.', '방법을 바꾸는 게 옳다고 봅니다.', '왜 그러는 겁니까',
    '지금부터 언제까지죠','그 부분은 어떻게 하실 거예요',
    '저는 방법을 바꾸는 편이 낫다고 생각합니다','과장님, 이 부분은 어떻게 보십니까',
    '먼저 설명을 좀 해 주시죠','국장님, 잠시 여쭤보겠습니다','이것도 꼭 챙겨 주셨으면 좋겠습니다.']) {
    const out=run([call,{...ask,text,rawText:text}]);
    assert.equal(out.ask?.name,'남가람',text);
  }
  const row={...ask,text:ask.text.replace('국장인께','국장님께')};
  assert.equal(run([call,row]).ask?.name,'남가람');
});

test('an edited or misheard name never authorizes an automatic name without corroboration',()=>{
  for(const prior of [call,{...call,text:call.rawText}]) {
    const host=run([prior],[cut(22.5)]);
    assert.equal(host.call?.role,'의사진행자','the complete directive establishes a role without naming the chair');
    assert.ok(!host.call?.name);
    for(const obs of [[],[cut(22.5)],[cut(24.5),plate(24)],[plate(21),cut(23),plate(26,'')],
      [cut(22.5),plate(24,'민나래')],[cut(22.5),plate(24),plate(25,'민나래')],[cut(22.5),plate(24,'남가람',['위원장'])],
      [cut(22.5),cut(25),plate(27)],[cut(22.5),{...cut(24),sceneCut:false},plate(25)]]) {
      assert.ok(!run([prior,ask],obs).ask?.name,JSON.stringify(obs));
    }
  }
  for (const text of ['민나래 위원님 질의해 주십시오.','같은 내용으로 이어 가겠습니다.', '남가람 위원님께서 질의하셨습니다.']) {
    assert.ok(!run([{...call,rawText:text},ask]).ask?.name);
  }
  assert.ok(!run([call,ask],undefined,[{start:at(22.7),end:at(23.2)}]).ask?.name);
  for(const m of [{...meeting,members:['남가람','남가람']},{...meeting,staffRoster:[{name:'남가람'}]}]) {
    assert.ok(!run([call,ask],undefined,[],m).ask?.name);
  }
});

test('a fresh matching plate never makes a reply, quotation or mixed turn the called member',()=>{
  for(const text of ['국장입니다. 요청하신 내용을 검토하겠습니다.', '저희가 검토해서 처리하도록 하겠습니다.',
    '위원님께서 말씀하신 내용을 답변드리겠습니다.', '민나래 위원님 말씀해 주십시오.', '발언을 마치겠습니다.',
    '이렇게 해 주시겠습니까? 네, 그렇게 하겠습니다.', '한 가지 부탁드리겠다고 말씀하셨습니다.',
    '네, 알겠습니다.', '저희가 조치했습니다. 그러면 그건 어떻게 하시겠습니까?']) {
    assert.notEqual(run([call,{...ask,text,rawText:text}]).ask?.name,'남가람',text);
  }
  for(const extra of [{rejected:true},{speakerConfirmed:true},{speaker:{confirmed:true}},{source:'minutes_aligned'},
    {flags:['mixed_speaker']},{flags:['mixed']},{capture:'tab'},{rawText:'다른 발언입니다.'}]) {
    assert.ok(!run([call,{...ask,...extra}]).ask?.name,JSON.stringify(extra));
  }
});

test('continuation requires its own matching name and stops at an answer, gap, or further cut',()=>{
  const follow=cue('next',31,40,'저는 여기서 한 걸음 더 나아가야 한다고 생각합니다.');
  const rows=[call,ask,follow];
  const obs=[cut(22.5),plate(24),plate(29),plate(34),plate(39)];
  assert.equal(run(rows,obs).next?.name,'남가람');
  for(const other of [obs.slice(0,3),[...obs,cut(31)],[...obs,plate(32,'민나래')]]) {
    assert.notEqual(run(rows,other).next?.name,'남가람');
  }
  const reply=cue('r',31,34,'네, 그렇게 하겠습니다.');
  assert.ok(!run([call,ask,reply,{...follow,start:34,observedAt:at(34)}],obs).next?.name);
});
