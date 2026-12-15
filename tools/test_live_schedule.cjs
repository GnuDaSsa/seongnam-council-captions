const assert=require('node:assert/strict'), vm=require('node:vm'), fs=require('node:fs');
class Element {
  constructor(tag){this.tag=tag;this.children=[];this.handlers={};this.dataset={};this.readyState=1;}
  addEventListener(name,handler){this.handlers[name]=handler;}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.children=items;}
  querySelector(){return this.child ||= new Element();}
  querySelectorAll(selector){
    return selector.startsWith('button')
      ? this.children.flatMap(child=>child.tag==='button' ? [child] : child.querySelectorAll(selector))
      : [];
  }
  removeAttribute(key){delete this[key];}
  setAttribute(key,value){this[key]=value;}
  focus(){}
  pause(){}
  load(){}
  play(){return Promise.resolve();}
  canPlayType(){return '';}
}
let now=Date.parse('2026-11-26T03:00:00Z');
class Clock extends Date { constructor(...a){super(...(a.length?a:[now]));} static now(){return now;} }
const rows=new Map(), el=id=>{if(!rows.has(id))rows.set(id,new Element());return rows.get(id);};
const timers=new Map(), handlers={}, calls=[]; let count=0, failed=false;
const mk=id=>({id,title:'Committee '+id,label:'Session',scheduledAt:'2026-11-26T10:00:00+09:00',endsAt:'2026-11-26T20:00:00+09:00',provider:null,playlist:null,officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no='+id,externalBroadcastUrl:'https://www.youtube.com/watch?v=test',agenda:[]});
let data={date:'2026-11-26',sessionTitle:'Session',schedule:'https://cast.sncouncil.go.kr/schedule/live_schedule.jsp',meetings:[mk('10')]};
const loc={href:'https://example.test/?live=999&cue=old'};
const context={document:{getElementById:el,createElement:tag=>new Element(tag)},window:{CouncilLiveMinutes:{select(){}},addEventListener(n,f){handlers[n]=f;}},URL,Date:Clock,Intl,location:loc,history:{replaceState(_a,_b,u){loc.href=String(u);}},console,
fetch(url){calls.push(url);if(url.startsWith('/api/live/schedule')) {if(failed)return Promise.reject(Error('offline'));const result=url.includes('meetingId=999')?{date:'2025-01-01',meetings:[mk('999')]}:data;return Promise.resolve({ok:true,json:async()=>result});}return new Promise(()=>{});},setTimeout(fn,delay){const id=++count;timers.set(id,{fn,delay});return id;},clearTimeout(id){timers.delete(id);}};
vm.runInNewContext(fs.readFileSync('dist/live.js','utf8'),context);
const settle=async()=>{for(let i=0;i<6;i++) await new Promise(r=>setImmediate(r));};
async function refresh(){const t=[...timers].find(([,v])=>v.delay===60000);assert.ok(t);timers.delete(t[0]);t[1].fn();await settle();}
const cards = () => el('live-committee-list').querySelectorAll('button');
const selectedCommittee = () => cards().find(card=>card['aria-current']==='true')?.dataset.meetingId;
(async()=>{
  await settle();
  assert.equal(selectedCommittee(),'999');
  assert.ok(calls.some(url=>url.includes('meetingId=999')));
  assert.equal(el('live-source').href,'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=999');
  assert.equal(el('live-official').href,'https://www.youtube.com/watch?v=test');
  assert.equal(el('live-today').href,data.schedule);
  await refresh();
  assert.equal(selectedCommittee(),'999');

  now=Date.parse('2026-11-27T00:00:00+09:00');
  data={date:'2026-11-27',meetings:[],schedule:'https://cast.sncouncil.go.kr/schedule/live_schedule.jsp?day=27'};
  await refresh();
  assert.equal(el('live-committee-shelf').hidden,true);
  assert.deepEqual(cards(),[]);
  assert.equal(el('live-source').hidden,true);
  assert.equal(new URL(loc.href).searchParams.has('live'),false);

  failed=true;
  await refresh();
  assert.match(el('live-schedule-status').textContent,/\uac31\uc2e0/);
  failed=false;
  data={...data,meetings:[mk('11')]};
  handlers.online();
  await settle();
  assert.equal(selectedCommittee(),'11');
  assert.equal(el('live-committee-shelf').hidden,false);
  assert.equal(el('live-source').href,'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=11');
  assert.equal(el('live-official').href,'https://www.youtube.com/watch?v=test');

  const external='schedule-2026-11-27-1';
  data={...data,meetings:[{...mk(external),allExternal:true,playlist:null}]};
  await refresh();
  assert.equal(selectedCommittee(),external);
  assert.equal(el('live-record-link').hidden,true);
  assert.equal(el('live-source').href,'https://www.youtube.com/watch?v=test');
  assert.equal(el('live-official').hidden,true);
  assert.equal(el('minutes-open').disabled,false);
  assert.ok(!calls.some(url=>/\/(captions|minutes|nameplates)\?meetingId=schedule-/.test(url)));
  console.log('PASS: schedule cards, date rollover, empty day, offline recovery, official links');
})().catch(e=>{console.error(e);process.exitCode=1;});
