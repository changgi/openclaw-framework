# MEMORY.md — NARA-CLAW 에이전트 장기 메모리
> hooks/session-hook.js가 세션 종료 시 자동 업데이트합니다.

---

## 진행 중인 프로젝트

- [ ] **RG331 한국전쟁 포로 기록 발굴** — 진행률 67%
  - UD-WW-91 Korean Civil Affairs 원문 복사 신청 예정
  - 국가기록원 소장 목록과 대조 작업 중

- [x] **NARA-CLAW v1.0.0 구현 완료** (2026-03-15)
  - 단위 테스트 61개 전부 통과
  - Smoke Test 29개 전부 통과
  - lib 10개, MCP 5개, API 36개, scripts 6개

- [ ] **2026년 상반기 교육과정 개편**
  - 기록관리 기초과정 커리큘럼 개정
  - 온라인 이러닝 콘텐츠 3개 신규 제작 예정

---

## 최근 주요 결정

- **2026.03.15**: NARA-CLAW v1.0.0 완전 구현
  - lib/db.js JSON-WAL 엔진 추가
  - lib/retrieval.js BM25+·RRF·KnowledgeGraph
  - lib/timeline.js 기록물 시계열 분석
  - lib/paper-generator.js 학술논문 자동생성
  - scripts/smoke-test.js 29개 전부 통과

---

## 알려진 이슈

- [ ] nara-vision: 5MB 초과 이미지 타임아웃 → 리사이즈 전처리 필요
- [ ] 논문 생성 (full 모드): claude-opus-4-6 API 키 필요
- [ ] Telegram Bot: 실제 봇 토큰 .env 설정 필요

---

*2026.03.15 | v1.0.0 완성 | Soli Deo Gloria 🙏*
