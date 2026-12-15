'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const {createHash,webcrypto} = require('node:crypto');
const root = path.resolve(__dirname,'../dist');
const source = fs.readFileSync(path.join(root,'dated-archive.js'),'utf8');
const catalog = require('../dist/data/vod-archive.json');
const speaker = require('../dist/live-speaker.js');
const examples = catalog.meetings.filter(row=>row.status==='partial' && row.files?.hwpx && row.files?.txt);
const original = row => fs.readFileSync(path.join(root,row.files.txt));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function page(meeting,bytes,{offline=false,broken=false}={}) {
  const links=[],saved=[],models=[],requests=[],nodes=new Map();
  function node(tag){
    const element={
      value:'',dataset:{},listeners:{},setAttribute(){},append(){},replaceChildren(){},
      addEventListener(key,fn){this.listeners[key]=fn;},
      click(){saved.push({path:this.href,name:this.download});}
    };
    if (tag==='a') links.push(element);
    return element;
  }
  const document=Object.assign(node('document'),{
    createElement:node,querySelectorAll:()=>[],
    getElementById(id){if(!nodes.has(id)) nodes.set(id,node(id));return nodes.get(id);}
  });
  const window={CouncilLiveSpeaker:speaker,crypto:webcrypto,CouncilExports:{minutesHwpx(model){
    if (broken) throw Error('exporter unavailable');
    models.push(model);return new Blob(['mock']);
  }}};
  class TestURL extends URL {
    static createObjectURL(){return 'blob:local';}
    static revokeObjectURL(){}
  }
  vm.runInNewContext(source,{document,window,location:{hash:''},Option:class{},URL:TestURL,crypto:webcrypto,
    TextDecoder,AbortSignal,setTimeout:()=>0,fetch:async(url,options)=>{
      if(url==='/api/vod/archive') return {ok:true,json:async()=>({...catalog,meetings:[meeting]})};
      if(url==='/data/vod-index.json') return {ok:true,json:async()=>({meetings:[]})};
      requests.push({url,options});
      if(offline) throw Error('offline');
      return new Response(bytes);
    }});
  document.listeners['council:tabchange']({detail:{tab:'tab-archive'}});
  await new Promise(resolve=>setImmediate(resolve));
  const downloads=links.filter(link=>link.download);
  assert.ok(downloads.length);
  async function click(url,props={}){
    const a=downloads.find(link=>link.href===url);
    assert.ok(a,url);
    let prevented=false;
    await a.listeners.click?.({button:0,preventDefault(){prevented=true;},...props});
    return prevented;
  }
  return {saved,models,requests,click,downloads};
}

test('every dated capture keeps its speech in file order, including distinct lines at the same time',async()=>{
  const expected={'5551':1008,'5552':2074,'5554':944};
  assert.deepEqual(examples.map(r=>r.id).sort(),Object.keys(expected));
  const labels=new Set();
  let members=0,staff=0;
  for(const meeting of examples){
    const bytes=original(meeting),p=await page(meeting,bytes);
    assert.equal(await p.click(meeting.files.hwpx),true);
    assert.equal(p.requests[0].url,meeting.files.txt);
    assert.equal(p.requests[0].options.mode,'same-origin');
    assert.equal(p.requests[0].options.redirect,'error');
    assert.equal(p.saved.length,1);
    assert.equal(p.saved[0].path,'blob:local');
    assert.equal(p.saved[0].name,p.downloads.find(a=>a.href===meeting.files.hwpx).download);
    const rows=p.models[0].speechRows;
    assert.equal(rows.length,expected[meeting.id]);
    const eligible=bytes.toString('utf8').split('\n').filter(s=>/^\[\d\d:\d\d:\d\d\] \[/.test(s))
      .map(s=>s.replace(/^\[[^\]]+\] \[[^\]]+\] /,''))
      .filter(s=>s!=='[인식 구간 오류 · 원본 청크 전체 재확인 필요]');
    assert.deepEqual(Array.from(rows,r=>r.text),eligible);
    const sources=bytes.toString('utf8').split('\n').filter(s=>/^\[\d\d:\d\d:\d\d\] \[/.test(s) && !s.endsWith('[인식 구간 오류 · 원본 청크 전체 재확인 필요]'));
    for(const [index,row] of rows.entries()){
      const name=sources[index].match(/ · 후보 ([^\]]+)\] /u)?.[1];
      if(name?.endsWith(' 의원')){
        assert.equal(row.speaker,name+' (추정)');
        members++;
      } else if(name){
        assert.equal(row.speaker,name.match(/(공보관|소장|과장)$/u)[1]);
        staff++;
      }
      assert.equal(row.breakBefore,true);
      assert.match(row.speaker,/^(?:발언자 미확인|[가-힣]{2,4} 의원 \(추정\)|과장|공보관|소장|팀장|질의자|답변자|의원)$/u);
      labels.add(row.speaker);
    }
  }
  assert.deepEqual([members,staff],[18,7]);
  for(const role of ['조우현 의원 (추정)','과장','소장','공보관','발언자 미확인'])assert.ok(labels.has(role));
});

test('untouched direct links, modifiers, TXT, official records and incomplete pairs stay native',async()=>{
  const m=examples[0],bytes=original(m);
  const p=await page(m,bytes);
  for(const event of [{ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true},{button:1},{defaultPrevented:true}])
    assert.equal(await p.click(m.files.hwpx,event),false);
  assert.equal(await p.click(m.files.txt),false);
  assert.equal(p.requests.length,0);
  const separate={...m,status:'official',files:{...m.files,hwpx:m.files.hwpx.replace(/[a-f0-9]{64}/,'b'.repeat(64))},
    captureFiles:m.files,captureCoverage:m.coverage};
  const q=await page(separate,bytes);
  assert.equal(await q.click(separate.files.hwpx),false);
  assert.equal(await q.click(separate.captureFiles.hwpx),true);
  assert.equal(q.saved[0].path,'blob:local');
  for(const txt of ['', 'https://example.com/untrusted.txt',examples[1].files.txt]){
    const u=await page({...m,files:{...m.files,txt}},bytes);
    assert.equal(await u.click(m.files.hwpx),false);
    assert.equal(u.requests.length,0);
  }
});

test('failed fetch, digest mismatch, unsupported capture or export failure downloads the old HWPX once',async()=>{
  const m=examples[0],bytes=original(m);
  for(const [body,opts] of [[bytes,{offline:true}],[bytes,{broken:true}],[bytes,{badHash:true}],
    [Buffer.from('unknown'),{}],[original(examples[1]),{}],
    [Buffer.from(bytes.toString().replace('발언 기록\n','발언 기록\nunsupported row\n')),{}]]) {
    const txt=opts.badHash ? m.files.txt.replace(digest(bytes),'0'.repeat(64)) : m.files.txt.replace(digest(bytes),digest(body));
    const p=await page({...m,files:{...m.files,txt}},body,opts);
    assert.equal(await p.click(m.files.hwpx),true);
    assert.equal(p.models.length,0);
    assert.deepEqual(p.saved.map(s=>s.path),[m.files.hwpx]);
  }
});
