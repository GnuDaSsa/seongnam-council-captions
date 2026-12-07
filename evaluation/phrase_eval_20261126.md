# 성남시의회 과거 VOD 문구 교정 평가

2026년 11월 26일, 경제환경위원회 회의 3건의 공식 방송에서 짧은 음성 구간을 잘라 로컬 Chrome의 `Xenova/whisper-small`로 전사했다. 실제 사이트의 `dist/asr/worker.js`를 그대로 실행했다. 위원회명 ‘경제환경위원회’와 코드에 있는 공통 프롬프트만 사용했다. 공식 회의록과 평가 대상 명칭은 전사 뒤 정답을 판정하는 데 사용했다. 입력은 16 kHz 모노 PCM16이다. 연속 입력에서는 같은 회의의 앞선 모델 출력을 이어받으며, 회의가 바뀌면 문맥을 초기화했다.

## 실제 원음 비교

| 구분 | 회의 영상과 입력 구간(초) | 정확한 기관·부서명 | 교정 결과 |
|---|---|---:|---|
| 개발 | [307회 5192](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5192&position=15256) 15256–15268 | 0/1 → 0/1 | ‘산업진흥원회에’를 자동 교정에서 보류했다. |
| 개발 | [313회 5483](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5483&position=1264.5) 1264.5–1299.5, 세 구간 | 1/3 → 3/3 | ‘자원수란과’ 두 곳을 ‘자원순환과’로 고치고 정확한 한 곳을 보존했다. |
| 보류 | [312회 5443](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5443&position=10327) 10327–10356, 두 구간 | 1/2 → 1/2 | 정상 기관명 한 곳을 보존했다. 자기소개의 ‘성남산 지룡화원장’은 그대로 남았다. |
| 후속 보류 | [312회 5443](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5443&position=3107) 3107–3136, 두 구간 | 2/2 → 2/2 | 안건 상정과 과장 호명에 나오는 부서명을 각각 보존했다. |
| 대조 | [307회 5192](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5192&position=14317) 14317–14330 | 1/1 → 1/1 | ‘한국 로봇 산업진흥원으로부터’가 포함된 발언을 보존했다. |
| 대조 | [307회 5192](https://cast.sncouncil.go.kr/vod/vod_view.jsp?pk_vod_no=5192&position=15268) 15268–15285 | 평가 대상 없음 | 기관명이 나오지 않는 감사 선서 발언에는 교정이 없었다. |

후속 보류 구간은 자동 교정 파일을 고정한 뒤 공식 회의록과 안건 시작 시각을 보고 정했다. 두 입력 경계는 3107–3119초와 3119–3136초다. 과장의 자기소개는 이 표본에서 확인되지 않아 집계에 넣지 않았다. 5192번의 한국로봇산업진흥원 발언은 스마트도시과의 공모사업 질의·답변에 있다. 네이티브 모델의 20초 위치 확인 출력은 위 표에 합산하지 않았다. 브라우저에서 채점한 10개 청크 모두 공개 회의 발언을 포함했다. [자원순환과 행정사무처리상황 보고](https://www.sncouncil.go.kr/record/recordView.do?key=e40a5dd014e294452348576954ac8a1932399d7b93bb787a682b729d4cbc6c8e2f852479e08ae01d) · [스마트도시과 공식 회의록](https://www.sncouncil.go.kr/record/recordView.do?key=154da6abb86c98bc19e80675735d0a361ab6553c32665780cee405f86ed54a41ce719a57d1dd566d&memberName=%EC%A1%B0%EC%A0%95%EC%8B%9D)

5192번 첫 구간을 독립 엔진으로 한 번 더 디코딩했다. `faster-whisper` 1.2.1 Small CPU int8, 2스레드, 한국어, beam 2, temperature 0으로 실행했고 프롬프트와 이전 문장, VAD를 사용하지 않았다. 추정 15256.0–15261.6초 세그먼트에서 ‘산업진흥원에 대한’이 공식 회의록과 일치했다. 두 모델의 ‘2021년’은 공식 회의록 ‘2025년도’와 불일치했으며 그대로 두었다. 이 교차 확인은 브라우저 비교 집계에 중복해서 넣지 않았다. [5192번 공식 회의록](https://www.sncouncil.go.kr/record/recordView.do?key=f85657d3a58080ba8ac4eb432fe3d5d64081dbf308a4599eccabeab59fcc2369aa63bacfa0ccc333)

5483번 네이티브 운영 전사의 기존 자료에서도 동일 부서명이 세 곳 모두 ‘자원수란과’로 인식됐다. 브라우저 자동 교정 전후에는 부서명 두 곳만 바뀌었다. 인명, 연도, 법령 조문 등은 이 평가의 점수 범위 밖이다. 표의 숫자는 참조 명칭과 인접 문맥의 일치 횟수이며, 띄어쓰기는 허용한다. 초는 원본 영상 타임코드이며 발화 청크의 입력 경계다. 회의록 발언과 전사 결과를 대조했으며, 음절 시각과 전체 발언은 사람이 축어 채록하지 않았다. [5483번 공식 회의록](https://www.sncouncil.go.kr/record/recordView.do?key=f029c2f06f8a836d3121716a4cb595e6f99b963a31140fc177deaf26e61e66d8ebf3cfcf39b7662b&memberName=%EC%A0%95%EC%97%B0%ED%99%94) · [5443번 공식 회의록](https://www.sncouncil.go.kr/record/recordView.do?key=e40a5dd014e294452348576954ac8a1932399d7b93bb787a682b729d4cbc6c8e2f852479e08ae01d)

사용자가 제보한 ‘산업 진웅원’은 이 실측에서 그대로 나오지 않았다. 공식 회의록의 문장에 해당 철자를 넣은 합성 사례는 0/1에서 1/1이 됐다. 비슷한 다른 기관인 ‘한국로봇산업진웅원’을 넣은 합성 대조 문장은 그대로였다. 두 사례는 위 실제 음성 집계와 분리했다.

## 재현

```powershell
node evaluation/phrase_score.cjs
$phraseAudio = Join-Path $env:LOCALAPPDATA 'SeongnamCouncilDesk'
python -B evaluation/phrase_browser.py evaluation/phrase_cases.json --wav-root $phraseAudio
python -B evaluation/phrase_browser.py evaluation/phrase_cases.json --wav-root $phraseAudio --batch followup
```

첫 명령은 저장된 원문에 실제 사이트의 `korean-corrections.js`를 적용하고 구간별 원문·교정문·명칭 일치를 출력한다. 뒤의 두 명령은 같은 PCM을 다시 디코딩한다. Playwright와 Chrome, 로컬 프리뷰가 준비된 환경에서 실행한다. 프리뷰 기본 주소는 `http://127.0.0.1:4190`이며 다른 루프백 주소는 `--origin`으로 지정한다. 재실행에서는 모델과 Worker의 해시가 같은지 확인한다. 브라우저 오디오 재생 화면이나 네트워크 지연은 이 평가에서 측정하지 않았다.

음성은 저장소 밖에 보관했다. [평가 데이터](phrase_cases.json)의 `meetings`에 있는 `playlist`, `wavStart`, `wavDuration`, `localWav`에 맞춰 다시 추출할 수 있다. 후속 녹음의 시각과 경로는 각 청크의 `recording`에 있다.

```text
ffmpeg -nostdin -ss WAV_START -i "PLAYLIST_URL" -t WAV_DURATION -vn -ac 1 -ar 16000 -c:a pcm_s16le -n "LOCAL_WAV"
```

평가 데이터에 전체 WAV와 각 청크 PCM의 SHA-256, 전사 모델 리비전, ASR Worker 해시 및 보류 비교에 적용한 교정 파일 해시를 기록했다.
