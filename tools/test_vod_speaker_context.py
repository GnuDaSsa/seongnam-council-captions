import unittest

from vod_speaker_context import recover


def turn(idx, text, name="가인"):
    return dict(id=str(idx), text=text, role="위원", name=name)


def cue(start, text, idx=None, name="가인", reason="weak"):
    return dict(start=start, end=start + 1, text=text, minute_index=idx, speaker="S1",
                candidate="" if idx is None else "위원 " + name, score=.3 if idx is None else 1,
                reason=reason if idx is None else "exact")


class ContextTests(unittest.TestCase):
    def setUp(self):
        self.turns = [turn(0, "도서관 설계비를 다시 검토해서 내년에 편성합니다")]
        self.rows = [cue(0, "도서관 설계비를", 0), cue(1, "다시 검토해서"), cue(2, "내년에 편성합니다", 0)]

    def run_context(self, plates=()):
        return recover(self.rows, self.turns, {"가인", "나인"}, plates)[1]

    def test_two_sided(self):
        row = self.run_context()
        self.assertEqual((row["candidate"], row["reason"], row["score"]), ("위원 가인", "context", .3))
        self.assertEqual(row["reference"], self.turns[0]["text"])
        self.assertEqual(self.rows[1]["candidate"], "")

    def test_nearby_turn(self):
        self.turns.extend([turn(1, "잠시만요", "나인"), turn(2, "산정 근거가 궁금합니다")])
        self.rows = self.rows[:1] + [cue(1, "산정 근거가 궁금한데요")]
        row = self.run_context()
        self.assertEqual((row["minute_index"], row["turnId"]), (2, "2"))

    def test_exclusions(self):
        for reason in ("overlap", "time_conflict", "silence", "mixed", "acknowledgement"):
            self.rows[1]["reason"] = reason
            self.assertFalse(self.run_context()["candidate"])
        for text in ("네 맞습니다.", " ", "다른 사업입니다"):
            self.rows[1] = cue(1, text)
            self.assertFalse(self.run_context()["candidate"])
        self.rows[1] = dict(cue(1, "다시 검토해서"), speaker="미확인")
        self.assertFalse(self.run_context()["candidate"])

    def test_conflict_and_roster(self):
        self.assertFalse(recover(self.rows, self.turns, set(), [])[1]["candidate"])
        self.turns.append(turn(1, "다른 질문입니다", "나인"))
        self.rows.append(cue(3, "다른 질문입니다", 1, "나인"))
        self.assertFalse(self.run_context()["candidate"])

    def test_mixed_text_and_time(self):
        self.turns.append(turn(1, "저기 잠시만요", "나인"))
        self.rows[1]["text"] += " 저기 잠시만요"
        self.assertFalse(self.run_context()["candidate"])
        self.rows[1] = cue(1, "다시 검토해서")
        self.turns[0]["end"] = 1
        self.assertFalse(self.run_context()["candidate"])

    def test_plate_only_supports_anchor(self):
        plates = [dict(seconds=.5, name="가인")]
        self.assertIn("명패", self.run_context(plates)["evidence"])
        self.assertNotIn("명패", self.run_context([dict(seconds=1.5, name="가인")])["evidence"])
        self.rows = self.rows[1:2]
        self.assertFalse(recover(self.rows, self.turns, {"가인"}, plates)[0]["candidate"])


if __name__ == "__main__":
    unittest.main()
