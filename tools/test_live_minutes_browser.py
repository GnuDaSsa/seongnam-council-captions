import json
import zipfile
from contextlib import contextmanager
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

@contextmanager
def serve_dist():
    directory = Path(__file__).resolve().parents[1] / 'dist'
    handler = partial(SimpleHTTPRequestHandler, directory=str(directory))
    server = ThreadingHTTPServer(('127.0.0.1', 0), handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield f'http://127.0.0.1:{server.server_port}/'
    finally:
        server.shutdown()
        server.server_close()
        thread.join()

from playwright.sync_api import expect, sync_playwright

def choose_live_track(page, track):
 link = page.locator('#live-record-link')
 expect(link).to_be_visible()
 if ('view=shared' in page.url) != (track == 'shared'):
  link.click()
 page.wait_for_function("(shared) => (new URL(location.href).searchParams.get('view') === 'shared') === shared", arg=track == 'shared')

def select_committee(page, meeting_id):
 card = page.locator(f'#live-committee-list button[data-meeting-id="{meeting_id}"]')
 card.click()
 expect(card).to_have_attribute('aria-current', 'true')

with serve_dist() as base_url, sync_playwright() as p:
 b=p.chromium.launch(channel='chrome',headless=True); page=b.new_page(accept_downloads=True)
 page.clock.set_fixed_time('2026-11-25T07:30:00Z')
 schedule = json.loads((Path(__file__).resolve().parents[1] / 'dist/data/live-meetings.json').read_text(encoding='utf-8'))
 cue={'id':'1','start':0,'end':8,'observedAt':'2026-11-25T04:00:00Z','text':'original statement','rawText':'original statement','flags':['low_confidence','number','name']}
 candidate_cue={**cue,'speaker':{'name':'Candidate','role':'Chair','evidence':['1']}}
 def route(r):
  u=r.request.url
  if '/api/live/schedule' in u: r.fulfill(json=schedule)
  elif '/api/live/minutes?' in u:
   meeting_id=u.split('meetingId=')[1].split('&')[0]
   r.fulfill(json={'meetingId':meeting_id,'speakerAttributionApplied':meeting_id=='2853','cues':[candidate_cue,{'id':'2','start':8,'end':16,'text':'bad segment secret','rawText':'bad segment secret','flags':['segment_review']},{'id':'3','start':17,'end':20,'text':'placeholder','rawText':'user retained source','flags':['segment_review']}],'status':'live','updatedAt':'2026-11-25T04:00:00Z','gaps':[{'start':'2026-11-25T04:00:08Z','end':None,'reason':'interrupted'}]})
  elif '/api/live/nameplates?' in u:
   if 'meetingId=2853' in u: r.fulfill(json={'meetingId':'2853','observations':[
    {'capturedAt':'2026-11-25T04:00:02Z','matchedMembers':['김옥수']},
    {'capturedAt':'2026-11-25T04:00:05Z','matchedMembers':['정연화','김옥수']},
    {'capturedAt':'2026-11-25T04:01:00Z','matchedMembers':['정연화','김옥수']}]})
   else: r.fulfill(status=503,body='')
  elif '/api/live/captions?' in u: r.fulfill(status=404,body='')
  elif 'cast.sncouncil.go.kr' in u or 'youtube.com' in u: r.abort()
  else: r.continue_()
 page.add_init_script("localStorage.setItem('council-live-minutes:2853:2', '[음성 인식 오류 · 원음 재확인 필요]'); localStorage.setItem('council-live-minutes:2853:3', '[음성 인식 오류 · 원음 재확인 필요]'); localStorage.setItem('council-live-minutes:2853:3:explicit', '1');")
 page.route('**/*',route); page.goto(base_url,wait_until='domcontentloaded')
 page.wait_for_selector('#live-committee-list button[aria-current="true"]',state='visible')
 assert page.locator('#live-committee-list .live-committee-still img, #live-committee-list img.live-committee-still').count() >= 1
 assert page.locator('#live-meeting-select, #live-caption-source, .live-speaker-card, #caption-title, #capture-stop, #player-captions, #live-speaker-filter, #live-speaker-count, #live-report-issues').count() == 0
 assert page.locator('#live-committee-shelf').evaluate("(shelf) => !!(shelf.compareDocumentPosition(document.querySelector('.live-layout')) & Node.DOCUMENT_POSITION_FOLLOWING)")
 assert 'view=shared' not in page.url
 choose_live_track(page,'shared')
 page.evaluate("() => { window.CouncilCommitteeTerms = {suggestions: () => [{heard:'original',official:'corrected',source:'https://example.test/'}]}; window.CouncilSpeakerReview = {guesses: () => { throw Error('Use the canonical policy'); }}; }")
 page.locator('#minutes-open').click(); page.locator('#minutes-edit > summary').click(); page.wait_for_selector('.minutes-cue', state='visible')
 assert not page.locator('#minutes-speaker-filter').is_checked()
 assert '1' in page.locator('#minutes-speaker-filter-label').inner_text()
 assert page.locator('.minutes-cue:visible').count() == 3
 full_preview = page.locator('#minutes-preview').inner_text()
 page.locator('#minutes-nameplates > summary').click()
 page.wait_for_selector('#nameplate-list li',state='visible')
 assert '3장 중 3장' in page.locator('#nameplate-status').inner_text()
 assert '대응 발언 구간 미확인' in page.locator('#nameplate-list').inner_text()
 assert page.locator('#nameplate-list button').count() == 2
 assert '김옥수' not in full_preview
 page.locator('#nameplate-list button').first.click()
 field = page.locator('.minutes-cue').first.locator('input[aria-label]')
 assert field.evaluate('input => document.activeElement === input')
 assert page.locator('.cue-nameplate button').count() == 1
 page.get_by_role('button', name='영상 확인 후 김옥수 적용').click()
 assert field.input_value() == '김옥수' and '김옥수' in page.locator('#minutes-preview').inner_text()
 field.fill('')
 page.locator('#minutes-speaker-filter').check()
 assert page.locator('.minutes-cue:visible').count() == 1
 assert page.locator('#minutes-preview').inner_text() == full_preview
 with page.expect_download() as d: page.locator('#minutes-txt').click()
 assert open(d.value.path(),encoding='utf-8').read() == full_preview
 with page.expect_download() as d: page.locator('#minutes-hwpx').click()
 with zipfile.ZipFile(d.value.path()) as hwpx:
  spoken = hwpx.read('Preview/PrvText.txt').decode()
 assert 'original statement' in spoken and 'bad segment secret' in spoken
 assert '회의록 초안' not in spoken and '수집 범위' not in spoken and '[00:00:00]' not in spoken
 assert '음성 인식 오류' not in spoken
 page.locator('#minutes-speaker-filter').uncheck()
 assert page.locator('.minutes-cue:visible').count() == 3
 assert '1970' not in page.locator('#minutes-status').inner_text()
 assert page.locator('.minutes-cue').nth(1).locator('textarea').input_value() == 'bad segment secret'
 assert page.locator('.minutes-cue').nth(2).locator('textarea').input_value() == '[음성 인식 오류 · 원음 재확인 필요]'
 assert '숫자 확인' in page.locator('.minutes-cue').first.locator('.cue-review').inner_text()
 assert '이름 확인' in page.locator('.minutes-cue').first.locator('.cue-review').inner_text()
 assert '숫자 확인' not in page.locator('#minutes-preview').inner_text()
 assert page.locator('.minutes-cue').first.locator('textarea').input_value()=='original statement'
 assert 'Candidate' not in page.locator('#minutes-preview').inner_text()
 page.locator('.minutes-cue').first.locator('button').nth(0).click()
 assert 'Candidate' in page.locator('#minutes-preview').inner_text()
 page.locator('.minutes-cue').first.get_by_role('button',name='이 표기로 수정').first.click()
 assert page.locator('.minutes-cue').first.locator('textarea').input_value()=='corrected statement'
 assert 'original statement' not in page.locator('#minutes-preview').inner_text()
 assert 'bad segment secret' in page.locator('#minutes-preview').inner_text()
 page.locator('.minutes-cue').first.locator('input[aria-label]').fill('Test Person')
 page.locator('.minutes-cue').first.locator('select').select_option(index=3)
 assert 'Test Person' in page.locator('#minutes-preview').inner_text()
 page.locator('.minutes-cue').first.locator('input[type=checkbox]').check()
 assert page.locator('#minutes-preview').inner_text().count('edited statement') == 0
 assert 'original statement' not in page.locator('#minutes-preview').inner_text()
 assert 'bad segment secret' in page.locator('#minutes-preview').inner_text()
 page.locator('.minutes-cue').first.locator('textarea').fill('edited statement\nsecond paragraph')
 preview=page.locator('#minutes-preview').inner_text()
 assert 'original statement' not in preview and 'edited statement\nsecond paragraph' in preview and 'Test Person' in preview
 with page.expect_download() as d: page.locator('#minutes-txt').click()
 assert open(d.value.path(),encoding='utf-8').read()==preview
 with page.expect_download() as d: page.locator('#minutes-hwpx').click()
 with zipfile.ZipFile(d.value.path()) as hwpx:
  spoken = hwpx.read('Preview/PrvText.txt').decode()
 assert 'Test Person\tedited statement\nsecond paragraph' in spoken and spoken.count('edited statement') == 1
 assert 'bad segment secret' in spoken and 'original statement' not in spoken and '근거 00:' not in spoken
 assert 'bad segment secret' in preview and 'original statement' not in preview
 first_card=page.locator('.minutes-cue').first
 first_card.get_by_text('발언자 후보 근거',exact=True).click()
 assert 'original statement' in first_card.locator('details[open]').inner_text()
 first_card.get_by_text('수집 원문·정리 결과·편집 이력',exact=True).click()
 assert 'original statement' in first_card.locator('details').last.inner_text()
 page.reload(wait_until='domcontentloaded'); choose_live_track(page,'shared')
 page.locator('#minutes-open').click(); page.locator('#minutes-edit > summary').click()
 assert page.locator('.minutes-cue').first.locator('input[aria-label]').input_value() == 'Test Person'
 assert page.locator('.minutes-cue').first.locator('input[type=checkbox]').is_checked()
 page.locator('#minutes-speaker-filter').check()
 page.locator('#minutes-refresh').click()
 page.wait_for_function("!document.querySelector('#minutes-content').hidden && !document.querySelector('#minutes-speaker-filter').checked")
 assert page.locator('.minutes-cue:visible').count() == 3
 page.locator('#minutes-speaker-filter').check()
 select_committee(page,'2852')
 choose_live_track(page,'shared')
 page.wait_for_function("!document.querySelector('#minutes-content').hidden && document.querySelector('#minutes-speaker-filter-label').textContent.includes('(0')")
 assert not page.locator('#minutes-speaker-filter').is_checked()
 assert page.locator('#minutes-speaker-empty').is_visible()
 assert 'Candidate' not in page.locator('#minutes-cues').inner_text()
 page.wait_for_function("document.querySelector('#nameplate-status').textContent.includes('불러오지 못했습니다')")
 assert page.locator('#nameplate-list li').count() == 0
 assert page.locator('.minutes-cue:visible').count() == 3
 page.locator('#minutes-speaker-filter').check()
 assert page.locator('.minutes-cue:visible').count() == 0
 assert page.locator('#minutes-speaker-empty').is_visible()
 select_committee(page,'2853')
 choose_live_track(page,'shared')
 page.wait_for_function("!document.querySelector('#minutes-content').hidden && document.querySelector('#minutes-speaker-filter-label').textContent.includes('(1')")
 assert not page.locator('#minutes-speaker-filter').is_checked()
 assert page.locator('.minutes-cue').first.locator('input[aria-label]').input_value() == 'Test Person'
 # When two ASR turns fall near one frame, staff choose a turn before applying a name.
 near_cue = {**cue, 'id':'4', 'start':8,'end':16,'observedAt':'2026-11-25T04:00:08Z','text':'second voice','rawText':'second voice'}
 page.route('**/api/live/minutes?meetingId=2853',lambda r:r.fulfill(json={'meetingId':'2853','speakerAttributionApplied':True,'cues':[candidate_cue,near_cue],'status':'live','gaps':[]}))
 page.locator('#minutes-refresh').click()
 choices=page.locator('#nameplate-list li').filter(has_text='앞뒤 발언 2개 대조').filter(has_not_text='정연화')
 if not page.locator('#minutes-nameplates').evaluate('node => node.open'):
  page.locator('#minutes-nameplates > summary').click()
 choices.locator('summary').click()
 assert page.locator('.cue-nameplate button').count() == 0
 choices.locator('button').filter(has_text='second voice').click()
 second=page.locator('.minutes-cue').nth(1)
 assert second.locator('input[aria-label]').input_value() == ''
 second.get_by_role('button',name='영상 확인 후 김옥수 적용').click()
 assert second.locator('input[aria-label]').input_value() == '김옥수'
 assert page.locator('.minutes-cue').first.locator('input[aria-label]').input_value() == 'Test Person'
 page.evaluate("() => { Storage.prototype.setItem = function() { throw new Error('quota'); }; }")
 page.locator('.minutes-cue').first.locator('textarea').fill('quota edit')
 assert 'quota edit' in page.locator('#minutes-preview').inner_text()
 assert page.locator('.minutes-cue').first.locator('small').first.inner_text() != ''
 page.evaluate("Object.defineProperty(document.querySelector('#live-video'), 'captureStream', {value:undefined}); window.CouncilTabCapture.start = async o => { window.liveFixtureCapture = o; }; window.CouncilTabCapture.stop = () => {}")
 choose_live_track(page,'personal')
 connect = page.get_by_role('button', name='자막 연결', exact=True)
 connect.click()
 expect(connect).to_be_hidden()
 live_status = page.locator('#caption-status')
 expect(live_status).to_contain_text('공유 창')
 page.evaluate("window.liveFixtureCapture.onStatus('Whisper Small 모델 준비 중 · 25 / 249 MB')")
 expect(live_status).to_contain_text('음성 인식 모델 준비 중')
 page.evaluate("window.liveFixtureCapture.onCue({text:'유인물로 가름하겠습니다.',start:0,end:8,observedAt:1795579200000})")
 expect(live_status).to_be_hidden()
 page.evaluate("window.liveFixtureCapture.onStatus('Whisper Small로 방송 음성을 듣고 있습니다.')")
 expect(live_status).to_be_hidden()
 page.wait_for_function("!document.querySelector('#live-save').disabled")
 with page.expect_download() as d: page.locator('#live-save').click()
 hw=zipfile.ZipFile(d.value.path()).read('Preview/PrvText.txt').decode()
 with page.expect_download() as d: page.locator('#local-save-txt').click()
 txt=open(d.value.path(),encoding='utf-8').read()
 assert '유인물로 갈음하겠습니다.' in txt and '유인물로 가름하겠습니다.' in txt and '문맥 교정됨' in txt and '2026' in txt
 assert hw == '발언자 미확인\t유인물로 갈음하겠습니다.'
 print('PASS: edits retained, HWPX has only speech, TXT retains timestamps and original')
 b.close()
