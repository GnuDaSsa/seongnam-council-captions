const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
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
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
const old={id:'2853',title:'Economic',committee:'Economic',label:'old',scheduledAt:'2026-11-25T09:30:00+09:00',endsAt:'2026-11-25T23:59:00+09:00',officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2853',agenda:[]};
const today={...old,id:'2857',label:'today',scheduledAt:day+'T09:30:00+09:00',endsAt:day+'T23:59:00+09:00'};
async function scenario(query, meetings, expected, shared=false) {
 const els=new Map(),find=id=>{if(!els.has(id))els.set(id,new Element());return els.get(id);},loc={href:'https://example.test/'+query};
 const ctx={document:{getElementById:find,createElement:tag=>new Element(tag)},window:{CouncilLiveMinutes:{select(){}},addEventListener(){}},navigator:{},URL,Date,Intl,location:loc,history:{replaceState(_a,_b,url){loc.href=String(url);}},console,setTimeout(){return 1;},clearTimeout(){},fetch(url){if(url.startsWith('/api/live/schedule'))return Promise.resolve({ok:true,json:async()=>url.includes('meetingId=2853')?{date:'2026-11-25',meetings:[old]}:{date:day,meetings}});return new Promise(()=>{});}};
 vm.runInNewContext(fs.readFileSync('dist/live.js','utf8'),ctx);for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));
 const active=find('live-committee-list').querySelectorAll('button').filter(card=>card['aria-current']==='true');
 assert.deepEqual(active.map(card=>card.dataset.meetingId),expected ? [expected] : []);
 assert.equal(new URL(loc.href).searchParams.get('live'),expected || null);
 if (expected) {
   const returnLink = new URL(find('live-record-link').href,loc.href);
   assert.equal(returnLink.searchParams.get('view'),shared ? null : 'shared');
 }
}
(async()=>{
  await scenario('?live=2853',[today],'2857');
  await scenario('?live=2853&view=shared',[today],'2853',true);
  await scenario('?live=2853&cue=old',[today],'2853',true);
  await scenario('?live=2853&speaker=recent',[today],'2853',true);
  await scenario('?live=2853',[],undefined);
  console.log('PASS: bookmark selects today, shared history links retain the old meeting, and an empty day clears the cards');
})().catch(e=>{console.error(e);process.exitCode=1;});
