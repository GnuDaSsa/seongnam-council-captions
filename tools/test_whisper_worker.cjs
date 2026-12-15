const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const quality=readFileSync(require.resolve('../dist/asr/quality.js'),'utf8');
const worker=readFileSync(require.resolve('../dist/asr/worker.js'),'utf8')
  .replace("import './quality.js';",'')
  .replace('await import(TRANSFORMERS)','runtime');

function harness({fail=()=>false,outputs=[]}={}) {
  const messages=[],models=[],decodes=[],encodings=[];
  const env={backends:{onnx:{wasm:{}}}};
  const pipeline=async (_task,model,options)=>{
    models.push({model,options});
    if (fail(model)) throw Error('Model unavailable');
    return {
      tokenizer:{
        encode(text) {
          encodings.push(text);
          return text==='<|startofprev|>' ? [99] : [text];
        },
        decode:tokens=>tokens.join(' '),
        get_decoder_prompt_ids:()=>[[1,10],[2,11],[3,12]]
      },
      processor:async samples=>({input_features:samples}),
      model:{
        config:{decoder_start_token_id:9},
        async generate(features,options) {
          decodes.push({features,options});
          const next=outputs.shift();
          if (next instanceof Error) throw next;
          if (Array.isArray(next)) {
            const beam={output_token_ids:[...options.decoder_input_ids],done:false};
            for(const token of next) {
              beam.output_token_ids.push(token);
              options.callback_function?.([beam]);
              if(beam.done) break;
            }
            decodes.at(-1).emitted=beam.output_token_ids.length-options.decoder_input_ids.length;
            return [beam.output_token_ids];
          }
          return [[...options.decoder_input_ids,next]];
        }
      }
    };
  };
  const context=vm.createContext({runtime:{env,pipeline},navigator:{hardwareConcurrency:4},crossOriginIsolated:true,
    postMessage:msg=>messages.push(msg)});
  vm.runInContext('self=globalThis',context);
  vm.runInContext(quality,context);
  vm.runInContext(worker,context);
  return {models,decodes,encodings,messages,env,send:data=>context.onmessage({data})};
}

test('quality mode loads only pinned small and preserves the original timeline fallback',async()=>{
  const small=harness({fail:()=>true});
  await small.send({type:'init',quality:'shared-grade',mediaTimeline:true});
  assert.deepEqual(small.models.map(call=>call.model),['Xenova/whisper-small']);
  assert.match(small.models[0].options.revision,/^[a-f0-9]{40}$/);
  assert.equal(small.messages.at(-1).type,'error');
  assert.equal(small.env.backends.onnx.wasm.numThreads,3);
  const legacy=harness({fail:model=>model.endsWith('base')});
  await legacy.send({type:'init',mediaTimeline:true});
  assert.deepEqual(legacy.models.map(call=>call.model),['Xenova/whisper-base','Xenova/whisper-tiny']);
  assert.equal(legacy.messages.at(-1).model,'Xenova/whisper-tiny');
});

test('replay prompts the fallback Whisper model with the roster without displaying the prompt',async()=>{
  const h=harness({fail:model=>model.endsWith('base'),outputs:['안건을 심사하겠습니다.']});
  const samples=new Float32Array(16000).fill(.08);
  await h.send({type:'init',mediaTimeline:true,hints:'경제환경위원회 조우현 <|startofprev|>'});
  await h.send({type:'audio',samples,start:120,end:121});
  assert.deepEqual(h.models.map(call=>call.model),['Xenova/whisper-base','Xenova/whisper-tiny']);
  assert.match(h.decodes[0].options.decoder_input_ids[1],/경제환경위원회 조우현/);
  assert.doesNotMatch(h.decodes[0].options.decoder_input_ids[1],/<\|/);
  assert.equal(h.messages.at(-1).text,'안건을 심사하겠습니다.');
});

function voices(left,right,gap=0.4) {
  const audio=new Float32Array(Math.round((left+gap+right)*16000));
  audio.fill(0.08,0,Math.round(left*16000));
  audio.fill(0.06,Math.round((left+gap)*16000));
  return audio;
}
test('a sparse first pass across a real pause can recover an omitted clause on the original audio',async()=>{
  const samples=voices(7.1,9.1);
  const first='행정교육위원회';
  const left='안녕하십니까 행정교육위원회 담당 주무관입니다.';
  const right='회의 소집에 관하여 보고드리겠습니다.';
  const h=harness({outputs:[first,left,right]});
  await h.send({type:'init',quality:'shared-grade'});
  await h.send({type:'audio',samples,start:0,end:samples.length/16000});
  assert.equal(h.messages.at(-1).text,left+' '+right);
  assert.deepEqual(h.decodes.map(call=>call.options.num_beams),[2,1,1]);
  const [full,a,b]=h.decodes.map(call=>call.features);
  assert.equal(a.length+b.length,full.length);
  assert.equal(a.buffer,b.buffer);
  assert.ok(Math.abs(a.length/16000-7.3)<0.025);
});
test('split recovery preserves valid first pass on conflicting, noisy, duplicate or failed alternatives',async()=>{
  const first='오늘은 제313회 경제환경위원회입니다.';
  const repeated='위원회에서'.repeat(8);
  for (const [left,right] of [
    ['예산 안내입니다.','자료를 먼저 확인해 주시기 바랍니다.'],
    ['오늘은 제315회 경제환경위원회입니다.','자료를 먼저 확인해 주시기 바랍니다.'],
    [first,first], [first,repeated], [first,'(음악)'], [first,new Error('optional inference failed')]
  ]) {
    const h=harness({outputs:[first,left,right]});
    const samples=voices(7,9);
    await h.send({type:'init',quality:'shared-grade'});
    await h.send({type:'audio',samples,start:0,end:samples.length/16000});
    assert.equal(h.messages.at(-1).text,first);
    assert.equal(h.decodes.length,3);
  }
});
test('a long silence, one short utterance, dense transcript or late chunk skips the extra decode',async()=>{
  for (const [samples,flags,text] of [
    [voices(5.2,5.2,5),{},'행정교육위원회'],
    [voices(0.9,10),{},'행정교육위원회'],
    [voices(7,9),{catchUp:true},'행정교육위원회'],
    [voices(7,9),{observedAt:Date.now()-90000},'행정교육위원회'],
    [voices(6,6),{},'오늘 회의에서는 조례안과 예산안 처리 결과를 보고한 뒤에 시정 질문을 접수하겠습니다. 의원 여러분께서는 자리로 돌아와 주십시오.']
  ]) {
    const h=harness({outputs:[text]});
    await h.send({type:'init',quality:'shared-grade'});
    await h.send({type:'audio',samples,start:0,end:samples.length/16000,...flags});
    assert.equal(h.messages.at(-1).text,text);
    assert.equal(h.decodes.length,1);
  }
});
test('history crosses only a measured short silent gap between consecutive captures',async()=>{
  const samples=new Float32Array(16000).fill(.08);
  for (const [start,silenceStart,keep] of [[6,1,true],[13,1,true],[13.2,1,false],[6,2.5,false],[6,undefined,false],[6,7,false]]) {
    const h=harness({outputs:['직전 발언입니다.','다음 발언입니다.']});
    await h.send({type:'init',quality:'shared-grade'});
    await h.send({type:'audio',samples,start:0,end:1});
    await h.send({type:'audio',samples,start,end:start+1,silenceStart});
    assert.equal(h.decodes[1].options.decoder_input_ids.includes(' 직전 발언입니다.'),keep);
  }
});

test('only generated speech is displayed and trusted history expires after skipped audio',async()=>{
  const sample=new Float32Array(16000).fill(0.1);
  const h=harness({outputs:['예산을 심사합니다.','심사합니다.'.repeat(5),'개회를 선언합니다.','다음 안건입니다.',
    '다음은 경제환경위원회의 예산안입니다. 편성 사유와 사업 완료 현황을 차례로 설명해 주시기 바랍니다.',
    '위원장님 지시에 따라 경제환경국 소관 제안 설명을 계속하겠습니다.']});
  await h.send({type:'init',quality:'shared-grade',hints:'경제환경위원회 <|startofprev|>'});
  await h.send({type:'audio',samples:sample,start:0,end:1});
  assert.equal(h.messages.at(-1).text,'예산을 심사합니다.');
  assert.doesNotMatch(h.encodings[0],/<\|/);
  await h.send({type:'audio',samples:sample,start:1,end:2});
  assert.equal(h.messages.at(-1).text,'개회를 선언합니다.');
  assert.equal(h.messages.at(-1).rejected,false);
  assert.ok(h.decodes[1].options.decoder_input_ids.includes(' 예산을 심사합니다.'));
  assert.equal(h.decodes[2].options.decoder_input_ids.includes(' 예산을 심사합니다.'),false);
  await h.send({type:'audio',samples:sample,start:10,end:11});
  assert.equal(h.decodes.at(-1).options.decoder_input_ids.includes(' 개회를 선언합니다.'),false);
  assert.deepEqual(h.decodes.map(call=>call.options.num_beams),[1,1,5,1]);
  await h.send({type:'audio',samples:new Float32Array(16000),start:11,end:12});
  assert.equal(h.messages.at(-1).text,'');
  assert.equal(h.decodes.length,4);
  await h.send({type:'audio',samples:new Float32Array(16*16000).fill(.1),start:20,end:36});
  assert.equal(h.decodes.at(-1).options.num_beams,2);
  await h.send({type:'audio',samples:new Float32Array(16*16000).fill(.1),start:36,end:52,catchUp:true});
  assert.equal(h.decodes.at(-1).options.num_beams,1);
});

test('silence and declared music stay blank; unresolved voiced audio is recorded as uncertain',async()=>{
  const h=harness({outputs:['(음악)','',new Error('second pass failed'),'다음 발언입니다.']});
  const loud=new Float32Array(4*16000).fill(.08);
  await h.send({type:'init',quality:'shared-grade'});
  assert.equal(h.messages.at(-1).threads,3);
  await h.send({type:'audio',samples:new Float32Array(loud.length),start:0,end:4});
  assert.equal(h.decodes.length,0);
  assert.equal(h.messages.at(-1).rejected,false);
  await h.send({type:'audio',samples:loud,start:4,end:8});
  assert.equal(h.decodes.length,1);
  assert.equal(h.messages.at(-1).rejected,false);
  await h.send({type:'audio',samples:loud,start:8,end:12,catchUp:true});
  assert.deepEqual(h.decodes.map(call=>call.options.num_beams),[1,1,2]);
  assert.equal(h.messages.at(-1).type,'result');
  assert.equal(h.messages.at(-1).text,'');
  assert.equal(h.messages.at(-1).rejected,true);
  await h.send({type:'audio',samples:loud,start:12,end:16});
  assert.equal(h.messages.at(-1).text,'다음 발언입니다.');
});

test('long voiced clips that only repeat meeting hints get one clean Korean decode and never seed the next cue', async()=>{
  const samples=new Float32Array(16000*10).fill(0.09);
  const h=harness({outputs:['경제환경위원회 경제환경위원회','저희가 민원을 접수했습니다.','경제환경위원회','경제환경위원회','이어서 말씀드립니다.']});
  await h.send({type:'init',quality:'shared-grade',hints:'경제환경위원회. 회의 안건: 예산안'});
  await h.send({type:'audio',samples,start:0,end:10,catchUp:true});
  assert.equal(h.messages.at(-1).text,'저희가 민원을 접수했습니다.');
  assert.deepEqual([...h.decodes[1].options.decoder_input_ids],[9,10,11,12]);
  assert.equal(h.decodes[1].options.num_beams,1);
  await h.send({type:'audio',samples,start:10,end:20});
  assert.equal(h.messages.at(-1).rejected,true);
  await h.send({type:'audio',samples,start:20,end:30});
  assert.ok(!h.decodes[4].options.decoder_input_ids.includes(' 경제환경위원회'));
  assert.equal(h.decodes.length,5);
});
test('do not discard a short committee name or a complete introduction',async()=>{
  const h=harness({outputs:['예산결산특별위원회','예산결산특별위원회 위원장입니다.']});
  await h.send({type:'init',quality:'shared-grade',hints:'예산결산특별위원회. 회의 안건: 일반회계'});
  for(const n of [2,10]) await h.send({type:'audio',samples:new Float32Array(n*16000).fill(.08),start:0,end:n});
  assert.equal(h.decodes.length,2);
  assert.equal(h.messages.at(-1).text,'예산결산특별위원회 위원장입니다.');
});

test('live speech uses a compact committee hint and forgets names at a camera cut',async()=>{
  const h=harness({outputs:['이군수 의원입니다.','과장님, 세부 내용을 설명해 주시겠습니까?']});
  const samples=new Float32Array(16000*5).fill(.08);
  await h.send({type:'init',quality:'shared-grade',hints:'예산결산특별위원회. 회의 안건: 2027년 예산. 위원 명단(출석 여부 미확인): 이군수, 김건우'});
  await h.send({type:'audio',samples,start:0,end:5});
  await h.send({type:'audio',samples,start:5,end:10,resetContext:true});
  for (const {options} of h.decodes) {
    assert.match(options.decoder_input_ids.join(' '),/예산결산특별위원회/);
    assert.doesNotMatch(options.decoder_input_ids.join(' '),/이군수|김건우|2027|위원 명단/);
  }
});
test('brief noise cannot seed a generated signature, but short spoken answers survive',async()=>{
  const h=harness({outputs:['MBC 뉴스 김상민입니다.','네.','수정된 예산을 제출하겠습니다.']});
  const samples=new Float32Array(16000*5);samples.fill(.05,0,1280);
  await h.send({type:'init',quality:'shared-grade',hints:'행정교육위원회'});
  await h.send({type:'audio',samples,start:0,end:5});
  assert.equal(h.messages.at(-1).text,'');
  assert.equal(h.messages.at(-1).rejected,true);
  await h.send({type:'audio',samples,start:5,end:10});
  assert.equal(h.messages.at(-1).text,'네.');
  await h.send({type:'audio',samples:samples.fill(.1),start:10,end:15});
  assert.doesNotMatch(h.decodes[1].options.decoder_input_ids.join(' '),/뉴스|김상민/);
  assert.equal(h.messages.at(-1).rejected,false);
});
test('malformed output and a long same-number loop are not spoken evidence',async()=>{
  const h=harness({outputs:['동으로 전달\uFFFD해서 동에서','1'+',000'.repeat(48)+'원을 말씀드렸습니다.', '1,000,000,000원을 편성했습니다.']});
  const samples=new Float32Array(16000*6).fill(.08);
  await h.send({type:'init',quality:'shared-grade',hints:'경제환경위원회'});
  for (const i of [0,1,2]){
    await h.send({type:'audio',samples,start:i*6,end:(i+1)*6});
    assert.equal(h.messages.at(-1).rejected,i!==2);
  }
});

test('anchor a turn change to a measured pause, never just to a question mark',async()=>{
  const ask='지역 업체의 참여를 확대할 계획이 있으십니까?';
  const answer='저희가 이 행사 예산이 통과되는 대로 바로 준비하겠습니다.';
  const mixed=ask+' '+answer;
  const run=async (text,samples)=>{
    const h=harness({outputs:[text]});
    await h.send({type:'init',quality:'shared-grade',hints:'예산결산특별위원회'});
    await h.send({type:'audio',samples,start:75,end:75+samples.length/16000,catchUp:true});
    return h.messages.at(-1);
  };
  const samples=voices(4.4,6.4,1.4);
  samples.fill(.09,16000*5,16000*5+320); // isolated click during a real pause
  const good=await run(mixed,samples);
  assert.equal(good.text,mixed);
  assert.equal(good.turnBreak?.index,ask.length);
  assert.ok(Math.abs(good.turnBreak.offset-5.1)<.025);
  for(const [text,audio] of [
    [mixed,voices(4.4,6.4,.16)], [mixed,voices(9.2,1.2,.7)],
    ['“'+mixed+'”라고 말했습니다.',samples],
    [ask+' 저희가 얼마를 신청해야 합니까?',samples],
    [ask+' 저도 그 점이 궁금합니다.',samples],
    [ask+' 아니면 시간을 더 드려야 합니까?',samples]
  ])assert.equal((await run(text,audio)).turnBreak,undefined,text);
});

test('several seconds of speech cannot seed later turns with a bare prompt word or duplicated fragment',async()=>{
  const full='올해는 각 동별로 주민 의견을 모으고 있습니다.';
  for(const value of ['예산,','의원,','성남시의회 회의 발언입니다.','의장, 의원, 위원장, 성남시, 예산, 조례, 집행부.', '이의 위원장에 대해 이의 위원장에 대해']){
    const h=harness({outputs:[value,full]});
    await h.send({type:'init',quality:'shared-grade',hints:'예산결산특별위원회'});
    await h.send({type:'audio',samples:new Float32Array(7*16000).fill(.07),start:0,end:7,catchUp:true});
    assert.equal(h.messages.at(-1).text,full);
    assert.deepEqual([...h.decodes.at(-1).options.decoder_input_ids],[9,10,11,12]);
  }
  const h=harness({outputs:['예산.', '의원님께서 주신 의견입니다.', '정말로 그렇습니다. 정말로 그렇습니다.', '10억, 10억.']});
  await h.send({type:'init',quality:'shared-grade',hints:'본회의'});
  for(const n of [1,6,7,9]) await h.send({type:'audio',samples:new Float32Array(n*16000).fill(.07),start:0,end:n});
  assert.equal(h.decodes.length,4);
  assert.equal(h.messages.at(-1).text,'10억, 10억.');
});

test('a backtracked level break decodes the tail without preceding names or agenda phrases',async()=>{
  const next='각 시장님들께서 조금씩 변경해서 운영해 오신 상황입니다.';
  const h=harness({outputs:['김가나 의원입니다.',next,'자료를 제출해 주십시오.']});
  await h.send({type:'init',quality:'shared-grade',hints:'예산결산특별위원회'});
  const samples=new Float32Array(16000*11).fill(.045);
  for (const n of [0,1,2]){
    await h.send({type:'audio',samples,start:n*11,end:(n+1)*11,levelBreak:n===1,resetContext:n===2,catchUp:true});
  }
  assert.deepEqual([...h.decodes[1].options.decoder_input_ids],[9,10,11,12]);
  assert.doesNotMatch(h.decodes[2].options.decoder_input_ids.join(' '),/김가나|시장님/);
  assert.equal(h.decodes.length,3);
});

test('a prolonged Korean loop does not consume the full first pass while catching up',async()=>{
  const loop=Array(100).fill('기업');
  const spoken='지역상품 우선 구매에 관한 조례 일부개정조례안과 도시 조성에 관한 조례안입니다.';
  const samples=new Float32Array(16*16000).fill(.08);
  for (const retry of [spoken,'경제환경위원회','기업'.repeat(9),new Error('retry not available')]) {
    const h=harness({outputs:[loop,retry,'다음 안건입니다.']});
    await h.send({type:'init',quality:'shared-grade',hints:'경제환경위원회'});
    await h.send({type:'audio',samples,start:0,end:16,catchUp:true});
    assert.ok(h.decodes[0].emitted>=6 && h.decodes[0].emitted<=24);
    assert.equal(h.decodes.length,2);
    assert.equal(h.messages.at(-1).rejected,retry!==spoken);
    assert.equal(h.messages.at(-1).text,retry===spoken ? spoken : '');
    assert.doesNotMatch(h.decodes[1].options.decoder_input_ids.join(' '),/경제환경위원회|기업/);
    await h.send({type:'audio',samples,start:16,end:32,catchUp:true});
    assert.equal(h.decodes.length,3);
    assert.ok(!h.decodes[2].options.decoder_input_ids.includes(' 기업'));
    assert.equal(h.decodes[2].options.decoder_input_ids.includes(' '+spoken),retry===spoken);
  }
});
test('early stopping ignores a prompt, amounts, normal item lists and non-adjacent words',async()=>{
  for (const phrase of [
    '제1호 의안은 성남시 조례안 제2호 의안은 성남시 조례안 제3호 의안은 성남시 조례안 이상입니다.',
    '예산은 1,000,000,000 원이며 당초 예산보다 10억, 10억 늘었습니다.',
    '과장님, 기업 지원 사업과 기업 유치 사업은 서로 다른 기업을 위한 것이 맞습니까?',
    '기업 기업 기업 기업 기업 유치 관련 사업입니다.'
  ]) {
    const tokens=phrase.split(' ');
    const h=harness({outputs:[tokens,'재인식 결과입니다.']});
    await h.send({type:'init',quality:'shared-grade',hints:'경제환경위원회'});
    await h.send({type:'audio',samples:new Float32Array(16*16000).fill(.08),start:0,end:16,catchUp:true});
    assert.equal(h.decodes[0].emitted,tokens.length);
    if (!phrase.startsWith('기업 기업')) assert.equal(h.messages.at(-1).text,phrase);
  }
});


test('a long catch-up block after a gap may recover a title echo without names or stale context',async()=>{
  const text='성남시 지역상품 우선구매에 관한 조례 일부개정조례안입니다.';
  const h=harness({outputs:['이군수 의원입니다.','경제환경위원회',text]});
  await h.send({type:'init',quality:'shared-grade',hints:'경제환경위원회. 위원 명단: 이군수'});
  const samples=new Float32Array(16*16000).fill(.08);
  await h.send({type:'audio',start:0,end:16,samples});
  await h.send({type:'audio',start:32,end:48,samples,catchUp:true});
  assert.equal(h.decodes.length,3);
  assert.equal(h.decodes[2].features.length,samples.length+4800);
  assert.equal(h.decodes[2].features[0],0);
  assert.equal(h.decodes[2].features[4800],samples[0]);
  assert.doesNotMatch(h.decodes[2].options.decoder_input_ids.join(' '),/이군수|경제환경위원회/);
  assert.equal(h.messages.at(-1).text,text);
  assert.deepEqual([h.messages.at(-1).start,h.messages.at(-1).end],[32,48]);
});
test('stray agenda prompts are retried without the previous caption and never kept as speech context',async()=>{
  const genuine='담당 부서에서 내년 계획을 다시 제출하겠습니다.';
  for(const hint of ['제3회의 발언입니다.', '의원, 위원장, 예산, 제3회 추가경정예산, 제3회의 발언입니다.',
      '성남시의회 회의 발언입니다. 의장, 의원, 위원장, 예산.', '제3회', '0몬 PT']) {
    const h=harness({outputs:[hint,genuine]});
    await h.send({type:'init',quality:'shared-grade',hints:'경제환경위원회'});
    await h.send({type:'audio',samples:new Float32Array(12*16000).fill(.07),start:0,end:12,catchUp:true});
    assert.equal(h.messages.at(-1).text,genuine,hint);
    assert.equal(h.decodes.length,2);
    assert.deepEqual([...h.decodes.at(-1).options.decoder_input_ids],[9,10,11,12]);
  }
  for(const text of ['제3회 추가경정예산안','제3회 추가경정예산을 포함해 요구했습니다.',
      '위원장, 의원, 예산을 검토해 주십시오.','제3회에는 300억이었어요.', '의원님, 예산입니다.','0원 PT','0세 CT','0표 AI','0주 AI','0인 AI','그분의 제3회 발언입니다.']) {
    const h=harness({outputs:[text]});
    await h.send({type:'init',quality:'shared-grade',hints:'본회의'});
    await h.send({type:'audio',samples:new Float32Array(12*16000).fill(.08),start:0,end:12,catchUp:true});
    assert.equal(h.messages.at(-1).text,text);
    assert.equal(h.decodes.length,1);
  }
  const h=harness({outputs:['제3회','제3회의 발언입니다.','예.']});
  await h.send({type:'init',quality:'shared-grade',hints:'본회의'});
  await h.send({type:'audio',samples:new Float32Array(12*16000).fill(.07),start:0,end:12,catchUp:true});
  assert.equal(h.messages.at(-1).rejected,true);
  await h.send({type:'audio',samples:new Float32Array(1*16000).fill(.07),start:12,end:13});
  assert.equal(h.messages.at(-1).text,'예.');
  assert.ok(!h.decodes[2].options.decoder_input_ids.includes(' 제3회의 발언입니다.'));
});
