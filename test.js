#!/usr/bin/env node
/**
 * NARA-CLAW 통합 테스트 수트
 * Jest 없이 Node.js 단독 실행 가능
 *
 * 실행: node test.js [--verbose] [--suite=mcp|api|e2e]
 */

"use strict";

const http   = require("http");
const assert = require("assert");

// ── 색상 ──────────────────────────────────────────────────────────
const C = {
  green:  "\x1b[32m", red:   "\x1b[31m", yellow:"\x1b[33m",
  cyan:   "\x1b[36m", gold:  "\x1b[33m", dim:   "\x1b[2m",
  reset:  "\x1b[0m",  bold:  "\x1b[1m",
};
const ok   = (s) => console.log(`  ${C.green}✓${C.reset} ${s}`);
const fail = (s, e) => console.log(`  ${C.red}✗${C.reset} ${s}${e ? C.dim+"\n    "+e.message+C.reset : ""}`);
const info = (s) => console.log(`\n${C.cyan}── ${s} ──${C.reset}`);
const skip = (s) => console.log(`  ${C.yellow}⊘${C.reset} ${s} (스킵)`);

// ── 설정 ──────────────────────────────────────────────────────────
const args    = process.argv.slice(2);
const VERBOSE = args.includes("--verbose");
const SUITE   = (args.find(a => a.startsWith("--suite=")) || "").replace("--suite=","") || "all";
const GW_PORT = parseInt(process.env.NARA_GATEWAY_PORT || "18789");
const MCP_PORTS = { excavation:3001, vision:3002, search:3003, media:3004, data:3005 };

// ── HTTP 요청 헬퍼 ─────────────────────────────────────────────────
function request(opts, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(opts, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString();
        try { resolve({ status:res.statusCode, data:JSON.parse(text), text }); }
        catch { resolve({ status:res.statusCode, data:null, text }); }
      });
    });
    req.setTimeout(5000, () => { req.destroy(); reject(new Error("timeout")); });
    req.on("error", reject);
    if (body) req.write(typeof body === "string" ? body : JSON.stringify(body));
    req.end();
  });
}

const get  = (port, path)       => request({ hostname:"127.0.0.1", port, path, method:"GET" });
const post = (port, path, body) => request(
  { hostname:"127.0.0.1", port, path, method:"POST", headers:{"Content-Type":"application/json"} },
  body
);

// ── 테스트 러너 ───────────────────────────────────────────────────
let passed = 0, failed = 0, skipped = 0;

async function test(name, fn) {
  try {
    await fn();
    ok(name); passed++;
  } catch (err) {
    fail(name, err); failed++;
    if (VERBOSE) console.error(C.dim + "    " + err.stack + C.reset);
  }
}

function testSkip(name) { skip(name); skipped++; }

// ── MCP 서버 테스트 ────────────────────────────────────────────────
async function testMCPServers() {
  info("MCP 서버 헬스체크");

  for (const [name, port] of Object.entries(MCP_PORTS)) {
    await test(`nara-${name} :${port} 헬스체크`, async () => {
      const res = await get(port, "/health");
      assert.strictEqual(res.status, 200, `HTTP ${res.status}`);
      assert.ok(res.data?.status === "ok", "status != ok");
    });
  }

  info("MCP JSON-RPC — tools/list");

  for (const [name, port] of Object.entries(MCP_PORTS)) {
    await test(`nara-${name} tools/list`, async () => {
      const res = await post(port, "/", { jsonrpc:"2.0", id:1, method:"tools/list", params:{} });
      assert.strictEqual(res.status, 200);
      assert.ok(Array.isArray(res.data?.result?.tools), "tools가 배열이 아님");
      assert.ok(res.data.result.tools.length > 0, "tools가 비어있음");
    });
  }

  info("MCP tools/call — 각 서버 대표 툴");

  await test("nara-excavation: explore_record_group(RG331)", async () => {
    const res = await post(MCP_PORTS.excavation, "/", {
      jsonrpc:"2.0", id:1, method:"tools/call",
      params:{ name:"explore_record_group", arguments:{ recordGroup:"RG331" } },
    });
    assert.strictEqual(res.status, 200);
    const text = res.data?.result?.content?.[0]?.text;
    const data = JSON.parse(text);
    assert.strictEqual(data.recordGroup, "RG331");
    assert.ok(data.series?.length > 0, "Series 목록 없음");
  });

  await test("nara-data: query_education()", async () => {
    const res = await post(MCP_PORTS.data, "/", {
      jsonrpc:"2.0", id:2, method:"tools/call",
      params:{ name:"query_education", arguments:{ year:2026 } },
    });
    const data = JSON.parse(res.data?.result?.content?.[0]?.text || "{}");
    assert.ok(data.totalCourses >= 0, "totalCourses 없음");
  });

  await test("nara-search: build_search_strategy(한국전쟁)", async () => {
    const res = await post(MCP_PORTS.search, "/", {
      jsonrpc:"2.0", id:3, method:"tools/call",
      params:{ name:"build_search_strategy", arguments:{ topic:"한국전쟁", period:"1950-1953" } },
    });
    const data = JSON.parse(res.data?.result?.content?.[0]?.text || "{}");
    assert.ok(data.archiveGuides?.length > 0, "archiveGuides 없음");
  });

  await test("nara-media: generate_subtitle(스크립트)", async () => {
    const res = await post(MCP_PORTS.media, "/", {
      jsonrpc:"2.0", id:4, method:"tools/call",
      params:{ name:"generate_subtitle", arguments:{
        script:"기록관리는 공공기관의 핵심 업무입니다. 체계적인 기록 보존이 중요합니다.",
        format:"srt", duration:120,
      }},
    });
    const data = JSON.parse(res.data?.result?.content?.[0]?.text || "{}");
    assert.ok(data.subtitleCount > 0, "자막 생성 실패");
    assert.ok(data.outputs?.srt?.includes("-->"), "SRT 형식 오류");
  });

  await test("nara-excavation: identify_korean_records(minScore=90)", async () => {
    const res = await post(MCP_PORTS.excavation, "/", {
      jsonrpc:"2.0", id:5, method:"tools/call",
      params:{ name:"identify_korean_records", arguments:{ minScore:90 } },
    });
    const data = JSON.parse(res.data?.result?.content?.[0]?.text || "{}");
    assert.ok(data.totalFound > 0, "결과 없음");
    assert.ok(data.results?.every(r => r.koreanScore >= 90), "점수 필터 오류");
  });
}

// ── Gateway API 테스트 ────────────────────────────────────────────
async function testGatewayAPI() {
  info("Gateway 헬스체크 & 기본 API");

  await test("GET /health", async () => {
    const res = await get(GW_PORT, "/health");
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data?.status, "ok");
    assert.ok(res.data?.name, "name 필드 없음");
  });

  await test("GET / (API 목록)", async () => {
    const res = await get(GW_PORT, "/");
    assert.strictEqual(res.status, 200);
    assert.ok(res.data?.endpoints, "endpoints 없음");
  });

  info("API 엔드포인트");

  await test("GET /api/mcp/status", async () => {
    const res = await get(GW_PORT, "/api/mcp/status");
    assert.strictEqual(res.status, 200);
    assert.ok(res.data?.servers, "servers 필드 없음");
  });

  await test("GET /api/skills", async () => {
    const res = await get(GW_PORT, "/api/skills");
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data?.skills), "skills가 배열이 아님");
  });

  await test("GET /api/workspace", async () => {
    const res = await get(GW_PORT, "/api/workspace");
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data?.files), "files가 배열이 아님");
  });

  await test("GET /api/workspace/WORKSPACE.md", async () => {
    const res = await get(GW_PORT, "/api/workspace/WORKSPACE.md");
    assert.strictEqual(res.status, 200);
    assert.ok(res.data?.content?.includes("국가기록원"), "WORKSPACE.md 내용 오류");
  });

  await test("POST /api/chat (간단한 메시지)", async () => {
    const res = await post(GW_PORT, "/api/chat", { message:"안녕하세요. 테스트입니다." });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data?.reply?.length > 0, "응답이 비어있음");
  });

  await test("POST /api/agent/coordinate (분류 작업)", async () => {
    const res = await post(GW_PORT, "/api/agent/coordinate", {
      task: "공문서 보존기간 판정 기준을 알려줘",
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data?.agent, "agent 필드 없음");
    assert.ok(res.data?.result?.length > 0, "result가 비어있음");
  });

  await test("POST /api/archives/search (검색 전략)", async () => {
    const res = await post(GW_PORT, "/api/archives/search", {
      query: "Korean War", sources: ["NARA", "TNA"],
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data?.strategy, "strategy 없음");
  });

  info("웹훅 인증 테스트");

  await test("POST /hooks/agent (인증 없음 → 401)", async () => {
    const res = await post(GW_PORT, "/hooks/agent", { message:"test" });
    assert.strictEqual(res.status, 401, `예상 401, 실제 ${res.status}`);
  });

  await test("POST /hooks/wake (인증 없음 → 401)", async () => {
    const res = await post(GW_PORT, "/hooks/wake", { text:"test" });
    assert.strictEqual(res.status, 401);
  });
}

// ── 워크스페이스 파일 테스트 ──────────────────────────────────────
async function testWorkspaceFiles() {
  info("워크스페이스 파일 CRUD");

  const fs   = require("fs").promises;
  const path = require("path");

  await test("WORKSPACE.md 존재 확인", async () => {
    const wsPath = path.join(__dirname, "workspace", "WORKSPACE.md");
    await fs.access(wsPath);
  });

  await test("HEARTBEAT.md 존재 확인", async () => {
    const hbPath = path.join(__dirname, "workspace", "HEARTBEAT.md");
    await fs.access(hbPath);
  });

  await test("skills/nara-records-management/skill.md 존재", async () => {
    const sp = path.join(__dirname, "skills", "nara-records-management", "skill.md");
    await fs.access(sp);
  });

  await test("WORKSPACE.md 내용 검증", async () => {
    const wsPath  = path.join(__dirname, "workspace", "WORKSPACE.md");
    const content = await fs.readFile(wsPath, "utf8");
    assert.ok(content.includes("국가기록원"), "국가기록원 미포함");
    assert.ok(content.includes("MCP"), "MCP 섹션 없음");
  });

  await test("PUT /api/workspace/test-memory.md", async () => {
    const res = await post(GW_PORT, "/api/workspace/test-memory.md", {
      content: "# 테스트\n테스트 메모리 파일입니다.",
    });
    assert.ok([200, 201].includes(res.status), `HTTP ${res.status}`);

    // 클린업
    try { await fs.unlink(path.join(__dirname, "workspace", "test-memory.md")); } catch {}
  });
}

// ── MCP 고급 시나리오 ──────────────────────────────────────────────
async function testAdvancedScenarios() {
  info("고급 시나리오 테스트");

  await test("NARA 기록물 발굴 → KNA 대조 파이프라인", async () => {
    // 1단계: RG331 탐색
    const exploreRes = await post(MCP_PORTS.excavation, "/", {
      jsonrpc:"2.0", id:10, method:"tools/call",
      params:{ name:"explore_record_group", arguments:{ recordGroup:"RG331" } },
    });
    const explored = JSON.parse(exploreRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(explored.series?.length > 0);

    // 2단계: 한국 관련 기록물 식별
    const identifyRes = await post(MCP_PORTS.excavation, "/", {
      jsonrpc:"2.0", id:11, method:"tools/call",
      params:{ name:"identify_korean_records", arguments:{ recordGroups:["RG331"], minScore:90 } },
    });
    const identified = JSON.parse(identifyRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(identified.totalFound > 0);

    // 3단계: KNA 대조
    const compareRes = await post(MCP_PORTS.excavation, "/", {
      jsonrpc:"2.0", id:12, method:"tools/call",
      params:{ name:"compare_with_kna", arguments:{ recordGroup:"RG331" } },
    });
    const compared = JSON.parse(compareRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(compared.knaStatus?.totalBoxes > 0);

    // 파이프라인 완료 검증
    assert.ok(explored.totalBoxes > compared.knaStatus.owned, "소장 박스가 전체보다 많음");
  });

  await test("교육 강의 전체 미디어 패키지 생성", async () => {
    const script = "기록관리란 공공기관이 업무 수행 과정에서 생산한 기록물을 체계적으로 관리하는 것입니다. 기록물은 영구보존, 10년, 5년 등의 보존기간을 가집니다.";

    // 1. 자막 생성
    const subRes = await post(MCP_PORTS.media, "/", {
      jsonrpc:"2.0", id:20, method:"tools/call",
      params:{ name:"generate_subtitle", arguments:{ script, format:"all", duration:180 } },
    });
    const subtitle = JSON.parse(subRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(subtitle.outputs?.srt);
    assert.ok(subtitle.outputs?.vtt);

    // 2. 메타데이터 생성
    const metaRes = await post(MCP_PORTS.media, "/", {
      jsonrpc:"2.0", id:21, method:"tools/call",
      params:{ name:"create_video_metadata", arguments:{
        title:"기록관리 기초 교육", content:script, duration:180, level:"beginner",
      }},
    });
    const meta = JSON.parse(metaRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(meta.tags?.includes("기록관리"));

    // 3. 학습 가이드
    const guideRes = await post(MCP_PORTS.media, "/", {
      jsonrpc:"2.0", id:22, method:"tools/call",
      params:{ name:"generate_learning_guide", arguments:{
        lectureContent:script, lectureTitle:"기록관리 기초", includeQuiz:true, quizCount:3,
      }},
    });
    const guide = JSON.parse(guideRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(guide.learningObjectives?.length > 0);
    assert.ok(guide.quiz?.length >= 3);
  });

  await test("멀티 아카이브 검색 → 원문 복사 신청서 생성", async () => {
    // 1. 검색 전략
    const stratRes = await post(MCP_PORTS.search, "/", {
      jsonrpc:"2.0", id:30, method:"tools/call",
      params:{ name:"build_search_strategy", arguments:{ topic:"한국전쟁", period:"1950-1953", archives:["NARA","TNA"] } },
    });
    const strat = JSON.parse(stratRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(strat.strategy?.keywords?.length > 0);

    // 2. 복사 신청서 생성
    const reqRes = await post(MCP_PORTS.excavation, "/", {
      jsonrpc:"2.0", id:31, method:"tools/call",
      params:{ name:"generate_copy_request", arguments:{
        records: [{ recordGroup:"RG331", series:"A1-1349", boxNumber:"184", folderTitle:"Korean War POW" }],
        requestType:"digital_copy", purpose:"학술 연구",
      }},
    });
    const req = JSON.parse(reqRes.data?.result?.content?.[0]?.text || "{}");
    assert.ok(req.requestNumber?.startsWith("NARA-REQ-"));
    assert.ok(req.form?.includes("국가기록원"));
  });
}

// ── 메인 실행 ────────────────────────────────────────────────────
async function main() {
  console.log(`\n${C.bold}${C.gold}🦞 NARA-CLAW 통합 테스트${C.reset}`);
  console.log(`${C.dim}  Suite: ${SUITE} | Gateway: :${GW_PORT}${C.reset}\n`);

  const suites = {
    mcp:      testMCPServers,
    api:      testGatewayAPI,
    workspace:testWorkspaceFiles,
    e2e:      testAdvancedScenarios,
    hwpx:     testHWPXAPI,
    db:       testDBAPI,
    timeline: testTimelineAPI,
    search:   testSearchAPI,
    diagnose: testDiagnostics,
    all:      async () => {
      await testMCPServers();
      await testGatewayAPI();
      await testWorkspaceFiles();
      await testAdvancedScenarios();
      await testHWPXAPI();
      await testDBAPI();
      await testTimelineAPI();
      await testSearchAPI();
      await testDiagnostics();
    },
  };

  const runner = suites[SUITE] || suites.all;
  const start  = Date.now();

  try {
    await runner();
  } catch (err) {
    console.error(`\n${C.red}테스트 실행 오류:${C.reset}`, err.message);
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(2);

  console.log(`\n${C.bold}${"─".repeat(40)}${C.reset}`);
  console.log(`${C.green}  통과: ${passed}${C.reset}  ${C.red}실패: ${failed}${C.reset}  ${C.yellow}스킵: ${skipped}${C.reset}  ${C.dim}(${elapsed}s)${C.reset}`);

  if (failed > 0) {
    console.log(`\n${C.yellow}  ⚠ 서비스가 실행 중인지 확인하세요: ./kyle-claw start${C.reset}`);
    process.exit(1);
  } else {
    console.log(`\n${C.green}  ✓ 모든 테스트 통과 — Soli Deo Gloria 🙏${C.reset}`);
  }
}

main();

// ── HWPX API 테스트 (신규 엔드포인트) ────────────────────────────
async function testHWPXAPI() {
  info("HWPX API 엔드포인트");

  // 테스트용 공문서 Base64 생성
  const hwpxLib = require("./lib/hwpx");
  const buf     = hwpxLib.createOfficialDocument({
    recipient:   "테스트 기관장",
    subject:     "테스트 공문서",
    body:        "통합 테스트용 공문서 본문입니다. 기록관리교육센터 NARA-CLAW.",
    attachments: "붙임 없음",
  });
  const fileBase64 = buf.toString("base64");

  // 1. HWPX 파싱
  await test("POST /api/hwpx/parse — 텍스트·해시·문단 반환", async () => {
    const res = await post(GW_PORT, "/api/hwpx/parse", { fileBase64, filename:"test.hwpx" });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.text?.length   > 0, "text 비어있음");
    assert.ok(res.data.hash?.length  === 64, "SHA-256 64자 아님");
    assert.ok(res.data.paragraphs?.length > 0, "paragraphs 없음");
    assert.ok(res.data.markdown?.length > 0, "markdown 없음");
    assert.ok(res.data.fileSize > 0, "fileSize 0");
  });

  await test("POST /api/hwpx/parse — Base64 없으면 400", async () => {
    const res = await post(GW_PORT, "/api/hwpx/parse", { filename:"test.hwpx" });
    assert.strictEqual(res.status, 400);
  });

  // 2. HWPX 생성 — official template
  await test("POST /api/hwpx/generate (official) — Base64 Buffer 반환", async () => {
    const res = await post(GW_PORT, "/api/hwpx/generate", {
      template: "official",
      data: { recipient:"기관장", subject:"생성 테스트", body:"본문" },
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.fileBase64?.length > 0, "fileBase64 없음");
    assert.ok(res.data.fileSize > 100, `파일 크기 너무 작음: ${res.data.fileSize}`);
    assert.strictEqual(res.data.hash?.length, 64, "SHA-256 없음");
    // 생성된 파일 재파싱 검증
    const reparsed = hwpxLib.parse(Buffer.from(res.data.fileBase64, "base64"));
    assert.ok(reparsed.text.includes("기관장") || reparsed.text.includes("생성 테스트"),
      "생성된 문서에 내용 없음");
  });

  // 3. 이관 대장 생성
  await test("POST /api/hwpx/generate (transfer) — 이관대장 생성", async () => {
    const res = await post(GW_PORT, "/api/hwpx/generate", {
      template: "transfer",
      data: {
        records: [
          { title:"문서A", year:"2026", retention:"10년", type:"공문서", disclosure:"공개", recordNo:"A-001" },
          { title:"문서B", year:"2025", retention:"영구",  type:"행정박물",disclosure:"공개", recordNo:"B-001" },
        ],
        fromOrg: "처리과", toOrg: "기록관",
      },
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.fileBase64?.length > 0);
    // 재파싱해서 표 확인
    const buf2    = Buffer.from(res.data.fileBase64, "base64");
    const parsed2 = hwpxLib.parse(buf2);
    assert.ok(parsed2.tables.length > 0, "이관대장에 표 없음");
  });

  // 4. 수료증 생성
  await test("POST /api/hwpx/generate (certificate) — 수료증 생성", async () => {
    const res = await post(GW_PORT, "/api/hwpx/generate", {
      template: "certificate",
      data: { name:"홍길동", org:"행안부", course:"기초과정", period:"2026.04.07", hours:"16시간" },
    });
    assert.strictEqual(res.status, 200);
    const buf3    = Buffer.from(res.data.fileBase64, "base64");
    const parsed3 = hwpxLib.parse(buf3);
    assert.ok(parsed3.text.includes("홍길동"), "수료증에 이름 없음");
  });

  // 5. parse → generate → re-parse 왕복 무결성
  await test("HWPX 왕복 무결성 — parse→generate→re-parse hash 일치", async () => {
    const genRes = await post(GW_PORT, "/api/hwpx/generate", {
      template: "official",
      data: { subject:"왕복 무결성 테스트", body:"내용" },
    });
    const genHash = genRes.data.hash;

    const parseRes = await post(GW_PORT, "/api/hwpx/parse", {
      fileBase64: genRes.data.fileBase64,
    });
    assert.strictEqual(parseRes.data.hash, genHash, "생성→파싱 해시 불일치");
  });
}

// ── DB·교육·기록물 통합 테스트 ───────────────────────────────────
async function testDBAPI() {
  info("교육·기록물 DB API");

  await test("GET /api/education/stats", async () => {
    const res = await get(GW_PORT, "/api/education/stats");
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.totalCourses >= 0, "totalCourses 없음");
    assert.ok(typeof res.data.avgCompletion === "string", "avgCompletion 없음");
    assert.ok(Array.isArray(res.data.courses), "courses 배열 아님");
    assert.ok(typeof res.data.byCategory === "object", "byCategory 없음");
  });

  await test("GET /api/education/stats?year=2026", async () => {
    const res = await get(GW_PORT, "/api/education/stats?year=2026");
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.year, "2026");
  });

  await test("POST /api/education/certificate — 수료증 발급 + HWPX", async () => {
    // 실제 courseId 조회
    const statsRes = await get(GW_PORT, "/api/education/stats?year=2026");
    const courseId = statsRes.data.courses?.[0]?.courseId;
    assert.ok(courseId, "테스트용 과정 없음");

    const res = await post(GW_PORT, "/api/education/certificate", {
      courseId, name: "통합테스트사용자", org: "테스트기관",
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.certNo?.startsWith("NARA-"), `certNo 형식: ${res.data.certNo}`);
    assert.ok(res.data.fileBase64?.length > 0, "HWPX Base64 없음");
    assert.strictEqual(res.data.hash?.length, 64, "SHA-256 64자");
  });

  await test("GET /api/records/stats", async () => {
    const res = await get(GW_PORT, "/api/records/stats");
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.total >= 0, "total 없음");
    assert.ok(Array.isArray(res.data.expiringList), "expiringList 배열 아님");
    assert.ok(typeof res.data.byType === "object", "byType 없음");
  });

  await test("GET /api/records/expiring?days=365", async () => {
    const res = await get(GW_PORT, "/api/records/expiring?days=365");
    assert.strictEqual(res.status, 200);
    assert.ok(Array.isArray(res.data.items), "items 배열 아님");
    assert.strictEqual(res.data.daysThreshold, 365);
  });

  await test("POST /api/records/register", async () => {
    const unique = "TEST-INTEG-" + Date.now();
    const res = await post(GW_PORT, "/api/records/register", {
      title: "통합테스트 기록물", type: "보고서", year: 2026,
      retention: "5년", recordNo: unique, archive: "KNA",
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.recordNo, unique);
    assert.ok(res.data.hash?.length === 16, `hash: ${res.data.hash}`);
    assert.ok(res.data.expiryDate, "만료일 없음");
  });
}

// ── 타임라인 API 통합 테스트 ─────────────────────────────────────
async function testTimelineAPI() {
  info("타임라인 API");

  const sampleEvents = [
    { id:"t1", title:"한국전쟁 발발", date:"1950", archive:"NARA", importance:3.0 },
    { id:"t2", title:"인천상륙작전", date:"1950", archive:"NARA", importance:2.5 },
    { id:"t3", title:"정전 협정",    date:"1953", archive:"TNA",  importance:3.0 },
    { id:"t4", title:"국가재건",     date:"1961", archive:"KNA",  importance:1.5 },
    { id:"t5", title:"기록관리법",   date:"1999", archive:"KNA",  importance:2.0 },
  ];

  await test("POST /api/timeline — 기본 분석", async () => {
    const res = await post(GW_PORT, "/api/timeline", { events: sampleEvents });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.density?.total === sampleEvents.length, "total 불일치");
    assert.ok(Array.isArray(res.data.gaps), "gaps 배열 아님");
    assert.ok(Array.isArray(res.data.correlations), "correlations 배열 아님");
    assert.ok(res.data.svg?.startsWith("<svg"), "SVG 없음");
    assert.ok(typeof res.data.annals === "string", "annals 없음");
    assert.ok(res.data.chartData?.lineData, "lineData 없음");
    assert.ok(res.data.chartData?.donutData, "donutData 없음");
  });

  await test("POST /api/timeline — 밀도 피크 탐지 (1950년)", async () => {
    const res = await post(GW_PORT, "/api/timeline", { events: sampleEvents, options: { binSize: 1 } });
    const bins = res.data.density.bins;
    const bin1950 = bins.find(b => b.year === 1950);
    assert.ok(bin1950?.count === 2, `1950년 2건이어야 함: ${bin1950?.count}`);
  });

  await test("POST /api/timeline — 공백 탐지 (1953→1961)", async () => {
    const res = await post(GW_PORT, "/api/timeline", { events: sampleEvents });
    const gap = res.data.gaps.find(g => g.from === 1953 && g.to === 1961);
    assert.ok(gap, "1953→1961 공백 미탐지");
    assert.ok(gap.gapYears > 5, `공백이 너무 짧음: ${gap.gapYears}`);
  });

  await test("POST /api/timeline/lifecycle — 생애주기 시뮬레이션", async () => {
    const res = await post(GW_PORT, "/api/timeline/lifecycle", {
      productionYear: 1950, retentionYears: "10년", type: "작전명령",
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.data.lifecycle.production, 1950);
    assert.strictEqual(res.data.lifecycle.transfer, 1960);
    assert.ok(!res.data.lifecycle.isPermanent, "영구가 아니어야 함");
    assert.ok(res.data.svg?.startsWith("<svg"), "생애주기 SVG 없음");
  });

  await test("POST /api/timeline/lifecycle — 영구 기록물", async () => {
    const res = await post(GW_PORT, "/api/timeline/lifecycle", {
      productionYear: 1945, retentionYears: "영구",
    });
    assert.ok(res.data.lifecycle.isPermanent, "영구 설정 오류");
    assert.strictEqual(res.data.lifecycle.disposal, null, "폐기일이 null이어야 함");
  });

  await test("POST /api/timeline — 빈 이벤트 → 400", async () => {
    const res = await post(GW_PORT, "/api/timeline", { events: [] });
    assert.strictEqual(res.status, 400, `예상 400, 실제 ${res.status}`);
  });
}

// ── 하이브리드 검색 API 통합 테스트 ─────────────────────────────
async function testSearchAPI() {
  info("하이브리드 검색 API");

  await test("POST /api/search/hybrid — 기본 검색", async () => {
    const res = await post(GW_PORT, "/api/search/hybrid", {
      query: "한국전쟁 포로", topK: 5,
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.totalFound >= 0, "totalFound 없음");
    assert.ok(typeof res.data.searchTimeMs === "number", "searchTimeMs 없음");
    assert.ok(res.data.method?.includes("BM25"), "method 없음");
    assert.ok(Array.isArray(res.data.results), "results 배열 아님");
  });

  await test("POST /api/search/hybrid — 연도 힌트 필터", async () => {
    const res = await post(GW_PORT, "/api/search/hybrid", {
      query: "Korean War", topK: 5, yearHint: "1950-1953",
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.data.method?.includes("BM25"), "알고리즘 확인");
  });

  await test("POST /api/search/hybrid — 지식그래프 포함", async () => {
    const res = await post(GW_PORT, "/api/search/hybrid", {
      query: "NARA 기록물", topK: 5, buildGraph: true,
    });
    assert.strictEqual(res.status, 200);
    // 결과가 있을 때만 그래프 확인
    if (res.data.results?.length > 0) {
      assert.ok(res.data.graph?.stats, "지식그래프 stats 없음");
    }
  });

  await test("POST /api/search/hybrid — 쿼리 없음 → 400", async () => {
    const res = await post(GW_PORT, "/api/search/hybrid", { topK: 5 });
    assert.strictEqual(res.status, 400, `예상 400, 실제 ${res.status}`);
  });
}

// ── 자가 진단 테스트 ────────────────────────────────────────────
async function testDiagnostics() {
  info("자가 진단 엔드포인트");

  await test("GET /api/system/diagnose — 구조 확인", async () => {
    const res = await get(GW_PORT, "/api/system/diagnose");
    assert.ok([200, 207].includes(res.status), `HTTP ${res.status}`);
    const d = res.data;
    assert.ok(d.system?.includes("NARA-CLAW"), "system 필드 없음");
    assert.ok(typeof d.gateway === "object",   "gateway 없음");
    assert.ok(typeof d.config  === "object",   "config 없음");
    assert.ok(typeof d.libraries === "object", "libraries 없음");
    assert.ok(typeof d.mcp === "object",       "mcp 없음");
    assert.ok(typeof d.db  === "object",       "db 없음");
    assert.ok(typeof d.elapsed === "number",   "elapsed 없음");
    assert.ok(typeof d.summary === "object",   "summary 없음");
    assert.ok(d.summary.mcpOnline?.includes("/5"), "mcpOnline 형식 오류");
  });

  await test("/api/system/diagnose — lib 전체 정상", async () => {
    const res = await get(GW_PORT, "/api/system/diagnose");
    const libs = res.data.libraries;
    const failed = Object.entries(libs).filter(([,v]) => v !== "ok");
    assert.strictEqual(failed.length, 0,
      `라이브러리 오류: ${failed.map(([k,v]) => `${k}=${v}`).join(", ")}`);
  });

  await test("/api/system/diagnose — DB 정상", async () => {
    const res = await get(GW_PORT, "/api/system/diagnose");
    assert.strictEqual(res.data.db.status, "ok", `DB 상태: ${res.data.db.status}`);
    assert.ok(res.data.db.courses >= 0, "courses 음수");
    assert.ok(res.data.db.records >= 0, "records 음수");
  });

  await test("/api/system/diagnose — 응답 속도 < 10초", async () => {
    const start = Date.now();
    await get(GW_PORT, "/api/system/diagnose");
    const ms = Date.now() - start;
    assert.ok(ms < 10000, `너무 느림: ${ms}ms`);
  });
}
