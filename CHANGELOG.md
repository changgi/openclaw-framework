# NARA-CLAW Changelog

> 국가기록원 기록관리교육센터 AI 에이전트 시스템

---

## v1.0.0 (2026-03-15) — 초기 완전 구현

### 🏗 아키텍처
- OpenClaw 8 Best Practices 완전 구현
- Claude API + 5개 MCP 서버 + lib/ 10개 라이브러리
- 단위 테스트 58개 · 통합 테스트 35개+ · 전부 통과
- 외부 DB 의존성 ZERO (JSON-WAL 엔진)
- HWPX 외부 의존성 ZERO (순수 ZIP+XML 구현)

### 📦 lib/ 라이브러리 (10개)
- **hwpx.js** — ZIP+XML 기반 HWPX 파서·생성기 (708줄)
  - 공문서·이관대장·수료증·만료통보서 자동 생성
  - SHA-256 무결성 검증 · Markdown 변환
- **records-pipeline.js** — E2E 기록물 처리 파이프라인 (406줄)
  - HWPX → AI 분류 → 관리번호 → 판정서 생성
  - 배치 처리 (동시 N건)
- **retrieval.js** — 하이브리드 검색 엔진 (626줄)
  - BM25+(k1=1.5,b=0.75,δ=0.5) 변형
  - Temporal Decay · Provenance Boost · RRF Fusion
  - ArchivalKnowledgeGraph (PageRank 중심성)
  - Claude 시맨틱 재순위
- **timeline.js** — 기록물 시계열 분석 (407줄)
  - 생산 밀도 분석 · 피크 탐지
  - Gap Analysis (소실·미발굴 구간 추정)
  - 크로스 아카이브 코릴레이션
  - 기록물 생애주기 시뮬레이션
  - SVG 인라인 타임라인 · Markdown 연보
- **paper-generator.js** — 학술 논문 자동 생성 (462줄)
  - 사료 검색 → 논지 도출 → 섹션 집필 → 인용 생성
  - Chicago·APA·국내 학술지 형식 동시 지원
- **streaming.js** — SSE 실시간 스트리밍 (235줄)
  - 단일 채팅 · 멀티 에이전트 · 논문 스트리밍
- **db.js** — JSON-WAL DB 엔진 (482줄)
  - JSONStore: CRUD·집계·groupBy
  - 교육통계·기록물관리·수료증 발급 실제 연동
- **logger.js** — 프로덕션 로거 (242줄)
- **api-client.js** — 외부 연동 SDK (410줄, 20개 메서드)
- **env.js** — 환경변수 로더 (.env > config.json, 121줄)

### 🔧 MCP 서버 (5개)
- **nara-excavation** :3001 — RG331·554·338·407·389 발굴 전문
  - explore_record_group · identify_korean_records
  - compare_with_kna · generate_copy_request
  - generate_excavation_report · estimate_digitalization_priority
- **nara-vision** :3002 — Claude Vision 이미지 분석
  - analyze_image · extract_text_from_image
  - classify_record · assess_condition
- **nara-search** :3003 — NARA·TNA·DPLA 통합 검색
  - build_search_strategy · search_catalog
  - search_tna · search_dpla
- **nara-media** :3004 — 교육 미디어 파이프라인
  - generate_subtitle (SRT·VTT·ASS) · create_video_metadata
  - generate_learning_guide · generate_s3_upload_url
  - script_to_slides · batch_process_media
- **nara-data** :3005 — 실제 DB 연동 교육통계
  - query_education · query_records · generate_report
  - issue_certificate · register_record
  - get_retention_expiry · get_timeline_events

### 🌐 API 엔드포인트 (36개)
| 그룹 | 엔드포인트 수 |
|------|-------------|
| 채팅·스트리밍 | 4 |
| Webhook (인증) | 4 |
| HWPX | 3 |
| 에이전트 | 2 |
| 검색·논문 | 4 |
| 타임라인 | 2 |
| 교육 DB | 2 |
| 기록물 DB | 3 |
| 아카이브 | 2 |
| MCP·스킬·워크스페이스 | 7 |
| 노드·모니터링 | 2 |
| 시스템 | 2 |

### 📜 scripts/ (4개)
- `bulk-certificate.js` — 수료증 대량 발급 (CSV → HWPX × N건, 2.4ms/건)
- `bulk-transfer.js` — 기록물 대량 이관 처리
- `send-retention-notice.js` — 만료 통보서 자동 발송
- `generate-paper.js` — 학술 논문 자동 생성 CLI

### 🧪 테스트
- 단위 테스트: 58개 (오프라인, ~3초)
  - hwpx(9) · retrieval(11) · timeline(13) · db(12) · logger·env·client·pipeline(13)
- 통합 테스트: 35개+ (서버 필요)
  - mcp · api · workspace · e2e · hwpx · db · timeline · search

### 🚀 배포
- PM2 (`ecosystem.config.js`)
- Docker Compose (`docker-compose.yml`)
- GitHub Actions CI (`ci.yml`, 4-job)

### 🔌 외부 연동
- n8n 워크플로우 5개 (`n8n-workflows.json`)
- Claude Desktop MCP (`claude_desktop_config.json`)
- Claude Code hooks (`claude-settings.json`)

---

## 개발 이력

| 일자 | 주요 작업 |
|------|----------|
| 2026-03-15 | v1.0.0 초기 완전 구현 |
| 2026-03-15 | lib/db.js JSON-WAL 엔진 추가, DB 연동 완성 |
| 2026-03-15 | 단위 테스트 58개 전부 통과 |
| 2026-03-15 | 통합 테스트 DB·타임라인·검색 스위트 추가 |

---

*Soli Deo Gloria 🙏 | 국가기록원 기록관리교육센터 © 2026*
