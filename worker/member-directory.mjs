// Public committee membership is a spelling reference; it is not an attendance sheet.
export const committeeDirectory='https://www.sncouncil.go.kr/kr/member/active3.do';
export const assemblyDirectory='https://www.sncouncil.go.kr/kr/member/active.do';
const directoryBodies=['의회운영위원회','행정교육위원회','경제환경위원회','문화복지체육위원회','도시건설위원회','예산결산특별위원회','윤리특별위원회','본회의'];
const directoryUrl=body=>body==='본회의' ? assemblyDirectory : committeeDirectory;
const validNames=list=>Array.isArray(list) && list.length>=3 && list.length<=40 &&
  list.every(n=>typeof n==='string' && /^[가-힣]{2,4}$/u.test(n)) && new Set(list).size===list.length;
export function parseCouncilDirectory(html,body) {
  if (!directoryBodies.includes(body) || typeof html!=='string') return null;
  let section=html;
  if(body!=='본회의') {
    const sections=html.split(/<h4\b[^>]*>/i).slice(1).filter(s=>s.split(/<\/h4>/i)[0].trim()===body);
    if(sections.length!==1) return null;
    section=sections[0];
  }
  const names=[...section.matchAll(/<em\s+class=["']name["']\s*>\s*([^<>]*?)\s*<\/em>/gi)].map(m=>m[1]);
  const photos=[...section.matchAll(/<img\b[^>]*\bsrc=["']\/attach\/member\/SEONGNAM\/(\d+)\/[^"']+["'][^>]*\balt=["']([^"']+) 의원["']/gi)];
  return validNames(names) && names.length===photos.length &&
    photos.every((p,i)=>p[1]==='10' && p[2]===names[i]) ? names : null;
}
function directoryMemberInfo(body,names,sourceDate,archive=false) {
  return {members:names.slice(),memberSource:directoryUrl(body),memberRoster:{
    basis:'official-member-directory',term:10,body,sourceDate,...(archive?{candidateOnly:true}:{})
  }};
}
function snapshotCovers(snapshot,day) {
  return snapshot?.term===10 && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    snapshot.sourceDate<=day && day<=snapshot.through && day<='2028-06-30';
}
export function attachDirectory(catalog,snapshot,fresh={}) {
  if (!Array.isArray(catalog?.meetings)) return catalog;
  const {date}=catalog;
  const meetings=catalog.meetings.map(m=>{
    const body=m.committee || m.title;
    if (!directoryBodies.includes(body) || !m.scheduledAt?.startsWith(date+'T') ||
        date<'2026-07-01' || date>'2028-06-30') return m;
    const prior=m.memberRoster?.basis==='official-member-directory' && m.memberRoster.body===body &&
      m.memberSource===directoryUrl(body) && validNames(m.members) && m.memberRoster.sourceDate<=date &&
      Date.parse(date)-Date.parse(m.memberRoster.sourceDate)<=30*86400000;
    if (validNames(fresh[body])) return {...m,...directoryMemberInfo(body,fresh[body],date)};
    if (prior && m.memberRoster.sourceDate>=snapshot?.sourceDate) return m;
    if (snapshotCovers(snapshot,date) && validNames(snapshot.bodies?.[body]))
      return {...m,...directoryMemberInfo(body,snapshot.bodies[body],snapshot.sourceDate)};
    if (m.memberRoster?.basis==='official-member-directory' && !prior) {
      const {memberSource,memberRoster,...rest}=m;
      return {...rest,members:[]};
    }
    return m;
  });
  return {...catalog,meetings};
}
async function readDirectoryPage(url,fetcher) {
  const controller=new AbortController();
  let timer;
  try {
    return await Promise.race([(async()=>{
      const response=await fetcher(url,{signal:controller.signal,redirect:'manual'});
      if(!response.ok || response.redirected || Number(response.headers.get('content-length'))>1048576) return '';
      const reader=response.body.getReader(), decoder=new TextDecoder();
      let size=0,text='';
      try {
        while(true) {
          const {done,value}=await reader.read();
          if(done) return text+decoder.decode();
          if((size+=value.byteLength)>1048576) {controller.abort();return '';}
          text+=decoder.decode(value,{stream:true});
        }
      } finally {reader.releaseLock();}
    })(),new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve('');},2200);})]);
  } catch {return '';} finally {clearTimeout(timer);}
}
// Called only for today's official listing. Do not fetch a current list to infer a historical vote.
export async function loadCouncilDirectory(catalog,snapshot,fetcher=fetch) {
  if(!catalog?.meetings?.length || catalog.date<'2026-07-01' || catalog.date>'2028-06-30') return catalog;
  const bodies=new Set(catalog.meetings.map(m=>m.committee||m.title).filter(body=>directoryBodies.includes(body)));
  const fresh={};
  const urls=new Set([...bodies].filter(body=>!(snapshot?.sourceDate===catalog.date && validNames(snapshot.bodies?.[body])) &&
    !catalog.meetings.some(m=>m.memberRoster?.basis==='official-member-directory' &&
      m.memberRoster.sourceDate===catalog.date && m.memberRoster.body===body && validNames(m.members) &&
      m.memberSource===directoryUrl(body))).map(directoryUrl));
  await Promise.all([...urls].map(async url=>{
    const page=await readDirectoryPage(url,fetcher);
    for(const body of bodies) if(directoryUrl(body)===url) fresh[body]=parseCouncilDirectory(page,body);
  }));
  return attachDirectory(catalog,snapshot,fresh);
}
export function directoryForVod(meeting,snapshot) {
  if(!meeting || meeting.members?.length || meeting.speakerTranscript || meeting.liveMeetingId ||
      typeof meeting.title!=='string' || !snapshot?.bodies) return meeting;
  const folder=/^https:\/\/cast\.sncouncil\.go\.kr:4443\/vod\/_definst_\/mp4:(A\d{4})\/[\w-]+\.mp4\/playlist\.m3u8$/.exec(meeting.playlist||'')?.[1];
  const body=({A0001:'본회의',A0002:'의회운영위원회',A0003:'행정교육위원회',A0004:'경제환경위원회',
    A0005:'문화복지체육위원회',A0006:'도시건설위원회',A0007:'예산결산특별위원회'})[folder];
  if(!body || !validNames(snapshot.bodies[body])) return meeting;
  const title=meeting.title.trim().replace(/\s+/g,' ').replace(/^제\s*\d+회\s+(?:(?:정례회|임시회)\s+)?/,'');
  if(!new RegExp('^(?:제\\s*\\d+차 '+body+'|'+body+' 행정사무감사 제\\s*\\d+일차)(?:-\\d+)?$').test(title)) return meeting;
  // First sitting in the same budget review. Keep the next day's directory a candidate only.
  const first=body==='예산결산특별위원회' && meeting.date==='2026-12-14' && snapshot.sourceDate==='2026-12-15' &&
    ['5633','5634'].includes(meeting.id);
  if(!first && !snapshotCovers(snapshot,meeting.date)) return meeting;
  return {...meeting,...directoryMemberInfo(body,snapshot.bodies[body],snapshot.sourceDate,true)};
}
