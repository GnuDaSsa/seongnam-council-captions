import unittest
from vod_caption_filter import suggest


class CaptionRules(unittest.TestCase):
    def test_context(self):
        self.assertEqual(suggest("자작을 정돈해 주시기 바랍니다."), "좌석을 정돈해 주시기 바랍니다.")
        self.assertEqual(suggest("심사할 안건 안건과 일정"), "심사할 안건과 일정")
        self.assertEqual(suggest("거점 배수출 시설 3개"), "거점 배출 시설 3개")

    def test_do_not_touch(self):
        for text in ["법률상 정의", "개회식", "조례 계정에 500만 원", "김 의원님이 아니라 박 의원님",
                     "정의 시간은 충분합니다.", "제9조제6항", "회계 계정에 담아야 합니다."]:
            self.assertEqual(suggest(text), text)
