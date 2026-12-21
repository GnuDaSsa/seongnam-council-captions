import unittest
from vod_cohere import compare, regions, reference, UNKNOWN
from vod_review_html import render


def cue(a, b, text, speaker='S1'):
    return dict(start=a, end=b, text=text, speaker=speaker)


class Review(unittest.TestCase):
    def test_overlap(self):
        self.assertEqual(regions([(0, 2, 'A'), (1, 3, 'B'), (4, 6, 'B')], 5),
                         [[0, 1, 'A'], [1, 2, UNKNOWN], [2, 3, 'B'], [4, 5, 'B']])

    def test_time_conflict_does_not_advance(self):
        turns = [dict(id='a', name='가', text='위원님들의 의견을 듣도록 하겠습니다', start=10, end=20),
                 dict(id='b', name='나', text='이상으로 팀장 소개를 마치겠습니다', start=30, end=40)]
        out = compare([cue(0, 4, turns[1]['text']), cue(11, 17, turns[0]['text'])], {'turns': turns})
        self.assertEqual(out[0]['reason'], 'time_conflict')
        self.assertEqual(out[1]['candidate'], '가')

    def test_real_reference(self):
        ref = reference('5483')[1]
        rows = compare([cue(2, 4, '의석을 정돈해 주시기 바랍니다.'),
                        cue(5, 8, '성원이 되었으므로', UNKNOWN),
                        cue(41, 44, '의회사무부 경제환경위원회 담당 최민수 주무관입니다.', 'S2')], ref)
        self.assertEqual([r['candidate'] for r in rows],
                         ['위원장 안광환', '', '의회사무국직원 최민수'])

    def test_review_offset(self):
        html = render(dict(offset=1800, meetingId='5483', sourceUrl='javascript:alert(1)',
                           cues=[cue(1812,1814,'<script>x</script>')], title='X', date='2026'), 'a.wav')
        self.assertIn('data-from="12.0"', html)
        self.assertNotIn('javascript:', html)
        self.assertIn('&lt;script&gt;', html)


if __name__ == '__main__':
    unittest.main()
