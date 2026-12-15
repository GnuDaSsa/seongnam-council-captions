import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadOfficialSchedule,parseOfficialSchedule} from '../worker/schedule.mjs';
const html=await readFile(new URL('./fixtures/schedule-2026-11-26.html',import.meta.url),'utf8');
const roster=[{title:'행정교육위원회',members:['가'],memberSource:'https://www.sncouncil.go.kr/committee/C030/main.do',scheduledAt:'2026-11-25T09:30:00+09:00',staffRoster:[{name:'이전'}]},{title:'경제환경위원회',members:['나']}];
const parsed=parseOfficialSchedule(html,'2026-11-26',roster);
assert.equal(parsed.meetings.length,4);
assert.deepEqual(parsed.meetings.map(m=>m.title),['행정교육위원회','경제환경위원회','문화복지체육위원회','도시건설위원회']);
assert.equal(parsed.meetings[0].label,'행정사무감사 제2일차');
assert.equal(parsed.meetings[0].scheduledAt,'2026-11-26T09:30:00+09:00');
assert.ok(parsed.meetings[1].agenda.includes('AI반도체과'));
assert.ok(parsed.meetings[1].agenda.includes('성남산업진흥원'));
assert.equal(parsed.meetings[1].externalBroadcastPage,'https://www.youtube.com/@sncouncil');
assert.deepEqual(parsed.meetings[0].members,['가']);assert.deepEqual(parsed.meetings[0].staffRoster,[]);
assert.deepEqual(parsed.meetings[2].members,[]);assert.equal(parsed.meetings[0].playlist,null);
let called=[]; const fetcher=async url=>{called.push(url);return new Response(html)};
const actual=await loadOfficialSchedule('2026-11-26',fetcher,roster,new Date('2026-11-26T00:00:00Z'));
assert.equal(actual.meetings.length,4);assert.equal(called.length,2);
const empty=html.replace(/<div\b[^>]*class="schedul_infor"[^>]*>[\s\S]*?<\/div\s*>/gi,'');
assert.equal(parseOfficialSchedule(empty,'2026-11-28').meetings.length,0);
assert.throws(()=>parseOfficialSchedule(empty,'2026-11-26'),/official_source_invalid/);
await assert.rejects(()=>loadOfficialSchedule('2026-11-26',async()=>new Response('',{status:503})),/official_source_unavailable/);
await assert.rejects(()=>loadOfficialSchedule('2026-02-30',fetcher),/invalid_date/);
console.log('schedule tests passed');
const linked=await loadOfficialSchedule('2026-11-26',async url=>{
  if(url.includes('live_schedule.jsp')) return new Response(html);
  const id=Number(new URL(url).searchParams.get('live_no'));
  if(url.includes('get_schedule_info_json')) return new Response(JSON.stringify(id===2857?{live_no:id,live_day:'20261126',sub_bunru_name:'경제환경위원회',start_time:'0930',end_time:'2359',contents:'경제환경위원회 행정사무감사 제2일차'}:null));
  return new Response('<div class="confer_view_right">경제환경위원회 행정사무감사 제2일차</div>\nsource: "https://cast.sncouncil.go.kr:4443/live/ch2.sdp/playlist.m3u8"');
},[{id:'2855',title:'경제환경위원회',members:['나']}],new Date('2026-11-26T00:00:00Z'));
assert.equal(linked.meetings[1].id,'2857');
assert.equal(linked.meetings[1].playlist,'https://cast.sncouncil.go.kr:4443/live/ch2.sdp/playlist.m3u8');
assert.equal(linked.meetings[0].playlist,null);

assert.equal(parsed.sessionTitle,'제 315회 정례회');
const metadata=(id,day='20261126')=>({live_no:id,live_day:day,sub_bunru_name:'경제환경위원회',start_time:'0930',end_time:'2359',contents:'경제환경위원회 행정사무감사 제2일차'});
const player='<div class="confer_view_right">경제환경위원회 행정사무감사 제2일차</div>\nsource: "https://cast.sncouncil.go.kr:4443/live/ch2.sdp/playlist.m3u8"';
const cached=await loadOfficialSchedule('2026-11-26',async url=>{
 if(url.includes('live_schedule.jsp')) return new Response(html);
 if(url.includes('live_list.jsp')) return new Response('',{status:302,headers:{Location:'http://example.invalid'}});
 const id=Number(new URL(url).searchParams.get('live_no'));
 if(url.includes('get_schedule_info_json')) return id===2857?new Response(JSON.stringify(metadata(id))):new Response('missing',{status:404});
 return new Response(player);
},[{id:'2857',title:'경제환경위원회',members:['나']}],new Date('2026-11-26T03:00:00Z'));
assert.equal(cached.meetings[1].id,'2857');assert.ok(cached.meetings[1].playlist);
const distant=await loadOfficialSchedule('2026-11-26',async url=>{
 if(url.includes('live_schedule.jsp')) return new Response(html);
 if(url.includes('live_list.jsp')) return new Response('',{status:302,headers:{Location:'http://example.invalid'}});
 const id=Number(new URL(url).searchParams.get('live_no'));
 if(url.includes('get_schedule_info_json')) return new Response(JSON.stringify(id===1100?metadata(id):{live_no:id,live_day:id<1100?'20261001':'20261201'}));
 return new Response(player);
},[{id:'1000',title:'경제환경위원회',members:['나']}],new Date('2026-11-26T03:00:00Z'));
assert.equal(distant.meetings[1].id,'1100');
console.log('additional schedule tests passed');
import {loadOfficialSchedule as loadAgain} from '../worker/schedule.mjs';
const meeting=parsed.meetings[1];
const old={...meeting,id:'2857',officialPage:'https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no=2857',playlist:'https://cast.sncouncil.go.kr:4443/live/ch2.sdp/playlist.m3u8',provider:'hls',memberSource:'https://www.sncouncil.go.kr/committee/C050/main.do',members:['latest']};
const oldYesterday={...old,id:'2853',scheduledAt:'2026-11-25T09:30:00+09:00',members:['yesterday']};
const future={...old,id:'2900',scheduledAt:'2026-11-27T09:30:00+09:00',members:['future']};
const resultWithRoster=parseOfficialSchedule(html,'2026-11-26',[oldYesterday,old,future]);
assert.deepEqual(resultWithRoster.meetings[1].members,['latest']);
const flaky=async url=>{
 if(url.includes('live_schedule.jsp')) return new Response(html);
 if(url.includes('live_list.jsp')) return new Response('',{status:302});
 throw new Error('network');
};
const preserved=await loadAgain('2026-11-26',flaky,[old],new Date('2026-11-26T03:00:00Z'));
assert.equal(preserved.meetings[1].playlist,old.playlist);
const changed=await loadAgain('2026-11-26',flaky,[{...old,agenda:['different']}],new Date('2026-11-26T03:00:00Z'));
assert.equal(changed.meetings[1].playlist,null);
const missing=await loadAgain('2026-11-26',async url=>url.includes('live_schedule.jsp')?new Response(html):new Response('',{status:404}),[old],new Date('2026-11-26T03:00:00Z'));
assert.equal(missing.meetings[1].playlist,null);
console.log('roster and transient recovery tests passed');

const decemberDate = '2026-12-07';
const decemberCommittees = parsed.meetings.map(item => item.committee);
const decemberCalendar = `<div class="live_schedul">2026년 12월
  <a class="cal-body {current_yyyymmdd:'20261207'}">7</a></div>`;
const decemberSchedule = decemberCalendar + decemberCommittees.map(committee => `
  <div class="schedul_infor">
    <p class="title"><span class="txt_red">${decemberDate} :</span> 제 315회 정례회 제 2차 ${committee}</p>
    <p class="time">방송시간 : 09:30 ~ 23:59</p>
    <p class="infor">□&nbsp;제2차&nbsp;${committee}&nbsp;운영<br>○ 예산안 예비심사</p>
  </div>`).join('\n');
const makeDecemberFetcher = ({duplicate = false, otherPlayerHeading = false, playerResponse, metadataChanges = {}} = {}) => async url => {
  if (url.includes('live_schedule.jsp')) return new Response(decemberSchedule);
  if (url.includes('live_list.jsp')) return new Response('', {status:302, headers:{Location:'http://105.2.1.121/live/'}});
  const id = Number(new URL(url).searchParams.get('live_no'));
  const index = id - 2877;
  if (url.includes('get_schedule_info_json.jsp')) {
    const committee = duplicate && id === 2881 ? decemberCommittees[1] : decemberCommittees[index];
    if (committee) return Response.json({live_no:id, live_day:'20261207', sub_bunru_name:committee,
      main_bunru_no:'G0000', sub_bunru_no:`D000${index + 3}`, trans_yn:'Y', start_time:'0930', end_time:'2359',
      contents:`□ 제2차 ${committee} 운영\n○ 예산안 예비심사`, ...metadataChanges});
    return Response.json({live_no:id, live_day:id < 2877 ? '20261202' : '20261208'});
  }
  const round = otherPlayerHeading && id === 2878 ? '제3차' : '제2차';
  const heading = `<div class="confer_view_right"><p>□&nbsp;${round}&nbsp;${decemberCommittees[index]}&nbsp;운영<br>○ 예산안 예비심사</p></div>`;
  if (playerResponse) return playerResponse(heading);
  return new Response(`${heading}\nsource: "https://cast.sncouncil.go.kr:4443/live/ch${index + 1}.sdp/playlist.m3u8"`);
};
const decemberRoster = [{id:'2859', title:'도시건설위원회'}];
const decemberNow = new Date('2026-12-07T01:30:00Z');
const decemberResult = await loadOfficialSchedule(decemberDate, makeDecemberFetcher(), decemberRoster, decemberNow);
assert.deepEqual(decemberResult.meetings.map(item => [item.id, item.provider, item.playlist]),
  decemberCommittees.map((_, index) => [String(2877 + index), 'hls', `https://cast.sncouncil.go.kr:4443/live/ch${index + 1}.sdp/playlist.m3u8`]));
assert.ok(decemberResult.meetings.every(item => item.label === '제2차 운영'));
const ambiguous = await loadOfficialSchedule(decemberDate, makeDecemberFetcher({duplicate:true}), decemberRoster, decemberNow);
assert.equal(ambiguous.meetings[1].playlist, null);
const headingMismatch = await loadOfficialSchedule(decemberDate, makeDecemberFetcher({otherPlayerHeading:true}), decemberRoster, decemberNow);
assert.equal(headingMismatch.meetings[1].playlist, null);

const decemberLoad = options => loadOfficialSchedule(decemberDate, makeDecemberFetcher(options), decemberRoster, decemberNow);
const expectedPlaylists = decemberResult.meetings.map(item => item.playlist);
const blockedPlayer = () => new Response('', {status:403});
assert.deepEqual((await decemberLoad({playerResponse:blockedPlayer})).meetings.map(item => item.playlist), expectedPlaylists);
assert.deepEqual((await decemberLoad({playerResponse:heading => new Response(heading)})).meetings.map(item => item.playlist), expectedPlaylists);
assert.ok((await decemberLoad({playerResponse:blockedPlayer, metadataChanges:{main_bunru_no:'G9999'}})).meetings.every(item => !item.playlist));
assert.ok((await decemberLoad({playerResponse:blockedPlayer, metadataChanges:{sub_bunru_no:'D0099'}})).meetings.every(item => !item.playlist));
assert.ok((await decemberLoad({metadataChanges:{trans_yn:'N'}})).meetings.every(item => !item.playlist));
assert.ok((await decemberLoad({duplicate:true, playerResponse:blockedPlayer})).meetings.every(item => item.id !== '2878' && item.id !== '2881'));
const explicitOfficial = 'https://cast.sncouncil.go.kr:4443/live/ch8.sdp/playlist.m3u8';
assert.ok((await decemberLoad({playerResponse:heading => new Response(`${heading}\nsource: "${explicitOfficial}"`)})).meetings.every(item => item.playlist === explicitOfficial));
assert.ok((await decemberLoad({playerResponse:heading => new Response(`${heading}\nsource: "https://example.invalid/live/playlist.m3u8"`)})).meetings.every(item => !item.playlist));

const weekend = `${decemberCalendar}<div class="schedul_infor">2026-12-06 : 생방송 일정이 없습니다.</div>`;
assert.deepEqual(parseOfficialSchedule(weekend, '2026-12-06').meetings, []);
assert.throws(() => parseOfficialSchedule(weekend, '2026-12-07'), /official_source_invalid/);
assert.throws(() => parseOfficialSchedule(weekend.replace('생방송 일정이 없습니다.', '일정을 불러오지 못했습니다.'), '2026-12-06'), /official_source_invalid/);
console.log('December schedule, player identity and empty day tests passed');

async function budgetMeeting(code='D0007',trans='Y',player='',overlap=false) {
  const committee='예산결산특별위원회';
  const day='2026-12-15';
  const calendar=decemberSchedule.split('</div>').slice(0,2).join('</div>')+'</div>';
  const fetcher=async url=>{
    if(url.includes('live_schedule.jsp')) return new Response(calendar.replaceAll('20261207','20261215').replaceAll(decemberDate,day).replaceAll(decemberCommittees[0],committee)+(overlap ? calendar.slice(calendar.indexOf('<div class="schedul_infor')).replaceAll(decemberDate,day).replaceAll(decemberCommittees[0],'행정교육위원회') : ''));
    if(url.includes('get_schedule_info_json.jsp')) return Response.json({live_no:2895,live_day:'20261215',sub_bunru_name:committee,main_bunru_no:'G0000',sub_bunru_no:code,trans_yn:trans,start_time:'0930',end_time:'2359',contents:'□ 제2차 예산결산특별위원회 운영'});
    return player && url.includes('flashPlayer') ? new Response(player) : new Response('',{status:503});
  };
  return (await loadOfficialSchedule(day,fetcher,[{id:'2895'}],new Date('2026-12-15T01:40Z'))).meetings[0].playlist;
}
assert.equal(await budgetMeeting(),'https://cast.sncouncil.go.kr:4443/live/ch1.sdp/playlist.m3u8');
assert.equal(await budgetMeeting('D0003'),null);
assert.equal(await budgetMeeting('D0007','N'),null);
assert.equal(await budgetMeeting('D0007','Y','<div class="confer_view_right">□ 제3차 예산결산특별위원회 운영</div>'),null);
assert.equal(await budgetMeeting('D0007','Y','',true),null);
