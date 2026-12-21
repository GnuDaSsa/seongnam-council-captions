import unittest

from vod_match import match_turns


def cues(*texts):
    return [dict(start=i * 2, end=i * 2 + 1, speaker="S1", text=t)
            for i, t in enumerate(texts)]


def minutes(*texts):
    return [dict(speaker=f"후보{i}", text=t) for i, t in enumerate(texts)]


A = "도서관 증축 사업비를 설명해 주십시오."
B = "설계 변경으로 공사 기간이 늘어났습니다."


class TestVodMatch(unittest.TestCase):
    def test_long_paragraph_multiple_cues_no_identity_propagation(self):
        src = cues(A, B, "네", A)
        rows = match_turns(src, minutes("서론" * 300 + A, B))
        self.assertEqual([r["candidate"] for r in rows], ["후보0", "후보1", "", ""])
        self.assertEqual(rows[-1]["reason"], "out_of_order")
        self.assertTrue(all(r["speaker"] == "S1" for r in rows))
        self.assertNotIn("candidate", src[0])

    def test_adjacent_fragments(self):
        src = cues("도서관 증축", "사업비를 설명해", "주십시오", B)
        rows = match_turns(src, minutes(A + B))
        self.assertEqual([r["minute_index"] for r in rows], [0, 0, None, 0])
        src[0]["speaker"] = "미확인"
        self.assertEqual([r["candidate"] for r in match_turns(src, minutes(A))[:2]], ["", ""])
        src[0]["speaker"] = "S1"
        src[1]["start"] = 2.6
        self.assertEqual(match_turns(src, minutes(A))[0]["candidate"], "")

    def test_acknowledgement_always_held(self):
        answer = "네, 잘 알겠습니다."
        rows = match_turns(cues(answer, B), minutes(answer + B))
        self.assertEqual([r["candidate"] for r in rows], ["", "후보0"])

    def test_duplicates_and_near_tie(self):
        for data in [minutes(A, A), minutes(A + A), minutes(A, A.replace("증축", "건축"))]:
            row = match_turns(cues(A), data)[0]
            self.assertEqual(row["reason"], "ambiguous")
            self.assertIsNone(row["minute_index"])

    def test_error_and_unrelated(self):
        rows = match_turns(cues(A.replace("사업비", "사업이"), B), minutes(A))
        self.assertEqual(rows[0]["reason"], "approximate")
        self.assertEqual(rows[1]["candidate"], "")
        self.assertTrue(all(0 <= r["score"] <= 1 for r in rows))

    def test_same_turn_reverse_and_repeat(self):
        rows = match_turns(cues(B, A, B), minutes(A + B))
        self.assertEqual([r["candidate"] for r in rows], ["후보0", "", ""])

    def test_empty_or_unidentified(self):
        self.assertEqual(match_turns([], []), [])
        for data in ([], [{"text": A, "speaker": "미확인"}]):
            self.assertEqual(match_turns(cues(A), data)[0]["candidate"], "")


if __name__ == "__main__":
    unittest.main()
