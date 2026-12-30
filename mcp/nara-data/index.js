#!/usr/bin/env node
/**
 * nara-data MCP Server
 * 기록관 DB 조회, 통계 집계, 보고서 자동 생성
 *
 * MCP(Model Context Protocol) 서버 구현
 * Claude Desktop / Claude Code에서 직접 호출 가능
 *
 * 실행: node mcp/nara-data/index.js
 * 포트: 3005
 */

"use strict";

const createLogger = require('../../lib/logger');
const log = createLogger("nara-data");

const http = require("http");
const fs   = require("fs").promises;
const path = require("path");

// ── MCP Tool 정의 ─────────────────────────────────────────────────────────
const TOOLS = [
  {
    name:        "query_education",
    description: "교육과정 및 수강생 현황을 조회합니다",
    inputSchema: {
      type: "object",
      properties: {
        year:    { type: "integer", description: "조회 연도 (기본: 현재 연도)" },
        month:   { type: "integer", description: "조회 월 (1-12, 미지정 시 전체)" },
        status:  { type: "string",  description: "상태 필터: active|completed|scheduled" },
      },
    },
  },
  {
    name:        "query_records",
    description: "기록물 현황을 조회합니다. 이관, 보존, 폐기 대상 등",
    inputSchema: {
      type: "object",
      properties: {
        type:      { type: "string",  description: "기록물 유형: transfer|preservation|disposal" },
        dateFrom:  { type: "string",  description: "시작일 (YYYY-MM-DD)" },
        dateTo:    { type: "string",  description: "종료일 (YYYY-MM-DD)" },
        limit:     { type: "integer", description: "최대 결과 수 (기본: 50)" },
      },
    },
  },
  {
    name:        "generate_report",
    description: "월간/주간/연간 업무 보고서를 자동 생성합니다",
    inputSchema: {
      type: "object",
      required: ["reportType"],
      properties: {
        reportType: {
          type: "string",
          description: "보고서 유형: education|records|combined",
          enum: ["education", "records", "combined"],
        },
        period: { type: "string", description: "기간 (예: '2026년 3월', '2026 Q1')" },
        format: { type: "string", description: "출력 형식: markdown|json|summary", default: "markdown" },
      },
    },
  },
  {
    name:        "check_deadlines",
    description: "처리기한이 임박한 공문서·기록물을 조회합니다",
    inputSchema: {
      type: "object",
      properties: {
        daysAhead: { type: "integer", description: "몇 일 이내 조회 (기본: 7)", default: 7 },
        includeOverdue: { type: "boolean", description: "기한 초과 항목 포함 여부", default: true },
      },
    },
  },
  {
    name:        "get_retention_expiry",
    description: "보존기간 만료 예정 기록물 목록을 조회합니다",
    inputSchema: {
      type: "object",
      properties: {
        daysAhead: { type: "integer", description: "만료까지 남은 일수 (기본: 90)", default: 90 },
        retention: { type: "string",  description: "보존기간 필터: 1년|3년|5년|10년|30년" },
      },
    },
  },
  {
    name:        "export_excel",
    description: "조회 결과를 Excel 형식의 JSON으로 내보냅니다",
    inputSchema: {
      type: "object",
      required: ["dataType"],
      properties: {
        dataType: { type: "string", description: "데이터 유형: education|records|deadlines" },
        filters:  { type: "object", description: "필터 조건" },
      },
    },
  },
  {
    name:        "get_statistics",
    description: "기록관리교육센터 핵심 통계 지표를 조회합니다",
    inputSchema: {
      type: "object",
      properties: {
        metrics: {
          type:  "array",
          items: { type: "string" },
          description: "조회할 지표: education_rate|transfer_rate|completion_rate|storage_usage",
        },
      },
    },
  },
];

// ── 모의 데이터 (실제 환경에서는 DB 연결로 교체) ─────────────────────────
function getMockData(type, params = {}) {
  const now   = new Date();
  const year  = params.year  || now.getFullYear();
  const month = params.month || now.getMonth() + 1;

  switch (type) {
    case "education": {
      const courses = [
        { id:"EDU-2026-001", name:"공공기록물관리 기초과정", instructor:"김기록",
          enrolled:28, completed:22, status:"active",   date:`${year}.${String(month).padStart(2,"0")}.10` },
        { id:"EDU-2026-002", name:"전자기록물 관리 실무",   instructor:"이전자",
          enrolled:35, completed:35, status:"completed", date:`${year}.${String(month).padStart(2,"0")}.05` },
        { id:"EDU-2026-003", name:"기록물 분류·보존 실습",  instructor:"박보존",
          enrolled:20, completed:0,  status:"scheduled", date:`${year}.${String(month).padStart(2,"0")}.20` },
        { id:"EDU-2026-004", name:"해외기록물 발굴 방법론", instructor:"최발굴",
          enrolled:15, completed:8,  status:"active",    date:`${year}.${String(month).padStart(2,"0")}.12` },
      ].filter(c => !params.status || c.status === params.status);

      return {
        year, month,
        totalCourses:  courses.length,
        totalEnrolled: courses.reduce((s, c) => s + c.enrolled,   0),
        totalComplete: courses.reduce((s, c) => s + c.completed,  0),
        avgCompletion: Math.round(
          courses.reduce((s, c) => s + (c.enrolled ? c.completed / c.enrolled : 0), 0)
          / (courses.length || 1) * 100
        ) + "%",
        courses,
      };
    }

    case "records": {
      const limit = params.limit || 50;
      const items = Array.from({ length: Math.min(12, limit) }, (_, i) => ({
        id:        `REC-${year}-${String(i + 1).padStart(4, "0")}`,
        title:     ["행정업무 처리 공문", "기록물 이관 대장", "교육과정 결과 보고서",
                    "예산 집행 내역서",  "회의록", "업무 계획서"][i % 6],
        type:      ["공문서", "대장", "보고서", "계획서"][i % 4],
        retention: ["1년", "3년", "5년", "10년", "영구"][i % 5],
        status:    ["이관완료", "보존중", "폐기대상", "심의중"][i % 4],
        date:      `${year}-${String(month).padStart(2,"0")}-${String((i % 28) + 1).padStart(2,"0")}`,
        creator:   `부서${(i % 5) + 1}`,
      })).filter(r => !params.type || r.status.includes(params.type === "transfer" ? "이관" :
                                                          params.type === "disposal" ? "폐기" : ""));

      return {
        total:   items.length,
        filters: params,
        items,
      };
    }

    case "deadlines": {
      const daysAhead = params.daysAhead || 7;
      const today     = new Date();
      const items     = [];

      for (let d = -2; d <= daysAhead; d++) {
        const dt = new Date(today);
        dt.setDate(dt.getDate() + d);
        if (d === 0 || d === 1 || d === 3 || d === -1 || d === 7) {
          items.push({
            id:       `DOC-${year}-${String(Math.abs(d) * 10 + 1).padStart(3,"0")}`,
            title:    `공문서_${dt.toISOString().slice(0,10)}`,
            deadline: dt.toISOString().slice(0,10),
            daysLeft: d,
            status:   d < 0 ? "기한초과" : d === 0 ? "오늘마감" : `D-${d}`,
            dept:     `부서${Math.abs(d) % 3 + 1}`,
            urgent:   d <= 1,
          });
        }
      }

      if (!params.includeOverdue) {
        return items.filter(i => i.daysLeft >= 0);
      }
      return items.sort((a, b) => a.daysLeft - b.daysLeft);
    }

    case "retention_expiry": {
      const days = params.daysAhead || 90;
      return Array.from({ length: 8 }, (_, i) => {
        const dt = new Date();
        dt.setDate(dt.getDate() + (i * 10 + 5));
        return {
          id:           `PRE-${year}-${String(i + 1).padStart(3,"0")}`,
          title:        `기록물_보존_${i + 1}`,
          retention:    ["1년","3년","5년","10년"][i % 4],
          expiryDate:   dt.toISOString().slice(0,10),
          daysUntilExp: i * 10 + 5,
          action:       i % 3 === 0 ? "폐기심의" : i % 3 === 1 ? "이관검토" : "보존연장검토",
        };
      }).filter(r => !params.retention || r.retention === params.retention);
    }

    case "statistics":
    default:
      return {
        asOf:           now.toISOString(),
        education_rate: "78.3%",
        transfer_rate:  "71.2%",
        completion_rate: "88.5%",
        storage_usage:  { used: "2.4TB", total: "10TB", percent: "24%" },
        activeCourses:  4,
        totalRecords:   12847,
        pendingItems:   23,
        lastUpdate:     now.toLocaleString("ko-KR"),
      };
  }
}

// ── Tool 실행 ─────────────────────────────────────────────────────────────
async function executeTool(name, input) {
  log.info(`[${name}] Tool 실행`, { args: JSON.stringify(input).slice(0,80) });

  switch (name) {
    case "query_education": {
      const db   = getDB();
      const data = db.getEducationStats(input.year);
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }

    case "query_records": {
      const db   = getDB();
      const data = db.getRecordsStats();
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }

    case "generate_report": {
      const db        = getDB();
      const { reportType = "combined", period = "현재", format = "markdown" } = input;
      const eduData   = db.getEducationStats();
      const recData   = db.getRecordsStats();
      const today     = new Date().toLocaleString("ko-KR");
      let report;
      if (format === "json") {
        report = JSON.stringify({ education: eduData, records: recData }, null, 2);
      } else {
        const lines = [
          `# 기록관리교육센터 ${period} 업무 보고서`,
          `생성일시: ${today}`, "",
          "## 교육 현황",
          `- 운영 과정: ${eduData.totalCourses}개 (활성: ${eduData.activeCourses}개)`,
          `- 총 수강생: ${eduData.totalEnrolled}명`,
          `- 이수 완료: ${eduData.totalComplete}명`,
          `- 평균 이수율: ${eduData.avgCompletion}`, "",
          "## 기록물 현황",
          `- 총 기록물: ${recData.total}건`,
          `- 보존 중: ${recData.active}건`,
          `- 만료 예정: ${recData.expiring}건`, "",
        ];
        if (recData.expiring > 0) {
          lines.push("### ⚠️ 만료 예정 기록물");
          recData.expiringList.forEach(r => lines.push(`- ${r.title} (${r.daysLeft}일 남음)`));
        }
        report = lines.join("\n");
      }
      return { content: [{ type: "text", text: report }] };
    }

    
    case "check_deadlines": {
      const items = getMockData("deadlines", input);
      const urgent = items.filter(i => i.urgent);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            total:       items.length,
            urgent:      urgent.length,
            urgentItems: urgent,
            allItems:    items,
            summary:     urgent.length > 0
              ? `⚠️ ${urgent.length}건의 긴급 처리 항목이 있습니다.`
              : "처리기한 임박 항목 없음",
          }, null, 2),
        }],
      };
    }

        case "issue_certificate": {
      const db   = getDB();
      const cert = db.issueCertificate({
        courseId:     input.courseId,
        enrollmentId: input.enrollmentId,
        name:         input.name,
        org:          input.org,
        hours:        input.hours,
      });
      return { content: [{ type: "text", text: JSON.stringify(cert, null, 2) }] };
    }

    case "register_record": {
      const db  = getDB();
      const rec = db.registerRecord({
        title:     input.title,
        type:      input.type,
        year:      input.year,
        retention: input.retention,
        recordNo:  input.recordNo,
        archive:   input.archive,
        description: input.description,
      });
      return { content: [{ type: "text", text: JSON.stringify(rec, null, 2) }] };
    }

    case "get_retention_expiry": {
      const db    = getDB();
      const stats = db.getRecordsStats();
      const items = stats.expiringList.filter(r => {
        if (!input.daysAhead) return true;
        return (r.daysLeft || 999) <= parseInt(input.daysAhead);
      });
      return { content: [{ type: "text", text: JSON.stringify({ items, total: items.length }, null, 2) }] };
    }

    case "get_timeline_events": {
      const db     = getDB();
      const events = db.getTimelineEvents(input.archive);
      return { content: [{ type: "text", text: JSON.stringify({ events, total: events.length }, null, 2) }] };
    }

    case "get_retention_expiry": {
      const items = getMockData("retention_expiry", input);
      return { content: [{ type: "text", text: JSON.stringify({ count: items.length, items }, null, 2) }] };
    }

    case "export_excel": {
      const { dataType, filters = {} } = input;
      const data = getMockData(dataType === "education" ? "education"
                             : dataType === "records"   ? "records"
                             : "deadlines", filters);
      const items = data.courses || data.items || data;

      // Excel 호환 CSV 형식으로 변환
      if (!Array.isArray(items)) {
        return { content: [{ type: "text", text: JSON.stringify({ error: "데이터 없음" }) }] };
      }
      const headers = Object.keys(items[0] || {}).join(",");
      const rows    = items.map(r => Object.values(r).map(v => `"${v}"`).join(","));
      const csv     = [headers, ...rows].join("\n");

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            format:    "CSV (Excel 호환)",
            rows:      items.length,
            csv:       csv.slice(0, 2000) + (csv.length > 2000 ? "\n... (truncated)" : ""),
            savedPath: `/tmp/nara-export-${Date.now()}.csv`,
          }, null, 2),
        }],
      };
    }

    case "get_statistics": {
      const stats = getMockData("statistics");
      const { metrics = [] } = input;

      if (metrics.length > 0) {
        const filtered = {};
        for (const m of metrics) {
          if (stats[m] !== undefined) filtered[m] = stats[m];
        }
        return { content: [{ type: "text", text: JSON.stringify(filtered, null, 2) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify(stats, null, 2) }] };
    }

    default:
      return { content: [{ type: "text", text: JSON.stringify({ error: `알 수 없는 툴: ${name}` }) }] };
  }
}

// ── MCP JSON-RPC 서버 ─────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {  // nextsast:ignore ULTRA-TLS-002 — http.createServer — 127.0.0.1 루프백에만 바인딩(listen '127.0.0.1')된 로컬 MCP 서버 — 외부 노출 없음
  // CORS 헤더
  res.setHeader("Content-Type", "application/json");
  // CORS — 로컬 대시보드(null·localhost·127.0.0.1) 출처만 허용한다(외부 웹사이트의 로컬 MCP 호출 차단).
  const _corsOrigin = req.headers.origin || "";
  if (!_corsOrigin || _corsOrigin === "null" || /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(_corsOrigin)) {
    res.setHeader("Access-Control-Allow-Origin", _corsOrigin || "null");
  }

  if (req.method === "GET" && req.url === "/health") {
    res.end(JSON.stringify({ status: "ok", name: "nara-data", port: 3005 }));
    return;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.end(JSON.stringify({ error: "Method Not Allowed" }));
    return;
  }

  // 요청 바디 읽기
  const chunks = [];
  req.on("data", c => chunks.push(c));
  req.on("end", async () => {
    let body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString());
    } catch {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }

    const { id, method, params = {} } = body;

    try {
      let result;

      switch (method) {
        // MCP 표준 메서드
        case "initialize":
          result = {
            protocolVersion: "2024-11-05",
            capabilities:    { tools: {} },
            serverInfo:      { name: "nara-data", version: "1.0.0" },
          };
          break;

        case "tools/list":
          result = { tools: TOOLS };
          break;

        case "tools/call": {
          const { name, arguments: args = {} } = params;
          result = await executeTool(name, args);
          break;
        }

        case "ping":
          result = {};
          break;

        default:
          res.statusCode = 404;
          res.end(JSON.stringify({
            jsonrpc: "2.0", id,
            error: { code: -32601, message: `Method not found: ${method}` },
          }));
          return;
      }

      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    } catch (err) {
      console.error("[nara-data] 오류:", err.message);
      res.statusCode = 500;
      res.end(JSON.stringify({
        jsonrpc: "2.0", id,
        error: { code: -32000, message: err.message },
      }));
    }
  });
});

const PORT = 3005;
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
  console.log(`🔧 nara-data MCP 서버 실행 중: http://127.0.0.1:${PORT}`);
  console.log(`   Tools: ${TOOLS.map(t => t.name).join(", ")}`);
});
