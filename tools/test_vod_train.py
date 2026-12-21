import unittest
from vod_train import train, predict

class VodTrainTest(unittest.TestCase):
    def test_held_out_and_no_gold_leak(self):
        model = train([dict(meetingId='m', clip='a', embedding=[1, 0], gold='김가 의원', text='원문', reference='정답')])
        row = dict(meetingId='m', clip='b', speaker='S1', embedding=[1, 0], text='원문', gold='틀림', reference='틀림')
        self.assertEqual(predict(model, [row]), [{'candidate':'김가', 'text':'원문'}])
        self.assertEqual(predict(model, [dict(row, meetingId='other')])[0]['candidate'], '')
        self.assertEqual(predict(model, [dict(row, clip='a')])[0]['candidate'], '')

    def test_visible_requires_acoustic_and_text(self):
        model = train([dict(meetingId='m', clip='a', embedding=[1, 0], gold='이나다')])
        base = dict(meetingId='m', clip='b', speaker='S1', visible='이나다 위원장', text='네')
        self.assertEqual(predict(model, [base])[0]['candidate'], '')
        self.assertEqual(predict(model, [dict(base, embedding=[1, 0])])[0]['candidate'], '이나다')
        self.assertEqual(predict(model, [dict(base, embedding=[1, 0], text='...')])[0]['candidate'], '')
        self.assertEqual(predict(model, [dict(base, embedding=[1, 0], visible='박가 의원')])[0]['candidate'], '')

    def test_mixed_group_abstains(self):
        model = train([dict(meetingId='m', clip='a', embedding=[1, 0], gold='이나다')])
        rows = [dict(meetingId='m', clip='b', speaker='S1', embedding=v, text='네') for v in ([1, 0], [0, 1])]
        self.assertTrue(all(not x['candidate'] for x in predict(model, rows)))

    def test_conservative_repeated_word_correction(self):
        model = train([{'text':'그레서 김가 100원', 'reference':'그래서 김가 100원'}] * 3)
        self.assertEqual(predict(model, [{'text':'그레서 박가 300원'}])[0]['text'], '그래서 박가 300원')
        self.assertEqual(predict(model, [{'text':'김가 100원'}])[0]['text'], '김가 100원')
        model = train([{'text':'그레서', 'reference':'그래서'}])
        self.assertEqual(predict(model, [{'text':'그레서'}])[0]['text'], '그레서')

if __name__ == '__main__':
    unittest.main()
