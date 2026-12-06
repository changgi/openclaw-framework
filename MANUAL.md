# 🦞 NARA-CLAW v1.0.0 — 완전 실행 메뉴얼

> **국가기록원 기록관리교육센터 AI 에이전트 시스템**  
> Windows / macOS / Linux 모두 지원

---

## 목차

1. [시스템 요구사항](#1-시스템-요구사항)
2. [설치 방법](#2-설치-방법)
3. [초기 설정](#3-초기-설정)
4. [서비스 시작·중지](#4-서비스-시작중지)
5. [무엇을 할 수 있나요?](#5-무엇을-할-수-있나요)
6. [API 엔드포인트 사용법](#6-api-엔드포인트-사용법)
7. [CLI 명령어](#7-cli-명령어)
8. [Claude Desktop 연동](#8-claude-desktop-연동)
9. [에러 로그 확인](#9-에러-로그-확인)
10. [자주 발생하는 오류와 해결법](#10-자주-발생하는-오류와-해결법)
11. [Docker로 실행](#11-docker로-실행)

---

## 1. 시스템 요구사항

| 항목 | 최소 | 권장 |
|------|------|------|
| **Node.js** | 22.0+ | 22.x LTS |
| **RAM** | 512 MB | 2 GB+ |
| **디스크** | 200 MB | 1 GB+ |
| **OS** | Windows 10, macOS 12, Ubuntu 20.04 | 최신 버전 |
| **네트워크** | Claude API 접근 가능 | - |

### Node.js 설치

```bash
# 버전 확인
node --version   # v22.x.x 이상이어야 함

# 설치 (없는 경우)
# Windows:  https://nodejs.org 에서 LTS 다운로드
# macOS:    brew install node@22
# Ubuntu:   sudo apt install nodejs npm  또는 nvm 사용
```

---

## 2. 설치 방법

### Windows

```cmd
REM 1. 압축 해제
cd %USERPROFILE%\Downloads
unzip nara-claw-v1.0.0-COMPLETE.zip

REM 2. 디렉터리 이동
cd nara-claw

REM 3. 설치 실행
setup.bat
```

### macOS / Linux

```bash
# 1. 압축 해제
unzip nara-claw-v1.0.0-COMPLETE.zip
cd nara-claw

# 2. 설치 실행
bash setup.sh

# 또는 수동 설치:
npm install --production
cp config.json.example config.json
# config.json 편집 후 계속
```

### 설치 확인

```bash
# 의존성 설치 확인
node -e "require('@anthropic-ai/sdk'); console.log('OK')"

# 테스트 실행 (서버 없이, ~5초)
node test-unit.js
# → 61개 통과 확인
```

---

## 3. 초기 설정

### config.json 편집

```json
{
  "anthropic": {
    "apiKey": "sk-ant-YOUR_KEY_HERE",
    "model":  "claude-sonnet-4-6"
  },
  "telegram": {
    "token":  "1234567890:ABCdefGHI...",
    "chatId": "987654321"
  },
  "webhook": {
    "token": "your-secret-32-chars-minimum"
  },
  "server": {
    "port": 18789
  }
}
```

### 또는 .env 파일 사용 (권장)

```bash
cp .env.example .env
# .env 파일 편집:

ANTHROPIC_API_KEY=sk-ant-...
TELEGRAM_BOT_TOKEN=1234567890:ABC...
TELEGRAM_CHAT_ID=987654321
NARA_HOOK_TOKEN=your-32-char-secret
```

### API 키 발급

| 서비스 | 발급 위치 | 필수 여부 |
|--------|-----------|-----------|
| **Anthropic** | https://console.anthropic.com | ✅ 필수 |
| **Telegram Bot** | @BotFather에 `/newbot` 명령 | 선택 |
| **DPLA** | https://pro.dp.la/developers | 선택 |
| **AWS** | https://aws.amazon.com/ko/iam | 선택 |

### Telegram Bot 설정

1. Telegram에서 `@BotFather` 검색
2. `/newbot` → 봇 이름 입력 → Token 발급
3. 본인 Chat ID: `@userinfobot` 에게 메시지 전송
4. `.env` 또는 `config.json`에 입력

---

## 4. 서비스 시작·중지

### Windows

```cmd
kyle-claw.bat start      ← 전체 시작 (7개 프로세스)
kyle-claw.bat stop       ← 전체 중지
kyle-claw.bat status     ← 상태 확인
kyle-claw.bat restart    ← 재시작

REM 또는 npm
npm start
```

### macOS / Linux

```bash
./kyle-claw start        # 전체 시작
./kyle-claw stop         # 전체 중지
./kyle-claw status       # 상태 확인

# npm 명령
npm start                # 전체 (Gateway + Bot + MCP × 5)
npm run start:mcp        # MCP 서버만
npm run start:no-bot     # Bot 제외
```

### PM2 (프로덕션 권장)

```bash
npm run pm2:start        # PM2로 시작
npm run pm2:logs         # 로그 확인
npm run pm2:stop         # 중지
pm2 status               # 프로세스 상태

# 서버 재시작 시 자동 실행
pm2 startup
pm2 save
```

### 상태 확인

```bash
# 헬스체크
curl http://localhost:18789/health

# 응답 예시:
# {"status":"ok","name":"NARA-CLAW Gateway","version":"1.0.0","ts":"2026-03-15T10:00:00Z"}

# CLI 상태 확인
./kyle-claw status
```

---

## 5. 무엇을 할 수 있나요?

### 🤖 AI 에이전트 채팅

```bash
./kyle-claw chat "기록물 보존기간 기준표를 알려줘"
./kyle-claw chat "RG331에서 한국전쟁 관련 미발굴 기록물 현황은?"
./kyle-claw chat "2026년 교육과정 현황 브리핑해줘"
```

**또는 API로:**
```bash
curl -X POST http://localhost:18789/api/chat \
  -H "Content-Type: application/json" \
  -d '{"message": "기록물 이관 절차를 설명해줘"}'
```

---

### 📄 HWPX 문서 자동 생성·파싱

**생성 가능한 문서:**
- 공문서 (기안문)
- 기록물 이관 대장
- 교육 수료증
- 보존기간 만료 통보서

```bash
# 공문서 생성
curl -X POST http://localhost:18789/api/hwpx/generate \
  -H "Content-Type: application/json" \
  -d '{
    "template": "official",
    "data": {
      "recipient": "행정안전부장관",
      "subject": "교육과정 운영 계획 보고",
      "body": "2026년 교육과정을 다음과 같이 보고합니다."
    }
  }'

# 수료증 발급
npm run cert
# 또는
node scripts/bulk-certificate.js --course "기록관리 기초과정"
```

---

### 🔍 해외 기록물 하이브리드 검색

NARA, TNA, DPLA 등 해외 아카이브에서 기록물을 검색합니다.

**알고리즘:** `BM25+` × `Temporal Decay` × `Provenance Boost` → `RRF Fusion` → `Claude 재순위`

```bash
./kyle-claw search "한국전쟁 포로 1950-1953"

# API로
curl -X POST http://localhost:18789/api/search/hybrid \
  -H "Content-Type: application/json" \
  -d '{
    "query":    "Korean War POW records",
    "yearHint": "1950-1953",
    "archives": ["NARA", "TNA"],
    "topK":     10
  }'
```

---

### 📅 기록물 시계열 분석

기록물 생산 밀도, 소실 구간, 크로스 아카이브 연결을 분석합니다.

```bash
./kyle-claw timeline

# API로
curl -X POST http://localhost:18789/api/timeline \
  -H "Content-Type: application/json" \
  -d '{
    "events": [
      {"id":"1","title":"한국전쟁 발발","date":"1950","archive":"NARA","importance":3.0},
      {"id":"2","title":"정전 협정",    "date":"1953","archive":"TNA", "importance":3.0}
    ]
  }'
```

**결과:** 밀도 차트, 공백 구간(Gap Analysis), SVG 타임라인, Markdown 연보

---

### 📝 학술 논문 자동 생성

사료 검색부터 집필, 인용 생성까지 자동으로 합니다. **(Anthropic API 키 필요)**

```bash
node scripts/generate-paper.js \
  --topic   "한국전쟁 포로수용소 기록 연구: NARA 소장 기록물을 중심으로" \
  --period  "1950-1954" \
  --author  "홍길동" \
  --mode    outline    # outline | abstract | full
```

**출력:** Markdown + HWPX + 지식그래프 JSON + 메타데이터

---

### 🗄 교육 DB 관리

```bash
# 교육 현황 조회
npm run edu
./kyle-claw edu

# 수료증 대량 발급
node scripts/bulk-certificate.js --course "기록관리 기초과정"

# 만료 예정 기록물 확인
npm run expiring
./kyle-claw expiring

# 기록물 이관 처리
node scripts/bulk-transfer.js --dir ./hwpx-inbox

# 만료 통보서 발송 (Telegram)
node scripts/send-retention-notice.js --days 90
```

---

### 📡 실시간 스트리밍 (SSE)

```javascript
// 브라우저 JavaScript
const es = new EventSource('http://localhost:18789/api/stream?message=안녕하세요');
es.onmessage = e => {
  const { token } = JSON.parse(e.data);
  document.getElementById('output').textContent += token;
};
es.addEventListener('done', () => es.close());
```

---

### 🔧 MCP 서버 (Claude Desktop 연동)

Claude Desktop에서 직접 아카이브 기능 사용:

```
nara-excavation: "RG331 시리즈 목록 보여줘"
nara-data:       "이번 달 교육 현황 조회해줘"
nara-search:     "한국전쟁 포로 검색 전략 세워줘"
nara-media:      "이 스크립트로 SRT 자막 만들어줘"
nara-vision:     "이 기록물 이미지 분석해줘"
```

---

### 🤖 멀티 에이전트 병렬 실행

```bash
curl -X POST http://localhost:18789/api/agent/parallel \
  -H "Content-Type: application/json" \
  -d '{
    "tasks": [
      "이번 달 교육 현황 요약",
      "처리기한 D-1 공문서 목록",
      "NARA RG331 최신 수집 권고"
    ]
  }'
```

---

### 🔔 Webhook 자동화

```bash
# HWPX 파일 자동 처리 트리거
curl -X POST http://localhost:18789/hooks/hwpx \
  -H "Authorization: Bearer $NARA_HOOK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"filename": "공문_2026_001.hwpx"}'

# 에이전트 즉시 실행
curl -X POST http://localhost:18789/hooks/agent \
  -H "Authorization: Bearer $NARA_HOOK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"message": "만료 예정 기록물 처리 보고서 작성", "deliver": true}'
```

---

### 📊 웹 대시보드

```bash
# 대시보드 열기
./kyle-claw dashboard

# 또는 직접
open dashboard.html         # macOS
start dashboard.html        # Windows
xdg-open dashboard.html     # Linux
```

**대시보드 기능:**
- 시스템 현황 (Gateway·MCP 온라인 상태)
- AI 에이전트 채팅 (스트리밍 포함)
- HWPX 문서 생성·파싱
- 하이브리드 검색 + 지식그래프 시각화
- 타임라인 분석 + Chart.js 차트
- 논문 자동 생성
- MCP 서버 상태
- 실시간 로그

---

## 6. API 엔드포인트 사용법

전체 목록: `GET http://localhost:18789/`

| 분류 | 엔드포인트 | 설명 |
|------|------------|------|
| 채팅 | `POST /api/chat` | AI 에이전트 채팅 |
| 스트리밍 | `GET/POST /api/stream` | SSE 실시간 스트리밍 |
| 멀티에이전트 | `POST /api/stream/agents` | 병렬 멀티에이전트 |
| HWPX | `POST /api/hwpx/parse` | HWPX → 텍스트·메타 |
| HWPX | `POST /api/hwpx/generate` | 공문서·수료증 생성 |
| 검색 | `POST /api/search/hybrid` | BM25+·RRF 검색 |
| 논문 | `POST /api/paper/generate` | 학술논문 자동생성 |
| 타임라인 | `POST /api/timeline` | 시계열 분석 |
| 생애주기 | `POST /api/timeline/lifecycle` | 기록물 생애주기 |
| 교육DB | `GET /api/education/stats` | 교육 현황 |
| 수료증 | `POST /api/education/certificate` | 수료증 발급+HWPX |
| 기록물 | `GET /api/records/stats` | 기록물 통계 |
| 만료 | `GET /api/records/expiring` | 만료 예정 목록 |
| 등록 | `POST /api/records/register` | 기록물 등록 |
| MCP | `GET /api/mcp/status` | MCP 서버 상태 |
| 웹훅 | `POST /hooks/agent` | 에이전트 실행 |
| 웹훅 | `POST /hooks/hwpx` | HWPX 파이프라인 |
| 헬스 | `GET /health` | 시스템 상태 |

---

## 7. CLI 명령어

### Linux / macOS (`./kyle-claw`)

```bash
./kyle-claw start          # 서비스 시작
./kyle-claw stop           # 서비스 중지
./kyle-claw status         # 상태 확인
./kyle-claw logs [서비스]  # 로그 확인
./kyle-claw dashboard      # 웹 UI 열기

./kyle-claw chat "질문"    # AI 채팅
./kyle-claw search "쿼리"  # 아카이브 검색
./kyle-claw briefing       # 브리핑 생성

./kyle-claw edu            # 교육 현황
./kyle-claw cert [과정ID]  # 수료증 발급
./kyle-claw expiring       # 만료 예정 기록물
./kyle-claw timeline       # 시계열 분석

./kyle-claw test           # 통합 테스트
```

### Windows (`kyle-claw.bat`)

```cmd
kyle-claw.bat start
kyle-claw.bat chat "질문"
kyle-claw.bat edu
kyle-claw.bat search "쿼리"
kyle-claw.bat expiring
kyle-claw.bat timeline
kyle-claw.bat test
```

### npm 스크립트

```bash
npm start            # 전체 시작
npm run smoke        # Smoke Test 29개
npm run verify       # 단위 61 + Smoke 29
npm run edu          # 교육 현황
npm run expiring     # 만료 기록물
npm run cert         # 수료증 발급
npm run db:stats     # DB 통계
npm run db:backup    # DB 백업
npm run db:recover   # DB 복구
npm run transfer     # 기록물 이관
npm run retention    # 만료 통보서
```

---

## 8. Claude Desktop 연동

```bash
# 경로 설정 후 설정 복사
# macOS
sed 's|NARA_CLAW_DIR|'$(pwd)'|g' claude_desktop_config.json \
  > ~/Library/Application\ Support/Claude/claude_desktop_config.json

# Windows (PowerShell)
(Get-Content claude_desktop_config.json) -replace 'NARA_CLAW_DIR', $PWD | `
  Set-Content "$env:APPDATA\Claude\claude_desktop_config.json"

# Linux
sed 's|NARA_CLAW_DIR|'$(pwd)'|g' claude_desktop_config.json \
  > ~/.config/claude/claude_desktop_config.json
```

Claude Desktop 재시작 후 사용:
```
"nara-data로 이번 달 교육 현황 조회해줘"
"nara-excavation으로 RG331 한국전쟁 기록물 발굴 전략 세워줘"
"nara-search로 한국전쟁 포로 검색 전략 수립해줘"
```

---

## 9. 에러 로그 확인

### 로그 파일 위치

```
logs/
  gateway-2026-03-15.log     # Gateway 서버 로그
  http-2026-03-15.log        # HTTP 요청 로그
  pipeline-2026-03-15.log    # 기록물 파이프라인 로그
  telegram-2026-03-15.log    # Telegram 봇 로그
  process-2026-03-15.log     # 미처리 예외 로그
```

### 로그 형식 (JSON 구조화)

```json
{
  "ts":     "2026-03-15T10:30:00.000Z",
  "tsKST":  "2026-03-15-19:30:00",
  "level":  "error",
  "module": "gateway",
  "msg":    "HWPX 처리 오류 — 파일/디렉터리 없음 [ENOENT: 파일/디렉터리 없음]",
  "caller": "server.js:344",
  "data": {
    "message":     "ENOENT: no such file or directory",
    "code":        "ENOENT",
    "description": "파일/디렉터리 없음",
    "type":        "Error",
    "stack":       "Error: ENOENT...",
    "timestamp":   "2026-03-15T10:30:00.000Z"
  }
}
```

### 실시간 로그 확인

```bash
# PM2 사용 시
pm2 logs nara-claw --lines 100

# 직접 파일 확인 (Linux/macOS)
tail -f logs/gateway-$(date +%Y-%m-%d).log

# Windows
Get-Content logs\gateway-2026-03-15.log -Wait -Tail 50

# CLI
./kyle-claw logs gateway
./kyle-claw logs pipeline
```

### 로그 레벨 설정

```bash
# .env 파일
LOG_LEVEL=debug    # 모든 로그 (개발용)
LOG_LEVEL=info     # 일반 정보 (기본값)
LOG_LEVEL=warn     # 경고 이상만
LOG_LEVEL=error    # 에러만
LOG_LEVEL=silent   # 로그 없음
```

### DB 진단·복구

```bash
# DB 상태 진단 + 통계
npm run db:stats

# WAL 파일로 복구
npm run db:recover

# 백업
npm run db:backup   # data/backup_TIMESTAMP/ 에 저장

# 초기화 (주의: 전체 데이터 삭제)
npm run db:reset
```

---

## 10. 자주 발생하는 오류와 해결법

### ❌ `EADDRINUSE: address already in use :::18789`
포트 18789가 이미 사용 중입니다.

```bash
# 포트 사용 프로세스 찾기 (Linux/macOS)
lsof -i :18789
kill -9 <PID>

# Windows
netstat -ano | findstr :18789
taskkill /PID <PID> /F

# 또는 config.json에서 포트 변경
"server": { "port": 18790 }
```

### ❌ `Cannot find module '@anthropic-ai/sdk'`
```bash
npm install   # 또는
npm install --production
```

### ❌ `ANTHROPIC_API_KEY 미설정`
```bash
# .env 파일에 추가
echo "ANTHROPIC_API_KEY=sk-ant-..." >> .env

# 또는 환경변수 직접 설정 (임시)
export ANTHROPIC_API_KEY=sk-ant-...     # Linux/macOS
set ANTHROPIC_API_KEY=sk-ant-...        # Windows CMD
$env:ANTHROPIC_API_KEY="sk-ant-..."     # Windows PowerShell
```

### ❌ MCP 서버 오프라인
```bash
# 개별 서버 수동 시작
node mcp/nara-data/index.js       # 포트 3005
node mcp/nara-search/index.js     # 포트 3003

# 헬스체크
curl http://localhost:3005/health
```

### ❌ `EACCES: permission denied` (Linux)
```bash
# npm 전역 설치 없이 실행
npx node server.js

# 또는 소유자 변경
sudo chown -R $(whoami) ~/.npm
```

### ❌ Telegram 봇 연결 안 됨
```bash
# 토큰 확인
curl "https://api.telegram.org/bot<TOKEN>/getMe"

# config.json 확인
cat config.json | grep telegram

# 봇 재시작
./kyle-claw stop
./kyle-claw start
```

### ❌ Windows에서 한글 깨짐
```cmd
REM CMD에서
chcp 65001

REM 또는 PowerShell에서
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
```

### ❌ `node: not found` (Linux/macOS)
```bash
# nvm으로 설치
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.39.0/install.sh | bash
source ~/.bashrc
nvm install 22
nvm use 22
```

---

## 11. Docker로 실행

```bash
# 빌드
docker build -t nara-claw .

# 실행 (환경변수 파일 사용)
docker run -d \
  --name nara-claw \
  -p 18789:18789 \
  --env-file .env \
  -v $(pwd)/logs:/app/logs \
  -v $(pwd)/data:/app/data \
  nara-claw

# Docker Compose (권장)
docker compose up -d

# 로그 확인
docker logs -f nara-claw
docker compose logs -f

# 헬스체크
docker inspect --format='{{.State.Health.Status}}' nara-claw
```

### docker-compose.yml 주요 설정

```yaml
services:
  gateway:
    image: nara-claw:latest
    ports: ["18789:18789"]
    volumes:
      - ./logs:/app/logs    # 로그 영속
      - ./data:/app/data    # DB 영속
    env_file: .env
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:18789/health"]
      interval: 30s
```

---

## 빠른 참조

```bash
# 설치 ~ 첫 실행 (3분)
unzip nara-claw-v1.0.0-COMPLETE.zip && cd nara-claw
bash setup.sh          # macOS/Linux
setup.bat              # Windows

# 서비스 없이 즉시 동작하는 것
node test-unit.js          # 단위 테스트 61개
npm run smoke              # Smoke Test 29개
node lib/hwpx.js           # HWPX 라이브러리 확인
node lib/platform.js       # 시스템 정보 확인
node examples/usage.js     # 예제 목록
node examples/usage.js 9   # DB 예제 실행

# 서비스 시작 후 사용
npm start
curl http://localhost:18789/health
./kyle-claw chat "기록물 보존기간 알려줘"
```

---

*Soli Deo Gloria 🙏 | 국가기록원 기록관리교육센터 © 2026 | NARA-CLAW v1.0.0*
