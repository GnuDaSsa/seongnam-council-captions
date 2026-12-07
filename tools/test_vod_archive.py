import base64
import io
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest
from zipfile import ZipFile

from bs4 import BeautifulSoup

import vod_archive as archive
from vod_archive_asr import asr_document, decode_chunk, retain_partial


ROOT = Path(__file__).resolve().parents[1]
VOD = {
    'id': '5554', 'date': '2026-11-25', 'body': '행정교육위원회', 'session': 315,
    'title': '행정교육위원회 2026년도 행정사무감사 (제1일차)', 'durationSeconds': 120,
    'officialPage': 'https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5554&position=0',
    'playlist': 'https://cast.sncouncil.go.kr:4443/vod/_definst_/mp4:A0003/20261125194835064.mp4/playlist.m3u8',
}


class ArchiveTest(unittest.TestCase):
    def test_committee_registry_includes_new_special_categories(self):
        def listing(url):
            numbers = range(2, 7) if url.endswith('standing') else range(7, 18)
            return ''.join(f'<a href="vod_list.jsp?sch_sub_bunru_no=A{number:04}">위원회</a>' for number in numbers)
        self.assertEqual(archive.source_classes(listing), [f'A{number:04}' for number in range(1, 18)])

    def test_registry_rejects_wrong_page_and_duplicate_id(self):
        listing = """
        <input name="sch_sub_bunru_no" value="A0003"/>
        <p class="location"><strong>행정교육위원회</strong></p>
        <li class="flot_L">총건수 : 1건 / <span>1</span>page</li>
        <ul class="onair_list">
          <li class="onair"><a class="btn_onair {vod_no:'5554'}">영상</a></li>
          <li class="infor"><p class="onair_title">행정사무감사</p>
            <p class="play_infor"><span>재생시간 : 00:02:00</span><span>등록일 : 2026-11-25</span></p>
          </li>
        </ul>
        """
        rows, total = archive.read_registry(listing, 'A0003', 1)
        self.assertEqual(rows, [('5554', '행정사무감사', '2026-11-25', 120, '행정교육위원회')])
        self.assertEqual(total, 1)
        with self.assertRaises(ValueError):
            archive.read_registry(listing, 'A0003', 2)
        with self.assertRaises(ValueError):
            archive.read_registry(listing.replace('영상</a>', "영상</a><a class=\"btn_onair {vod_no:'5555'}\">"), 'A0003', 1)

    def test_wrong_dates_ids_and_folder_rejected(self):
        row = ('5554', '행정사무감사', '2026-11-25', 120, '행정교육위원회', 'A0003', archive.REGISTRY)
        html = """<div class="play_area"><h3>행정사무감사 [2026.11.25 수]</h3></div><h3>제315회</h3>
        <script>getTimelineList(5554); player("skin", "mp4:", "A0003/", "official.mp4", "rest");</script>"""
        meeting, _ = archive.read_player(row, html, '2026-11-26')
        self.assertEqual(meeting['date'], '2026-11-25')
        self.assertTrue(meeting['playlist'].endswith('A0003/official.mp4/playlist.m3u8'))
        with self.assertRaises(ValueError):
            archive.read_player(row, html.replace('5554', '5555'), '2026-11-26')
        earlier, _ = archive.read_player(row, html.replace('11.25', '11.24'), '2026-11-26')
        self.assertIsNone(earlier)
        wrong_folder, _ = archive.read_player(row, html.replace('A0003/', 'A0004/'), '2026-11-26')
        self.assertIsNone(wrong_folder['playlist'])

    def test_cast_chapter_coverage_and_edition_priority(self):
        page = """<span id="contents_title_0">○위원장 가나다</span><span id="contents_view_0">개의합니다.</span>
        <span id="contents_title_1">○위원장 가나다</span><span id="contents_view_1"> </span>"""
        timeline = lambda url: json.dumps(dict(success=True, start_times=[0, 60], end_times=[60, 120]))
        partial = archive.cast_document(VOD, BeautifulSoup(page, 'html.parser'), timeline)
        self.assertEqual(partial['status'], 'partial')
        self.assertIn('1/2개 구간', partial['coverage'])
        self.assertIn('0~60초', partial['coverage'])
        self.assertIn('[위원장 가나다] 개의합니다.', partial['lines'])
        self.assertEqual(archive.cast_turn_lines('○위원장 가나다', ['개의합니다.', '○위원 라마바  질의합니다.']),
                         ['[위원장 가나다] 개의합니다.', '[위원 라마바] 질의합니다.'])
        full = archive.cast_document(VOD, BeautifulSoup(page.replace('> </span>', '>산회합니다.</span>'), 'html.parser'), timeline)
        self.assertEqual(full['status'], 'official')
        better = dict(status='automatic', coverage='전체 영상', files={'txt': 'complete'})
        updated = archive.publish_document(None, VOD, partial, better)
        self.assertEqual(updated['status'], 'automatic')
        self.assertEqual(updated['files'], better['files'])
        self.assertEqual(updated['minutesUrl'], VOD['officialPage'])

    def test_written_parts_and_duplicate_identity(self):
        key, = archive.record_identity(VOD)
        source = 'https://www.sncouncil.go.kr/record/recordView.do?key=deadbeef'
        known = {key: [(source, True)]}
        published = """<title>제315회 행정교육위원회 제1일차(2026.11.25.)</title>
        <div id="canvas"><h1>행정교육위원회회의록</h1>일 시 2026년 11월 25일<br>
        <spk><strong>○위원장 가나다</strong>감사를 시작합니다.<br>다음으로 넘어가겠습니다.</spk>
        </div>"""
        self.assertIsNone(archive.written_document(VOD, {key: {'5554', '5556'}}, known, self.fail))
        verified = archive.written_document(VOD, {key: {'5554'}}, known, lambda url: published)
        self.assertIn('임시회의록', verified['heading'])
        self.assertIn('[위원장 가나다] 감사를 시작합니다. 다음으로 넘어가겠습니다.', verified['lines'])
        with self.assertRaises(ValueError):
            archive.written_document(VOD, {key: {'5554'}}, known, lambda url: published.replace('315', '316'))

    def test_remote_asr_window_and_uncertain_review(self):
        model = SimpleNamespace(transcribe=lambda *a, **k: ([
            SimpleNamespace(text='말씀을 시작합니다.', start=0.1, end=0.4),
            SimpleNamespace(text='반복 반복 반복 반복 반복 반복', start=4.1, end=6.0),
        ], None))
        chunk = decode_chunk(model, VOD, 60, 120, lambda *args: (58, 62))
        self.assertEqual(len(chunk['cues']), 1)
        self.assertEqual(chunk['cues'][0]['start'], 62.1)
        self.assertEqual(chunk['cues'][0]['text'], '[음성 재확인]')
        before = dict(start=0, end=60, decodedEnd=60, cues=[])
        document = asr_document(VOD, [before, chunk])
        self.assertEqual(document['status'], 'automatic')
        self.assertIn('자동 전사에 사용', document['coverage'])
        self.assertTrue(retain_partial(dict(status='partial', coverage='생중계 자막 원본'), {'status': 'partial'}))
        with self.assertRaises(ValueError):
            asr_document(VOD, [chunk])

    def test_export_speaker_evidence_timestamps_and_package_text(self):
        def cue(index, start, text, **other):
            return dict(id=str(index), start=start, end=start + 1, text=text, **other)

        def export(cues):
            output = subprocess.run(
                ['node', str(ROOT / 'tools' / 'export_vod_archive.cjs')], check=True, capture_output=True,
                input=archive.json_bytes(dict(meeting=VOD, document=dict(
                    heading='회의록 초안', coverage='영상 음성', source=VOD['officialPage'], notes=[], cues=cues))),
            )
            data = json.loads(output.stdout)
            text = data['text']
            with ZipFile(io.BytesIO(archive.deflate_hwpx(base64.b64decode(data['hwpx'])))) as hwpx:
                self.assertIsNone(hwpx.testzip())
                self.assertEqual(hwpx.read('Preview/PrvText.txt').decode('utf-8'), text.rstrip('\n'))
            return text

        automatic = export([cue(1, 20, '순선영 의원입니다.'), cue(2, 90, '잘 알겠습니다.')])
        self.assertIn('[영상 00:00:20] [발언자 미확인 · 후보 순선영 의원] 순선영 의원입니다.', automatic)
        self.assertIn('[영상 00:01:30] [발언자 미확인] 잘 알겠습니다.', automatic)
        capture = export([cue(3, 8, '녹집과장입니다.', observedAt='2026-11-25T05:31:00Z',
                              speaker={'name': '', 'role': '녹집과장', 'method': '직책 자기소개 (원음 확인 필요)', 'evidence': ['3']})])
        self.assertIn('[14:31:00] [발언자 미확인 · 역할 후보 과장] 녹집과장입니다.', capture)
        self.assertNotIn('역할 후보 녹집과장', capture)


if __name__ == '__main__':
    unittest.main()
