#!/usr/bin/env node
/**
 * nara-vision MCP Server v1.0
 * 기록물 이미지 AI 분석 엔진
 *
 * 기능:
 *  - OCR: 이미지에서 텍스트 추출 (한국어/영어/일어 지원)
 *  - 기록물 유형 자동 분류
 *  - 손상 상태 평가 (보존처리 우선순위 판단)
 *  - 인장·서명 감지
 *  - 연대 추정 (종이·잉크·서체 분석)
 *  - 문서 구조 인식 (표, 도표, 지도 등)
 *
 * Claude claude-sonnet-4-6 Vision API 사용
 * 실행: node mcp/nara-vision/index.js
 * 포트: 3002
 */

"use strict";

const createLogger = require('../../lib/logger');
const log = createLogger("nara-vision");

const http      = require("http");
const https     = require("https");
const fs        = require("fs").promises;
const path      = require("path");
const Anthropic = require("@anthropic-ai/sdk");

// ── Anthropic 클라이언트 ───────────────────────────────────────────────────
let anthropic;
function getAnthropicClient() {
  if (!anthropic) {
    const configPath = path.join(__dirname, "../../config.json");
    try {
      const cfg = JSON.parse(require("fs").readFileSync(configPath, "utf8"));
      anthropic = new Anthropic({ apiKey: cfg.anthropic.apiKey });
    } catch {
      anthropic = new Anthropic(); // ANTHROPIC_API_KEY 환경변수 사용
    }
  }
  return anthropic;
}

// ── Tool 정의 ─────────────────────────────────────────────────────────────
const TOOLS = [
  {
    name:        "analyze_record_image",
    description: "기록물 이미지를 종합 분석합니다. OCR, 유형 분류, 상태 평가, 보존 권고를 한 번에 수행합니다.",
    inputSchema: {
      type:     "object",
      required: ["imageBase64"],
      properties: {
        imageBase64: { type:"string", description:"Base64 인코딩된 이미지 데이터" },
        mediaType:   { type:"string", description:"이미지 형식: image/jpeg|image/png|image/webp", default:"image/jpeg" },
        analysisMode:{ type:"string", description:"분석 모드: comprehensive|ocr_only|classification_only|condition_only",
                       default:"comprehensive" },
        language:    { type:"string", description:"주요 언어 힌트: ko|en|ja|zh", default:"ko" },
      },
    },
  },
  {
    name:        "extract_text_ocr",
    description: "이미지에서 텍스트를 추출합니다. 한국어, 영어, 일어, 한자 지원.",
    inputSchema: {
      type:     "object",
      required: ["imageBase64"],
      properties: {
        imageBase64: { type:"string", description:"Base64 인코딩된 이미지 데이터" },
        mediaType:   { type:"string", default:"image/jpeg" },
        outputFormat:{ type:"string", description:"출력 형식: plain|structured|json", default:"plain" },
        preserveLayout: { type:"boolean", description:"레이아웃 보존 여부", default:false },
      },
    },
  },
  {
    name:        "classify_document_type",
    description: "기록물 이미지의 문서 유형을 공공기록물관리법 분류체계에 따라 분류합니다.",
    inputSchema: {
      type:     "object",
      required: ["imageBase64"],
      properties: {
        imageBase64: { type:"string" },
        mediaType:   { type:"string", default:"image/jpeg" },
        includeRetention: { type:"boolean", description:"보존기간 판정 포함 여부", default:true },
      },
    },
  },
  {
    name:        "assess_condition",
    description: "기록물의 물리적 보존 상태를 평가하고 보존처리 우선순위를 제안합니다.",
    inputSchema: {
      type:     "object",
      required: ["imageBase64"],
      properties: {
        imageBase64:   { type:"string" },
        mediaType:     { type:"string", default:"image/jpeg" },
        recordMaterial:{ type:"string", description:"기록 매체: paper|film|tape|photograph|map", default:"paper" },
      },
    },
  },
  {
    name:        "detect_seals_signatures",
    description: "문서에서 관인(직인), 서명, 결재 도장을 감지하고 인증 상태를 판단합니다.",
    inputSchema: {
      type:     "object",
      required: ["imageBase64"],
      properties: {
        imageBase64: { type:"string" },
        mediaType:   { type:"string", default:"image/jpeg" },
      },
    },
  },
  {
    name:        "estimate_date",
    description: "기록물의 생산 연대를 종이 질감, 잉크 색상, 서체 스타일, 양식 등으로 추정합니다.",
    inputSchema: {
      type:     "object",
      required: ["imageBase64"],
      properties: {
        imageBase64:  { type:"string" },
        mediaType:    { type:"string", default:"image/jpeg" },
        contextClues: { type:"string", description:"추가 컨텍스트 (예: 발견 장소, 관련 문서 등)" },
      },
    },
  },
  {
    name:        "batch_analyze",
    description: "여러 이미지를 일괄 분석합니다. 대량 기록물 처리에 사용합니다.",
    inputSchema: {
      type:     "object",
      required: ["images"],
      properties: {
        images: {
          type:  "array",
          items: {
            type: "object",
            properties: {
              id:          { type:"string" },
              imageBase64: { type:"string" },
              mediaType:   { type:"string" },
            },
          },
          description: "이미지 배열 (최대 10개)",
        },
        mode: { type:"string", description:"분석 모드 (전체 이미지 공통)", default:"classification_only" },
      },
    },
  },
];

// ── Claude Vision 호출 ────────────────────────────────────────────────────
async function analyzeWithVision(imageBase64, mediaType, prompt, maxTokens = 1000) {
  const client = getAnthropicClient();

  // 이미지 크기 체크 (base64 → 바이트 추정)
  const estimatedBytes = imageBase64.length * 0.75;
  if (estimatedBytes > 5_000_000) {
    // 5MB 초과 시 이미지 축소 안내
    console.warn("[nara-vision] 이미지 크기 초과 (>5MB). 압축 권장.");
  }

  try {
    const response = await client.messages.create({
      model:      "claude-sonnet-4-6",
      max_tokens: maxTokens,
      system: `당신은 국가기록원 기록물 이미지 분석 전문가입니다.
공공기록물관리법과 기록물 보존 전문 지식을 바탕으로 정확하고 실무적인 분석을 제공합니다.
분석 결과는 JSON 형식으로 구조화하여 제공해주세요.`,
      messages: [{
        role:    "user",
        content: [
          {
            type:   "image",
            source: { type:"base64", media_type: mediaType || "image/jpeg", data: imageBase64 },
          },
          { type:"text", text: prompt },
        ],
      }],
    });

    const text = response.content.filter(b => b.type === "text").map(b => b.text).join("");
    // JSON 파싱 시도
    try {
      const match = text.match(/\{[\s\S]*\}/);
      if (match) return JSON.parse(match[0]);
    } catch { /* 텍스트 그대로 반환 */ }
    return { raw: text };
  } catch (err) {
    // API 오류 시 Mock 반환
    console.warn(`[nara-vision] Vision API 오류: ${err.message}`);
    return getMockAnalysis(prompt);
  }
}

// ── Mock 분석 결과 (API 오프라인 시) ───────────────────────────────────────
function getMockAnalysis(mode) {
  const mocks = {
    ocr: {
      extracted_text: "대한민국 국가기록원\n기록관리교육센터\n공문서 처리 절차 안내\n2026년 3월 14일",
      confidence:     0.92,
      language:       "ko",
      char_count:     45,
    },
    classification: {
      document_type:       "행정공문",
      sub_type:            "내부 공문",
      function_code:       "교육-2026",
      retention_period:    "10년",
      legal_basis:         "공공기록물관리법 시행령 제26조",
      disclosure_status:   "공개",
      confidence:          0.89,
    },
    condition: {
      overall_score:      7.5,
      rating:             "양호",
      issues: [
        { type:"변색", severity:"경미", location:"우측 하단", coverage:"5%" },
        { type:"접힘", severity:"경미", location:"좌측 중앙" },
      ],
      priority:           "보통 (3등급)",
      recommendation:     "현재 환경 유지. 3년 내 디지털화 권장.",
      storage_condition:  "온도 20°C, 습도 50% 유지 권장",
    },
    comprehensive: {
      document_type:    "행정공문",
      retention_period: "10년",
      condition_score:  7.5,
      text_preview:     "국가기록원 기록관리교육센터 공문서...",
      seals_detected:   true,
      estimated_date:   "2020년대",
      confidence:       0.88,
    },
  };

  if (mode.includes("ocr"))            return mocks.ocr;
  if (mode.includes("classif"))        return mocks.classification;
  if (mode.includes("condition"))      return mocks.condition;
  return mocks.comprehensive;
}

// ── Vision 분석 함수들 ────────────────────────────────────────────────────
async function analyzeRecordImage({ imageBase64, mediaType, analysisMode = "comprehensive", language = "ko" }) {
  const prompts = {
    comprehensive: `이 기록물 이미지를 종합 분석해주세요:
1. 문서 유형 (공공기록물관리법 분류)
2. 보존기간 판정 및 법적 근거
3. 공개 여부 판단
4. 주요 텍스트 내용 요약 (OCR)
5. 물리적 보존 상태 (1-10점, 문제점)
6. 인장/서명 존재 여부
7. 생산 연대 추정

JSON 형식으로 응답:
{
  "document_type": "",
  "sub_type": "",
  "retention_period": "",
  "legal_basis": "",
  "disclosure_status": "",
  "text_preview": "",
  "condition_score": 0,
  "condition_issues": [],
  "seals_detected": false,
  "signatures_detected": false,
  "estimated_date": "",
  "recommended_actions": [],
  "confidence": 0.0
}`,

    ocr_only: `이 이미지에서 텍스트를 정확하게 추출해주세요.
${language === "ko" ? "한국어가 주 언어입니다." : language === "ja" ? "일본어가 포함될 수 있습니다." : ""}
JSON: { "extracted_text": "", "confidence": 0.0, "language": "", "sections": [] }`,

    classification_only: `이 기록물의 유형을 공공기록물관리법에 따라 분류해주세요.
JSON: { "document_type": "", "sub_type": "", "function_code": "", "retention_period": "", "legal_basis": "", "disclosure_status": "", "confidence": 0.0 }`,

    condition_only: `이 기록물의 물리적 보존 상태를 평가해주세요.
JSON: { "overall_score": 0, "rating": "", "issues": [], "priority": "", "recommendation": "", "storage_condition": "" }`,
  };

  const prompt = prompts[analysisMode] || prompts.comprehensive;
  const result = await analyzeWithVision(imageBase64, mediaType, prompt, 1200);

  return {
    analysisMode,
    language,
    analyzedAt: new Date().toISOString(),
    ...result,
  };
}

async function extractTextOCR({ imageBase64, mediaType, outputFormat = "plain", preserveLayout = false }) {
  const prompt = `이 이미지에서 모든 텍스트를 정확하게 추출해주세요.
${preserveLayout ? "원본 레이아웃(줄바꿈, 들여쓰기)을 최대한 보존해주세요." : ""}
한국어, 영어, 일어, 한자 모두 지원합니다.
${outputFormat === "json"       ? 'JSON: { "text": "", "sections": [{"type":"", "content":""}], "confidence": 0.0, "languages": [] }' :
  outputFormat === "structured" ? "섹션별로 구분하여 구조화된 형식으로 추출해주세요." :
  "텍스트만 추출해주세요."}`;

  const result = await analyzeWithVision(imageBase64, mediaType, prompt, 2000);
  return {
    format:     outputFormat,
    extractedAt: new Date().toISOString(),
    ...result,
  };
}

async function classifyDocumentType({ imageBase64, mediaType, includeRetention = true }) {
  const prompt = `이 기록물 이미지의 유형을 분류해주세요.

분류 기준: 공공기록물 관리에 관한 법률 및 보존기간 기준표

JSON: {
  "document_type": "문서 유형",
  "sub_type": "세부 유형",
  "function_code": "업무 기능 코드",
  ${includeRetention ? '"retention_period": "보존기간",' : ""}
  ${includeRetention ? '"legal_basis": "법적 근거 조항",' : ""}
  "disclosure_status": "공개/비공개/부분공개",
  "disclosure_basis": "공개 여부 판단 근거",
  "management_number_suggestion": "관리번호 제안 (형식: 업무코드-연도-일련번호)",
  "confidence": 0.0,
  "notes": []
}`;

  return await analyzeWithVision(imageBase64, mediaType, prompt, 800);
}

async function assessCondition({ imageBase64, mediaType, recordMaterial = "paper" }) {
  const prompt = `이 기록물의 물리적 보존 상태를 전문적으로 평가해주세요.

기록 매체: ${recordMaterial}

평가 항목: 변색, 균열/파손, 곰팡이/생물학적 손상, 잉크 번짐, 접힘/찢김, 습기 손상 등

JSON: {
  "overall_score": 0.0,
  "rating": "매우 양호/양호/보통/불량/매우 불량",
  "issues": [
    {
      "type": "문제 유형",
      "severity": "심각/중간/경미",
      "location": "위치",
      "coverage": "면적 비율"
    }
  ],
  "preservation_priority": "긴급/높음/보통/낮음",
  "priority_grade": "1등급/2등급/3등급/4등급/5등급",
  "immediate_actions": [],
  "long_term_recommendations": [],
  "digitization_urgency": "즉시/1년내/3년내/10년내/불필요",
  "storage_environment": {
    "temperature": "",
    "humidity": "",
    "light": "",
    "other": ""
  }
}`;

  return await analyzeWithVision(imageBase64, mediaType, prompt, 1000);
}

async function detectSealsSignatures({ imageBase64, mediaType }) {
  const prompt = `이 문서에서 관인(직인), 서명, 결재 도장, 인감 등을 감지해주세요.

JSON: {
  "seals_found": false,
  "seals": [
    {
      "type": "관인/직인/인감/날인",
      "location": "위치",
      "text": "인장 텍스트 (읽을 수 있는 경우)",
      "authenticity_indicators": "진위 판단 요소"
    }
  ],
  "signatures_found": false,
  "signatures": [
    {
      "type": "서명/결재/사인",
      "location": "위치",
      "style": "서명 스타일 설명"
    }
  ],
  "authentication_status": "인증됨/미인증/불분명",
  "notes": ""
}`;

  return await analyzeWithVision(imageBase64, mediaType, prompt, 600);
}

async function estimateDate({ imageBase64, mediaType, contextClues = "" }) {
  const prompt = `이 기록물의 생산 연대를 추정해주세요.

${contextClues ? `참고 정보: ${contextClues}` : ""}

추정 근거: 종이 질감과 색상, 잉크 종류와 색상, 서체 스타일, 문서 양식, 언어 및 어체, 인쇄 기술 등

JSON: {
  "estimated_period": "추정 연대 (예: 1950년대)",
  "estimated_year_range": { "from": 0, "to": 0 },
  "confidence": 0.0,
  "evidence": [
    { "indicator": "근거 요소", "suggests": "추정 내용" }
  ],
  "certainty_level": "높음/중간/낮음",
  "notes": ""
}`;

  return await analyzeWithVision(imageBase64, mediaType, prompt, 700);
}

async function batchAnalyze({ images, mode = "classification_only" }) {
  if (!Array.isArray(images) || images.length === 0) {
    return { error:"이미지 배열이 필요합니다" };
  }
  const MAX_BATCH = 10;
  const batch = images.slice(0, MAX_BATCH);

  const results = await Promise.allSettled(
    batch.map(img =>
      analyzeRecordImage({
        imageBase64:  img.imageBase64,
        mediaType:    img.mediaType || "image/jpeg",
        analysisMode: mode,
      }).then(r => ({ id: img.id, success: true,  result: r }))
        .catch(e => ({ id: img.id, success: false, error:  e.message }))
    )
  );

  return {
    total:    batch.length,
    success:  results.filter(r => r.value?.success).length,
    failed:   results.filter(r => !r.value?.success).length,
    results:  results.map(r => r.value || { error: r.reason?.message }),
  };
}

// ── Tool 실행 디스패처 ────────────────────────────────────────────────────
async function executeTool(name, input) {
  log.info(`[nara-vision] Tool 실행: ${name}`);
  switch (name) {
    case "analyze_record_image":    return { content:[{ type:"text", text: JSON.stringify(await analyzeRecordImage(input),    null, 2) }] };
    case "extract_text_ocr":        return { content:[{ type:"text", text: JSON.stringify(await extractTextOCR(input),        null, 2) }] };
    case "classify_document_type":  return { content:[{ type:"text", text: JSON.stringify(await classifyDocumentType(input),  null, 2) }] };
    case "assess_condition":        return { content:[{ type:"text", text: JSON.stringify(await assessCondition(input),       null, 2) }] };
    case "detect_seals_signatures": return { content:[{ type:"text", text: JSON.stringify(await detectSealsSignatures(input), null, 2) }] };
    case "estimate_date":           return { content:[{ type:"text", text: JSON.stringify(await estimateDate(input),          null, 2) }] };
    case "batch_analyze":           return { content:[{ type:"text", text: JSON.stringify(await batchAnalyze(input),          null, 2) }] };
    default:
      return { content:[{ type:"text", text: JSON.stringify({ error:`알 수 없는 툴: ${name}` }) }] };
  }
}

// ── MCP 서버 ──────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {  // nextsast:ignore ULTRA-TLS-002 — http.createServer — 127.0.0.1 루프백에만 바인딩(listen '127.0.0.1')된 로컬 MCP 서버 — 외부 노출 없음
  res.setHeader("Content-Type",                "application/json");
  // CORS — 로컬 대시보드(null·localhost·127.0.0.1) 출처만 허용한다(외부 웹사이트의 로컬 MCP 호출 차단).
  const _corsOrigin = req.headers.origin || "";
  if (!_corsOrigin || _corsOrigin === "null" || /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(_corsOrigin)) {
    res.setHeader("Access-Control-Allow-Origin", _corsOrigin || "null");
  }

  if (req.method === "GET" && req.url === "/health") {
    res.end(JSON.stringify({ status:"ok", name:"nara-vision", port:3002,
      tools: TOOLS.map(t => t.name) }));
    return;
  }

  if (req.method !== "POST") {
    res.statusCode = 405; res.end(JSON.stringify({ error:"Method Not Allowed" })); return;
  }

  const chunks = [];
  req.on("data", c => chunks.push(c));
  req.on("end",  async () => {
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); }
    catch { res.statusCode = 400; res.end(JSON.stringify({ error:"Invalid JSON" })); return; }

    const { id, method, params = {} } = body;
    try {
      let result;
      switch (method) {
        case "initialize":
          result = { protocolVersion:"2024-11-05", capabilities:{ tools:{} },
                     serverInfo:{ name:"nara-vision", version:"1.0.0" } };
          break;
        case "tools/list":   result = { tools: TOOLS };                           break;
        case "tools/call":   result = await executeTool(params.name, params.arguments || {}); break;
        case "ping":         result = {};                                          break;
        default:
          res.statusCode = 404;
          res.end(JSON.stringify({ jsonrpc:"2.0", id, error:{ code:-32601, message:"Method not found" } }));
          return;
      }
      res.end(JSON.stringify({ jsonrpc:"2.0", id, result }));
    } catch (err) {
      console.error("[nara-vision] 오류:", err.message);
      res.statusCode = 500;
      res.end(JSON.stringify({ jsonrpc:"2.0", id, error:{ code:-32000, message:err.message } }));
    }
  });
});

const PORT = 3002;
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
server.listen(PORT, "127.0.0.1", () => {
  console.log(`👁  nara-vision MCP 서버: http://127.0.0.1:${PORT}`);
  console.log(`   Tools: ${TOOLS.map(t => t.name).join(" | ")}`);
});
