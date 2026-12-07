# 영상회의록 보관함 운영

보관함은 서비스 공개일인 2026년 11월 25일 이후 개최된 회의 중 성남시의회 인터넷방송에 게시된 다시보기 영상을 대상으로 한다. 공식 영상 목록에서 본회의와 상임·특별위원회 분류를 읽고, 등록일과 영상 페이지의 실제 회의일을 확인한다. 한 회의의 영상이 나뉘어 올라오면 영상 ID마다 보관한다. [성남시의회 인터넷방송](https://cast.sncouncil.go.kr/vod/simple_vod_list.jsp)

공식 공개 회의록은 회기, 날짜, 회의체, 차수와 영상 ID의 연결을 확인한 뒤 반영한다. 같은 회의를 여러 영상으로 나눠 게시한 경우 자동 연결을 보류한다. 영상에 공식 본문이 일부만 실려 있으면 공개 범위를 표시하고 음성 전사 작업을 계속한다. 공식 문서에 발언별 영상 시각이 없는 경우 시간을 넣지 않는다. [성남시의회 최근회의록](https://www.sncouncil.go.kr/kr/assembly/late.do)

공식 영상과 대응이 확인된 생중계 자막은 수집 시각과 확인된 중단을 표시한 초안으로 제공한다. 영상 전체 자동 전사 또는 공식 회의록을 추가해도 먼저 만들어 둔 생중계 자막을 내려받을 수 있다. 자동 전사본에는 원본 재생 위치를 표시한다. 확인되지 않은 발언자는 미확인으로 표기하고, 근거가 있는 이름·직책은 후보로 남긴다. 본문에는 발언 구간마다 한 줄을 쓰고, 원음 확인 표시와 표기 교정 이력은 뒤에 모아 둔다.

GitHub Actions의 `Public council VOD archive`는 한국시간 08:00에 공식 목록과 회의록을 갱신한다. 추가 실행은 처리 대기 중인 영상의 음성 전사를 이어간다. 기본 실행은 30분 구간을 최대 네 개 처리한다. 수동 실행은 0~8개 구간을 선택할 수 있다. Linux에서 한국어 Whisper large-v3를 사용하며 이미 완료한 구간은 다음 실행에서 이어간다. [고정 음성 모델](https://huggingface.co/Systran/faster-whisper-large-v3/tree/edaa852ec7e145841d8ffdb056a99866b5f0a478)

워크플로는 `caption-quality-log` 브랜치의 `vod-archive/catalog.json`과 `vod-archive/files/`를 갱신한다. 사이트는 이 목록에서 회의별 TXT·HWPX를 제공한다. 파일명에는 문서 본문의 SHA-256 해시가 들어간다. 원격 목록을 불러올 수 없을 때는 배포에 포함한 `dist/data/vod-archive.json`과 그 문서를 표시한다.

공식 자료만 확인하거나 이미 생성한 보관본을 검증하려면 Python 3.12, `beautifulsoup4`, Node.js 24 환경에서 실행한다.

~~~powershell
python tools/vod_archive.py --state .work/vod-archive-run
python tools/vod_archive.py --state .work/vod-archive-run --verify
python -m unittest discover -s tools -p 'test_vod_archive.py'
~~~

Windows에서는 새로운 작업 폴더를 사용한다. 자동 음성 전사와 기존 보관 목록의 교체 작업은 Linux 작업자에서 처리한다.
