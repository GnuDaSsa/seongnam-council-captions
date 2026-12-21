# 과거 영상에서 발언과 회의록 대조하기

PC에 저장된 영상을 분석한다. 공개 서버와 공식 회의록을 수정하지 않는다. 로컬에서 만든 index.html을 열면 구간별로 녹음, 전사, 회의록 후보를 확인할 수 있다. 음성군 번호는 파일 안의 10분 처리 구간마다 다시 시작한다.

## 실행

Python 3.11, PyTorch 2.13.0 CPU, Transformers 5.27.1, NumPy, av 18.1.1, sherpa-onnx 2.0.4 환경에서 확인했다. [Cohere Nano](cohere-review.md)의 로컬 모델 디렉터리와 [sherpa-onnx 공식 예시](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html)의 pyannote segmentation 3.0, [CAM++](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speaker-recongition-models) 파일을 사용한다.

| 파일 | SHA-256 |
| --- | --- |
| sherpa-onnx-pyannote-segmentation-3-0/model.onnx | 220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079 |
| 3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx | 53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b |

~~~text
python -B -X utf8 tools/vod_review_picker.py --model MODEL_DIR --seg SEGMENTATION_ONNX --emb CAM_ONNX
python -B -X utf8 tools/vod_cohere.py --model MODEL_DIR --seg SEGMENTATION_ONNX --emb CAM_ONNX --out NEW_DIR --clip 5483 1800 excerpt.wav
~~~

첫 명령은 파일 선택창을 연다. 두 번째는 회의 번호, 원본 영상에서의 시작 위치(초), 파일 경로를 받는다. 여러 파일은 --clip 옵션을 반복한다. 전체 영상은 시작 위치 0을 사용한다. 녹화가 원본과 같은 순서로 연속된 경우에만 영상 위치가 유효하다. 다른 회의 파일을 선택했는지 자동으로 판별하지 못한다. 지원 입력은 WAV, MP4, M4A, TS, MP3, MKV, WebM의 첫 음성 트랙이다. 음성, 모델, 생성물은 저장소 밖에 둔다.

## 판정

- 16 kHz 모노에서 pyannote가 발언 구간을 검출하고 CAM++ 임베딩을 군집화한다. 추정 화자 수를 고정하지 않는다. 음성군이 바뀌면 전사 입력을 나눈다. 같은 음성군은 0.35초 이내의 공백을 잇고 23초 초과 발언은 작은 에너지 지점에서 나눈다. 구간 시각은 음성 검출 결과다. 단어별 시각은 사용하지 않는다.
- Cohere Transcribe 2 Nano 한국어 verbatim으로 전사한다. 0.35초 미만은 전사를 생략한다. 겹침 구간은 이름을 붙이지 않는다. 동시 발화의 목소리를 각각 복원하지 않는다.
- dist/data/vod-transcripts의 해당 회의 발언을 정규화한 뒤 부분 문구와 순서를 대조한다. 10자 이상 유사도 0.86 이상, 경쟁 후보와 차이 0.10 초과를 요구한다. 5~9자는 같은 음성군에서 인접한 고유 문구와 연속 일치하는 경우만 허용한다. 짧은 맞장구, 시간 충돌, 역순은 보류한다. 음성군만으로 다른 구간에 이름을 전파하지 않는다.
- 구간마다 후보를 확인하고 원음과 회의록을 비교한다. 특히 여러 사람이 끼어드는 부분과 금액은 직접 확인한다. 인접한 두 일치 구간 사이에 빠진 회의록은 펼쳐 볼 수 있다.

## 2026-12-21 검증

[기존 대조 기록](../evaluation/20261125_comparison.md)과 [영상 근거](../evaluation/20261125_speaker_video.md)를 참고했다. 10월 7일 두 회의에서 총 550초를 확인했다.

| VOD | 영상 위치 | 음성 구간 | 이름 후보 | 보류 |
| --- | --- | ---: | ---: | ---: |
| [5481 행정교육위](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5481&position=0) | 00:00~02:00 | 12 | 11 | 1 |
| [5483 경제환경위](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5483&position=0) | 00:00~02:00 | 27 | 17 | 10 |
| 5483 | 20:00~22:00 | 17 | 12 | 5 |
| 5483 | 25:00~26:40 | 6 | 5 | 1 |
| 5483 | 30:00~31:30 | 29 | 10 | 19 |

5483의 1872.155초 후보는 회의록 0172 및 당시 화면 명패와 일치했다. 1874~1881초 부근에 여러 발언이 한 전사에 섞여 이름을 보류했다. 5481 첫 120초는 재처리 JSON이 동일했다. 후보 55개는 정확도 측정값이 아니다. 전체 회의 장시간 처리, 다른 회의의 오류율과 경계에 걸친 단어 누락은 추가 검증 대상이다.

~~~text
python -B tools/test_vod_match.py
python -B tools/test_vod_cohere.py
~~~
