const assert = require('node:assert/strict');
const {test} = require('node:test');
const {observation,splitBorder} = require('../dist/live-nameplate-ocr.js');

const meeting = {members:['김선임','정연화'],staffRoster:[{role:'소통 담당관'}]};
const capturedAt = '2026-12-07T02:00:00.000Z';
const reading = (text,confidence=90) => ({text,confidence});
const inspect = (readings,split=false) => observation(meeting,readings,split,capturedAt);

test('normalizes Korean plates and requires a complete official name',()=>{
  assert.deepEqual(inspect([reading('김 선 임'),reading('김선임 의원'),reading('김선일'),reading('김선임입니다')]),
    {capturedAt,matchedMembers:['김선임'],roles:[],split:false,usable:true});
  assert.deepEqual(inspect([reading('김선일'),reading('김선임입니다'),reading('김 선 임',34)]).matchedMembers,[]);
  assert.equal(inspect([reading('김 선 임',60)]).usable,false);
});

test('competing plates and split screens are visual evidence only',()=>{
  assert.deepEqual(inspect([reading('김 선 임'),reading('소 통관'),reading('소통 담당관')],true),
    {capturedAt,matchedMembers:['김선임'],roles:['소통관','소통담당관'],split:true,usable:false});
  assert.equal(inspect([reading('김선임')],true).usable,false);
  assert.equal(inspect([reading('김선임'),reading('정연화')]).usable,false);
  assert.equal(inspect([reading('김선임'),reading('소통관')]).usable,false);
});

test('recovers a single ambiguous vowel from a unique DB candidate at OCR confidence 55',()=>{
  const roster={members:['서은경','정봉규','조우현','김옥수']};
  for (const [heard,name] of [
    ['서운경','서은경'],['정봉구','정봉규'],['서원경','서은경'],['조우헌','조우현']
  ]) {
    const inspect = confidence => observation(roster,[reading(heard,confidence)],false,capturedAt);
    assert.deepEqual(inspect(49).matchedMembers,[]);
    assert.deepEqual(inspect(55).matchedMembers,[name]);
    assert.equal(inspect(55).usable,false);
    assert.equal(inspect(67).usable,false);
    assert.equal(inspect(68).usable,true);
  }
});

test('accepts only known council labels around a complete exact or fuzzy name',()=>{
  const roster={members:['서은경','김옥수']};
  for (const text of [
    '서은경 의원','의원 서은경','경제환경위원회 서은경','성남시의회서은경',
    '성남시의회 경제환경위원회 서운경 의원','서은경 경제환경위원회'
  ]) {
    assert.deepEqual(observation(roster,[reading(text)],false,capturedAt).matchedMembers,['서은경'],text);
  }
  for (const text of ['새로운 서은경 의원','서은경 의원입니다','위원회에서 서은경 의원']) {
    assert.deepEqual(observation(roster,[reading(text)],false,capturedAt).matchedMembers,[],text);
  }
});

test('rejects unrelated, tied and competing visual matches for attribution',()=>{
  const roster={members:['서은경','서온경','조우현','김옥수']};
  for (const text of ['조희원','서운경']) {
    const result=observation(roster,[reading(text)],false,capturedAt);
    assert.deepEqual(result.matchedMembers,[],text);
    assert.equal(result.usable,false,text);
  }
  const separate=observation(roster,[reading('서은경'),reading('김옥수')],false,capturedAt);
  assert.equal(separate.usable,false);
  assert.deepEqual(separate.matchedMembers,['서은경','김옥수']);
  const merged=reading('의원 서은경 의원 김옥수');
  assert.deepEqual(observation(roster,[merged],false,capturedAt).matchedMembers,[]);
  assert.equal(observation(roster,[merged,reading('서은경')],false,capturedAt).usable,false);
  const staff={members:['서은경'],staffRoster:[{role:'과장',name:'서운경'}]};
  assert.deepEqual(observation(staff,[reading('서운경')],false,capturedAt).matchedMembers,[]);
});

test('accepts a short office label on a witness plate without inventing a person',()=>{
  const frame = observation({members:['서은경','안광환'],staffRoster:[]},
    [reading('서 은 경',89),reading('실 장',92),reading('실 창',91)],true,capturedAt);
  assert.deepEqual(frame,{capturedAt,matchedMembers:['서은경'],roles:['실장'],split:true,usable:false});
});

test('reads a complete office label without a staff-name list only with sufficient confidence',()=>{
  assert.deepEqual(inspect([reading('교통 기획 과장',90),reading('다른 과장',70)]).roles,['교통기획과장']);
});

test('checks for a continuous bright separator with adjacent contrast',()=>{
  function context(line, background) {
    return {getImageData(_x,_y,width,height) {
      const data = new Uint8ClampedArray(width*height*4);
      for (let i=0;i<width*height;i++) {
        const light = i%width === 5 ? line : background;
        data.set([light,light,light,255],i*4);
      }
      return {data};
    }};
  }
  assert.equal(splitBorder(context(242,90),855,481),true);
  assert.equal(splitBorder(context(242,242),855,481),false);
  assert.equal(splitBorder(context(90,90),855,481),false);
});

test('search moves with two white-on-dark signs and ignores a bright document and an empty desk',()=>{
  const {detectPlates,plateRegions}=require('../dist/live-nameplate-ocr.js');
  const width=1080,height=608,pixels=new Uint8ClampedArray(width*height*4);
  const mark=(x,y,w,h)=>{for(let k=y;k<y+h;k++)for(let i=x;i<x+w;i++){
    const pos=(k*width+i)*4;pixels[pos]=pixels[pos+1]=pixels[pos+2]=245;
  }};
  mark(300,410,490,76);
  assert.deepEqual(detectPlates(pixels,width,height),[]);
  for (const x of [265,765]) for(let n=0;n<3;n++){
    const sx=x+n*45,sy=(x===265?546:518)-n*2;
    mark(sx,sy,6,28);mark(sx,sy,21,5);mark(sx,sy+18,19,5);
  }
  const found=detectPlates(pixels,width,height);
  assert.equal(found.length,2);
  assert.ok(found.some(([x,y,w,h])=>x<=265/width && x+w>370/width && y+h>569/height));
  assert.ok(found.some(([x,y,w,h])=>x<=765/width && x+w>870/width && y+h>541/height));
  assert.ok(plateRegions(found,true).length<=8);
  assert.ok(plateRegions(found,false).every(([x,y,w,h])=>x>=0&&y>=0&&x+w<=1.000001&&y+h<=1.000001));
  assert.deepEqual(detectPlates(new Uint8Array(0),width,height),[]);
});

test('camera probe handles a single-pane switch without reusing the previous desk',()=>{
  const {sceneChanged}=require('../dist/live-nameplate-ocr.js');
  const frame=new Uint8ClampedArray(80*44*4);
  for(let i=0;i<frame.length;i+=4) frame.fill((i/4)%8<4 ? 46 : 177,i,i+4);
  const exposure=frame.map(v=>v+29);
  assert.equal(sceneChanged(undefined,frame),false);
  assert.equal(sceneChanged(frame,frame),false);
  assert.equal(sceneChanged(frame,exposure),false);
  for (const half of [0,40]) {
    const next=frame.slice();
    for(let y=10;y<16;y++)for(let x=half;x<half+8;x++)next.fill(250,4*(y*80+x),4*(y*80+x+1));
    assert.equal(sceneChanged(frame,next),false,'small movement is not a change of desk');
    for(let y=4;y<40;y++)for(let x=half;x<half+38;x++)
      next.fill(x%8<4?177:46,4*(y*80+x),4*(y*80+x+1));
    assert.equal(sceneChanged(frame,next),true);
  }
});
test('reading uses at most the fallback budget and only retries uncertain detections',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const boxes=[[.15,.78,.15,.085,0,150],[.7,.75,.16,.093,0,150]];
  let calls=0;
  const strong=await readPlates(meeting,[boxes[0]],false,capturedAt,async()=>{calls++;return reading('김선임');});
  assert.equal(strong.usable,true);
  assert.equal(calls,1);
  calls=0;
  const repeated=await readPlates(meeting,[boxes[0]],false,capturedAt,async()=>reading('김선임',++calls===1?55:80));
  assert.equal(calls,2);
  assert.equal(repeated.usable,true);
  calls=0;
  const competing=await readPlates(meeting,boxes,false,capturedAt,async()=>reading(++calls===1?'김선임':'정연화'));
  assert.equal(competing.usable,false);
  assert.ok(calls<=9);
  calls=0;
  const empty=await readPlates(meeting,boxes,true,capturedAt,async()=>{calls++;return reading('',0)});
  assert.equal(calls,13);
  assert.equal(empty.usable,false);
});

test('the reverse shot retains the complete vice-chair title and the opposite office',()=>{
  const result=observation({members:['김건우','이군수']},[
    reading('콕위이장 김 건 욱',71),reading('가위원장 김 건 욕',54),
    reading('부위원장',66),reading('김 건 우',76),reading('과 장',91)
  ],true,capturedAt);
  assert.deepEqual(result.roles,['부위원장','과장']);
  assert.deepEqual(result.matchedMembers,['김건우']);
  assert.equal(result.usable,false);
});
test('a camera cut interrupts slow OCR immediately and drops the in-flight old name',async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const timers=new Map(), rows=[];
  let tick=0, serial=0, angle=0, resolveOld, calls=0, stopped=0;
  const video={currentTime:0,readyState:4,videoWidth:640,videoHeight:360};
  const pixels=(width,height)=>{
    const data=new Uint8ClampedArray(4*width*height);
    if(width===80) for(let x=0;x<data.length;x+=4) data.fill((x/4%8<4)!==!!angle?45:214,x,x+4);
    return {data};
  };
  const canvas=()=>({getContext(){return {fillRect(){},drawImage(){},translate(){},rotate(){},putImageData(){},
    getImageData(_x,_y,w,h){return pixels(w,h)}};}});
  const window={setTimeout(fn,delay){timers.set(++serial,{fn,t:tick+delay});return serial;},
    clearTimeout(k){timers.delete(k);},document:{hidden:false,createElement(tag){return tag==='canvas'?canvas():{remove(){}};},
      head:{append(script){script.onload();}}},
    Tesseract:{OEM:{},PSM:{},createWorker:async()=>({
      setParameters:async()=>{},terminate:async()=>{stopped++;},
      recognize(){if(!calls++) return new Promise(resolve=>{resolveOld=resolve});
        return Promise.resolve({data:reading('안극수')});}
    })}};
  const flush=()=>new Promise(done=>setImmediate(done));
  const runNext=async()=>{
    const [key,item]=[...timers].sort((a,b)=>a[1].t-b[1].t)[0];
    timers.delete(key);tick=item.t;video.currentTime=tick/1000;item.fn();await flush();
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../dist/live-nameplate-ocr.js'),'utf8'),
    {window,Date:class extends Date{static now(){return 1700000000000+tick;}}});
  const stop=window.CouncilLiveNameplates.observe({video,meeting:{members:['이군수','안극수']},onObservation:row=>rows.push(row)});
  await flush(); await runNext();
  assert.equal(calls,1);
  angle=1; await runNext();
  assert.equal(tick,250);
  assert.equal(rows.length,1);
  assert.equal(rows[0].sceneCut,true);
  assert.equal(rows[0].mediaTime,.25);
  resolveOld({data:reading('이군수')}); await flush(); await runNext();
  assert.equal(rows.length,2);
  assert.deepEqual([...rows[1].matchedMembers],['안극수']);
  assert.ok(tick<500,'sample the new camera before the usual OCR delay');
  stop(); await flush();
  assert.equal(stopped,1);
  assert.equal(timers.size,0);
});

test('imperfect lettering on a located sign uses the current committee DB, not the last speaker',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const members=require('../worker/council-members.json').bodies.예산결산특별위원회;
  const boxes=[[.2,.76,.14,.1,2,150]];
  for (const [heard,name] of [['김 건 욱','김건우'],['안광황','안광환'],['장정혁','장정현'],['이규수','이군수']]) {
    let calls=0;
    const result=await readPlates({members},boxes,false,capturedAt,async()=>{calls++;return reading(heard,78);});
    assert.deepEqual(result.matchedMembers,[name],heard);
    assert.equal(result.usable,true);
    assert.equal(calls,1,'a unique strong reader result needs no more passes');
  }
  const dual=await readPlates({members},[[.2,.8,.14,.1,0,150],[.7,.8,.14,.1,0,150]],true,
    capturedAt,async([x])=>reading(x>.5?'부위원장 김건욱':'과장',80));
  assert.deepEqual(dual.matchedMembers,['김건우']);
  assert.deepEqual(dual.roles.sort(),['과장','부위원장']);
  assert.equal(dual.usable,false);
  const block=await readPlates({members,staffRoster:[{role:'과장',name:'김건욱'}]},boxes,false,capturedAt,
    async()=>reading('김건욱',93));
  assert.deepEqual(block.matchedMembers,[]);
});
test('partial names need two readings from detected signage and never choose between tied surnames',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const members=require('../worker/council-members.json').bodies.예산결산특별위원회;
  const boxes=[[.2,.76,.14,.1,0,150]];
  const read=async(words,roster=members)=>readPlates({members:roster},boxes,false,capturedAt,
    async()=>reading(words.shift() ?? '',83));
  assert.deepEqual((await read(['건우'])).matchedMembers,[]);
  assert.deepEqual((await read(['건우','건우'])).matchedMembers,['김건우']);
  assert.deepEqual((await read(['건우','건우'],[...members,'박건우'])).matchedMembers,[]);
  assert.deepEqual((await read(['군수','군수'])).matchedMembers,[],'ambiguous office word');
  assert.deepEqual((await read(['김건욱','이군수'])).matchedMembers,['김건우'],'a direct strong match ends the search');
  assert.deepEqual((await read(['김건','장일'])).matchedMembers,[]);
  assert.deepEqual((await readPlates({members},[],false,capturedAt,async()=>reading('건우',90))).matchedMembers,[]);
});

test('a wide shot cannot turn two different signs into the same speaker',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const members=['김건우','이군수'];
  const boxes=[[.2,.76,.14,.1,2,150],[.7,.76,.14,.1,2,150]];
  for (const [first,other] of [['김건','건우'],['이글수','']]) {
    const items=[first,other];
    const result=await readPlates({members},boxes,false,capturedAt,async()=>reading(items.shift() || '',86));
    assert.equal(result.usable,false);
    if (first==='김건') assert.deepEqual(result.matchedMembers,[]);
  }
  for (const roster of [{members,staffRoster:[{name:'김건우',role:'국장'}]},{members:[...members,'김건우']}]) {
    assert.deepEqual(observation(roster,[reading('김건우')],false,capturedAt).matchedMembers,[]);
  }
});
