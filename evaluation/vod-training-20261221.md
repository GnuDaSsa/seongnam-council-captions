# 성남시의회 과거 영상 발언자·자막 검증

2026-12-21 • [경제환경위원회 5483](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5483)와 [행정교육위원회 5481](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5481)

## 결과

[집계 파일](vod-training-20261221.json) 기준으로 기존 5개와 신규 6개 녹화에서 199개 구간을 조사했다. 회의록상 단독 화자 158개, 복합 7개, 불확실 22개, 전사 없음 12개다. 단독 화자에서 보류도 실패로 계산했다. 95%는 151건 이상의 정답이 필요하다.

| 조건 | 정답 | 보류 | 정답률 | 채점 제외 구간에 이름이 붙은 건수 |
|---|---:|---:|---:|---:|
| 대상 파일을 제외한 음성 학습·자기소개·명부 |119|39|75.32%|8|
| 위 결과에 같은 회의록의 문구 후보 우선 적용 |140|18|88.61%|8|

두 번째는 회의록을 입력과 정답 양쪽에 쓴 검수 실험이다. 첫 번째도 같은 회의의 다른 시각 자료를 학습에 썼으며 일부는 평가 구간 이후의 발언이다. 두 결과 모두 개발 자료의 파일별 교차검증이다. 다른 회의나 실시간 성능으로 일반화하지 않는다. 69구간 2,899자의 공백·문장부호 제외 회의록 대비 문자 오류는 106개(3.66%)에서 97개(3.35%)로 감소했다. 필터가 아라비아 숫자열을 바꾼 사례는 없었다. 속기록의 문장 정리와 전사 오류는 완전히 분리되지 않으며 음성 전체를 청취해 확정한 정답은 아니다.

## 반복 실험

- 직전 91구간은 개발용으로 사용했다. 정답 이름은 회의록 발언 ID에서 읽고 채점용 필드는 추론 입력에서 제외했다. 초기 학습은 43/79, 자기소개와 자막 교정 보완 후 56/79였다.
- 첫 신규 두 파일은 16/27, 다음 두 파일은 4/32였다. 이후 이 구간은 보정 자료로 전환했다. 새 실험과 구간이 겹쳐 합산하지 않는다.
- 2088.420초부터 분할 화면의 반복 명패 때문에 과장 답변에 위원 이름을 붙인 7건을 발견했다. 명패 단독 지정 기능을 제거하고 긴 발언의 음성 일관성과 개별 이탈 검사를 적용했다. 같은 파일은 1/9에서 8/9로 개선됐다. 같은 시험 파일을 다시 사용한 진단이다.
- 마지막으로 따로 남긴 2194.859초부터의 15개 구간에서 예측을 먼저 저장하고 채점했다. 단독 화자 11건 정답, 불확실 구간에 이름 표시 1건, 문자 오류 13/345로 교정 전후 동일했다. 예측 SHA-256은 4f69b8df3b2e3bdfa3225bb8ca6601e4bb769c295f07a340c8655e86de47a91d다. 같은 회의의 소수 발언이므로 95% 달성의 근거로 충분하지 않다.

## 재검증

정답 파일은 vod-gold-v1.json과 vod-gold-trial1.json부터 vod-gold-trial4.json까지다. clip은 VOD 번호와 시작 초를 결합한 파일명이다. 입력 폴더에는 같은 이름의 전사 JSON과 WAV 또는 TS가 필요하다. 영상·음성·특징 벡터는 Git에 저장하지 않는다. 녹화와 모델은 로컬에 두고 [실행 환경](../docs/vod-cohere.md)을 사용한다.

~~~text
python tools/vod_crosscheck.py --dev DEV_DIR --emb CAM_ONNX --work WORK_DIR --output NEW_JSON
python tools/vod_round.py --dev DEV_DIR --emb CAM_ONNX --calibrate trial1 evaluation/vod-gold-trial1.json --calibrate trial2 evaluation/vod-gold-trial2.json --calibrate trial3 evaluation/vod-gold-trial3.json --trial trial4 --predictions NEW_FROZEN_JSON
python tools/vod_score.py trial4 evaluation/vod-gold-trial4.json NEW_FROZEN_JSON
~~~

작업 디렉터리에는 trial1~trial4 폴더가 있다. 훈련은 같은 회의의 다른 구간에서 CAM++ 특징을 모아 화자별 비교 기준을 만들고, 신뢰도와 후보 간 차이를 조정한다. Cohere 가중치는 변경하지 않았다. 새 동작은 실험 경로에만 적용했다.
