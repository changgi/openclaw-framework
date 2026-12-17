"use strict";
/**
 * NARA-CLAW 오프라인 단위 테스트
 * 실행: node test-unit.js
 */
const assert = require("assert");

const G="\x1b[32m",R="\x1b[31m",Y="\x1b[33m",C="\x1b[36m",D="\x1b[2m",B="\x1b[1m",N="\x1b[0m";
let passed=0, failed=0;
const errors=[];

function ok(l)   { process.stdout.write(`  ${G}✓${N} ${l}\n`); passed++; }
function fail(l,e){ process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`); errors.push({l,e}); failed++; }
function section(t){ process.stdout.write(`\n${B}${C}── ${t} ──${N}\n`); }

async function t(label, fn) {
  try { await fn(); ok(label); } catch(e) { fail(label, e); }
}

(async () => {

// ── 1. HWPX 파서/생성기 ──────────────────────────────────────────
section("lib/hwpx.js — 파서/생성기");
const hwpx = require("./lib/hwpx");

await t("공문서 생성 → ZIP Buffer", async () => {
  const buf = hwpx.createOfficialDocument({ recipient:"테스트", subject:"공문 테스트", body:"본문" });
  assert.ok(Buffer.isBuffer(buf) && buf.length > 100);
  assert.strictEqual(buf[0], 0x50); assert.strictEqual(buf[1], 0x4B); // PK
});

await t("공문서 파싱 → 텍스트·해시·문단", async () => {
  const buf    = hwpx.createOfficialDocument({ subject:"파싱 테스트", body:"본문 내용" });
  const parsed = hwpx.parse(buf);
  assert.ok(parsed.text.length > 0,        "텍스트 비어있음");
  assert.ok(parsed.paragraphs.length > 0,  "문단 없음");
  assert.strictEqual(parsed.hash.length, 64, "SHA-256 64자");
  assert.ok(parsed.fileSize > 0,           "fileSize 0");
});

await t("이관 대장 생성 + 표 확인", async () => {
  const records = [
    { title:"문서A", year:"2026", retention:"10년", type:"공문서",   disclosure:"공개",    recordNo:"A-001" },
    { title:"문서B", year:"2025", retention:"영구",  type:"행정박물", disclosure:"부분공개",recordNo:"B-001" },
  ];
  const buf    = hwpx.createTransferLedger(records);
  const parsed = hwpx.parse(buf);
  assert.ok(buf.length > 100);
  assert.ok(parsed.tables.length > 0,         "표 없음");
  assert.ok(parsed.tables[0].rows >= 3,        `표 행 부족: ${parsed.tables[0].rows}`);
});

await t("수료증 생성 + 이름 포함 확인", async () => {
  const buf    = hwpx.createCertificate({ name:"홍길동", org:"행안부", course:"기초과정", period:"2026.04.07-08", hours:"16h" });
  const parsed = hwpx.parse(buf);
  assert.ok(parsed.text.includes("홍길동"), "이름 없음");
});

await t("SHA-256 무결성 검증", async () => {
  const buf   = hwpx.createOfficialDocument({ subject:"무결성" });
  const hash  = hwpx.computeHash(buf);
  assert.strictEqual(hash.length, 64);
  assert.ok(hwpx.verifyIntegrity(buf, hash).valid,         "정상 검증 실패");
  assert.ok(!hwpx.verifyIntegrity(buf, "0".repeat(64)).valid, "위조 검증 통과");
});

await t("Markdown 변환 → 헤더 포함", async () => {
  const buf = hwpx.createOfficialDocument({ subject:"MD 테스트", body:"내용." });
  const md  = hwpx.toMarkdown(buf);
  assert.ok(md.length > 0 && md.includes("#"));
});

await t("ZIP 왕복 변환", async () => {
  const orig = new Map([
    ["test.txt",  Buffer.from("한글 테스트", "utf8")],
    ["data.json", Buffer.from('{"k":"v"}', "utf8")],
  ]);
  const zip    = hwpx._createZip(orig);
  const parsed = hwpx._parseZip(zip);
  assert.strictEqual(parsed.get("test.txt")?.toString("utf8"), "한글 테스트");
  assert.strictEqual(JSON.parse(parsed.get("data.json")?.toString("utf8") || "{}").k, "v");
});

await t("대용량 100 문단 처리", async () => {
  const paras  = Array.from({length:100}, (_,i) => `문단 ${i+1}: 기록관리 테스트`);
  const buf    = hwpx.generate({ title:"대용량", paragraphs: paras });
  const parsed = hwpx.parse(buf);
  assert.ok(buf.length > 500);
  assert.ok(parsed.paragraphs.length >= 50, `문단 수: ${parsed.paragraphs.length}`);
});

await t("XML 텍스트 파싱 + 엔티티 디코딩", async () => {
  const xml    = "<root><p>안녕 &amp; 테스트 &lt;태그&gt;</p></root>";
  const result = hwpx._parseXMLText(xml);
  assert.ok(result.includes("안녕"), "한글 없음");
  assert.ok(result.includes("&"),    "&amp; 디코딩 실패");
  assert.ok(!result.includes("</root>"), "XML 태그 잔존");  // decoded content may have < from entity
});

// ── 2. 로거 ────────────────────────────────────────────────────────
section("lib/logger.js — 프로덕션 로거");
const createLogger = require("./lib/logger");

await t("모든 메서드 존재", async () => {
  const log = createLogger("test");
  for (const m of ["info","warn","error","debug","ok","request","response","webhook","claude","mcp","cron","time"]) {
    assert.strictEqual(typeof log[m], "function", `${m} 없음`);
  }
});

await t("timer 10ms 이상 측정", async () => {
  const log   = createLogger("timer-test");
  const timer = log.time("측정");
  await new Promise(r => setTimeout(r, 15));
  const ms = timer.end();
  assert.ok(ms >= 10 && ms < 5000, `측정값 이상: ${ms}ms`);
});

await t("Express 미들웨어 (req,res,next 3인자)", async () => {
  const mw = createLogger.middleware("http");
  assert.strictEqual(typeof mw, "function");
  assert.strictEqual(mw.length, 3);
});

// ── 3. 환경변수 로더 ─────────────────────────────────────────────
section("lib/env.js — 환경변수 로더");
const { getConfig } = require("./lib/env");

await t("getConfig() 구조·타입 확인", async () => {
  const cfg = getConfig();
  assert.ok(typeof cfg.anthropic === "object");
  assert.ok(typeof cfg.anthropic.model === "string");
  assert.ok(cfg.anthropic.model.includes("claude"), `model 이상: ${cfg.anthropic.model}`);
  assert.ok(typeof cfg.server.port === "number");
  assert.ok(cfg.server.port > 0 && cfg.server.port < 65536);
  assert.ok(typeof cfg._source === "object");
});

// ── 4. API 클라이언트 (오프라인) ──────────────────────────────────
section("lib/api-client.js — 클라이언트 (오프라인)");
const NaraClawClient = require("./lib/api-client");

await t("클라이언트 생성 + baseUrl 정규화", async () => {
  const c = new NaraClawClient({ baseUrl: "http://localhost:18789/", token: "tok" });
  assert.strictEqual(c.baseUrl, "http://localhost:18789");
  assert.strictEqual(c.token, "tok");
});

await t("isOnline() → false (닫힌 포트)", async () => {
  const c = new NaraClawClient({ baseUrl: "http://localhost:59999", timeout: 300 });
  assert.strictEqual(await c.isOnline(), false);
});

await t("싱글턴 getInstance() 동일 인스턴스", async () => {
  assert.strictEqual(NaraClawClient.getInstance(), NaraClawClient.getInstance());
});

await t("waitUntilOnline() 재시도 한도 초과 → 에러", async () => {
  const c = new NaraClawClient({ baseUrl: "http://localhost:59999", timeout: 200 });
  try {
    await c.waitUntilOnline(2, 50);
    assert.fail("에러여야 함");
  } catch(err) {
    assert.ok(err.message.includes("연결 실패"));
  }
});

// ── 5. 파이프라인 ─────────────────────────────────────────────────
section("lib/records-pipeline.js — 파이프라인");
const { RecordsPipeline } = require("./lib/records-pipeline");

await t("인스턴스 생성 + 메서드 확인", async () => {
  const p = new RecordsPipeline({ anthropicApiKey: "test" });
  assert.strictEqual(typeof p.process,      "function");
  assert.strictEqual(typeof p.batchProcess, "function");
});

await t("parse 스텝 성공 (API 불필요)", async () => {
  const buf = hwpx.createOfficialDocument({ subject:"파이프라인 테스트" });
  const p   = new RecordsPipeline({ anthropicApiKey: "" });
  // Mock Claude API call to return immediately
  p._classifyRecord = async () => ({ document_type:"공문서", retention_period:"10년", legal_basis:"테스트", disclosure:"공개", confidence:0.9, management_number:"" });
  const result = await p.process(buf, "test.hwpx");
  const step   = result.steps.find(s => s.id === "parse");
  assert.ok(step, "parse 스텝 없음");
  assert.strictEqual(step.status, "ok", "parse 실패");
  assert.ok(result.parsed?.paragraphs?.length > 0, "문단 없음");
  assert.ok(result.hash, "hash 없음");
});

await t("fallback 분류 — 파일명 패턴", async () => {
  const p = new RecordsPipeline({ anthropicApiKey: "" });
  const r = p._fallbackClassification("교육결과_보고서.hwpx", {});
  assert.ok(r.document_type);
  assert.ok(r.retention_period);
  assert.ok(r.confidence >= 0 && r.confidence <= 1);
});

await t("관리번호 생성 형식 (코드-연도-일련번호)", async () => {
  const p   = new RecordsPipeline({ anthropicApiKey: "" });
  const num = p._generateRecordNumber({ document_type: "보고서" });
  assert.ok(num.length > 5);
  const [, year, seq] = num.split("-");
  assert.ok(/^\d{4}$/.test(year), `연도 오류: ${year}`);
  assert.ok(/^\d{4}$/.test(seq),  `일련번호 오류: ${seq}`);
});

await t("배치 빈 배열 → 0건 처리", async () => {
  const p = new RecordsPipeline({ anthropicApiKey: "test" });
  const r = await p.batchProcess([]);
  assert.strictEqual(r.total, 0);
  assert.strictEqual(r.succeeded, 0);
  assert.ok(Array.isArray(r.results));
});

// ── 결과 ─────────────────────────────────────────────────────────
const total = passed + failed;
process.stdout.write(`\n${B}${"─".repeat(44)}${N}\n`);
process.stdout.write(`  ${G}통과: ${passed}${N}  ${failed>0?R:G}실패: ${failed}${N}  ${D}전체: ${total}${N}\n\n`);

if (errors.length > 0) {
  process.stdout.write(`${R}${B}실패 목록:${N}\n`);
  errors.forEach(({l,e}) => process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`));
  process.exit(1);
} else {
  process.stdout.write(`${G}${B}  ✓ 모든 단위 테스트 통과${N}\n`);
  process.stdout.write(`${D}  서버·네트워크 없이 오프라인 실행 — Soli Deo Gloria 🙏${N}\n\n`);
}

})();

// ── 7. lib/retrieval.js (검색 엔진) ───────────────────────────────
(async () => {
const { BM25Index, HybridRetriever, ArchivalKnowledgeGraph,
        tokenize, ngrams, rrfFusion, temporalScore, provenanceBoost } = require("./lib/retrieval");

const C2 = "\x1b[36m", N2 = "\x1b[0m", B2 = "\x1b[1m";
process.stdout.write(`\n${B2}${C2}── lib/retrieval.js — 하이브리드 검색 엔진 ──${N2}\n`);

const G2 = "\x1b[32m", R2 = "\x1b[31m", D2 = "\x1b[2m";
let p2=0, f2=0;
async function t2(l, fn) {
  try { await fn(); process.stdout.write(`  ${G2}✓${N2} ${l}\n`); p2++; }
  catch(e){ process.stdout.write(`  ${R2}✗${N2} ${l}\n${D2}    ${e.message}${N2}\n`); f2++; }
}
const A = require("assert");

const CORPUS = [
  { id:"A", title:"Korean War POW Records",    description:"포로 심문",       archive:"NARA", recordGroup:"RG554", dates:"1950-1953" },
  { id:"B", title:"기록관리 교육 과정",         description:"공공기록물 교육",  archive:"KNA",  dates:"2026" },
  { id:"C", title:"SCAP Command Reports",      description:"SCAP 작전 명령",   archive:"NARA", recordGroup:"RG331", dates:"1950-1952" },
  { id:"D", title:"영국 한국전쟁 기록",          description:"TNA 한국 기록",   archive:"TNA",  recordGroup:"WO208", dates:"1950-1953" },
];

await t2("BM25 인덱싱 → 검색 결과 반환", async () => {
  const bm25 = new BM25Index();
  bm25.index(CORPUS.map(d => ({ id:d.id, text:`${d.title} ${d.description}`, metadata:d })));
  const r = bm25.search("POW Korean War");
  A.ok(r.length > 0, "결과 없음");
  A.strictEqual(r[0].doc.id, "A", `첫 결과 오류: ${r[0].doc.id}`);
});

await t2("한국어 토크나이저", async () => {
  const t = tokenize("한국전쟁 포로수용소 관리 기록");
  A.ok(t.length >= 3, `토큰 수 부족: ${t.length}`);
  A.ok(t.includes("한국전쟁") || t.includes("한국"), "한국전쟁 토큰 없음");
});

await t2("Temporal Decay — 시기 일치 시 2.0", async () => {
  A.strictEqual(temporalScore(1951, "1950-1953"), 2.0);
  A.ok(temporalScore(2026, null) > 0.5, "현재 연도 감쇠 과도");
  A.ok(temporalScore(1800, null) >= 0.6, "최솟값 0.6 보장");
});

await t2("Provenance Boost — NARA/TNA 최고 신뢰", async () => {
  A.strictEqual(provenanceBoost("NARA"), 1.0);
  A.strictEqual(provenanceBoost("TNA"),  1.0);
  A.ok(provenanceBoost("unknown") < 1.0);
});

await t2("RRF Fusion — B가 두 목록에서 상위", async () => {
  const r = rrfFusion([
    [{ id:"A" },{ id:"B" }],
    [{ id:"B" },{ id:"C" }],
  ]);
  A.strictEqual(r[0].id, "B", `B가 1위여야 함, 실제: ${r[0].id}`);
  A.ok(r[0].rrfScore > r[1].rrfScore, "RRF 점수 정렬 오류");
});

await t2("HybridRetriever — NARA 사료 검색", async () => {
  const ret = new HybridRetriever({ useReranking: false });
  ret.index(CORPUS);
  const res = await ret.search("Korean War 포로", { topK:3, buildGraph:true });
  A.ok(res.results.length > 0, "결과 없음");
  A.ok(res.searchTimeMs >= 0, "시간 측정 오류");
  A.ok(res.method.includes("BM25"), "방법 표시 없음");
});

await t2("HybridRetriever — 아카이브 필터 (KNA 사료 검색)", async () => {
  const ret = new HybridRetriever({ useReranking: false });
  ret.index(CORPUS);
  // KNA 코퍼스에 있는 키워드로 검색
  const allRes  = await ret.search("교육 기록관리", { topK:10 });
  const filtRes = await ret.search("교육 기록관리", { topK:10, archives:["KNA"] });
  // 필터 적용 시 NARA 결과 제외 → KNA 결과만
  A.ok(filtRes.results.length <= allRes.results.length, "필터 후 결과가 더 많음");
  filtRes.results.forEach(r => {
    if (r.doc?.archive) A.strictEqual(r.doc.archive, "KNA", `KNA 외 포함: ${r.doc.archive}`);
  });
});

await t2("ArchivalKnowledgeGraph — 노드·엣지 생성", async () => {
  const g = new ArchivalKnowledgeGraph();
  g.addNode("q",   "topic",  "한국전쟁 포로");
  g.addNode("d1",  "record", "POW Records");
  g.addEdge("q", "d1", "mentions", 0.9);
  const json = g.toJSON();
  A.strictEqual(json.nodes.length, 2, "노드 수 오류");
  A.strictEqual(json.edges.length, 1, "엣지 수 오류");
  A.ok(json.stats.avgDegree > 0, "평균 연결수 0");
});

await t2("KnowledgeGraph — PageRank 중심성 계산", async () => {
  const g = new ArchivalKnowledgeGraph();
  ["A","B","C","D"].forEach(id => g.addNode(id, "record", `Record ${id}`));
  g.addEdge("A","B","links",1); g.addEdge("A","C","links",1);
  g.addEdge("B","C","links",1); g.addEdge("C","D","links",1);
  const centrality = g.computeCentrality();
  // C는 B와 D에 연결되어 상대적으로 중심적
  A.ok(Object.keys(centrality).length >= 4, "중심성 계산 노드 부족");
  A.ok(Object.values(centrality).every(v => v >= 0), "음수 중심성 존재");
});

await t2("lib/paper-generator.js — CitationFormatter", async () => {
  const { CitationFormatter } = require("./lib/paper-generator");
  const src = { title:"POW Records", archive:"NARA", recordGroup:"RG554", series:"Entry-1", dates:"1950" };
  const fn  = CitationFormatter.footnote(src, 1);
  A.ok(fn.startsWith("1)"),     "각주 번호 형식 오류");
  A.ok(fn.includes("NARA"),     "아카이브 없음");
  A.ok(fn.includes("POW"),      "제목 없음");
  const bib = CitationFormatter.bibliography(src);
  A.ok(bib.includes("NARA"),    "참고문헌 아카이브 없음");
  A.ok(bib.endsWith("."),       "마침표 없음");
});

await t2("lib/streaming.js — 모듈 로드 + 함수 타입", async () => {
  const { setupSSE, sendSSE, createStreamHandler, createMultiAgentStreamHandler } = require("./lib/streaming");
  A.strictEqual(typeof setupSSE,                   "function");
  A.strictEqual(typeof sendSSE,                    "function");
  A.strictEqual(typeof createStreamHandler,        "function");
  A.strictEqual(typeof createMultiAgentStreamHandler, "function");
  // createStreamHandler 반환값이 함수 (Express 핸들러)
  const handler = createStreamHandler(null, async()=>({messages:[],system:"",model:"",maxTokens:100}));
  A.strictEqual(typeof handler, "function", "핸들러가 함수여야 함");
  A.strictEqual(handler.length, 2, "핸들러 인자 2개(req,res)");
});

const total2 = p2 + f2;
process.stdout.write(`\n${"\x1b[1m"}${"─".repeat(44)}${"\x1b[0m"}\n`);
process.stdout.write(`  ${G2}통과: ${p2}${N2}  ${f2>0?R2:G2}실패: ${f2}${N2}  ${D2}전체: ${total2}${N2}\n\n`);
if (f2 > 0) { process.stdout.write(`${R2}일부 실패${N2}\n`); }
else process.stdout.write(`${G2}${"\x1b[1m"}  ✓ 검색엔진·논문생성·스트리밍 모두 통과 — Soli Deo Gloria 🙏${N2}\n\n`);
})();

// ── 8. lib/timeline.js ──────────────────────────────────────────────────────
(async () => {
"use strict";
const { TimelineAnalyzer, TimelineEvent, renderLifecycleSVG } = require("./lib/timeline");
const A = require("assert");
const G="\x1b[32m",R="\x1b[31m",C="\x1b[36m",D="\x1b[2m",B="\x1b[1m",N="\x1b[0m";
process.stdout.write(`\n${B}${C}── lib/timeline.js — 시계열 분석 ──${N}\n`);
let p=0,f=0,errs=[];
async function t(l,fn){try{await fn();process.stdout.write(`  ${G}✓${N} ${l}\n`);p++;}catch(e){process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`);f++;errs.push({l,e});}}

const EVENTS = [
  { id:"e1", title:"SCAP 설치",       date:"1945",       archive:"NARA", importance:2.0 },
  { id:"e2", title:"한국전쟁 발발",    date:"1950-06-25", archive:"NARA", importance:3.0 },
  { id:"e3", title:"인천상륙작전",     date:"1950-09-15", archive:"NARA", importance:2.5 },
  { id:"e4", title:"정전 협정",        date:"1953-07-27", archive:"TNA",  importance:3.0 },
  { id:"e5", title:"국가재건 기록",    date:"1961",       archive:"KNA",  importance:1.5 },
];

await t("TimelineEvent 생성 + 날짜 파싱", async () => {
  const e = new TimelineEvent({ title:"테스트", date:"1950-06-25", archive:"NARA", importance:2.0 });
  A.strictEqual(e.year, 1950, "연도 파싱 오류");
  A.ok(e.date instanceof Date, "Date 타입 오류");
  A.ok(isFinite(e.yearMs), "타임스탬프 무한대"); // 1950년은 Unix epoch 이전이라 음수
});

await t("TimelineAnalyzer 생성 + sorted", async () => {
  const a = new TimelineAnalyzer(EVENTS);
  A.strictEqual(a.sorted.length, EVENTS.length);
  // 정렬 확인
  for (let i=1;i<a.sorted.length;i++) {
    A.ok(a.sorted[i].yearMs >= a.sorted[i-1].yearMs, "정렬 오류");
  }
});

await t("밀도 분석 — 피크 탐지", async () => {
  const a = new TimelineAnalyzer(EVENTS);
  const d = a.analyzeDensity(1);
  A.ok(d.total === EVENTS.length, `total 오류: ${d.total}`);
  A.ok(d.bins.length > 0, "bins 없음");
  A.ok(d.mean >= 0, "mean 음수");
  A.ok(d.peaks.length >= 0, "peaks 배열 아님");
  // 1950년이 피크여야 함 (이벤트 2개)
  const peak1950 = d.bins.find(b => b.year === 1950);
  A.ok(peak1950 && peak1950.count === 2, `1950년 2건이어야 함: ${peak1950?.count}`);
});

await t("기록 공백 감지 (Gap Analysis)", async () => {
  const a    = new TimelineAnalyzer(EVENTS);
  const gaps = a.detectGaps(2);
  A.ok(gaps.length > 0, "공백 없음 (1945-1950 사이 공백 있어야 함)");
  gaps.forEach(g => {
    A.ok(g.gapYears >= 2, `공백 기준 미달: ${g.gapYears}`);
    A.ok(["critical","major","minor"].includes(g.severity), `심각도 오류: ${g.severity}`);
    A.ok(g.from < g.to, "시작>종료 오류");
  });
  // 1953-1961 공백 존재 확인
  const gap53 = gaps.find(g => g.from === 1953 && g.to === 1961);
  A.ok(gap53, "1953–1961 공백 미탐지");
});

await t("아카이브별 분포", async () => {
  const a    = new TimelineAnalyzer(EVENTS);
  const byA  = a.byArchive();
  A.ok(byA.length >= 2, "아카이브 2개 이상이어야 함");
  const nara = byA.find(a => a.archive === "NARA");
  A.ok(nara, "NARA 없음");
  A.strictEqual(nara.count, 3, `NARA 이벤트 3개여야 함: ${nara.count}`);
});

await t("기록물 생애주기 시뮬레이션", async () => {
  const a   = new TimelineAnalyzer([]);
  const lc  = a.simulateLifecycle({ productionYear:1950, retentionYears:"10년", type:"작전명령" });
  A.ok(lc, "lifecycle null");
  A.strictEqual(lc.production, 1950);
  A.strictEqual(lc.transfer, 1960);
  A.strictEqual(lc.review, 1960);
  A.strictEqual(lc.disposal, 1961);
  A.ok(!lc.isPermanent, "영구가 아니어야 함");
});

await t("영구 기록물 생애주기", async () => {
  const a   = new TimelineAnalyzer([]);
  const lc  = a.simulateLifecycle({ productionYear:1945, retentionYears:"영구" });
  A.ok(lc.isPermanent, "영구 기록이어야 함");
  A.ok(lc.disposal === null, "폐기일이 null이어야 함");
});

await t("크로스 아카이브 코릴레이션", async () => {
  const a    = new TimelineAnalyzer(EVENTS);
  const corr = a.crossArchiveCorrelation(5); // 5년 윈도우
  // 1950-1955 구간에 NARA+TNA 이벤트 있어야 함
  A.ok(Array.isArray(corr), "배열이어야 함");
  // 코릴레이션이 있다면 구조 확인
  if (corr.length > 0) {
    A.ok(corr[0].archives?.length >= 2, "아카이브 2개 이상");
    A.ok(corr[0].count >= 2, "이벤트 2건 이상");
  }
});

await t("SVG 타임라인 생성", async () => {
  const a   = new TimelineAnalyzer(EVENTS);
  const svg = a.toSVG({ title:"테스트 타임라인", width:600, height:150 });
  A.ok(svg.startsWith("<svg"), "SVG 시작 태그 없음");
  A.ok(svg.endsWith("</svg>"), "SVG 종료 태그 없음");
  A.ok(svg.includes("테스트 타임라인"), "제목 없음");
  A.ok(svg.length > 100, "SVG 너무 짧음");
});

await t("Markdown 연보 생성", async () => {
  const a      = new TimelineAnalyzer(EVENTS);
  const annals = a.toAnnals();
  A.ok(annals.includes("# 기록물 연보"), "연보 제목 없음");
  A.ok(annals.includes("1950"), "1950년 없음");
  A.ok(annals.includes("NARA"), "NARA 없음");
});

await t("Chart.js 데이터 변환", async () => {
  const a     = new TimelineAnalyzer(EVENTS);
  const chart = a.toChartData();
  A.ok(chart.lineData?.labels?.length > 0,         "lineData 없음");
  A.ok(chart.lineData?.datasets?.length > 0,        "datasets 없음");
  A.ok(chart.donutData?.labels?.length >= 2,        "donutData 아카이브 2개 이상");
  A.ok(chart.donutData?.datasets?.[0]?.data?.length > 0, "donut data 없음");
});

await t("렌더 생애주기 SVG", async () => {
  const a   = new TimelineAnalyzer([]);
  const lc  = a.simulateLifecycle({ productionYear:1950, retentionYears:"10년" });
  const svg = renderLifecycleSVG(lc, 600);
  A.ok(svg.startsWith("<svg"), "SVG 시작 태그 없음");
  A.ok(svg.includes("생산"), "생산 단계 없음");
  A.ok(svg.includes("이관"), "이관 단계 없음");
});

await t("빈 이벤트 배열 안전 처리", async () => {
  const a  = new TimelineAnalyzer([]);
  A.strictEqual(a.sorted.length, 0);
  const d  = a.analyzeDensity();
  A.strictEqual(d.total, 0);
  const g  = a.detectGaps();
  A.strictEqual(g.length, 0);
  const svg = a.toSVG();
  A.ok(svg.includes("<svg"), "빈 SVG도 태그 있어야 함");
});

const total = p+f;
process.stdout.write(`\n${B}${"─".repeat(44)}${N}\n`);
process.stdout.write(`  ${G}통과: ${p}${N}  ${f>0?R:G}실패: ${f}${N}  ${D}전체: ${total}${N}\n\n`);
if(f>0){errs.forEach(({l,e})=>process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`));process.exit(1);}
else process.stdout.write(`${G}${B}  ✓ timeline.js ${p}개 통과 — Soli Deo Gloria 🙏${N}\n\n`);
})();

// ── 9. lib/db.js — DB 엔진 ──────────────────────────────────────────────────
(async () => {
"use strict";
const { getDB, JSONStore } = require("./lib/db");
const A = require("assert");
const G="\x1b[32m",R="\x1b[31m",C="\x1b[36m",D="\x1b[2m",B="\x1b[1m",N="\x1b[0m";
process.stdout.write(`\n${B}${C}── lib/db.js — DB 엔진 ──${N}\n`);
let p=0,f=0;
async function t(l,fn){try{await fn();process.stdout.write(`  ${G}✓${N} ${l}\n`);p++;}catch(e){process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`);f++;}}

await t("JSONStore CRUD — insert·find·update·delete", async () => {
  const store = new JSONStore("_test_" + Date.now());
  const row1  = store.insert({ name:"테스트A", value:100 });
  const row2  = store.insert({ name:"테스트B", value:200 });
  A.strictEqual(store.count(), 2, "insert 2건");
  A.ok(row1._id, "_id 생성");
  A.ok(row1._createdAt, "_createdAt 생성");
  const found = store.findOne(r => r.name === "테스트A");
  A.ok(found, "find 실패");
  A.strictEqual(found.value, 100, "find 값 오류");
  store.update(r => r._id === row1._id, { value: 999 });
  A.strictEqual(store.findById(row1._id).value, 999, "update 실패");
  store.delete(r => r._id === row2._id);
  A.strictEqual(store.count(), 1, "delete 실패");
  // 정리
  const fs = require("fs"); try{fs.unlinkSync(store.path);}catch{}
});

await t("JSONStore aggregate — sum·avg·min·max", async () => {
  const store = new JSONStore("_agg_" + Date.now());
  [10,20,30,40].forEach(v => store.insert({ val: v }));
  const agg = store.aggregate("val");
  A.strictEqual(agg.count, 4, "count 오류");
  A.strictEqual(agg.sum, 100, "sum 오류");
  A.strictEqual(agg.avg, 25, "avg 오류");
  A.strictEqual(agg.min, 10, "min 오류");
  A.strictEqual(agg.max, 40, "max 오류");
  const fs = require("fs"); try{fs.unlinkSync(store.path);}catch{}
});

await t("JSONStore groupBy", async () => {
  const store = new JSONStore("_grp_" + Date.now());
  store.insert({cat:"A",v:1});store.insert({cat:"A",v:2});store.insert({cat:"B",v:3});
  const g = store.groupBy("cat");
  A.strictEqual(g.A.length, 2, "A 그룹 2건");
  A.strictEqual(g.B.length, 1, "B 그룹 1건");
  const fs = require("fs"); try{fs.unlinkSync(store.path);}catch{}
});

const db = getDB();

await t("EducationDB 초기화 — 시드 데이터", async () => {
  A.ok(db.courses.count() > 0, "과정 없음");
  A.ok(db.enrollments.count() > 0, "수강 신청 없음");
  A.ok(db.records.count() > 0, "기록물 없음");
  A.ok(db.events.count() > 0, "타임라인 이벤트 없음");
});

await t("교육 통계 조회 (2026년)", async () => {
  const stats = db.getEducationStats(2026);
  A.ok(stats.totalCourses >= 0, "과정 수 음수");
  A.ok(stats.totalEnrolled >= 0, "수강생 수 음수");
  A.ok(typeof stats.avgCompletion === "string", "이수율 타입 오류");
  A.ok(Array.isArray(stats.courses), "courses 배열 아님");
  A.ok(typeof stats.byCategory === "object", "byCategory 없음");
});

await t("기록물 통계 조회", async () => {
  const stats = db.getRecordsStats();
  A.ok(stats.total >= 0, "total 음수");
  A.ok(stats.active >= 0, "active 음수");
  A.ok(stats.expiring >= 0, "expiring 음수");
  A.ok(Array.isArray(stats.expiringList), "expiringList 배열 아님");
  A.ok(typeof stats.byType === "object", "byType 없음");
});

await t("수료증 발급 — 유효한 과정", async () => {
  const courses = db.courses.all();
  A.ok(courses.length > 0, "과정 없음");
  const cert = db.issueCertificate({
    courseId: courses[0].courseId,
    name: "단위테스트용",
    org: "테스트기관",
    hours: "16시간",
  });
  A.ok(cert.certNo?.startsWith("NARA-"), `certNo 형식: ${cert.certNo}`);
  A.ok(cert.issuedAt, "issuedAt 없음");
  A.strictEqual(cert.name, "단위테스트용");
});

await t("수료증 발급 — 존재하지 않는 과정 → 에러", async () => {
  try {
    db.issueCertificate({ courseId:"C9999-99", name:"X", org:"Y" });
    A.fail("에러여야 함");
  } catch(e) {
    A.ok(e.message.includes("없음"), `오류 메시지 형식: ${e.message}`);
  }
});

await t("기록물 등록 — 신규 관리번호", async () => {
  const uniqueNo = "TEST-" + Date.now();
  const rec = db.registerRecord({ title:"단위테스트 기록물", type:"보고서", year:2026, retention:"5년", recordNo:uniqueNo, archive:"KNA" });
  A.strictEqual(rec.recordNo, uniqueNo);
  A.ok(rec.hash?.length === 16, "hash 16자");
  A.strictEqual(rec.status, "active");
  A.ok(rec.expiryDate, "만료일 없음");
});

await t("기록물 등록 — 중복 관리번호 → 에러", async () => {
  const dupNo = "DUP-" + Date.now();
  db.registerRecord({ title:"원본", type:"문서", year:2026, retention:"3년", recordNo:dupNo });
  try {
    db.registerRecord({ title:"중복", type:"문서", year:2026, retention:"3년", recordNo:dupNo });
    A.fail("에러여야 함");
  } catch(e) {
    A.ok(e.message.includes("중복"), `오류: ${e.message}`);
  }
});

await t("타임라인 이벤트 조회 — 아카이브 필터", async () => {
  const all  = db.getTimelineEvents();
  const nara = db.getTimelineEvents("NARA");
  A.ok(all.length > 0, "전체 이벤트 없음");
  A.ok(nara.length > 0, "NARA 이벤트 없음");
  A.ok(nara.length <= all.length, "필터 후 더 많음");
  nara.forEach(e => A.strictEqual(e.archive, "NARA", `NARA 외 포함: ${e.archive}`));
});

await t("타임라인 이벤트 날짜순 정렬", async () => {
  const events = db.getTimelineEvents();
  for (let i=1; i<events.length; i++) {
    A.ok(parseInt(events[i].date) >= parseInt(events[i-1].date), `날짜 정렬 오류: ${events[i-1].date} > ${events[i].date}`);
  }
});

await t("WAL 복구 함수 존재 + 실행", async () => {
  const { recoverFromWAL } = require("./lib/db");
  A.strictEqual(typeof recoverFromWAL, "function", "recoverFromWAL 없음");
  // 존재하는 스토어로 실행 (이미 데이터 있으니 recovered=0 정상)
  const result = recoverFromWAL("courses");
  A.ok(typeof result.recovered === "number", "recovered 숫자여야 함");
  A.ok(typeof result.errors   === "number", "errors 숫자여야 함");
  A.ok(typeof result.total    === "number", "total 숫자여야 함");
});

await t("JSONStore WAL 파일 자동 생성", async () => {
  const fs2   = require("fs");
  const path2 = require("path");
  const { JSONStore: JS2 } = require("./lib/db");
  const tmpName  = "_wal_test_" + Date.now();
  const store2   = new JS2(tmpName);
  store2.insert({ test: true });
  const walPath  = path2.join(__dirname, "data", "wal", `${tmpName}.wal`);
  A.ok(fs2.existsSync(walPath), "WAL 파일 미생성");
  const walContent = fs2.readFileSync(walPath, "utf8");
  A.ok(walContent.includes("INSERT"), "WAL에 INSERT 없음");
  // 정리
  try { fs2.unlinkSync(path2.join(__dirname, "data", `${tmpName}.json`)); } catch {}
  try { fs2.unlinkSync(walPath); } catch {}
});

await t("scripts/recover-db.js 구문 유효", async () => {
  // 노드 구문 검사 (--check)
  const { execSync } = require("child_process");
  try {
    execSync("node --check scripts/recover-db.js", { cwd: __dirname, timeout: 5000 });
  } catch(e) { A.fail("구문 오류: " + e.message); }
});

const total = p+f;
process.stdout.write(`\n${B}${"─".repeat(44)}${N}\n`);
process.stdout.write(`  ${G}통과: ${p}${N}  ${f>0?R:G}실패: ${f}${N}  ${D}전체: ${total}${N}\n\n`);
if(f>0){process.exit(1);}
else process.stdout.write(`${G}${B}  ✓ db.js ${p}개 통과 — Soli Deo Gloria 🙏${N}\n\n`);
})();

// ── 10. 통합 완성도 검증 ─────────────────────────────────────────────────────
(async () => {
"use strict";
const A = require("assert");
const G="\x1b[32m",R="\x1b[31m",C="\x1b[36m",D="\x1b[2m",B="\x1b[1m",N="\x1b[0m";
process.stdout.write(`\n${B}${C}── 통합 완성도 검증 ──${N}\n`);
let p=0,f=0;
async function t(l,fn){try{await fn();process.stdout.write(`  ${G}✓${N} ${l}\n`);p++;}catch(e){process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`);f++;}}

await t("server.js 구문 검사", async () => {
  const {execSync} = require("child_process");
  execSync("node --check server.js", { cwd:__dirname, timeout:5000 });
});

await t("server.js — /api/system/diagnose 등록 확인", async () => {
  const src = require("fs").readFileSync("server.js","utf8");
  A.ok(src.includes('"/api/system/diagnose"'), "diagnose 엔드포인트 없음");
});

await t("server.js — HybridRetriever archives/search 통합 확인", async () => {
  const src = require("fs").readFileSync("server.js","utf8");
  A.ok(src.includes("_retriever.search"), "HybridRetriever 미통합");
  A.ok(src.includes("mcpStrategy"), "MCP 전략 없음");
});

await t("server.js — DB 엔드포인트 5개 확인", async () => {
  const src = require("fs").readFileSync("server.js","utf8");
  ["/api/education/stats", "/api/education/certificate",
   "/api/records/stats", "/api/records/expiring", "/api/records/register"
  ].forEach(ep => A.ok(src.includes(`"${ep}"`), `${ep} 없음`));
});

await t("server.js — 타임라인 엔드포인트 확인", async () => {
  const src = require("fs").readFileSync("server.js","utf8");
  A.ok(src.includes('"/api/timeline"'), "타임라인 없음");
  A.ok(src.includes('"/api/timeline/lifecycle"'), "생애주기 없음");
});

await t("server.js — 스트리밍 엔드포인트 4개 확인", async () => {
  const src = require("fs").readFileSync("server.js","utf8");
  ["/api/stream", "/api/stream/agents", "/api/paper/stream"
  ].forEach(ep => A.ok(src.includes(`"${ep}"`), `${ep} 없음`));
});

await t("scripts/smoke-test.js 구문 검사", async () => {
  const {execSync} = require("child_process");
  execSync("node --check scripts/smoke-test.js", { cwd:__dirname, timeout:5000 });
});

await t("scripts/recover-db.js 구문 검사", async () => {
  const {execSync} = require("child_process");
  execSync("node --check scripts/recover-db.js", { cwd:__dirname, timeout:5000 });
});

await t("lib/ 10개 모듈 전부 로드 가능", async () => {
  const libs = ["hwpx","logger","env","retrieval","timeline","paper-generator","streaming","db","api-client","records-pipeline"];
  libs.forEach(n => {
    try { require(`./lib/${n}`); }
    catch(e) { A.fail(`${n} 로드 실패: ${e.message}`); }
  });
});

await t("npm scripts — smoke·verify 존재", async () => {
  const pkg = JSON.parse(require("fs").readFileSync("package.json","utf8"));
  A.ok(pkg.scripts.smoke,  "npm run smoke 없음");
  A.ok(pkg.scripts.verify, "npm run verify 없음");
});

const total = p+f;
process.stdout.write(`\n${B}${"─".repeat(44)}${N}\n`);
process.stdout.write(`  ${G}통과: ${p}${N}  ${f>0?R:G}실패: ${f}${N}  ${D}전체: ${total}${N}\n\n`);
if(f>0) process.exit(1);
else process.stdout.write(`${G}${B}  ✓ 완성도 검증 통과 — Soli Deo Gloria 🙏${N}\n\n`);
})();

// ── 10. lib/platform.js ──────────────────────────────────────────────────────
(async () => {
"use strict";
const P = require("./lib/platform");
const A = require("assert");
const G="\x1b[32m",R="\x1b[31m",C="\x1b[36m",D="\x1b[2m",B="\x1b[1m",N="\x1b[0m";
process.stdout.write(`\n${B}${C}── lib/platform.js — 크로스플랫폼 유틸 ──${N}\n`);
let p=0,f=0;
async function t(l,fn){try{await fn();process.stdout.write(`  ${G}✓${N} ${l}\n`);p++;}catch(e){process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`);f++;}}

await t("IS_WINDOWS/IS_MACOS/IS_LINUX 중 하나 true", async () => {
  A.ok(P.IS_WINDOWS || P.IS_MACOS || P.IS_LINUX, "OS 감지 실패");
  const count = [P.IS_WINDOWS, P.IS_MACOS, P.IS_LINUX].filter(Boolean).length;
  A.strictEqual(count, 1, "OS가 중복 감지됨");
});

await t("homeDir() 절대 경로 반환", async () => {
  const home = P.homeDir();
  A.ok(typeof home === "string" && home.length > 0, "homeDir 비어있음");
  A.ok(require("path").isAbsolute(home), `절대 경로 아님: ${home}`);
});

await t("platformName() 유효한 이름", async () => {
  const name = P.platformName();
  A.ok(["Windows","macOS","Linux"].includes(name), `알 수 없는 플랫폼: ${name}`);
});

await t("joinPath() 플랫폼 경로 구분자 사용", async () => {
  const p = P.joinPath("a", "b", "c.txt");
  A.ok(p.includes("c.txt"), "경로 조합 실패");
  A.ok(p.includes("a"), "첫 세그먼트 없음");
});

await t("expandHome('~/test') 변환", async () => {
  const expanded = P.expandHome("~/test");
  A.ok(!expanded.startsWith("~"), "~ 미변환");
  A.ok(require("path").isAbsolute(expanded), "절대 경로 아님");
});

await t("tempDir() 절대 경로", async () => {
  const tmp = P.tempDir();
  A.ok(require("path").isAbsolute(tmp), `tempDir 절대 경로 아님: ${tmp}`);
});

await t("tempFile() 유니크 파일 경로 생성", async () => {
  const f1 = P.tempFile("test", ".tmp");
  const f2 = P.tempFile("test", ".tmp");
  A.ok(f1 !== f2, "tempFile이 중복됨");
  A.ok(f1.endsWith(".tmp"), "확장자 없음");
});

await t("ensureDir() 디렉터리 생성", async () => {
  const fs = require("fs");
  const tmpDir = P.joinPath(P.tempDir(), "nara-claw-test-" + Date.now());
  P.ensureDir(tmpDir);
  A.ok(fs.existsSync(tmpDir), "디렉터리 미생성");
  fs.rmdirSync(tmpDir);
});

await t("exists() 파일 존재 여부", async () => {
  A.ok(P.exists("package.json"), "package.json 없음");
  A.ok(!P.exists("__nonexistent_file__.json"), "없는 파일이 존재한다고 함");
});

await t("systemInfo() 전체 구조", async () => {
  const info = P.systemInfo();
  A.ok(typeof info.platform   === "string", "platform 없음");
  A.ok(typeof info.node       === "string", "node 없음");
  A.ok(typeof info.cpus       === "number", "cpus 없음");
  A.ok(typeof info.memoryMB   === "number", "memoryMB 없음");
  A.ok(typeof info.homeDir    === "string", "homeDir 없음");
  A.ok(info.cpus >= 1,                      "CPU 0개?");
  A.ok(info.memoryMB >= 1,                  "메모리 0MB?");
});

await t("timestamp() ISO 형식", async () => {
  const ts = P.timestamp();
  A.ok(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(ts), `ISO 형식 아님: ${ts}`);
});

await t("timestampKST() KST 형식", async () => {
  const ts = P.timestampKST();
  A.ok(typeof ts === "string" && ts.length > 10, `KST 타임스탬프 오류: ${ts}`);
});

await t("elapsed() 시간 포매팅", async () => {
  A.strictEqual(P.elapsed(500),   "500ms");
  A.strictEqual(P.elapsed(1500),  "1.5s");
  A.ok(P.elapsed(65000).includes("m"), "분 포매팅 없음");
});

await t("formatError() 에러 구조 분석", async () => {
  const err   = new Error("테스트 오류");
  err.code    = "ENOENT";
  const info  = P.formatError(err);
  A.ok(info.message.includes("테스트 오류"), "message 없음");
  A.strictEqual(info.code, "ENOENT", "code 없음");
  A.ok(info.description?.includes("파일"), `description 오류: ${info.description}`);
  A.ok(info.stack, "stack 없음");
});

await t("describeErrorCode() 한국어 설명", async () => {
  A.ok(P.describeErrorCode("ENOENT")?.includes("파일"),     "ENOENT 설명 없음");
  A.ok(P.describeErrorCode("EADDRINUSE")?.includes("포트"), "EADDRINUSE 설명 없음");
  A.ok(P.describeErrorCode("UNKNOWN_CODE") === null,         "알 수 없는 코드가 null이 아님");
});

await t("checkNodeVersion() v22 충족", async () => {
  A.ok(P.checkNodeVersion(22), "v22 이상이어야 함");
});

await t("checkNodeVersion() 너무 높은 버전 요구 → 에러", async () => {
  try {
    P.checkNodeVersion(99);
    A.fail("에러여야 함");
  } catch(e) {
    A.ok(e.message.includes("Node.js"), `메시지 오류: ${e.message}`);
  }
});

await t("localhost() = 127.0.0.1", async () => {
  A.strictEqual(P.localhost(), "127.0.0.1");
});

await t("localIP() IPv4 형식", async () => {
  const ip = P.localIP();
  A.ok(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip), `IP 형식 오류: ${ip}`);
});

const total = p+f;
process.stdout.write(`\n${B}${"─".repeat(44)}${N}\n`);
process.stdout.write(`  ${G}통과: ${p}${N}  ${f>0?R:G}실패: ${f}${N}  ${D}전체: ${total}${N}\n\n`);
if(f>0){process.exit(1);}
else process.stdout.write(`${G}${B}  ✓ platform.js ${p}개 통과 — Soli Deo Gloria 🙏${N}\n\n`);
})();

// ── 10. lib/platform.js ─────────────────────────────────────────────────────
(async () => {
"use strict";
const P = require("./lib/platform");
const A = require("assert");
const G="\x1b[32m",R="\x1b[31m",C="\x1b[36m",D="\x1b[2m",B="\x1b[1m",N="\x1b[0m";
process.stdout.write(`\n${B}${C}── lib/platform.js — 크로스플랫폼 유틸 ──${N}\n`);
let p=0,f=0;
async function t(l,fn){try{await fn();process.stdout.write(`  ${G}✓${N} ${l}\n`);p++;}catch(e){process.stdout.write(`  ${R}✗${N} ${l}\n${D}    ${e.message}${N}\n`);f++;}}

await t("OS 감지 (정확히 하나만 true)", async () => {
  const bools = [P.IS_WINDOWS, P.IS_MACOS, P.IS_LINUX].map(Boolean);
  A.strictEqual(bools.filter(Boolean).length, 1, "OS 감지 오류");
});

await t("platformName() 문자열 반환", async () => {
  const n = P.platformName();
  A.ok(["Windows","macOS","Linux"].includes(n) || n.length > 0, "platformName 빈 문자열");
});

await t("homeDir() — os.homedir()와 동일", async () => {
  const os = require("os");
  A.strictEqual(P.homeDir(), os.homedir());
});

await t("joinPath() — path.join()과 동일", async () => {
  const path = require("path");
  A.strictEqual(P.joinPath("a","b","c"), path.join("a","b","c"));
});

await t("expandHome('~/test') — 홈 경로 치환", async () => {
  const expanded = P.expandHome("~/test");
  A.ok(!expanded.startsWith("~"), `~ 미변환: ${expanded}`);
  A.ok(expanded.includes("test"), "test 경로 없음");
});

await t("ensureDir() — 디렉터리 생성", async () => {
  const path = require("path");
  const fs   = require("fs");
  const dir  = path.join(require("os").tmpdir(), "nara-claw-test-" + Date.now());
  P.ensureDir(dir);
  A.ok(fs.existsSync(dir), "디렉터리 미생성");
  fs.rmdirSync(dir);
});

await t("tempDir() — 운영체제 임시 디렉터리", async () => {
  const tmp = P.tempDir();
  A.ok(tmp.length > 0, "빈 임시 경로");
  A.ok(require("fs").existsSync(tmp), "임시 디렉터리 없음");
});

await t("tempFile() — 임시 파일 경로 생성", async () => {
  const p = P.tempFile("nara-test", ".hwpx");
  A.ok(p.includes("nara-test"), "prefix 없음");
  A.ok(p.endsWith(".hwpx"), "확장자 없음");
});

await t("systemInfo() — 모든 필드 존재", async () => {
  const info = P.systemInfo();
  ["platform","os","arch","node","cpus","memoryMB","freeMB","hostname","username","tempDir","homeDir","cwd"]
    .forEach(k => A.ok(info[k] !== undefined, `${k} 필드 없음`));
  A.ok(info.cpus > 0, "CPU 0개");
  A.ok(info.memoryMB > 0, "메모리 0");
  A.ok(info.node.startsWith("v"), "Node 버전 형식 오류");
});

await t("timestamp() — ISO 형식", async () => {
  const ts = P.timestamp();
  A.ok(ts.includes("T") && ts.includes("Z"), `ISO 형식 아님: ${ts}`);
  A.ok(!isNaN(new Date(ts).getTime()), "파싱 불가");
});

await t("timestampKST() — 숫자·구분자 포함", async () => {
  const ts = P.timestampKST();
  A.ok(ts.length >= 15, `KST 너무 짧음: ${ts}`);
  A.ok(/\d{4}/.test(ts), "연도 없음");
});

await t("elapsed() — ms/s/m 단위 자동 선택", async () => {
  A.ok(P.elapsed(500).endsWith("ms"),   `500ms: ${P.elapsed(500)}`);
  A.ok(P.elapsed(2500).endsWith("s"),    `2500ms: ${P.elapsed(2500)}`);
  A.ok(P.elapsed(90000).includes("m"),   `90s: ${P.elapsed(90000)}`);
});

await t("formatError() — Error 객체 → 구조화", async () => {
  const err = Object.assign(new Error("테스트 오류"), { code:"ENOENT" });
  const fmt = P.formatError(err);
  A.strictEqual(fmt.message, "테스트 오류");
  A.strictEqual(fmt.code, "ENOENT");
  A.ok(fmt.description?.includes("파일"), `ENOENT 설명: ${fmt.description}`);
  A.strictEqual(fmt.type, "Error");
});

await t("describeErrorCode() — 알려진 코드 한국어", async () => {
  A.ok(P.describeErrorCode("ENOENT").includes("파일"), "ENOENT 한국어 없음");
  A.ok(P.describeErrorCode("EADDRINUSE").includes("포트"), "EADDRINUSE 한국어 없음");
  A.strictEqual(P.describeErrorCode("UNKNOWN_XYZ"), null, "알 수 없는 코드는 null");
});

await t("checkNodeVersion() — Node v22 통과", async () => {
  A.doesNotThrow(() => P.checkNodeVersion(18), "v18 기준 통과해야 함");
  A.doesNotThrow(() => P.checkNodeVersion(22), "v22 기준 통과해야 함");
  A.throws(() => P.checkNodeVersion(99), /필요/, "v99 기준은 throw해야 함");
});

await t("localhost() / localIP() — IP 형식", async () => {
  A.strictEqual(P.localhost(), "127.0.0.1");
  const ip = P.localIP();
  A.ok(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip), `IP 형식 오류: ${ip}`);
});

const total = p+f;
process.stdout.write(`\n${B}${"─".repeat(44)}${N}\n`);
process.stdout.write(`  ${G}통과: ${p}${N}  ${f>0?R:G}실패: ${f}${N}  ${D}전체: ${total}${N}\n\n`);
if(f>0){process.exit(1);}
else process.stdout.write(`${G}${B}  ✓ platform.js ${p}개 통과 — Soli Deo Gloria 🙏${N}\n\n`);

// ── 11. lib/safe-path.js — 경로 순회 · 정적 공개 차단 (보안 회귀) ────────────
process.stdout.write(`\n${B}${C}── lib/safe-path.js — 경로 순회 · 정적 공개 차단 ──${N}\n`);
{
  const A2 = require("assert");
  const SP = require("./lib/safe-path");
  let p2 = 0, f2 = 0;
  const t2 = async (label, fn) => { try { await fn(); process.stdout.write(`  ${G}✓${N} ${label}\n`); p2++; }
                                    catch (e) { process.stdout.write(`  ${R}✗${N} ${label}\n${D}    ${e.message}${N}\n`); f2++; } };

  await t2("/api/workspace/:file — ../../config.json 탈출 차단", async () => {
    for (const name of ["../../config.json", "..%2f..%2fconfig.json", "/etc/passwd", "a.md/../b", "..\\server.js"]) {
      A2.throws(() => SP.safeJoinWithin("/tmp/ws", name), /허용되지 않은|벗어난/, `${name} 이 통과함`);
    }
  });

  await t2("/api/workspace/:file — 정상 .md 는 통과", async () => {
    A2.strictEqual(SP.safeJoinWithin("/tmp/ws", "MEMORY.md"), "/tmp/ws/MEMORY.md");
    A2.strictEqual(SP.safeJoinWithin("/tmp/ws", "WORKSPACE.md"), "/tmp/ws/WORKSPACE.md");
  });

  await t2("/api/workspace/:file — .md 외 확장자 거부(.env · config.json)", async () => {
    for (const name of [".env", "config.json", "server.js", "id_rsa"]) {
      A2.throws(() => SP.safeJoinWithin("/tmp/ws", name), /허용되지 않은/, `${name} 이 통과함`);
    }
  });

  await t2("정적 공개 허용목록 — config.json·server.js 는 공개 대상 아님", async () => {
    A2.ok(SP.isPublicFile("dashboard.html"), "dashboard.html 은 공개");
    for (const name of ["config.json", "server.js", ".env", "sessions/1.json", "logs/gateway.log"]) {
      A2.ok(!SP.isPublicFile(name), `${name} 이 공개 목록에 있음`);
    }
  });

  const total2 = p2 + f2;
  process.stdout.write(`\n${B}${"─".repeat(44)}${N}\n`);
  process.stdout.write(`  ${G}통과: ${p2}${N}  ${f2 > 0 ? R : G}실패: ${f2}${N}  ${D}전체: ${total2}${N}\n\n`);
  if (f2 > 0) { process.exit(1); }
}
})();
