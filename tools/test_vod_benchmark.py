import unittest
from vod_benchmark import distance, evaluate, inputs, label, FIELDS
from vod_round import separate


class Benchmark(unittest.TestCase):
    def test_only_inference_fields(self):
        example = dict.fromkeys(FIELDS, 'sample')
        result = inputs([dict(example,gold='secret',reference='secret',candidate='secret',
                              status='mixed',turnId='secret')])
        self.assertEqual(result,[example])

    def test_abstention_in_denominator(self):
        rows = [dict(status='single', gold='A', reference='안녕', text='안녕'),
                dict(status='single', gold='B', reference='', text='x'),
                dict(status='unknown', gold='', reference='', text='100원')]
        scores=evaluate(rows,[dict(candidate=c,text=t) for c,t in [('A','안녕'),('','x'),('C','10원')]])
        self.assertEqual(scores['accuracy'],.5)
        self.assertEqual(scores['unsupported'],1)
        self.assertEqual(scores['numberChanges'],1)
        self.assertEqual(distance('성남시','성남'),1)

    def test_overlap_guard(self):
        a=dict(clip='left',meetingId='A',start=1,end=4)
        with self.assertRaises(ValueError):
            separate([a],[dict(a,clip='right',start=3,end=6)])
        separate([a],[dict(a,clip='right',start=4,end=6)])

    def test_gold_missing_rejected(self):
        with self.assertRaises(ValueError):
            label([dict(clip='x',start=1)],[])


if __name__=='__main__':
    unittest.main()
