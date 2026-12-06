#!/usr/bin/env node
/**
 * NARA-CLAW 실전 사용 예제 모음
 * 실행: node examples/usage.js [예제번호]
 *
 * 예제:
 *  1. HWPX 파일 생성 + 파싱
 *  2. 기록물 파이프라인 처리
 *  3. 이관 대장 일괄 생성
 *  4. API 클라이언트 활용
 *  5. MCP 툴 직접 호출
 *  6. 멀티 에이전트 실행
 *  7. 해외 아카이브 검색
 *  8. n8n 웹훅 트리거 (cURL 예시 출력)
 */

"use strict";

const path  = require("path");
const ROOT  = path.join(__dirname, "..");

// 예제 번호
const exampleNo = parseInt(process.argv[2] || "0");

// ── 예제 1: HWPX 파일 생성 + 파싱 ───────────────────────────────
async function example1() {
  console.log("=== 예제 1: HWPX 파일 생성 + 파싱 ===\n");
  const hwpx = require("../lib/hwpx");

  // 1-1. 공문서 생성
  const doc = hwpx.createOfficialDocument({
    recipient:   "○○기관장",
    sender:      "국가기록원 기록관리교육센터장",
    subject:     "기록관리 교육 참가 안내",
    body:        `귀 기관의 무궁한 발전을 기원합니다.

2026년도 기록관리 교육과정 일정을 아래와 같이 안내드립니다.

가. 과정명: 공공기록물 관리 기초과정
나. 일  시: 2026. 4. 7.(월) ~ 4. 8.(화), 2일간
다. 장  소: 국가기록원 교육센터 대강당
라. 대  상: 공공기관 기록관리 담당자

참가를 원하시는 분은 붙임 신청서를 작성하여 4월 1일까지 제출하여 주시기 바랍니다.`,
    attachments: "교육 참가 신청서 1부. 끝.",
    reference:   "기록관리과",
  });

  console.log(`공문서 생성: ${doc.length.toLocaleString()} bytes`);

  // 1-2. 파싱
  const parsed = hwpx.parse(doc);
  console.log(`\n파싱 결과:`);
  console.log(`  문단 수: ${parsed.paragraphs.length}개`);
  console.log(`  전체 텍스트 길이: ${parsed.text.length}자`);
  console.log(`  SHA-256: ${parsed.hash.slice(0, 32)}...`);
  console.log(`\n첫 5개 문단:`);
  parsed.paragraphs.slice(0, 5).forEach((p, i) => console.log(`  ${i+1}. ${p}`));

  // 1-3. Markdown 변환
  const md = hwpx.toMarkdown(doc);
  console.log(`\nMarkdown 변환 (처음 200자):\n${md.slice(0, 200)}`);

  // 1-4. 이관 대장 생성
  const ledger = hwpx.createTransferLedger([
    { title:"교육과정_기획서_2026", year:"2026", retention:"5년",  type:"공문서",   disclosure:"공개",    recordNo:"교육-2026-001" },
    { title:"강사_채용_서류",       year:"2026", retention:"10년", type:"인사기록", disclosure:"비공개", recordNo:"인사-2026-001" },
    { title:"교육_결과_보고서",     year:"2026", retention:"5년",  type:"보고서",   disclosure:"공개",    recordNo:"교육-2026-002" },
  ], { fromOrg:"교육운영팀", toOrg:"기록관" });

  console.log(`\n이관 대장 생성: ${ledger.length.toLocaleString()} bytes`);

  // 1-5. 수료증 생성
  const cert = hwpx.createCertificate({
    name: "김기록", org: "행정안전부", course: "공공기록물 관리 기초과정",
    period: "2026.04.07 ~ 2026.04.08", hours: "16시간",
  });
  console.log(`수료증 생성: ${cert.length.toLocaleString()} bytes\n`);
}

// ── 예제 2: 기록물 파이프라인 처리 ──────────────────────────────
async function example2() {
  console.log("=== 예제 2: 기록물 처리 파이프라인 ===\n");

  const hwpx     = require("../lib/hwpx");
  const { RecordsPipeline } = require("../lib/records-pipeline");

  // 테스트 문서 생성
  const testDoc = hwpx.createOfficialDocument({
    subject: "2026년 교육운영 결과 보고",
    body:    "1분기 교육 결과 보고입니다. 총 3개 과정, 수강생 72명, 이수율 88.9% 달성.",
  });

  // API 키 없이 fallback 모드 테스트
  const pipeline = new RecordsPipeline({
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || "test-key",
    onProgress:      (step, msg) => console.log(`  [${step}] ${msg}`),
  });

  console.log("파이프라인 처리 중...\n");
  const result = await pipeline.process(testDoc, "교육결과_2026Q1.hwpx");

  console.log(`\n처리 결과:`);
  console.log(`  성공: ${result.success ? "✓" : "✗"}`);
  console.log(`  관리번호: ${result.recordNumber || "N/A"}`);
  if (result.classification) {
    console.log(`  유형: ${result.classification.document_type}`);
    console.log(`  보존기간: ${result.classification.retention_period}`);
    console.log(`  공개여부: ${result.classification.disclosure}`);
    console.log(`  신뢰도: ${Math.round((result.classification.confidence || 0) * 100)}%`);
  }
  console.log(`  소요시간: ${result.durationMs}ms`);
  console.log(`  무결성 검증: ${result.integrityVerified ? "✓" : "✗"}`);
  if (result.error) console.log(`  오류: ${result.error}`);
}

// ── 예제 3: 이관 대장 일괄 처리 ─────────────────────────────────
async function example3() {
  console.log("=== 예제 3: 이관 대장 일괄 생성 ===\n");

  const hwpx = require("../lib/hwpx");
  const { processAndCreateLedger } = require("../lib/records-pipeline");

  // 테스트 파일들 생성
  const files = [
    { filename:"공문_A.hwpx", buffer: hwpx.createOfficialDocument({ subject:"업무 협조 요청 A" }) },
    { filename:"보고서_B.hwpx", buffer: hwpx.createOfficialDocument({ subject:"월간 업무 보고서 B" }) },
    { filename:"계획서_C.hwpx", buffer: hwpx.createOfficialDocument({ subject:"연간 교육 계획서 C" }) },
  ];

  console.log(`처리 파일: ${files.length}개\n`);

  const result = await processAndCreateLedger(files, {
    apiKey:  process.env.ANTHROPIC_API_KEY || "test-key",
    fromOrg: "교육운영팀",
    toOrg:   "기록관",
  });

  console.log(`처리 결과:`);
  console.log(`  성공: ${result.summary.succeeded}건`);
  console.log(`  실패: ${result.summary.failed}건`);
  console.log(`  이관 대장: ${result.ledger.length.toLocaleString()} bytes`);
  
  result.results.forEach(r => {
    const icon = r.success ? "✓" : "✗";
    console.log(`  ${icon} ${r.filename} → ${r.recordNumber || "번호없음"}`);
  });
}

// ── 예제 4: API 클라이언트 활용 ─────────────────────────────────
async function example4() {
  console.log("=== 예제 4: API 클라이언트 활용 ===\n");
  console.log("(Gateway 서버가 실행 중이어야 합니다: npm start)\n");

  const NaraClawClient = require("../lib/api-client");
  const client = new NaraClawClient({ verbose: true });

  // 연결 확인
  const online = await client.isOnline();
  console.log(`Gateway 연결: ${online ? "✓ 온라인" : "✗ 오프라인"}`);

  if (!online) {
    console.log("Gateway를 먼저 시작하세요: npm start");
    return;
  }

  // 헬스체크
  const health = await client.health();
  console.log(`버전: ${health.version}`);

  // 스킬 목록
  const skills = await client.listSkills();
  console.log(`스킬: ${skills.skills?.join(", ") || "없음"}`);

  // MCP 상태
  const mcpStatus = await client.getMCPStatus();
  Object.entries(mcpStatus.servers || {}).forEach(([n, s]) => {
    console.log(`MCP ${n}: ${s.status}`);
  });

  // 채팅
  console.log("\n채팅 테스트...");
  const reply = await client.chat("기록물 보존기간 기준표를 간단히 요약해줘");
  console.log(`응답: ${reply.slice(0, 200)}...`);

  // 워크스페이스
  const wsContent = await client.readWorkspaceFile("WORKSPACE.md");
  console.log(`\nWORKSPACE.md: ${wsContent.length}자 로드됨`);
}

// ── 예제 5: MCP 툴 직접 호출 ────────────────────────────────────
async function example5() {
  console.log("=== 예제 5: MCP 툴 직접 호출 ===\n");
  console.log("(MCP 서버가 실행 중이어야 합니다)\n");

  const NaraClawClient = require("../lib/api-client");
  const client = new NaraClawClient();

  const examples = [
    {
      name:   "nara-excavation: explore_record_group",
      server: "nara-excavation",
      tool:   "explore_record_group",
      args:   { recordGroup:"RG331", includeKorean:true, sortBySeries:"relevance" },
    },
    {
      name:   "nara-data: query_education",
      server: "nara-data",
      tool:   "query_education",
      args:   { year:2026, status:"active" },
    },
    {
      name:   "nara-media: generate_subtitle",
      server: "nara-media",
      tool:   "generate_subtitle",
      args:   {
        script: "기록관리교육센터에 오신 것을 환영합니다. 오늘은 공공기록물 관리의 기본 원칙을 배우겠습니다.",
        format: "srt", duration: 60,
      },
    },
    {
      name:   "nara-excavation: identify_korean_records",
      server: "nara-excavation",
      tool:   "identify_korean_records",
      args:   { recordGroups:["RG331","RG554"], minScore:90 },
    },
  ];

  for (const ex of examples) {
    try {
      const result = await client.callMCPTool(ex.server, ex.tool, ex.args);
      console.log(`✓ ${ex.name}`);

      // 결과 요약 출력
      if (ex.tool === "explore_record_group") {
        console.log(`  RG: ${result.recordGroup}, 총 박스: ${result.totalBoxes?.toLocaleString()}`);
        console.log(`  Series: ${result.seriesCount}개`);
      } else if (ex.tool === "query_education") {
        console.log(`  총 강좌: ${result.totalCourses}개, 수강생: ${result.totalEnrolled}명`);
      } else if (ex.tool === "generate_subtitle") {
        console.log(`  자막: ${result.subtitleCount}개, 형식: ${result.format}`);
        console.log(`  SRT 미리보기: ${result.preview?.[0]?.text || "없음"}`);
      } else if (ex.tool === "identify_korean_records") {
        console.log(`  발견: ${result.totalFound}개 Series (총 박스 ${result.totalBoxes})`);
        console.log(`  최우선: ${result.topPriority}개`);
      }
    } catch (err) {
      console.log(`✗ ${ex.name}: ${err.message}`);
    }
    console.log();
  }
}

// ── 예제 6: 멀티 에이전트 ────────────────────────────────────────
async function example6() {
  console.log("=== 예제 6: 멀티 에이전트 병렬 실행 ===\n");
  console.log("(Gateway 서버가 실행 중이어야 합니다)\n");

  const NaraClawClient = require("../lib/api-client");
  const client = new NaraClawClient();

  if (!(await client.isOnline())) {
    console.log("Gateway를 먼저 시작하세요: npm start"); return;
  }

  // 병렬 3개 작업
  const tasks = [
    "이번 달 교육과정 현황과 수강생 이수율을 분석해줘",
    "RG331에서 한국전쟁 관련 미발굴 기록물 현황을 간단히 알려줘",
    "현재 진행 중인 기록물 이관 건 중 우선 처리가 필요한 것을 알려줘",
  ];

  console.log(`${tasks.length}개 작업 병렬 처리 중...`);
  const result = await client.runParallel(tasks);

  result.results?.forEach((r, i) => {
    console.log(`\n[${i+1}] ${tasks[i].slice(0, 40)}...`);
    console.log(`  에이전트: ${r.result?.agentName || r.agent || "??"}`);
    const text = typeof r.result === "string" ? r.result : r.result?.result || "";
    console.log(`  결과: ${text.slice(0, 150)}${text.length > 150 ? "..." : ""}`);
  });
}

// ── 예제 7: 해외 아카이브 검색 전략 ─────────────────────────────
async function example7() {
  console.log("=== 예제 7: 해외 아카이브 검색 전략 ===\n");

  const NaraClawClient = require("../lib/api-client");
  const client = new NaraClawClient();

  const topics = [
    { query:"Korean War POW 1950-1953", sources:["NARA","TNA"] },
    { query:"한국 정전 협정 기록",       sources:["NARA","TNA","DPLA"] },
  ];

  for (const t of topics) {
    console.log(`검색어: "${t.query}"`);

    if (await client.isOnline()) {
      try {
        const result = await client.searchArchives(t.query, t.sources);
        console.log(`  전략 길이: ${(result.strategy||"").length}자`);
        console.log(`  대상: ${t.sources.join(", ")}`);
      } catch (err) {
        console.log(`  오류: ${err.message}`);
      }
    } else {
      // 오프라인: MCP 직접 테스트
      try {
        const NaraClawClient2 = require("../lib/api-client");
        const c2 = new NaraClawClient2();
        const result = await c2.callMCPTool("nara-search", "build_search_strategy", {
          topic:    t.query,
          archives: t.sources,
        });
        console.log(`  검색 키워드: ${result.strategy?.keywords?.slice(0,3).join(", ") || "없음"}`);
        console.log(`  다음 단계: ${result.nextSteps?.[0] || "없음"}`);
      } catch (err) {
        console.log(`  MCP 오류: ${err.message}`);
      }
    }
    console.log();
  }
}

// ── 예제 8: n8n/cURL 웹훅 예시 출력 ─────────────────────────────
async function example8() {
  console.log("=== 예제 8: 웹훅 호출 예시 (cURL) ===\n");

  const TOKEN = process.env.NARA_HOOK_TOKEN || "YOUR_WEBHOOK_TOKEN";
  const BASE  = process.env.NARA_GATEWAY_URL || "http://localhost:18789";

  const examples = [
    {
      title: "에이전트 실행 (기록물 분류)",
      cmd: `curl -X POST ${BASE}/hooks/agent \\
  -H 'Authorization: Bearer ${TOKEN}' \\
  -H 'Content-Type: application/json' \\
  -d '{
    "message": "행정박물_2026_001.hwpx 기록물을 공공기록물관리법에 따라 분류해줘",
    "name": "기록물 분류 요청",
    "deliver": true,
    "channel": "telegram"
  }'`,
    },
    {
      title: "HWPX 자동 처리",
      cmd: `curl -X POST ${BASE}/hooks/hwpx \\
  -H 'Authorization: Bearer ${TOKEN}' \\
  -H 'Content-Type: application/json' \\
  -d '{
    "filename": "공문_2026_001.hwpx",
    "metadata": { "source": "email", "date": "2026-03-15" }
  }'`,
    },
    {
      title: "서버 경보 즉시 처리",
      cmd: `curl -X POST ${BASE}/hooks/wake \\
  -H 'Authorization: Bearer ${TOKEN}' \\
  -H 'Content-Type: application/json' \\
  -d '{ "text": "서고 2층 온도 25도 초과 경보", "mode": "now" }'`,
    },
    {
      title: "멀티 에이전트 병렬 실행",
      cmd: `curl -X POST ${BASE}/api/agent/parallel \\
  -H 'Content-Type: application/json' \\
  -d '{
    "tasks": [
      "이번 달 교육 현황 요약",
      "처리기한 D-1 공문서 목록",
      "NARA RG331 최신 수집 권고"
    ]
  }'`,
    },
  ];

  examples.forEach(({ title, cmd }) => {
    console.log(`# ${title}`);
    console.log(cmd);
    console.log();
  });

  // Python 예시
  console.log("# Python 예시 (requests 라이브러리)");
  console.log(`import requests

TOKEN = "${TOKEN}"
BASE  = "${BASE}"

# 에이전트 실행
resp = requests.post(
    f"{BASE}/hooks/agent",
    headers={"Authorization": f"Bearer {TOKEN}"},
    json={
        "message": "이번 달 교육과정 현황을 알려줘",
        "name":    "교육현황 조회",
        "deliver": True,
        "channel": "telegram",
    }
)
print(resp.status_code, resp.json())`);
}

// ── 실행 ─────────────────────────────────────────────────────────
const EXAMPLES = {
  1: example1,
  2: example2,
  3: example3,
  4: example4,
  5: example5,
  6: example6,
  7: example7,
  8: example8,
  9: example9,
};

async function main() {
  if (exampleNo === 0) {
    console.log("NARA-CLAW 사용 예제\n");
    console.log("실행: node examples/usage.js <번호>\n");
    Object.entries({
      1: "HWPX 파일 생성 + 파싱",
      2: "기록물 파이프라인 처리",
      3: "이관 대장 일괄 생성",
      4: "API 클라이언트 활용",
      5: "MCP 툴 직접 호출",
      6: "멀티 에이전트 실행",
      7: "해외 아카이브 검색",
      8: "웹훅 cURL 예시",
      9: "교육 DB 직접 사용",
    }).forEach(([n, d]) => console.log(`  ${n}. ${d}`));
    return;
  }

  const fn = EXAMPLES[exampleNo];
  if (!fn) { console.error(`예제 ${exampleNo}번이 없습니다. (1-9 범위)`); return; }

  try {
    await fn();
    console.log("\n✓ 예제 완료 — Soli Deo Gloria 🙏");
  } catch (err) {
    console.error(`\n✗ 오류: ${err.message}`);
    if (process.env.DEBUG) console.error(err.stack);
  }
}

main();

// ── 예제 9: DB 직접 사용 ────────────────────────────────────────
async function example9() {
  console.log("=== 예제 9: 교육 DB 직접 사용 ===\n");

  const { getDB } = require("../lib/db");
  const db = getDB();

  // 교육 현황
  const stats = db.getEducationStats(2026);
  console.log(`[2026년 교육 현황]`);
  console.log(`  과정: ${stats.totalCourses}개 | 수강생: ${stats.totalEnrolled}명`);
  console.log(`  이수: ${stats.totalComplete}명 | 이수율: ${stats.avgCompletion}`);

  // 카테고리별 현황
  if (stats.byCategory) {
    console.log(`\n[카테고리별]`);
    Object.entries(stats.byCategory).forEach(([cat, d]) => {
      console.log(`  ${cat}: ${d.count}개 과정, ${d.enrolled}명 수강`);
    });
  }

  // 기록물 현황
  const recStats = db.getRecordsStats();
  console.log(`\n[기록물 현황]`);
  console.log(`  총 ${recStats.total}건 | 활성: ${recStats.active}건 | 만료예정: ${recStats.expiring}건`);

  // 만료 예정
  if (recStats.expiringList.length > 0) {
    console.log(`\n[만료 예정 기록물]`);
    recStats.expiringList.forEach(r => {
      const urgency = r.daysLeft <= 30 ? "🚨" : r.daysLeft <= 60 ? "⚠️" : "📋";
      console.log(`  ${urgency} ${r.title} → ${r.daysLeft}일 남음 (${r.expiryDate})`);
    });
  }

  // 수료증 발급 + HWPX 생성
  console.log(`\n[수료증 발급 시뮬레이션]`);
  const courses = db.courses.all().filter(c => c.status !== "planned");
  if (courses.length > 0) {
    const cert = db.issueCertificate({
      courseId: courses[0].courseId,
      name: "홍길동 (예제)",
      org: "행정안전부",
      hours: courses[0].hours + "시간",
    });
    console.log(`  수료증 번호: ${cert.certNo}`);
    console.log(`  과정명: ${cert.courseTitle}`);
    console.log(`  발급일: ${new Date(cert.issuedAt).toLocaleDateString("ko-KR")}`);

    // HWPX 파일도 생성
    const hwpxLib = require("../lib/hwpx");
    const buf = hwpxLib.createCertificate({
      name: cert.name, org: cert.org, course: cert.courseTitle,
      period: new Date(cert.issuedAt).toLocaleDateString("ko-KR"),
      hours: cert.hours, certNo: cert.certNo,
    });
    console.log(`  HWPX 파일: ${buf.length.toLocaleString()}bytes | SHA-256: ${hwpxLib.computeHash(buf).slice(0,16)}...`);
  }

  // 타임라인 이벤트 + 분석
  console.log(`\n[시계열 분석]`);
  const events = db.getTimelineEvents();
  const { TimelineAnalyzer } = require("../lib/timeline");
  const analyzer = new TimelineAnalyzer(events);
  const density  = analyzer.analyzeDensity();
  const gaps     = analyzer.detectGaps(3);
  console.log(`  이벤트: ${density.total}건 | 기간: ${density.span}`);
  console.log(`  피크 구간: ${density.peaks.map(p => p.year).join(", ") || "없음"}`);
  console.log(`  기록 공백: ${gaps.length}개`);
  gaps.forEach(g => console.log(`    ${g.from}–${g.to}: ${g.gapYears}년 (${g.severity})`));
}

