import unittest

from review_speaker_words import UNKNOWN, align


def speakers(words, turns):
    result = align(
        {"words": [dict(start=a, end=b, word="네", speaker="stale") for a, b in words]},
        {"speaker_diarization": [dict(start=a, end=b, speaker=s) for a, b, s in turns]},
    )
    return [row["speaker"] for row in result["words"]]


class SpeakerReviewTests(unittest.TestCase):
    def test_turn_order_and_aliases(self):
        self.assertEqual(speakers([(1, 2), (0, 1), (2, 3)],
                                  [(2, 3, "가"), (1, 2, "나"), (0, 1, "가")]),
                         ["S2", "S1", "S1"])

    def test_coverage_and_silence(self):
        self.assertEqual(speakers([(0, 1), (1, 2), (2, 3), (3, 3)],
                                  [(0, .59, "a"), (1, 1.6, "b"), (3, 4, "b")]),
                         [UNKNOWN, "S1", UNKNOWN, UNKNOWN])
        self.assertEqual(speakers([(0, 1)], []), [UNKNOWN])

    def test_crossing_and_simultaneous_speech(self):
        self.assertEqual(speakers([(0, 1), (1, 2), (2, 3)],
                                  [(0, .9, "a"), (.9, 3, "b"), (1.2, 1.3, "a")]),
                         [UNKNOWN, UNKNOWN, "S1"])

    def test_same_speaker_union(self):
        self.assertEqual(speakers([(0, 1), (1, 2)],
                                  [(0, .4, "a"), (.1, .5, "a"), (1, 1.4, "a"), (1.5, 1.8, "a")]),
                         [UNKNOWN, "S1"])

    def test_invalid_input(self):
        for end in (-1, float("nan"), float("inf"), True):
            with self.assertRaises(ValueError):
                speakers([(0, end)], [])
        with self.assertRaises(ValueError):
            speakers([(0, 1)], [(0, 1, " ")])


if __name__ == "__main__":
    unittest.main()
