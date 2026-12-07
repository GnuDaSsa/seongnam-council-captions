from datetime import datetime, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, _format, *args):
        pass


def test_dashboard(url, browser):
    page = browser.new_page(viewport={"width": 1280, "height": 880})
    page.clock.install(time=datetime(2026, 11, 26, 4, tzinfo=timezone.utc))
    meetings = [{
        "id": str(id), "title": title, "agenda": [],
        "scheduledAt": "2026-11-26T09:00:00+09:00", "endsAt": "2026-11-26T18:00:00+09:00",
        "provider": "hls", "officialPage": f"https://cast.sncouncil.go.kr/live/flashPlayer.jsp?live_no={id}",
    } for id, title in [(2853, "경제환경위원회"), (2852, "행정교육위원회")]]
    rows = [{
        "id": str(i), "start": i * 2, "end": i * 2 + 2, "observedAt": "2026-11-26T04:00:00Z",
        "text": f"자막 {i:03}입니다. 시민의 안전과 편의를 위한 예산 사업을 심의합니다.",
        **({"speaker": {"name": "홍길동", "role": "위원"}} if i % 45 == 0 else {}),
    } for i in range(1, 324)]
    snapshot_end = 320
    other_room_rows = []
    archives_requested = 0

    def route(request):
        nonlocal archives_requested
        address = request.request.url
        if address == url:
            document = (Path(__file__).resolve().parents[1] / "dist" / "index.html").read_text(encoding="utf-8")
            marker = '<meta name="council-live-preview" content="local-reports">'
            request.fulfill(content_type="text/html; charset=utf-8", body=document.replace("<head>", "<head>" + marker))
        elif "/api/live/schedule" in address:
            request.fulfill(json={"date": "2026-11-26", "defaultMeetingId": "2853", "meetings": meetings})
        elif "/api/live/captions?" in address:
            if "2852" in address:
                request.fulfill(json={"meetingId": "2852", "status": "live" if other_room_rows else "listening",
                                      "updatedAt": rows[0]["observedAt"], "cues": other_room_rows})
            else:
                request.fulfill(json={"meetingId": "2853", "status": "live", "updatedAt": rows[0]["observedAt"],
                                      "cues": rows[snapshot_end - 100:snapshot_end]})
        elif "/api/live/minutes?" in address:
            archives_requested += 1
            request.fulfill(json={"meetingId": "2853", "speakerAttributionApplied": True, "cues": rows[:snapshot_end]})
        elif address.startswith(url):
            request.continue_()
        else:
            request.abort()

    page.route("**/*", route)
    page.goto(url, wait_until="domcontentloaded")
    transcript = page.locator("#live-captions")
    cue = transcript.locator("[data-live-cue]")
    latest = transcript.locator('[aria-current="true"]')
    back = page.locator("#live-history-latest")
    expect(page.locator(".live-latest-card")).to_have_count(0)
    expect(page.locator("#live-panel [aria-live=polite]")).to_have_count(0)
    expect(latest).to_contain_text("자막 320")
    expect(latest.locator("time")).to_have_text("13:00:00")
    expect(latest.locator("time")).to_have_attribute("aria-label", "한국시간 13:00:00")
    expect(latest.locator("time")).to_have_attribute("datetime", "2026-11-26T04:00:00.000Z")
    expect(latest.locator(".cue-speaker")).to_have_count(0)
    assert latest.locator(".cue-content").evaluate("node=>Number(getComputedStyle(node).fontWeight)") > (
        cue.first.locator(".cue-content").evaluate("node=>Number(getComputedStyle(node).fontWeight)"))
    expect(cue).to_have_count(60)
    assert not archives_requested

    transcript.hover()
    page.mouse.wheel(0, -100000)
    expect(cue.first).to_have_attribute("data-live-cue", "221")
    page.mouse.wheel(0, -100000)
    expect(cue.first).to_have_attribute("data-live-cue", "161")
    assert archives_requested == 1

    def anchor():
        return transcript.evaluate("""el => {
            const top=el.getBoundingClientRect().top;
            const row=[...el.querySelectorAll('[data-live-cue]')].find(row=>row.getBoundingClientRect().bottom>top);
            return [row.dataset.liveCue, row.getBoundingClientRect().top-top];
        }""")

    stable = anchor()
    snapshot_end = 322
    page.clock.run_for(3100)
    expect(latest).to_contain_text("자막 322")
    expect(back).to_be_visible()
    assert anchor() == stable
    page.locator(f'[data-live-cue="{stable[0]}"] button.cue-content').click()
    expect(page.locator("#live-report")).to_be_visible()
    expect(page.locator("#live-report-hold")).to_have_attribute("aria-pressed", "true")
    reporting_anchor = anchor()
    page.locator("#live-report textarea").focus()
    page.keyboard.press("Escape")
    expect(page.locator("#live-report")).to_be_hidden()
    expect(page.locator("#live-report-hold")).to_have_attribute("aria-pressed", "false")
    assert anchor() == reporting_anchor
    transcript.hover()
    for expected in [101, 41, 1]:
        page.mouse.wheel(0, -100000)
        expect(cue.first).to_have_attribute("data-live-cue", str(expected))
    expect(cue).to_have_count(322)
    assert archives_requested == 1

    page.locator("#live-speaker-filter").check()
    expect(cue).to_have_count(7)
    expect(latest).to_have_count(0)
    page.locator("#live-speaker-filter").uncheck()
    back.click()
    expect(back).to_be_hidden()
    expect(cue).to_have_count(60)
    expect(cue.last).to_have_attribute("data-live-cue", "322")
    assert transcript.evaluate("el=>el.scrollHeight-el.clientHeight-el.scrollTop<2")
    hold = page.locator("#live-report-hold")
    hold.click()
    snapshot_end = 323
    page.clock.run_for(3100)
    expect(latest).to_contain_text("자막 322")
    hold.click()
    expect(latest).to_contain_text("자막 323")
    assert transcript.evaluate("el=>el.scrollHeight-el.clientHeight-el.scrollTop<2")
    page.set_viewport_size({"width": 390, "height": 844})
    assert page.evaluate("document.documentElement.scrollWidth===innerWidth")
    assert page.locator("#live-panel .video-column").bounding_box()["y"] < latest.bounding_box()["y"]
    page.locator("#live-meeting-select").select_option("2852")
    expect(page.locator("#caption-status")).to_contain_text("발언을 기다리는 중")
    expect(latest).to_have_count(0)
    expect(back).to_be_hidden()
    expect(cue).to_have_count(0)
    other_room_rows.append({**rows[0], "id": "other", "text": "다른 회의 첫 발언", "observedAt": None})
    page.clock.run_for(3100)
    expect(latest).to_contain_text("다른 회의 첫 발언")
    expect(latest.locator("time")).to_have_attribute("aria-label", "수집 시작 후 00:00:02")
    assert transcript.evaluate("el=>el.getBoundingClientRect().bottom-el.lastElementChild.getBoundingClientRect().bottom<3")
    assert page.locator("#live-video").evaluate("video=>video.textTracks.length") == 0
    page.close()


if __name__ == "__main__":
    directory = Path(__file__).resolve().parents[1] / "dist"
    handler = partial(QuietHandler, directory=str(directory))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(channel="chrome", headless=True)
                test_dashboard(f"http://127.0.0.1:{server.server_port}/", browser)
                browser.close()
        finally:
            server.shutdown()
            thread.join()
    print("PASS: only list, latest row weight and time, 323 cues, anchor, filters, pause, report dismissal, bottom follow, mobile and room switch")
