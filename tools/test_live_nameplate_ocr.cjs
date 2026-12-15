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

test('a separated committee label preserves a three-syllable name starting with the last character of the chair title',()=>{
  const roster={members:['장일남','장정현','김건우']};
  for(const [label,name] of [
    ['위원 장 일 남','장일남'],['위원 장정현','장정현'],['위 원 장 정 현','장정현'],
    ['성남시의회 예산결산특별위원회 위원 장 일 남','장일남'],
    ['시의원 김 건 우','김건우'],['김건우 시의원','김건우'],
    ['성남시의원 김건우','김건우'],['김 건 우 성남시의원','김건우'],
    ['성남시의회 시의원 장 정 현','장정현'],['성남시의원 김 건 오','김건우']
  ]) {
    const result=observation(roster,[reading(label)],false,capturedAt);
    assert.deepEqual(result.matchedMembers,[name],label);
    assert.deepEqual(result.roles,[],label);
    assert.equal(result.usable,true,label);
  }
});

test('a presiding title at either edge remains separate from its name and never opens a solo member turn',()=>{
  const roster={members:['장일남','장정현','김건우']};
  for(const [label,name,role] of [
    ['위원장 장 정 현','장정현','위원장'],['위원 장 김건우','김건우','위원장'],
    ['김건우 부위원장','김건우','부위원장'],['예산결산특별위원회 위원장 장일남','장일남','위원장'],
    ['성남시의회 부의장 김건우','김건우','부의장'],['장정현 의장','장정현','의장']
  ]) {
    const result=observation(roster,[reading(label)],false,capturedAt);
    assert.deepEqual(result.matchedMembers,[name],label);
    assert.deepEqual(result.roles,[role],label);
    assert.equal(result.usable,false,label);
  }
  for(const label of ['위원장 일 남','위원장 정현','위원장정현','위원장일남','부위원 장 일 남','부위원장 정현']) {
    const readings=['one','two'].map(regionKey=>({...reading(label),regionKey,sign:0}));
    const result=observation(roster,readings,false,capturedAt);
    assert.deepEqual(result.matchedMembers,[],label);
    assert.equal(result.usable,false,label);
  }
});

test('label parsing still requires a unique person and the original OCR thresholds',()=>{
  const roster={members:['장일남','장정현','김건우']};
  const scan=(text,settings=roster,confidence=85,detected=false)=>observation(settings,
    [{...reading(text,confidence),regionKey:detected?'sign':undefined}],false,capturedAt);
  assert.deepEqual(scan('위원 장 정 혁',roster,80,true).matchedMembers,['장정현']);
  assert.deepEqual(scan('위원 장 정 혁').matchedMembers,[]);
  assert.deepEqual(scan('위원 장 정 혁',roster,49,true).matchedMembers,[]);
  assert.equal(scan('위원 장 정 현',roster,55).usable,false);
  for(const text of ['위원 장 일 남 장 정 현','위원 장 정 현 의원 김 건 우','위원 장 정 현입니다',
    '위원 장 일 남 질의','다음은 시의원 김건우','시의원 김건우가 질의','위원장 김건우 부위원장']) {
    assert.deepEqual(scan(text).matchedMembers,[],text);
  }
  assert.deepEqual(scan('위원 장 일 남',{members:[...roster.members,'장일남']}).matchedMembers,[]);
  assert.deepEqual(scan('위원 장 일 남',{members:[...roster.members,'일남']}).matchedMembers,[]);
  assert.deepEqual(scan('위원 장 일 남',{...roster,staffRoster:[{name:'장일남',role:'과장'}]}).matchedMembers,[]);
  assert.deepEqual(scan('위원 장 정 혁',{...roster,staffRoster:[{name:'장정혁',role:'국장'}]},92,true).matchedMembers,[]);
  const conflicting=observation(roster,[reading('위원 장일남'),reading('시의원 김건우')],false,capturedAt);
  assert.equal(conflicting.usable,false);
  assert.deepEqual(conflicting.matchedMembers,['장일남','김건우']);
  const staff=observation(roster,[reading('과장'),reading('위원 장 일 남')],true,capturedAt);
  assert.deepEqual(staff,{capturedAt,matchedMembers:['장일남'],roles:['과장'],split:true,usable:false});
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
    if(width===80) for(let x=0;x<data.length;x+=4) data.fill((x/4%8<4)!==!!(angle%2)?45:214,x,x+4);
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
        return Promise.resolve({data:reading(angle===2 ? '' : '안극수')});}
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
  assert.ok(tick<=100,'camera switch should be detected in at most 100 ms');
  assert.equal(rows.length,1);
  assert.equal(rows[0].sceneCut,true);
  assert.equal(rows[0].mediaTime,tick/1000);
  resolveOld({data:reading('이군수')}); await flush(); await runNext();
  if (rows.length===1) await runNext();
  assert.equal(rows.length,2);
  assert.deepEqual([...rows[1].matchedMembers],['안극수']);
  assert.ok(tick<500,'sample the new camera before the usual OCR delay');
  assert.ok(rows[1].capturedAt>rows[0].capturedAt,'the UI will reject a result stamped at the cut');
  window.document.hidden=true;
  let decoded=11;
  video.getVideoPlaybackQuality=()=>({totalVideoFrames:decoded,droppedVideoFrames:1});
  for(let i=0;i<130 && tick<12000 && rows.length===2;i++){
    decoded++;
    await runNext();
  }
  assert.equal(rows.length,3,'ongoing video decoding can supply fresh frames in a background tab');
  const count=calls,deadline=tick+6000;
  while(tick<deadline) await runNext();
  assert.equal(calls,count,'a frozen picture is not a second independent reading');
  window.document.hidden=false;
  angle=2;
  for(let i=0;i<12 && rows.length<6;i++)await runNext();
  assert.equal(rows[3]?.sceneCut,true);
  assert.equal(rows.length,6,'retry an unreadable transition frame once');
  assert.ok(Date.parse(rows[5].capturedAt)-Date.parse(rows[3].capturedAt)<500);
  const until=tick+1200;
  while(tick<until)await runNext();
  assert.equal(rows.length,6,'no continuous rapid OCR on an empty scene');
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

test('recognize a narrow cyan divider at 65% only within a blue-framed two-pane broadcast',()=>{
  for (const width of [640,855,1080]) {
    const height=Math.round(width*9/16);
    const frame=({side=true,wide=false,divider=true,end=.81}={})=>({
      getImageData(left,top,w,h){
        const data=new Uint8ClampedArray(w*h*4);
        for(let x=0;x<w;x++)for(let y=0;y<h;y++) {
          const u=(left+x)/width,v=(top+y)/height;
          const mark=divider && (wide?u>.56&&u<.73:u>.648&&u<.656) && v>.14 && v<end;
          const blue=(u<.04||u>.96)&&side;
          data.set(mark?[14,213,248,255]:blue?[3,56,112,255]:[168,155,157,255],(y*w+x)*4);
        }
        return {data};
      }
    });
    assert.equal(splitBorder(frame(),width,height),true);
    for(const opt of [{divider:false},{wide:true},{side:false},{end:.36}])
      assert.equal(splitBorder(frame(opt),width,height),false);
  }
});

test('re-reads the letter area of a slanted split desk when a bright object touches its left edge',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const contact=[.222,.86,.186,.084,3,150],office=[.806,.89,.14,.069,-2,150];
  for(const boxes of [[contact,office],[contact],[office,contact]]) {
    const seen=[];
    const result=await readPlates(meeting,boxes,true,capturedAt,async region=>{
      const [x,y,w,h,a,t]=region;
      seen.push(region);
      if (x>.75 && x<.83 && y>.87 && w>.13) return reading('과 장',89);
      if (x<.25 && y>.83 && w>.16) return reading('흐 김선입',66);
      if (x>.27 && x<.29 && y>.84 && w>.12 && w<.14 && h>.08 && a>5 && t>=170) return reading('김 선 임',84);
      return reading('',0);
    });
    assert.deepEqual(result.matchedMembers,['김선임']);
    assert.deepEqual(result.roles,['과장']);
    assert.equal(result.usable,false);
    assert.ok(seen.length<=7);
  }
});
test('a second desk, an ambiguous crop or a staff name cannot force a split speaker',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const boxes=[[.239,.865,.169,.084,5,150],[.806,.89,.14,.069,-2,150]];
  const read=(m,side)=>readPlates(m,boxes,true,capturedAt,async ([x,y,w,h,a,t])=>{
    if(x>.75) return reading(side);
    return x>.27 && x<.30 && w>.12 && w<.14 && t===185 ? reading('김선임') : reading('',0);
  });
  const clash=await read(meeting,'정연화');
  assert.deepEqual([...clash.matchedMembers].sort(),['김선임','정연화'].sort());
  assert.ok(!clash.usable);
  const staff=await read({...meeting,staffRoster:[{name:'김선임',role:'과장'}]},'과장');
  assert.deepEqual(staff.matchedMembers,[]);
});

test('blue framed camera supports either side for a single member, without treating a blue field or the studio wall as a seam',()=>{
  const {splitLayout}=require('../dist/live-nameplate-ocr.js');
  for(const width of [640,880,1080,1280]){
    const height=Math.round(width*9/16);
    function frame(center,rails=true,wide=false){
      return {getImageData(left,top,w,h){
        const data=new Uint8ClampedArray(w*h*4);
        for(let i=0;i<w*h;i++){
          const x=(left+i%w)/width;
          const vertical=Math.abs(x-center)<(wide?.04:.0042);
          const blue=vertical || (rails && (x<.04 || x>.96));
          data.set(blue?[4,85,155,255]:[156,140,130,255],i*4);
        }
        return {data};
      }};
    }
    assert.equal(splitLayout(frame(.346),width,height),'left');
    assert.equal(splitLayout(frame(.653),width,height),'right');
    assert.equal(splitBorder(frame(.346),width,height),true);
    assert.equal(splitBorder(frame(.346,false),width,height),false);
    assert.equal(splitBorder(frame(.346,true,true),width,height),false);
    assert.equal(splitBorder(frame(.30),width,height),false);
  }
});
test('framed split keeps out the lower slogan and rechecks the visible desk and two office titles',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const boxes=[[.28,.87,.21,.06,-3,150],[.166,.7636,.1273,.0485,0,150],[.848,.667,.102,.036,1,150]];
  const calls=[];
  const result=await readPlates(meeting,boxes,true,capturedAt,async ([x,y,w,h,a,t])=>{
    calls.push([x,y]);
    if(y>.83) return reading('정연화',99);
    if(x>.19 && x<.22 && y>.74 && y<.77 && a>=4 && t<=145) return reading('김선임',88);
    if(y>.57 && y<.61 && x>.60 && x<.64)return reading('국장');
    if(y>.57 && y<.61 && x>.79 && x<.84)return reading('과장');
    return reading('민원 서비스',15);
  },'left');
  assert.deepEqual(result.matchedMembers,['김선임']);
  assert.deepEqual(new Set(result.roles),new Set(['국장','과장']));
  assert.equal(result.usable,false);
  assert.ok(!calls.some(([,y])=>y>.83));
  assert.ok(calls.length<=13);
});

test('the lower frame edge can recover a clipped three-syllable plaque with existing OCR budget',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  for (const split of [false,true]) {
    const box=[split?.281:.533,.934,.131,.066,2,150];
    let calls=0;
    const result=await readPlates(meeting,split?[box,[.76,.91,.15,.06,0,150]]:[box],split,capturedAt,
      async ([x,y,w,h,a,t,s])=>{
        calls++;
        if(x>.7) return reading('본부장');
        if (y>=.920 && y<.929 && a>=4 && t<=130 && (split?s<1:w<=.132)) return reading('정연화',86);
        return reading('',0);
      });
    assert.deepEqual(result.matchedMembers,['정연화']);
    assert.equal(result.usable,!split);
    assert.deepEqual(result.roles,split?['본부장']:[]);
    assert.ok(calls<=(split?13:9));
  }
});

test('two widely spaced title glyphs group on the same desk, with a larger gap remaining separate',()=>{
  const {detectPlates}=require('../dist/live-nameplate-ocr.js');
  const width=880,height=495;
  function panel(gap) {
    const data=new Uint8ClampedArray(width*height*4);
    for (const start of [710,732+gap]) {
      for(let i=0;i<22;i++) for(let j=0;j<24;j++) {
        if (i>=4 && j>=4 && j<16 || j>=20 && i>=4) continue;
        data.fill(228,4*((449+j)*width+start+i),4*((449+j)*width+start+i)+3);
      }
    }
    return detectPlates(data,width,height);
  }
  assert.equal(panel(44).length,1);
  assert.equal(panel(76).length,0);
});

test('a framed title can be retried without making the only readable seat the sole respondent',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  for(const recover of [true,false]) {
    let calls=0;
    const row=await readPlates(meeting,[],true,capturedAt,async ([x,y,w,h,a,t])=>{
      calls++;
      if(x>.60 && x<.66 && y<.61 && t<100 && recover) return reading('국장',64);
      if(x>.8 && y<.61 && w>.045) return reading('과장',84);
      return reading('과징',62);
    },'left');
    assert.deepEqual(row.matchedMembers,[]);
    assert.deepEqual(row.roles.slice().sort(),recover?['과장','국장'].sort():[]);
    assert.ok(calls<=13);
  }
});

test('a reduced three-glyph desk in the framed close-up uses the panel scale, never a distant audience crop',()=>{
  const {detectPlates}=require('../dist/live-nameplate-ocr.js');
  const width=1080,height=608, pixels=new Uint8ClampedArray(width*height*4);
  for (const x of [722,745,768]) for(let i=0;i<15;i++) for(let j=0;j<20;j++) {
    if (i>=4 && j>=4 && (j<12 || j>=16)) continue;
    const start=((430+j)*width+x+i)*4;
    pixels.fill(240,start,start+3);
  }
  assert.equal(detectPlates(pixels,width,height).length,0);
  assert.equal(detectPlates(pixels,width,height,'left').length,0);
  assert.equal(detectPlates(pixels,width,height,'right').length,1);
});

test('cropped bottom: two different prefix reads may lose final consonants but never resolve a tie',async()=>{
  const {readPlates}=require('../dist/live-nameplate-ocr.js');
  const sample=async (members,words,extra={},y=.945)=>{
    const box=[.527,y,.116,.055,-5,150];let count=0;
    const row=await readPlates({members,...extra},[box],true,capturedAt,async ([x,top,width])=>{
      if(x>.51&&x<.55&&top>.92&&width<.09) return reading(words[count++]||'',89);
      return reading('',0);
    },'center');
    assert.equal(row.usable,false);
    return row.matchedMembers;
  };
  const roster=['한창원','한정수'];
  assert.deepEqual(await sample(roster,['하 차','한 차']),['한창원']);
  assert.deepEqual(await sample(roster,['하 차','하 차']),['한창원']);
  assert.deepEqual(await sample(roster,['하 차','']),[]);
  assert.deepEqual(await sample(roster,['하','하']),[]);
  assert.deepEqual(await sample(roster,['하처','하처']),[]);
  assert.deepEqual(await sample(roster,['할차','할차']),[]);
  assert.deepEqual(await sample([...roster,'하찬호'],['한차','하차']),[]);
  assert.deepEqual(await sample(roster,['하차','하차'],{staffRoster:[{name:'하찬호'}]}),[]);
  assert.deepEqual(await sample(roster,['하차','하차'],{},.91),[]);
});
