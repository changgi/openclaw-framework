#!/usr/bin/env node
/**
 * nara-excavation MCP Server v1.0
 * 미국 국립기록원(NARA) 한국 관련 기록물 발굴 전문 엔진
 * 포트: 3001
 */
"use strict";

const createLogger = require('../../lib/logger');
const log = createLogger("nara-excavation");

const http  = require("http");
const https = require("https");
const url   = require("url");

const KOREA_KB = {
  RG331: {
    name: "Records of Allied Operational HQ — SCAP",
    scope: "1945-1952, 연합군 최고사령부 한국 관련 기록",
    keyEntries: [
      { entry:"Entry UD-2", desc:"Korea Subject File", boxes:"1-89" },
      { entry:"Entry 54A",  desc:"Korean Military Advisory Group (KMAG)", boxes:"1-34" },
    ],
    totalLinFt:"약 3,500 선형피트", digitized:"12%",
    finding_aid:"https://catalog.archives.gov/id/10680756",
    keywords:["Korea","KMAG","occupation","Seoul","ROK"],
  },
  RG554: {
    name: "Records of General HQ, Far East Command — EUSA",
    scope: "1950-1957, 유엔군 및 주한미군 한국전쟁 기록",
    keyEntries: [
      { entry:"Entry 1224A", desc:"UNC/FEC Korean War Records",   boxes:"1-512" },
      { entry:"Entry A1-7",  desc:"G-2 Intelligence Files",       boxes:"1-178" },
      { entry:"Entry 44",    desc:"Armistice Commission Records",  boxes:"1-23" },
    ],
    totalLinFt:"약 5,200 선형피트", digitized:"5%",
    finding_aid:"https://catalog.archives.gov/id/1247612",
    keywords:["Korean War","UNC","armistice","38th parallel","Inchon"],
  },
  RG338: {
    name: "Records of U.S. Army Commands — 8th Army",
    scope: "1950-1955, 미8군 작전·행정 기록",
    keyEntries: [
      { entry:"Entry 37145",        desc:"8th Army Command Reports",    boxes:"1-892" },
      { entry:"Entry NNMD-338-001", desc:"Combat Operations Reports",   boxes:"1-234" },
    ],
    totalLinFt:"약 8,100 선형피트", digitized:"8%",
    keywords:["8th Army","EUSA","combat","operations"],
  },
  RG389: {
    name: "Records of the Provost Marshal General — POW",
    scope: "1950-1953, 한국전쟁 포로수용소 기록",
    keyEntries: [
      { entry:"Entry 469", desc:"POW Records — Korean War",  boxes:"1-145" },
      { entry:"Entry 461", desc:"Repatriation Records",      boxes:"1-67" },
    ],
    totalLinFt:"약 890 선형피트", digitized:"인덱스만",
    keywords:["prisoner of war","POW","repatriation","Koje Island"],
  },
  RG59: {
    name: "General Records of the Department of State",
    scope: "한국 관련 외교 문서 1945-1960",
    keyEntries: [
      { entry:"Decimal File 795", desc:"Korea Internal Affairs",  boxes:"1-892" },
    ],
    totalLinFt:"방대", digitized:"1945-1949 일부",
    keywords:["Korea","Seoul","Rhee","ROK","diplomatic"],
  },
};

const EXCAVATION_PRIORITIES = [
  { topic:"한국전쟁 포로 관련 미발굴 기록", rgs:["RG389","RG554"], priority:"최상", estimate:"500-800건" },
  { topic:"KMAG 군사고문단 활동 기록",     rgs:["RG331","RG338"], priority:"상",   estimate:"200-400건" },
  { topic:"정전협상 과정 세부 기록",       rgs:["RG554"],         priority:"상",   estimate:"100-200건" },
  { topic:"점령기 민정 행정 기록",         rgs:["RG331"],         priority:"중",   estimate:"1,000건+" },
];

async function httpGet(targetUrl) {
  return new Promise((resolve) => {
    const parsed = new url.URL(targetUrl);
    const lib    = parsed.protocol === "https:" ? https : http;
    const req    = lib.request({
      hostname: parsed.hostname, path: parsed.pathname + parsed.search,
      headers: { "User-Agent":"NARA-CLAW/1.0", "Accept":"application/json" },
      timeout: 7000,
    }, res => {
      const chunks = [];
      res.on("data", c => chunks.push(c));
      res.on("end",  () => {
        try   { resolve({ data: JSON.parse(Buffer.concat(chunks).toString()) }); }
        catch { resolve({ data: null }); }
      });
    });
    req.on("error",   () => resolve({ data: null }));
    req.on("timeout", () => { req.destroy(); resolve({ data: null }); });
    req.end();
  });
}

async function naraCatalogSearch(query, rows = 20) {
  const params = new URLSearchParams({ q: query, rows: String(rows), sort: "relevance" });
  const resp   = await httpGet(`https://catalog.archives.gov/api/v2/records?${params}`);
  return resp.data?.hits?.hits || [];
}

async function excavateKoreaRecords({ topic, period, recordGroups, depth = "standard" }) {
  const rgs     = recordGroups?.length ? recordGroups : ["RG331","RG554","RG338","RG389","RG59"];
  const results = {};

  const KO_EN = { "한국전쟁":"Korean War","포로":"prisoner of war","정전":"armistice","점령":"occupation" };
  let engTopic = topic || "Korea";
  for (const [k, v] of Object.entries(KO_EN)) if ((topic||"").includes(k)) { engTopic = v; break; }

  for (const rg of rgs) {
    const kb   = KOREA_KB[rg]; if (!kb) continue;
    const hits = await naraCatalogSearch(`${engTopic} ${period||"Korea"}`, depth==="deep"?50:20);

    if (hits.length > 0) {
      results[rg] = {
        source:  "nara_api", rg, hits: hits.length,
        records: hits.map(h => ({
          naId: h._source?.naId, title: h._source?.title,
          type: h._source?.["@type"], dates: h._source?.coverageDates,
          hasDigital: !!(h._source?.objects?.length),
          url: h._source?.naId ? `https://catalog.archives.gov/id/${h._source.naId}` : null,
        })),
      };
    } else {
      results[rg] = {
        source: "knowledge_base", rg, name: kb.name, scope: kb.scope,
        recommended: kb.keyEntries, totalLinFt: kb.totalLinFt,
        digitized: kb.digitized, findingAid: kb.finding_aid,
      };
    }
  }

  const priorities = EXCAVATION_PRIORITIES.filter(p => !topic || p.topic.includes((topic||"").slice(0,5)));
  return {
    topic, period: period||"전체", recordGroups: rgs, results,
    excavationPriorities: priorities,
    recommendation: priorities[0]
      ? `${priorities[0].topic} 최우선 — ${priorities[0].rgs.join(", ")} 집중 조사 권장`
      : "전체 RG 대상 체계적 조사 필요",
    nextSteps: [
      "1. NARA Archives II 방문 조사 예약 (메릴랜드 칼리지파크)",
      "2. Finding Aid 상세 검토 및 대상 Box 목록 작성",
      "3. 복사 신청 또는 디지털 스캔 요청 제출",
      "4. 수집 기록물 국가기록원 소장과 대조·등록",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function analyzeRG(rgCode, { keyword, rows = 30 }) {
  const kb   = KOREA_KB[rgCode]; if (!kb) return { error: `알 수 없는 RG: ${rgCode}` };
  const hits = await naraCatalogSearch(`${keyword||"Korea"} ${rgCode.replace("RG","Record Group ")}`, rows);
  return {
    rg: rgCode, name: kb.name, scope: kb.scope,
    totalLinFt: kb.totalLinFt, digitized: kb.digitized,
    keyEntries: kb.keyEntries, findingAid: kb.finding_aid,
    searchResults: hits.length > 0
      ? hits.map(h => ({ naId:h._source?.naId, title:h._source?.title, type:h._source?.["@type"],
          dates:h._source?.coverageDates, url:h._source?.naId?`https://catalog.archives.gov/id/${h._source.naId}`:null }))
      : kb.keyEntries.map(e => ({ ...e, note:"API 결과 없음 — Finding Aid 직접 참조 권장" })),
    excavationNotes: [
      `${kb.totalLinFt} 중 ${kb.digitized}만 디지털화`,
      `우선 Entry: ${kb.keyEntries[0]?.entry||"미지정"}`,
      `키워드: ${kb.keywords.join(", ")}`,
    ],
  };
}

async function searchPOWRecords({ name, nationality, campName, year }) {
  const q    = [name, campName, nationality, "prisoner of war Korea"].filter(Boolean).join(" ");
  const hits = await naraCatalogSearch(q, 20);
  return {
    searchParams: { name, nationality, campName, year },
    RG389: {
      name: KOREA_KB.RG389.name,
      records: hits.map(h => ({ naId:h._source?.naId, title:h._source?.title,
        dates:h._source?.coverageDates, url:h._source?.naId?`https://catalog.archives.gov/id/${h._source.naId}`:null })),
      keyBoxes: ["Entry 469 Box 1-50 (포로 명부)","Entry 461 Box 1-30 (귀환 기록)"],
    },
    RG554_G2: { entry:"Entry A1-7 G-2 Intelligence", note:"포로 심문 보고서 포함", action:"현지 조사 필요" },
    kojeNote: (campName||"").includes("거제")||( campName||"").includes("Koje")
      ? "RG389 Entry 469 Box 23-45 집중 검토" : null,
    researchTips: [
      "포로 개인 기록: 성명+군번 조합 효과적","한국군 포로: 국적 확인 필수",
      "석방·귀환: ICRC 기록 교차 확인 권장","AAD 온라인 일부 포로 명부 검색 가능",
    ],
  };
}

function findUndigitized({ rg }) {
  const targets = rg ? [rg] : Object.keys(KOREA_KB);
  return {
    scope: rg || "전체",
    report: targets.map(r => {
      const kb  = KOREA_KB[r]; if (!kb) return null;
      const dig = parseFloat(kb.digitized)||8;
      return {
        rg: r, name: kb.name, totalLinFt: kb.totalLinFt, digitized: kb.digitized,
        undigitizedEst: `약 ${Math.round((100-dig)/100*3000)} 선형피트 미디지털화`,
        priority: dig<10?"긴급":dig<30?"높음":"보통",
        keyUndigitized: kb.keyEntries.slice(1),
      };
    }).filter(Boolean),
  };
}

function generateResearchReport({ title, findings, period, rgs }) {
  const date = new Date().toLocaleDateString("ko-KR");
  const content = `# ${title||"NARA 한국 관련 기록물 발굴 조사 보고서"}\n\n**작성일**: ${date}  **기관**: 국가기록원 기록관리교육센터\n\n---\n\n## 조사 대상 Record Group\n\n${Object.entries(KOREA_KB).map(([k,v])=>`### ${k}: ${v.name}\n- 범위: ${v.scope}\n- 총량: ${v.totalLinFt} (디지털화율: ${v.digitized})\n- 주요 Entry: ${v.keyEntries.map(e=>e.entry).join(", ")}\n`).join("\n")}\n---\n\n## 발굴 우선순위\n\n${EXCAVATION_PRIORITIES.map((p,i)=>`**${i+1}순위**: ${p.topic}\n- RG: ${p.rgs.join(", ")} | 우선순위: ${p.priority} | 추정: ${p.estimate}\n`).join("\n")}\n---\n\n## 조사 소견\n\n${findings||"추가 현지 조사를 통해 미수집 기록물을 확인해야 합니다."}\n\n---\n*국가기록원 기록관리교육센터 | Soli Deo Gloria*`;
  return { format:"markdown", title, content, generatedAt: new Date().toISOString() };
}

const TOOLS = [
  { name:"excavate_korea_records",   description:"NARA 한국 관련 기록물 체계적 발굴",
    inputSchema:{ type:"object", properties:{ topic:{type:"string"}, period:{type:"string"}, recordGroups:{type:"array",items:{type:"string"}}, depth:{type:"string",default:"standard"} } } },
  { name:"analyze_rg331",            description:"RG331 SCAP 기록 분석 (한국 점령기 1945-1952)",
    inputSchema:{ type:"object", properties:{ keyword:{type:"string"}, rows:{type:"integer",default:20} } } },
  { name:"analyze_rg554",            description:"RG554 EUSA 기록 분석 (한국전쟁 작전)",
    inputSchema:{ type:"object", properties:{ keyword:{type:"string"}, rows:{type:"integer",default:20} } } },
  { name:"search_pow_records",       description:"한국전쟁 포로(POW) 기록 전문 검색",
    inputSchema:{ type:"object", properties:{ name:{type:"string"}, nationality:{type:"string"}, campName:{type:"string"}, year:{type:"integer"} } } },
  { name:"find_undigitized",         description:"미디지털화 기록물 식별 및 우선순위 제안",
    inputSchema:{ type:"object", properties:{ rg:{type:"string"} } } },
  { name:"generate_research_report", description:"발굴 조사 공식 보고서 생성",
    inputSchema:{ type:"object", properties:{ title:{type:"string"}, findings:{type:"string"}, period:{type:"string"}, rgs:{type:"array",items:{type:"string"}} } } },
];

async function executeTool(name, input) {
  log.info(`[nara-excavation] Tool 실행: ${name}`);
  switch (name) {
    case "excavate_korea_records":   return { content:[{ type:"text", text:JSON.stringify(await excavateKoreaRecords(input), null, 2) }] };
    case "analyze_rg331":            return { content:[{ type:"text", text:JSON.stringify(await analyzeRG("RG331", input),   null, 2) }] };
    case "analyze_rg554":            return { content:[{ type:"text", text:JSON.stringify(await analyzeRG("RG554", input),   null, 2) }] };
    case "search_pow_records":       return { content:[{ type:"text", text:JSON.stringify(await searchPOWRecords(input),     null, 2) }] };
    case "find_undigitized":         return { content:[{ type:"text", text:JSON.stringify(findUndigitized(input),            null, 2) }] };
    case "generate_research_report": return { content:[{ type:"text", text:JSON.stringify(generateResearchReport(input),    null, 2) }] };
    default: return { content:[{ type:"text", text:JSON.stringify({ error:`알 수 없는 툴: ${name}` }) }] };
  }
}

const server = http.createServer(async (req, res) => {  // nextsast:ignore ULTRA-TLS-002 — http.createServer — 127.0.0.1 루프백에만 바인딩(listen '127.0.0.1')된 로컬 MCP 서버 — 외부 노출 없음
  res.setHeader("Content-Type","application/json");
  // CORS — 로컬 대시보드(null·localhost·127.0.0.1) 출처만 허용한다(외부 웹사이트의 로컬 MCP 호출 차단).
  const _corsOrigin = req.headers.origin || "";
  if (!_corsOrigin || _corsOrigin === "null" || /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(_corsOrigin)) {
    res.setHeader("Access-Control-Allow-Origin", _corsOrigin || "null");
  }
  if (req.method==="GET" && req.url==="/health") {
    res.end(JSON.stringify({ status:"ok", name:"nara-excavation", port:3001, rgs:Object.keys(KOREA_KB), tools:TOOLS.map(t=>t.name) })); return;
  }
  if (req.method!=="POST") { res.statusCode=405; res.end(JSON.stringify({error:"Method Not Allowed"})); return; }
  const chunks=[]; req.on("data",c=>chunks.push(c)); req.on("end", async()=>{
    let body; try { body=JSON.parse(Buffer.concat(chunks).toString()); } catch { res.statusCode=400; res.end(JSON.stringify({error:"Invalid JSON"})); return; }
    const {id,method,params={}}=body;
    try {
      let result;
      if      (method==="initialize") result={protocolVersion:"2024-11-05",capabilities:{tools:{}},serverInfo:{name:"nara-excavation",version:"1.0.0"}};
      else if (method==="tools/list") result={tools:TOOLS};
      else if (method==="tools/call") result=await executeTool(params.name, params.arguments||{});
      else if (method==="ping")       result={};
      else { res.statusCode=404; res.end(JSON.stringify({jsonrpc:"2.0",id,error:{code:-32601,message:"Method not found"}})); return; }
      res.end(JSON.stringify({jsonrpc:"2.0",id,result}));
    } catch(err) { res.statusCode=500; res.end(JSON.stringify({jsonrpc:"2.0",id,error:{code:-32000,message:err.message}})); }
  });
});

const PORT=3001;
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`[MCP] 포트 ${PORT} 이미 사용 중 — 기존 프로세스 확인 후 재시작하세요`);
    console.error(`  Windows: netstat -ano | findstr :${PORT}`);
    console.error(`  종료 후: pm2 restart all`);
    process.exit(0);  // exit(0) = PM2 autorestart 안 함  // nextsast:ignore RELIABILITY-NO-GRACEFUL-SHUTDOWN — EADDRINUSE(포트 충돌) 오류 처리에서 bind 실패 시 종료 — 정상 가동 중 종료 경로 아님(PM2 재시작 방지용 exit(0))
  } else {
    console.error("[MCP] 서버 오류:", err.message);
    process.exit(1);
  }
});
server.listen(PORT,"127.0.0.1",()=>{
  console.log(`🔬 nara-excavation MCP 서버: http://127.0.0.1:${PORT}`);
  console.log(`   지원 RG: ${Object.keys(KOREA_KB).join(" | ")}`);
});
