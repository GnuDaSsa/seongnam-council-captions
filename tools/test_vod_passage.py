import unittest
from vod_passage import reconcile


class TestPassage(unittest.TestCase):
    def setUp(self):
        self.turns=[dict(name='가',text='먼저 제안 설명 부탁드립니다.'),
                    dict(name='나',text='이 법안의 제안 설명을 드리겠습니다.'),
                    dict(name='가',text='이상 질의를 마치겠습니다.')]
        self.rows=[dict(text=t['text'],start=i*2,end=i*2+1,minute_index=i,candidate=t['name'],
                        speaker='S'+str(i),reason='exact') for i,t in enumerate(self.turns)]
        self.rows[1].update(text='이 법안의 제안 설명',candidate='',minute_index=None,reason='weak')
        self.voice=[dict(candidate='') for _ in self.rows]

    def test_overlap_is_not_full_assignment(self):
        self.rows[1].update(reason='overlap',speaker='미확인')
        result=reconcile(self.rows,self.turns,self.voice)[1]
        self.assertEqual(result['candidate'],'')
        self.assertEqual(result['phrase'],1)

    def test_check_voice_and_time(self):
        self.assertEqual(reconcile(self.rows,self.turns,self.voice)[1]['candidate'],'나')
        self.rows[1].update(reason='time_conflict')
        self.assertFalse(reconcile(self.rows,self.turns,self.voice)[1]['candidate'])

    def test_mixed_and_unreliable(self):
        self.rows[1].update(text='먼저 제안 설명 부탁드립니다. 이 법안의 제안 설명을 드리겠습니다.')
        self.voice[1]['candidate']='가'
        self.assertFalse(reconcile(self.rows,self.turns,self.voice)[1]['candidate'])
        self.rows[1].update(text='네.',reason='acknowledgement')
        self.assertFalse(reconcile(self.rows,self.turns,self.voice)[1]['candidate'])
