import unittest
from vod_review_refine import refine

class ReviewRefineTest(unittest.TestCase):
    def test_short_answer_between_strong_anchors(self):
        turns = [{'name':'Kim', 'text':'opening'}, {'name':'Lee', 'text':'we will arrange the details'}, {'name':'Kim', 'text':'next'}]
        cues = [dict(clip='c', speaker='S1', text='opening', start=0, end=2, candidate='Chair Kim', minute_index=0),
                dict(clip='c', speaker='S2', text='arrange the details', start=3, end=4, candidate=''),
                dict(clip='c', speaker='S1', text='next', start=5, end=6, candidate='Chair Kim', minute_index=2)]
        empty = [{'candidate':''} for _ in cues]
        self.assertEqual(refine(cues, turns, empty), ['Kim','Lee','Kim'])
        self.assertEqual(refine(cues, turns, [empty[0], {'candidate':'Park'}, empty[2]]), ['Kim','Park','Kim'])
        self.assertEqual(refine([cues[0], dict(cues[1], speaker='unknown'), cues[2]], turns, empty), ['Kim','','Kim'])
        self.assertEqual(refine([cues[0], dict(cues[1], clip='d'), cues[2]], turns, empty), ['Kim','','Kim'])
        self.assertEqual(refine([cues[0], cues[1], dict(cues[2], minute_index=3)], [turns[0], turns[1], dict(turns[2], text='arrange the details'), turns[2]], empty), ['Kim','','Kim'])

    def test_baseline_and_empty_guard(self):
        rows = [{'speaker':'S1','text':'words','candidate':'Chair Kim'}, {'speaker':'S2','text':'other'}, {'speaker':'unknown','text':'other'}]
        self.assertEqual(refine(rows, [], [{'candidate':'Lee'}, {'candidate':'Lee'}, {'candidate':'Lee'}]), ['Kim','Lee',''])

if __name__ == '__main__':
    unittest.main()
