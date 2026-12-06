# 🦞 NARA-CLAW v1.0.0

> **국가기록원 기록관리교육센터 AI 에이전트 시스템**  
> Windows · macOS · Linux | 단위 테스트 71개 통과 | OpenClaw 8 Best Practices

## 빠른 시작

```bash
unzip nara-claw-v1.0.0-COMPLETE.zip && cd nara-claw
bash setup.sh          # Linux/macOS
setup.bat              # Windows

npm run verify         # 단위 71개 + Smoke 29개 통과 확인
npm start              # 서비스 시작
```

## 주요 기능

| 기능 | 명령 |
|------|------|
| AI 채팅 | `./kyle-claw chat "질문"` |
| HWPX 문서 생성·파싱 | `POST /api/hwpx/generate` |
| 해외 기록물 검색 (BM25+·RRF) | `POST /api/search/hybrid` |
| 기록물 시계열·Gap 분석 | `POST /api/timeline` |
| 학술 논문 자동 생성 | `node scripts/generate-paper.js` |
| 교육 현황·수료증 발급 | `npm run edu` · `npm run cert` |
| 만료 예정 기록물 알림 | `npm run expiring` |
| 웹 대시보드 | `./kyle-claw dashboard` |

자세한 사용법: **[MANUAL.md](./MANUAL.md)**

## 아키텍처

```
lib/         핵심 라이브러리 11개 (hwpx·retrieval·timeline·paper·streaming·db·logger·platform·env·api-client·records-pipeline)
mcp/         MCP 서버 5개 :3001~:3005
scripts/     자동화 6개 (수료증·이관·만료통보·논문·DB복구·Smoke)
```

## 에러 로그

```
logs/gateway-2026-03-15.log     JSON 구조화·에러 스택·KST 타임스탬프
logs/pipeline-2026-03-15.log
logs/process-2026-03-15.log     uncaughtException 포함
```

## 환경변수

```bash
ANTHROPIC_API_KEY=sk-ant-...   # 필수
TELEGRAM_BOT_TOKEN=...          # 선택
LOG_LEVEL=info                  # debug|info|warn|error
```

*Soli Deo Gloria 🙏 | 국가기록원 기록관리교육센터 © 2026*
