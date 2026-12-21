import unittest
from vod_cohere import compare, reference
from vod_plate import directory
from vod_attribution import attribute
from vod_match import match_turns


def cue(time, speaker, text):
    return dict(start=time, end=time+1, speaker=speaker, text=text)


class Attribution(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ref = reference('5483')[1]

    def test_chair_calls_two_people(self):
        rows = [cue(1251, 'S1', self.ref['turns'][116]['text'][-65:]),
                cue(1260, 'S2', '백진규 의원님 수고하셨습니다. 자리 앉아 주시기 바랍니다.'),
                cue(1264, 'S2', '다음은'), cue(1266, 'S2', '장미란 장미라.'),
                cue(1268, 'S2', '자원순환과장님 나오셔서 집행부 의견을 말씀해 주시기 바랍니다.')]
        out = compare(rows, self.ref, [])
        self.assertEqual([r['candidate'] for r in out], ['의원 백진규']+['위원장 안광환']*4)
        rows[3]['speaker'] = 'S3'
        self.assertFalse(compare(rows, self.ref, [])[3]['candidate'])

    def test_short_adjacent(self):
        out = compare([cue(91,'S1','이번'), cue(93,'S1','제313회 제1차 정례회 경제환경위원회 진행은')],
                      self.ref, [])
        self.assertEqual(out[0]['candidate'], '위원장 안광환')

    def test_no_cross_meeting_plate(self):
        row = cue(1872,'S5','버리세요 하는 업소가 있을까요?')
        plate = dict(meetingId='5481', name='정연화', seconds=1872.3)
        self.assertNotIn('visible', compare([row], self.ref, [plate])[0])
        plate.update(meetingId='5483')
        self.assertTrue(compare([row], self.ref, [plate])[0]['plateMatch'])
        plate.update(name='정봉규')
        result = compare([row], self.ref, [plate])[0]
        self.assertNotIn('plateMatch',result)
        self.assertEqual(result['candidate'], '위원 정연화')

    def test_mixed_is_only_a_phrase(self):
        rows = [cue(1872,'S5','버리세요 하는 업소가 있을까요?'),
                cue(1874,'S6','의원님, 제가 보충 설명을 드리면요. 일단.'),
                cue(1879,'S7','여기까지니까요. 네, 알겠습니다.'),
                cue(1884,'S4','정봉규 위원님 먼저 질의하는 걸로 할게요.')]
        out = compare(rows,self.ref,[])
        self.assertEqual([r['candidate'] for r in out[1:3]],['',''])
        self.assertEqual([r['phrases'][0]['name'] for r in out[1:3]], ['장미라','정연화'])

    def test_duplicate_voices_and_silence(self):
        rows = [cue(1800,'S1',self.ref['turns'][160]['text']),
                cue(1805,'S2','안 봐도 돼'), cue(1807,'S2',''),
                cue(1810,'S3',self.ref['turns'][165]['text'])]
        out = compare(rows, self.ref, [dict(meetingId='5483',name='정연화',seconds=1805)])
        self.assertFalse(any(r['candidate'] or r.get('phrases') for r in out[1:3]))

    def test_boundary(self):
        text = self.ref['turns'][123]['text'].replace(' ','')
        a,b = text[:90], text[86:176]
        rows = [cue(1,'S1',a),cue(2,'S1',b)]
        turns = [dict(speaker='가',text=text)]
        self.assertEqual(match_turns(rows,turns)[1]['reason'],'boundary')
        rows[1]['speaker']='S2'
        self.assertFalse(match_turns(rows,turns)[1]['candidate'])


if __name__ == '__main__':
    unittest.main()
