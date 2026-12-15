import assert from 'node:assert/strict';
import {test} from 'node:test';
import {attachDirectory, parseCouncilDirectory, loadCouncilDirectory, directoryForVod, committeeDirectory, assemblyDirectory} from '../worker/member-directory.mjs';
import {readFile} from 'node:fs/promises';
const snapshot=JSON.parse(await readFile(new URL('../worker/council-members.json',import.meta.url)));
const date='2026-12-15';
const body='예산결산특별위원회';
const meeting={committee:body,title:body,id:'2895',agenda:['경제환경위원회'],scheduledAt:date+'T09:30:00+09:00',members:[],staffRoster:[]};
const catalog={date,meetings:[meeting]};
const html=(name,term=10)=>'<img src="/attach/member/SEONGNAM/'+term+'/item.jpg" alt="'+name+' 의원"/><em class="name">'+name+'</em>';
const doc='<h4>'+body+'</h4>'+['서은경','김건우','김소희'].map(n=>html(n)).join('')+'<h4>경제환경위원회</h4>'+['안광환','장일남','김옥수'].map(n=>html(n)).join('');
test('scope by the actual committee, never an agenda item, and do not imply attendance',()=>{
  const meetings=[meeting,...['경제환경위원회','의회운영위원회','본회의','임의특별위원회'].map(committee=>({...meeting,title:committee,committee}))];
  const [budget,economy,operations,plenary,unknown]=attachDirectory({...catalog,meetings},snapshot).meetings;
  assert.deepEqual(budget.members,'서은경 김건우 김소희 김종환 백진규 선창선 안광환 안극수 이군수 장일남 장정현 조우현'.split(' '));
  assert.equal(budget.memberSource,committeeDirectory);
  assert.equal(budget.memberRoster.body,body);
  assert.equal(budget.memberRoster.sourceDate,date);
  assert.equal(budget.memberRoster.basis,'official-member-directory');
  assert.equal(budget.staffRoster.length,0);
  assert.equal(economy.members.length,7);
  assert.equal(operations.members.length,12);
  assert.equal(plenary.members.length,32);
  assert.equal(plenary.memberSource,assemblyDirectory);
  assert.equal(unknown.members.length,0);
  assert.equal(meeting.members.length,0);
});
test('directory requires matching council term, unique heading, names and count',()=>{
  assert.deepEqual(parseCouncilDirectory(doc,body),['서은경','김건우','김소희']);
  for(const bad of [doc+doc,doc.replace('김소희','김건우'),doc.replace('/10/','/9/'),doc.replaceAll('서은경','김소희'),doc.replace('서은경 의원','김OO 의원')])
    assert.equal(parseCouncilDirectory(bad,body),null);
  assert.equal(parseCouncilDirectory('<h4>경제환경위원회</h4>'+doc.slice(doc.indexOf('<img')),body),null);
});
test('empty source response keeps dated fallback, refresh for other days does not guess',async()=>{
  const offline=async()=>new Response('unavailable',{status:503});
  const fallback=await loadCouncilDirectory(catalog,snapshot,offline);
  assert.equal(fallback.meetings[0].members.length,12);
  for (const day of ['2026-07-01','2028-07-01','2026-12-13']) {
    const past=attachDirectory({...catalog,date:day,meetings:[{...meeting,scheduledAt:day+'T09:30:00+09:00'}]},snapshot);
    assert.deepEqual(past.meetings[0].members,[]);
  }
  const next='2026-12-16';
  const nextCatalog={date:next,meetings:[{...meeting,scheduledAt:next+'T09:30:00+09:00'}]};
  let reads=0;
  const fresh=await loadCouncilDirectory(nextCatalog,snapshot,async url=>{
    assert.equal(url,committeeDirectory);reads++;
    return new Response(doc);
  });
  assert.equal(reads,1);
  assert.equal(fresh.meetings[0].memberRoster.sourceDate,next);
  assert.deepEqual(fresh.meetings[0].members,['서은경','김건우','김소희']);
});
test('recorded session identity must match title, date and channel and must not supersede a transcript',()=>{
  const row={id:'5633',title:'제1차 예산결산특별위원회-1',date:'2026-12-14',members:[],playlist:'https://cast.sncouncil.go.kr:4443/vod/_definst_/mp4:A0007/20261214170549630.mp4/playlist.m3u8'};
  const vod=directoryForVod(row,snapshot);
  assert.equal(vod.members.length,12);
  assert.equal(vod.memberRoster.candidateOnly,true);
  for (const diff of [{date:'2022-12-14'},{title:'제1차 행정교육위원회-1'},{title:'예산결산특별위원회 간담회'},{playlist:row.playlist.replace('A0007','A0003')},{speakerTranscript:{turns:[]}},{members:['김건우']}]) {
    const other={...row,...diff};assert.equal(directoryForVod(other,snapshot),other);
  }
});
