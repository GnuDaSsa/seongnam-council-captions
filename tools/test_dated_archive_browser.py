import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


DIST = Path(__file__).resolve().parents[1] / 'dist'
CAST = 'https://cast.sncouncil.go.kr'
DEMO_TXT = '일부 구간 초안\n발언자 미확인\n'.encode('utf-8')
DOWNLOAD_PATH = '/data/vod-archive/5552-' + 'a' * 64 + '.txt'


class SilentHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == DOWNLOAD_PATH:
            self.send_response(200)
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Length', str(len(DEMO_TXT)))
            self.end_headers()
            self.wfile.write(DEMO_TXT)
        else:
            super().do_GET()

    def log_message(self, *_):
        pass


def meeting(vod_id, date, body, status, coverage, with_files=False):
    row = {'id': str(vod_id), 'title': f'{body} 행정사무감사 {vod_id}', 'date': date,
           'body': body, 'status': status, 'coverage': coverage,
           'officialPage': f'{CAST}/vod/vod_view.jsp?pk_vod_no={vod_id}&position=0',
           'playlist': f'{CAST}:4443/vod/fixture-{vod_id}.m3u8'}
    if with_files:
        row['files'] = {ext: f'/data/vod-archive/{vod_id}-' + 'a' * 64 + f'.{ext}' for ext in ['txt', 'hwpx']}
    return row


def check_archive(browser, base):
    partial = meeting(5552, '2026-11-25', '경제환경위원회', 'partial', '수록 범위 00:15–03:42', True)
    official = meeting(5571, '2026-11-26', '도시건설위원회', 'official', '공개 회의록 본문', True)
    official['minutesUrl'] = 'https://www.sncouncil.go.kr/record/recordView.do?key=abcd'
    official['captureFiles'] = {'txt': f'/data/vod-archive/5571-{64 * "b"}.txt'}
    official['captureCoverage'] = '생중계 자막 14:00:00~14:10:00 (한국시간)'
    pending = meeting(5572, '2026-11-26', '문화복지체육위원회', 'pending', '영상 원문 이용 가능', True)
    external = meeting(5573, '2026-11-26', '의회운영위원회', 'automatic', '자동 전사', True)
    external['files']['hwpx'] = '//invalid.invalid/file.hwpx'
    external['files']['txt'] = '/data/vod-archive/5572.txt'
    more_rows = [meeting(i, '2026-11-27', '본회의', 'pending', '다운로드 자료 없음') for i in range(5580, 5590)]
    index_only = meeting(5483, '2026-10-07', '경제환경위원회', 'pending', '')
    manifest = {'schemaVersion': 1, 'launchDate': '2026-11-25', 'sourceUrl': f'{CAST}/vod/vod_list.jsp',
                'meetings': [partial, official, pending, external, *more_rows]}
    page = browser.new_page(viewport={'width': 1280, 'height': 900}, accept_downloads=True)
    requests = []

    def route(request_route):
        url = request_route.request.url
        if url.endswith('/api/vod/archive'):
            requests.append('rolling')
            request_route.fulfill(status=503)
        elif url.endswith('/data/vod-archive.json'):
            requests.append('seed')
            request_route.fulfill(json=manifest)
        elif url.endswith('/data/vod-index.json'):
            requests.append('index')
            request_route.fulfill(json={'meetings': [index_only, {**partial, 'coverage': '제공 목록의 중복 영상'}]})
        elif url.startswith(base):
            request_route.continue_()
        else:
            request_route.abort()

    page.route('**/*', route)
    page.goto(base + '/?view=archive')
    expect(page.get_by_role('tab', name='회의 기록')).to_have_attribute('aria-selected', 'true')
    expect(page.locator('#dated-archive-status')).to_contain_text('영상 15건')
    assert requests.count('rolling') == requests.count('seed') == 1, requests
    assert 'index' in requests, requests
    expect(page.locator('#dated-archive-range')).to_contain_text('2026년 10월 7일')
    expect(page.locator('.dated-archive-card')).to_have_count(8)
    expect(page.locator('#dated-archive-feature h2')).to_have_text(partial['title'])
    expect(page.locator('#dated-archive-feature img')).to_have_count(1)
    page.get_by_role('button', name='다음', exact=True).click()
    expect(page.locator('.dated-archive-card')).to_have_count(7)
    expect(page.locator('#dated-archive-status')).to_contain_text('9–15번째')
    expect(page.locator('#dated-archive-status')).to_be_focused()

    page.get_by_label('회의 날짜', exact=True).fill('2026-11-26')
    expect(page.locator('.dated-archive-card')).to_have_count(3)
    official_card = page.locator('.dated-archive-card').filter(has_text=official['title'])
    expect(official_card.get_by_text('공식 회의록', exact=True)).to_be_visible()
    expect(official_card.get_by_role('link', name='회의록 원문')).to_have_attribute('href', official['minutesUrl'])
    expect(official_card.get_by_text(official['captureCoverage'], exact=True)).to_be_hidden()
    official_card.get_by_text('생중계 자막 수집본 · 일부 구간', exact=True).click()
    expect(official_card.get_by_text(official['captureCoverage'], exact=True)).to_be_visible()
    expect(official_card.get_by_role('link', name='생중계 자막 수집본 TXT 받기')).to_have_attribute('href', official['captureFiles']['txt'])
    expect(page.locator('.dated-archive-card').filter(has_text=pending['title']).locator('[download]')).to_have_count(0)
    expect(page.locator('.dated-archive-card').filter(has_text=external['title']).locator('[download]')).to_have_count(0)
    page.get_by_label('다운로드 가능').check()
    expect(page.locator('.dated-archive-card')).to_have_count(1)
    page.get_by_role('button', name='필터 초기화').click()
    page.get_by_label('위원회', exact=True).select_option('경제환경위원회')
    partial_card = page.locator('.dated-archive-card').filter(has_text=partial['title'])
    expect(partial_card).to_contain_text('수록 범위 00:15–03:42')
    expect(partial_card).to_contain_text('일부 구간 초안')
    expect(partial_card.get_by_role('link', name='공식 영상')).to_have_attribute('href', partial['officialPage'])
    with page.expect_download() as captured:
        partial_card.get_by_role('link', name='TXT 받기').click()
    assert captured.value.suggested_filename.endswith('_일부_구간_초안_5552.txt')
    assert captured.value.path().read_bytes() == DEMO_TXT

    page.set_viewport_size({'width': 390, 'height': 844})
    page.get_by_label('공개 영상 검색', exact=True).fill('11월 25일 5552')
    expect(partial_card).to_be_visible()
    assert page.locator('#dated-archive').evaluate('el => el.scrollWidth <= el.clientWidth')
    page.get_by_label('공개 영상 검색', exact=True).fill('다른 회의')
    expect(page.locator('#dated-archive-status')).to_contain_text('조건에 맞는 영상이 없습니다')
    page.get_by_role('button', name='필터 초기화').click()
    page.get_by_role('tab', name='다시보기 자막').click()
    expect(page.get_by_text('공개 영상 15건 · 회의록 다운로드 2건')).to_be_visible()
    expect(page.locator('#vod-meeting-select option[value="5580"]')).to_have_count(1)
    expect(page.locator('#vod-preview-list button')).to_have_count(8)
    first_preview = page.locator('#vod-preview-list button').first
    expect(first_preview).to_contain_text(partial['title'])
    expect(first_preview.locator('img')).to_be_visible()
    first_preview.click()
    expect(page.locator('#vod-meeting-select')).to_have_value(partial['id'])
    expect(page.locator('#vod-video')).to_have_attribute('poster','./media/council-5552.png')
    expect(page.get_by_role('heading', name='영상 재생 및 자막')).to_be_focused()
    page.get_by_role('link', name='다시보기 목록 열기').click()
    expect(page.get_by_role('heading', name='다시보기·회의록')).to_be_focused()
    page.get_by_label('위원회', exact=True).select_option('도시건설위원회')
    official_card.get_by_role('link', name='영상·자막 열기').click()
    expect(page.locator('#vod-meeting-select')).to_have_value(official['id'])
    expect(page.locator('#vod-source')).to_have_attribute('href', official['officialPage'])
    expect(page.get_by_role('heading', name='영상 재생 및 자막')).to_be_focused()
    page.close()


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 0), partial(SilentHandler, directory=str(DIST)))
    runner = threading.Thread(target=server.serve_forever, daemon=True)
    runner.start()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel='chrome', headless=True)
            check_archive(browser, f'http://127.0.0.1:{server.server_port}')
            browser.close()
    finally:
        server.shutdown()
        server.server_close()
        runner.join()
    print('Archive browser checks passed')
