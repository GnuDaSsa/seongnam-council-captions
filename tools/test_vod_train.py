import unittest
from vod_train import train, predict, predict_refined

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
        self.assertEqual(predict(model, [dict(base, embedding=[1, 0], visible='박가 의원')])[0]['candidate'], '\uc774\ub098\ub2e4')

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

    def test_self_intro_and_plate_seeds(self):
        m = train([])
        common = dict(meetingId='m', clip='c', speaker='S1', embedding=[1, 0])
        intro = dict(common, text='교통과장 김가나입니다.')
        other = dict(common, text='네')
        self.assertEqual([x['candidate'] for x in predict(m, [intro, other])], ['김가나']*2)
        called = dict(common, text='교통과장 김가나님 나와주세요')
        self.assertEqual(predict(m, [called, other])[0]['candidate'], '')
        plate = dict(common, text='네', visible='김가나 과장')
        self.assertEqual(predict(m, [dict(plate, start=0, end=1), dict(plate, start=2, end=3)])[0]['candidate'], '')
        self.assertEqual(predict(m, [dict(plate, speaker='미확인')]*2)[0]['candidate'], '')
        self.assertEqual(predict(m, [plate, dict(plate, embedding=[0, 1])])[0]['candidate'], '')

    def test_roster_invitation_and_narrow_caption_fixes(self):
        model = train([])
        chair = dict(meetingId='m', clip='c', speaker='S1', start=0, end=3,
                     text='김가나 의원님 질의해 주시기 바랍니다.', members=['김가나', '박다라'])
        turn = dict(meetingId='m', clip='c', speaker='S2', start=4, end=8,
                    text='예 저는 이 사업에 대해서 질문을 드리겠습니다', members=chair['members'])
        self.assertEqual(predict(model, [chair, turn])[1]['candidate'], '김가나')
        self.assertEqual(predict(model, [dict(chair, text='가나 의원님 질의해 주시기 바랍니다.'), turn])[1]['candidate'], '김가나')
        ambiguous = ['김가나', '박가나']
        self.assertEqual(predict(model, [dict(chair, text='가나 의원님 질의해 주시기 바랍니다.'), dict(turn, members=ambiguous)])[1]['candidate'], '')
        self.assertEqual(predict(model, [dict(chair, text='김가나 의원님이 질의했습니다.'), turn])[1]['candidate'], '')
        text='지리하실 의원님 종양제 봉투 100원은 아닙니다'
        expected='질의하실 의원님 종량제 봉투 100원은 아닙니다'
        self.assertEqual(predict(model, [{'text':text}])[0]['text'], expected)

    def test_refined_per_utterance_strong_match_and_guards(self):
        model = train([dict(meetingId='m', clip='a', embedding=[1, 0], gold='\uae40\uac00'),
                       dict(meetingId='m', clip='a', embedding=[0, 1], gold='\ubc15\ub098')])
        row = dict(meetingId='m', clip='b', speaker='S1', start=0, end=5,
                   embedding=[1, 0], text='\uc774 \uc0ac\uc5c5\uc5d0 \ub300\ud558\uc5ec \uad6c\uccb4\uc801\uc73c\ub85c \uc9c8\ubb38\ud558\uaca0\uc2b5\ub2c8\ub2e4')
        bad = dict(row, start=6, end=11, embedding=[-1, 0], text='\uc774 \uc0ac\uc5c5\uc758 \uad6c\uccb4\uc801\uc778 \ub0b4\uc6a9\uc744 \uc124\uba85\ud574 \uc8fc\uc138\uc694')
        self.assertEqual(predict(model, [row, bad])[0]['candidate'], '')
        self.assertEqual(predict_refined(model, [row, bad])[0]['candidate'], '\uae40\uac00')
        for patch in ({'speaker':'\ubbf8\ud655\uc778'}, {'text':''}, {'overlap':True}, {'embedding':[0.7,0.7]}):
            self.assertEqual(predict_refined(model, [dict(row, **patch), bad])[0]['candidate'], '')
        competing = dict(bad, embedding=[0, 1])
        self.assertTrue(all(not x['candidate'] for x in predict_refined(model, [row, competing])))

    def test_plates_never_assign_and_robust_acoustic_vote(self):
        model = train([dict(meetingId='m', clip='a', embedding=[1, 0], gold='\uc7a5\uac00'),
                       dict(meetingId='m', clip='a', embedding=[0, 1], gold='\uc11c\ub098')])
        base = dict(meetingId='m', clip='b', speaker='S1', text='\uc5c5\ubb34 \ud604\ud669\uc5d0 \ub300\ud574 \uc0c1\uc138\ud788 \uc124\uba85\ub4dc\ub9ac\uaca0\uc2b5\ub2c8\ub2e4', visible='\uc11c\ub098', start=0, end=4)
        rows = [dict(base, embedding=[1,0], start=i*5, end=i*5+4) for i in range(3)] + [dict(base, embedding=[-1,0], start=15, end=19)]
        result = predict(model, rows)
        self.assertEqual([r['candidate'] for r in result], ['\uc7a5\uac00']*3 + [''])
        self.assertTrue(all(not r['candidate'] for r in predict(train([]), rows)))
        self.assertEqual(predict_refined(model, rows, floor=.8, margin=.12)[0]['candidate'], '\uc7a5\uac00')

if __name__ == '__main__':
    unittest.main()
