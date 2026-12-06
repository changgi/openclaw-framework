"use strict";
/* NARA-CLAW Smoke Test — node scripts/smoke-test.js */

const assert = require("assert");
const path   = require("path");
const C = { g:"\x1b[32m",r:"\x1b[31m",c:"\x1b[36m",b:"\x1b[1m",d:"\x1b[2m",n:"\x1b[0m" };

let ok=0, fail=0;
async function ck(label, fn) {
  try { await fn(); process.stdout.write(`  ${C.g}✓${C.n} ${label}\n`); ok++; }
  catch(e) { process.stdout.write(`  ${C.r}✗${C.n} ${label}\n${C.d}    ${e.message}${C.n}\n`); fail++; }
}
function sec(t) { process.stdout.write(`\n${C.b}${t}${C.n}\n`); }

(async () => {
  console.log(`\n${C.b}${C.c}🦞 NARA-CLAW Smoke Test${C.n}\n`);

  // HWPX
  sec("HWPX");
  const hwpx = require("../lib/hwpx");
  await ck("공문서 생성·파싱 왕복", async () => {
    const buf = hwpx.createOfficialDocument({ subject:"Smoke", body:"본문" });
    const p   = hwpx.parse(buf);
    assert.ok(p.text.length > 0 && p.hash.length === 64);
  });
  await ck("수료증 이름 포함", async () => {
    const buf = hwpx.createCertificate({ name:"스모크", org:"기관", course:"과정", period:"2026", hours:"8h" });
    assert.ok(hwpx.parse(buf).text.includes("스모크"));
  });
  await ck("이관대장 표 생성", async () => {
    const buf = hwpx.createTransferLedger([{ title:"A", year:"2026", retention:"5년", type:"문서", disclosure:"공개", recordNo:"A-001" }]);
    assert.ok(hwpx.parse(buf).tables.length > 0);
  });
  await ck("SHA-256 무결성", async () => {
    const buf = hwpx.createOfficialDocument({ subject:"무결성" });
    assert.ok(hwpx.verifyIntegrity(buf, hwpx.computeHash(buf)).valid);
  });
  await ck("Markdown 변환", async () => {
    const md = hwpx.toMarkdown(hwpx.createOfficialDocument({ subject:"MD", body:"내용" }));
    assert.ok(md.includes("#"));
  });

  // Retrieval
  sec("Hybrid Retrieval");
  const { HybridRetriever, BM25Index, ArchivalKnowledgeGraph, tokenize, rrfFusion, temporalScore } = require("../lib/retrieval");
  await ck("BM25 검색 결과 반환", async () => {
    const b = new BM25Index();
    b.index([{ id:"A", text:"Korean War POW 포로", metadata:{ id:"A", title:"POW", archive:"NARA" } }]);
    const r = b.search("Korean War POW");
    assert.ok(r.length > 0 && r[0].doc.id === "A");
  });
  await ck("HybridRetriever.search()", async () => {
    const ret = new HybridRetriever({ useReranking:false });
    ret.index([{ id:"X", title:"POW Korea", description:"포로", archive:"NARA", dates:"1950" }]);
    const res = await ret.search("한국전쟁 포로", { topK:5 });
    assert.ok(typeof res.searchTimeMs === "number");
  });
  await ck("KnowledgeGraph 노드·엣지·PageRank", async () => {
    const g = new ArchivalKnowledgeGraph();
    g.addNode("q","topic","쿼리"); g.addNode("r","record","기록물");
    g.addEdge("q","r","mentions",1.0);
    const c = g.computeCentrality();
    assert.ok(Object.keys(c).length === 2);
  });
  await ck("Temporal Decay 1950=2.0", async () => {
    assert.strictEqual(temporalScore(1950,"1950-1953"), 2.0);
  });
  await ck("RRF Fusion B가 1위", async () => {
    const r = rrfFusion([[{id:"A"},{id:"B"}],[{id:"B"},{id:"C"}]]);
    assert.strictEqual(r[0].id, "B");
  });

  // Timeline
  sec("Timeline");
  const { TimelineAnalyzer } = require("../lib/timeline");
  const EVTS = [
    { id:"1", title:"한국전쟁", date:"1950", archive:"NARA", importance:3 },
    { id:"2", title:"정전",     date:"1953", archive:"TNA",  importance:3 },
    { id:"3", title:"기록법",   date:"1999", archive:"KNA",  importance:2 },
  ];
  await ck("밀도 분석 total=3", async () => {
    assert.strictEqual(new TimelineAnalyzer(EVTS).analyzeDensity().total, 3);
  });
  await ck("Gap Analysis 최소 1개", async () => {
    const gaps = new TimelineAnalyzer(EVTS).detectGaps(2);
    assert.ok(gaps.length > 0 && gaps[0].gapYears >= 2);
  });
  await ck("SVG 생성", async () => {
    const svg = new TimelineAnalyzer(EVTS).toSVG({ title:"S" });
    assert.ok(svg.startsWith("<svg") && svg.endsWith("</svg>"));
  });
  await ck("생애주기 시뮬레이션", async () => {
    const lc = new TimelineAnalyzer([]).simulateLifecycle({ productionYear:1950, retentionYears:"10년" });
    assert.strictEqual(lc.production, 1950);
    assert.strictEqual(lc.transfer, 1960);
    assert.ok(!lc.isPermanent);
  });

  // Database
  sec("Database");
  const { getDB, recoverFromWAL } = require("../lib/db");
  const db = getDB();
  await ck("교육 통계 (2026)", async () => {
    const s = db.getEducationStats(2026);
    assert.ok(s.totalCourses >= 0 && typeof s.avgCompletion === "string");
  });
  await ck("기록물 통계", async () => {
    const s = db.getRecordsStats();
    assert.ok(s.total >= 0 && Array.isArray(s.expiringList));
  });
  await ck("수료증 발급", async () => {
    const courses = db.courses.all();
    if (courses.length > 0) {
      const cert = db.issueCertificate({ courseId:courses[0].courseId, name:"Smoke", org:"Org" });
      assert.ok(cert.certNo.startsWith("NARA-"));
    }
  });
  await ck("기록물 등록 + 만료일", async () => {
    const rec = db.registerRecord({ title:"smoke", type:"문서", year:2026, retention:"5년", recordNo:"SMOKE-"+Date.now() });
    assert.ok(rec.expiryDate && rec.hash.length === 16);
  });
  await ck("WAL 복구 함수", async () => {
    const r = recoverFromWAL("courses");
    assert.ok(typeof r.recovered === "number");
  });

  // Paper Generator
  sec("Paper Generator");
  const { CitationFormatter } = require("../lib/paper-generator");
  await ck("Chicago 각주", async () => {
    const fn = CitationFormatter.footnote({ title:"POW", archive:"NARA", recordGroup:"RG554", dates:"1950" }, 1);
    assert.ok(fn.startsWith("1)") && fn.includes("NARA"));
  });
  await ck("참고문헌 마침표 종료", async () => {
    assert.ok(CitationFormatter.bibliography({ title:"T", archive:"NARA", dates:"1950" }).endsWith("."));
  });
  await ck("NARA 인용 형식", async () => {
    const c = CitationFormatter.naraRecord({ recordGroup:"RG554", box:"45", title:"P", date:"1951" });
    assert.ok(c.includes("RG554") && c.includes("NARA II"));
  });

  // Streaming
  sec("Streaming");
  const { setupSSE, sendSSE, createStreamHandler } = require("../lib/streaming");
  await ck("핸들러 팩토리 (req,res 2인자)", async () => {
    const h = createStreamHandler(null, async()=>({ messages:[], system:"", model:"", maxTokens:0 }));
    assert.strictEqual(typeof h, "function");
    assert.strictEqual(h.length, 2);
  });

  // Logger
  sec("Logger");
  const createLogger = require("../lib/logger");
  await ck("모든 레벨 메서드 존재", async () => {
    const log = createLogger("smoke");
    ["info","warn","error","debug","ok","time","claude","mcp"].forEach(m =>
      assert.strictEqual(typeof log[m], "function", `${m} 없음`)
    );
  });

  // Env
  sec("Environment");
  const { getConfig } = require("../lib/env");
  await ck("getConfig() 구조 유효", async () => {
    const cfg = getConfig();
    assert.ok(cfg.server.port > 0 && cfg.server.port < 65536);
    assert.ok(typeof cfg.anthropic.model === "string");
  });

  // API Client
  sec("API Client");
  const NaraClawClient = require("../lib/api-client");
  await ck("baseUrl 정규화", async () => {
    assert.strictEqual(new NaraClawClient({ baseUrl:"http://localhost:18789/" }).baseUrl, "http://localhost:18789");
  });
  await ck("오프라인 → isOnline() false", async () => {
    assert.strictEqual(await new NaraClawClient({ baseUrl:"http://localhost:59999", timeout:200 }).isOnline(), false);
  });

  // Records Pipeline
  sec("Records Pipeline");
  const { RecordsPipeline } = require("../lib/records-pipeline");
  await ck("parse 스텝 성공 (API 불필요)", async () => {
    const buf = hwpx.createOfficialDocument({ subject:"Pipeline Smoke" });
    const p   = new RecordsPipeline({ anthropicApiKey:"" });
    p._classifyRecord = async () => ({ document_type:"공문서", retention_period:"10년", legal_basis:"법령", disclosure:"공개", confidence:0.9 });
    const r   = await p.process(buf, "smoke.hwpx");
    assert.ok(r.parsed?.paragraphs?.length > 0 && r.hash?.length === 64);
  });
  await ck("fallback 분류 + 관리번호 형식", async () => {
    const p  = new RecordsPipeline({ anthropicApiKey:"" });
    const cl = p._fallbackClassification("보고서_2026.hwpx", {});
    const no = p._generateRecordNumber(cl);
    assert.ok(no.split("-").length === 3 && /\d{4}/.test(no.split("-")[1]));
  });

  // 결과
  const total = ok + fail;
  process.stdout.write(`\n${C.b}${"━".repeat(44)}${C.n}\n`);
  process.stdout.write(`  ${C.g}통과: ${ok}${C.n}  ${fail>0?C.r:C.g}실패: ${fail}${C.n}  ${C.d}전체: ${total}${C.n}\n\n`);
  if (fail > 0) { process.stdout.write(`${C.r}${C.b}Smoke Test 실패 있음${C.n}\n\n`); process.exit(1); }
  else process.stdout.write(`${C.g}${C.b}  ✓ 전체 ${ok}개 통과 — Soli Deo Gloria 🙏${C.n}\n\n`);
})();
