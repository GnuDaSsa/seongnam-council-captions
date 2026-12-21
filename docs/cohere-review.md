# 성남시의회 자막 전사와 화자분리 검토

2026-12-21 · 기준 소스 [5d2e0ba](https://github.com/GnuDaSsa/seongnam-council-captions/commit/5d2e0ba63a8e00c0d70db5559ddc335796443887)

## 적용 범위

[성남 예산 MCP](https://github.com/GnuDaSsa/seongnam-budget-mcp/commit/9689415b2106464258e9df82ccd698116ff5fd2c)는 공개 원문 검색을 담당한다. 자막 초안의 금액과 이름을 예산 근거로 자동 등록하지 않는다. 실험 도구는 의회 자막의 별도 검토 단계에서만 실행한다.

- 현재 PC 전사 서버는 [Whisper Small](../tools/whisper_sync_server.py)을 CPU int8, 3스레드로 실행한다. 요청당 최대 12.5초이며 실패하면 브라우저 전사 경로가 있다.
- [공유 전사](../tools/shared_stt.py)의 CAM++ 기능은 같은 회의에서 기존 자막에 음성 근거를 더한다. 로컬 전사 서버는 이 기능을 호출하지 않는다. 이번 PC의 기본 탐색 위치에서는 해당 모델을 찾지 못했다.
- [Transcribe 2와 Nano](https://docs.cohere.com/docs/transcribe)는 각각 20억·4.5억 매개변수이며 한국어와 단어 시각을 지원한다. 화자분리와 사용자 사전은 지원하지 않는다. 다국어 평균 오류율이나 GPU 처리량으로 이 PC의 한국어 정확도와 지연을 예측하기 어렵다.

## 같은 녹화로 비교하는 방법

2026-12-15 예산결산특별위원회 중계 2895, 16시 13분 녹화의 처음 30초를 쓴다. 파일 SHA-256은 6276c33b10998d6fbe080126eb6b7be76ee97f2f29a2879da3cc5c5a2d0b8fb3이다. 방송 시각과 녹화 시작점은 구분한다.

1. faster_whisper.audio.decode_audio로 16 kHz 모노로 변환한 첫 480000개 표본을 little-endian float32로 저장한다.
2. 같은 PCM을 10초씩 세 구간으로 잘라 기존 서버의 transcribe와 아래 도구에 각각 넣는다. 비교 도구에는 30초 파일 한 개를 넣으면 자동으로 자른다. 모델 로딩, 파일 디코딩, 재생 버퍼와 화면 표시 시간은 제외한다.
3. [Nano 체크포인트](https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano/tree/d99838e261282b5198596c33d7a106ca66230ff0)는 Transformers 5.27.1에서 한국어 verbatim으로 실행한다. 오디오와 모델은 저장소 밖에 둔다.

~~~text
python -B -X utf8 tools/review_cohere_local.py MODEL_DIR clip.f32
python -B -X utf8 tools/review_cohere_local.py MODEL_DIR clip.f32 --words
python -B -X utf8 tools/review_speaker_words.py transcript.json turns.json
~~~

두 번째 명령의 표준 출력을 UTF-8 JSON으로 저장하면 세 번째 명령의 첫 입력으로 쓸 수 있다. 단어 시각에는 PyTorch와 호환되는 torchaudio가 필요하다. [Cohere API](https://docs.cohere.com/reference/create-audio-transcription) 형식은 response_format=verbose_json, timestamp_granularities[]=word, language=ko, transcript_mode=verbatim이다. 로컬 도구에는 API 호출이 없다.

## 발언이 바뀌는 지점

[pyannote Community-1](https://huggingface.co/pyannote/speaker-diarization-community-1)은 사용 조건 동의와 모델 준비 후 로컬 추론이 가능하다. 우선 녹화 전체를 한 번에 분리한다. 겹친 발언을 확인할 수 있도록 일반 speaker_diarization 구간을 사용한다. 화자를 하나씩만 남기는 exclusive 결과는 겹침 검증에 쓰지 않는다.

~~~json
{"words":[{"word":"네","start":1.1,"end":1.4}]}
~~~
~~~json
{"speaker_diarization":[{"speaker":"SPEAKER_00","start":1.0,"end":1.5}]}
~~~

- 두 파일은 같은 녹화 시작점과 초 단위를 써야 한다. 도구는 녹화 일치 여부를 자동 확인하지 못한다. 서로 다른 조각에서 생성한 S1을 동일 인물로 간주하지 않는다.
- 한 단어의 시간 중 한 화자만 60% 이상 차지하면 S1, S2 순으로 표시한다. 60%는 시험용 기준이다. 두 화자가 걸치는 단어, 동시 발화, 무음, 길이 0은 미확인이다. 전사 본문에 포함된 이름은 그대로 남는다.
- 실시간에서는 음성이 바뀌면 이전 이름을 이어 붙이는 동작부터 보류하는 방안을 시험한다. 명패와 실제 발언자가 다를 수 있다. [발언자 판정 기준](speaker-attribution.md)에 따라 자기소개, 호명 뒤 실제 발언, 영상과 명단을 대조하고 실명은 검토자가 확인한다.
- 같은 화면의 문답, 1초 안팎의 맞장구, 겹침, 숫자와 부서명을 포함한 여러 회의에서 사람이 시각과 정답을 표시해야 한다. 문자 오류율, 금액·단위 일치, 누락된 답변, 화자분리 오류율(DER), 실명 오표시와 미확인 비율, 지연의 95백분위수를 따로 비교한다. 한 회의의 자동 추정 자막은 정답으로 쓰지 않는다.

## 30초 표본에서 관찰한 결과

두 경로 모두 CPU 3스레드에서 한 번씩 실행했다. Nano는 PyTorch 2.13.0+cpu float32, Whisper는 faster-whisper int8이다. 이 수치는 각 경로의 처리 시간으로, 모델 구조만의 효과를 분리하지 않았다.

| 경로 | 0~10초 | 10~20초 | 20~30초 | 합계 | 처리 시간 / 음성 길이 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Whisper Small | 2.278초 | 1.751초 | 1.859초 | 5.888초 | 0.196 |
| Transcribe 2 Nano | 1.301초 | 0.888초 | 1.088초 | 3.277초 | 0.109 |

- Nano의 전사 시간이 이 표본에서 44.3% 짧았다. 첫 구절을 Whisper는 “대산이 자금아치”, Nano는 “예산이 자그마치”로 출력했다. 두 결과 모두 1251억에 해당하는 숫자를 포함했다. 마지막 구간의 기금 관련 문구는 둘 다 불분명했고 끝이 끊겼다. 실제 금액이나 발언의 확정 근거로 쓸 수 없다.
- Nano 가중치의 SHA-256은 4b59b6cec716eb988ac7e2e519293d42c5ddd6c615f58914849508f6d2bedc14로 배포 파일과 일치했다. 20억 매개변수 모델은 실행하지 않았다.
- 이 환경에서 호환되는 torchaudio 2.13.0 배포본을 확보하지 못해 단어 시각은 실측하지 않았다. Community-1 실음성 분리도 미실행이다. 고정 테스트 5개와 추가 합성 비교 500건은 이미 만들어진 두 시간축을 결합하는 로직만 검증한다.
- 현재 권고는 Nano를 녹화 검수용 후보로 두고 실시간 기본값은 유지하는 것이다. 같은 화면에서 화자가 바뀌는 구간과 조각 경계를 넘는 짧은 답변을 별도 검증한 뒤 실시간 적용을 판단한다.
