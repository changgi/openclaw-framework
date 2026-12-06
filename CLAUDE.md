# NARA-CLAW — Claude Code 프로젝트 컨텍스트

> 이 파일은 Claude Code가 세션 시작 시 자동으로 읽습니다.

---

## 프로젝트 개요

**NARA-CLAW**: 국가기록원 기록관리교육센터 AI 에이전트 시스템
- OpenClaw 아키텍처 기반 (8 Best Practices 완전 구현)
- Claude API + 5개 MCP 서버 + lib/ 라이브러리 5개
- Telegram Bot + 웹 대시보드 + REST API
- 단위 테스트 22개 (오프라인), 통합 테스트 30개

---

## 기술 스택

```
Node.js 22+          메인 런타임
@anthropic-ai/sdk    Claude API
express              HTTP 서버
node-cron            스케줄러
node-telegram-bot-api Telegram 봇
```

## 파일 구조

```
server.js            Gateway :18789
telegram-bot.js      Telegram 봇
start-all.js         통합 런처
lib/
  hwpx.js            HWPX 파서/생성기 (의존성 0)
  records-pipeline.js E2E 파이프라인
  logger.js          프로덕션 로거
  api-client.js      외부 연동 SDK
  env.js             환경변수 로더
mcp/
  nara-excavation/   :3001 RG331·554·338 발굴
  nara-vision/       :3002 이미지 OCR·분류
  nara-search/       :3003 NARA·TNA·DPLA 검색
  nara-media/        :3004 자막·메타데이터·S3
  nara-data/         :3005 교육통계·보고서
scripts/
  bulk-certificate.js  수료증 대량 발급
  bulk-transfer.js     기록물 대량 이관 처리
  send-retention-notice.js  만료 통보서 발송
workspace/
  WORKSPACE.md       기관 컨텍스트
  MEMORY.md          장기 메모리
  HEARTBEAT.md       모니터링 룰
```

---

## 개발 규칙

- `"use strict"` 항상
- 비동기: async/await
- 에러: try/catch + 의미 있는 메시지
- 로그: `log.info("메시지", data)` — lib/logger.js 사용
- 설정: `getConfig()` — lib/env.js 사용 (.env > config.json)

## MCP 서버 규칙

- 포트: 3001-3005
- `/health` GET 필수
- JSON-RPC 2.0
- API 오프라인 시 Mock fallback 필수

---

## 자주 쓰는 명령

```bash
node test-unit.js            # 22개 단위 테스트 (2초, 오프라인)
node lib/hwpx.js             # HWPX 라이브러리 확인
npm start                    # 전체 시작
npm run cert                 # 수료증 대량 발급
npm run transfer             # 기록물 이관 처리
npm run retention            # 만료 통보서 발송
./kyle-claw status           # 시스템 상태
./kyle-claw test             # 통합 테스트
```

---

## API 엔드포인트 (전체)

| 경로 | 메서드 | 설명 |
|------|--------|------|
| `/health` | GET | 헬스체크 |
| `/` | GET | API 목록 |
| `/api/chat` | POST | 에이전트 채팅 |
| `/hooks/agent` | POST | 에이전트 웹훅 (인증) |
| `/hooks/wake` | POST | 즉각 웨이크업 (인증) |
| `/hooks/hwpx` | POST | **HWPX 파이프라인** (인증) |
| `/hooks/github` | POST | GitHub PR 리뷰 (인증) |
| `/api/hwpx/parse` | POST | HWPX → 텍스트·메타·MD |
| `/api/hwpx/generate` | POST | 공문서·이관대장·수료증 생성 |
| `/api/agent/coordinate` | POST | 단일 작업 위임 |
| `/api/agent/parallel` | POST | 병렬 멀티 에이전트 |
| `/api/archives/search` | POST | 해외 아카이브 검색전략 |
| `/api/archives/analyze` | POST | 기록물 AI 분석 |
| `/api/mcp/status` | GET | MCP 서버 상태 |
| `/api/skills` | GET | 스킬 목록 |
| `/api/skills/:name/ask` | POST | 스킬 기반 질의 |
| `/api/workspace` | GET | 파일 목록 |
| `/api/workspace/:file` | GET/PUT | 파일 읽기·쓰기 |
| `/api/workspace/memory/update` | POST | MEMORY.md 업데이트 |
| `/api/nodes/sensor` | POST | 센서 데이터 |
| `/api/nodes/cctv` | POST | CCTV 이벤트 |

---

## Hooks 설정

```bash
sed -i 's|NARA_CLAW_DIR|'$(pwd)'|g' claude-settings.json
cp claude-settings.json ~/.claude/settings.json
```

---

*Soli Deo Gloria 🙏 | 국가기록원 기록관리교육센터 © 2026*
