# 🦞 OpenClaw Framework — 로컬에서 도는 AI 에이전트 게이트웨이

> **Node.js 에이전트 게이트웨이 + MCP 서버 5개 + 텔레그램 + 웹 대시보드**
> Windows · macOS · Linux | 한 줄 설치 | 단위 110 · 스모크 29

**전시 페이지** · https://openclaw.archives.ai.kr

**KO / EN · 통합 자료 패키지** — 전시 페이지 오른쪽 위 `KO / EN` 토글(`?lang=en`·`localStorage` 유지). 버튼 하나로 안내문·프로젝트 요약(.doc)·MCP 도구 34종·스크립트/CLI·라이브러리 목록(.csv)을 브라우저 안에서 만들어 내려받습니다(외부 전송 0B).

---

## 왜 만들었나

기록관리 업무용 AI를 클라우드 서비스에 맡기면 데이터를 밖으로 보내야 합니다.
그래서 **내 PC 안에서 도는 에이전트 런타임**을 만들었습니다. 게이트웨이 하나가 다섯 개의 MCP 서버를 묶고,
텔레그램·웹 대시보드·CLI가 같은 API를 씁니다. 능력이 필요하면 서버를 하나 더 붙이면 됩니다.

## 무엇이 들어 있나

| 영역 | 내용 |
|---|---|
| 게이트웨이 | `server.js` — 채팅·도구 호출·스트리밍·웹훅 중계 (포트 18789) |
| MCP 서버 | excavation · vision · search · media · data (3001~3005) |
| 문서 자동화 | HWPX 생성·파싱, 수료증·이관·만료 통보, 배포 폴더 출력 |
| 검색·분석 | BM25+ · RRF 하이브리드 검색, 시계열·갭 분석, 논문 초안 |
| 채널 | 텔레그램 봇, 웹 대시보드, `kyle-claw` CLI |
| 운영 | PM2 프로세스 정의, Dockerfile · nginx, 설치 스크립트, 스모크 테스트 |
| 확장 | `skills/`, `hooks/`, `n8n-workflows.json` |

## 실측

| 항목 | 값 |
|---|---|
| 핵심 라이브러리 | 12 (`hwpx` · `retrieval` · `timeline` · `paper` · `streaming` · `db` · `logger` · `platform` · `env` · `api-client` · `records-pipeline` · `safe-path`) |
| MCP 서버 | 5 |
| 자동화 스크립트 | 6 |
| 테스트 | 110 단위 + 29 스모크 |
| 패키지 파일 | 89 |

## 빠른 시작

```bash
# Windows
setup.bat

# macOS / Linux
bash setup.sh

# 설정 — config.json.example을 복사해 값을 채웁니다
cp config.json.example config.json

# 상태 확인 — 6개 서비스 ONLINE
./kyle-claw status

# 대화
./kyle-claw chat "2026년 교육과정 현황 브리핑해줘"
```

브라우저에서 `http://localhost:18789` 로 대시보드를 엽니다.
(`dashboard.html`을 파일로 직접 열면 CORS로 연결되지 않습니다.)

## 구조

```
server.js                 게이트웨이 (API·스트리밍·웹훅)
telegram-bot.js           텔레그램 봇
lib/                      핵심 라이브러리 12개
mcp/                      MCP 서버 5개
scripts/                  수료증·이관·만료·논문·DB복구·스모크
skills/ hooks/            에이전트 행동 정의
data/                     시드 데이터
dashboard.html            웹 대시보드
kyle-claw / kyle-claw.bat CLI (macOS·Linux / Windows)
ecosystem.config.js       PM2 프로세스
docker-compose.yml        컨테이너 배포
```

## 보안·마스킹 노트

원본 세션(2026-03-15)에는 **텔레그램 봇 토큰이 대화 본문에 평문으로** 남아 있었습니다. 공개 전 다음을 적용했습니다.

- `config.json`, `.env` — `.gitignore`로 커밋 제외, 저장소에는 `*.example`만
- 예제 값은 전부 자리표시자(`YOUR_BOT_TOKEN_HERE`, `YOUR_CHAT_ID_HERE`, `sk-ant-YOUR_API_KEY_HERE`)
- 로그(`logs/`)·런타임 산출물(`sessions/`, `output/`, `hwpx-inbox/`) 제외
- 저장소 전체 비밀키 스캔 결과 실제 키 0건 (AWS 공식 예시 키·플레이스홀더만 존재)

## CI 워크플로

`.github/workflows/ci.yml`은 저장소에 그대로 두면 GitHub App의 `workflows` 권한 제한으로 푸시가 거부되어
`ci/github-workflows/ci.yml`로 원문을 보존했습니다. CI를 켜려면:

```bash
mkdir -p .github/workflows
cp ci/github-workflows/ci.yml .github/workflows/ci.yml
# workflows 권한이 있는 토큰(또는 GitHub 웹 편집기)으로 커밋·푸시
```

## 🚦 게이트 (자기시험 · 문서 수치)

```bash
python3 scripts/gate_selftest.py            # 게이트 자기시험 — 결함을 넣어 실제로 멈추는지(4케이스)
python3 scripts/verify_doc_sync.py --gate   # 문서–코드 수치 동기화 — 지난 값이 현재 주장으로 남으면 실패
```

`scripts/gate_selftest.json` 이 `node tests/security-gate.js`(safe-path 경로 순회·정적 공개 허용목록 + server.js 쓰기 API 가드 배선 9검사, 의존성 없음)를 결함 주입 대상으로 삼는다(워크스페이스 쓰기 가드 해제 · 정적 공개 허용목록 확대 · 파일 이름 확장자 검사 해제).
문서 수치는 `scripts/doc_sync_facts.json`(핵심 라이브러리 12개 · MCP 서버 5개 · 단위 테스트 110개)을 저장소 실물과 대조한다.

## 출처

- 원본: Claude 웹세션 「OpenClaw AI 에이전트 프레임워크 구축」 (2026-03-15), `claude.ai/chat/f1f7f693-3b8b-4f9d-acdc-a8ca6872d6ae`
- 산출물: `nara-claw-v1.0.0-COMPLETE.zip` (89파일)
- 정리: 2026-12-06, 공개 저장소로 이관하며 토큰 자리표시자 처리
