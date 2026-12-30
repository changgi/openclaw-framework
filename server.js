/**
 * NARA-CLAW Gateway Server
 * 국가기록원 기록관리교육센터 AI 에이전트 시스템
 *
 * OpenClaw Best Practices 8가지 완전 구현:
 *  1. Cron 자동 브리핑
 *  2. Webhook 연동 (n8n/Make/cURL)
 *  3. MCP 서버 연동
 *  4. 멀티 에이전트 시스템
 *  5. 브라우저 자동화 (해외 기록물 수집)
 *  6. CCTV/센서 모니터링 (Node 시스템)
 *  7. 커스텀 스킬
 *  8. 워크스페이스 파일 관리
 *
 * 실행: node server.js
 * 의존성: npm install
 */

"use strict";

const createLogger  = require("./lib/logger");
const log           = createLogger("gateway");
const { getConfig } = require("./lib/env");
const hwpxLib       = require("./lib/hwpx");
const { RecordsPipeline } = require("./lib/records-pipeline");
const { HybridRetriever }  = require("./lib/retrieval");
const { PaperGenerator }   = require("./lib/paper-generator");
const { createStreamHandler, createMultiAgentStreamHandler, createPaperStreamHandler, setupSSE, sendSSE } = require("./lib/streaming");
const { TimelineAnalyzer } = require("./lib/timeline");
const { safeJoinWithin } = require("./lib/safe-path");
const { getDB } = require("./lib/db");
const P = require("./lib/platform");

const express      = require("express");
const cron         = require("node-cron");
const TelegramBot  = require("node-telegram-bot-api");
const Anthropic    = require("@anthropic-ai/sdk");
const fs           = require("fs").promises;
const path         = require("path");
const crypto       = require("crypto");

// ── 설정 로드 (env.js: .env > config.json > 기본값) ──────────────────────────
async function loadConfig() {
  const env = getConfig();
  if (!env.anthropic.apiKey) {
    log.warn("ANTHROPIC_API_KEY 미설정 — .env 또는 config.json을 확인하세요");
  }
  return env;
}

// ── 클라이언트 초기화 ────────────────────────────────────────────────────────
let cfg, bot, anthropic, app;

// cfg.cron 안전 접근 — init() 이후에만 유효
function getCronCfg() { return (cfg && cfg.cron) ? cfg.cron : {}; }

// ── 쓰기 API 가드 ────────────────────────────────────────────────────────────
// 워크스페이스 쓰기는 파일을 덮어쓸 수 있어, 같은 네트워크의 누구나 부를 수 있으면
// 실행 코드를 심을 수 있다(원격 코드 실행). 로컬(루프백) 요청이거나
// 관리자 토큰(config.json webhook.token 또는 ADMIN_TOKEN)을 제시해야 통과한다.
function isLoopback(req) {
  const ip = String(req.ip || req.socket?.remoteAddress || "");
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function adminToken() {
  return process.env.ADMIN_TOKEN || (cfg && cfg.webhook && cfg.webhook.token) || "";
}

function requireLocalOrAdmin(req, res, next) {
  if (isLoopback(req)) return next();
  const auth = String(req.headers.authorization || "");
  const token = auth.replace(/^Bearer\s+/i, "").trim() || String(req.headers["x-admin-token"] || "").trim();
  const expected = adminToken();
  if (!expected) {
    return res.status(403).json({ error: "원격 쓰기는 관리자 토큰(webhook.token · ADMIN_TOKEN)이 설정된 뒤에 허용됩니다" });
  }
  // 길이 차이로 끝나는 비교 시간을 줄이지 않게 해시 후 상수 시간 비교
  const a = crypto.createHash("sha256").update(token).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: "Unauthorized" });
  next();
}

async function init() {
  cfg = await loadConfig();

  anthropic = new Anthropic({ apiKey: cfg.anthropic.apiKey || "placeholder" });

  bot = cfg.telegram.token
    ? new TelegramBot(cfg.telegram.token, { polling: false })
    : { sendMessage: async () => {} };  // no-op when token not set

  app = express();  // nextsast:ignore RELIABILITY-NO-HEALTH-CHECK, RELIABILITY-NO-OBSERVABILITY — 같은 파일 1389줄 GET /health 라우트·1476줄 요청 로거(lib/logger.js 미들웨어) 있음 — 500/1000자 줄 창 탐지 한계

  // CORS — file:// 대시보드(null)와 localhost·127.0.0.1 출처만 허용한다(부분 문자열 일치 대신 정확한 형식 검사).
  const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i;
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (!origin || origin === "null" || LOCAL_ORIGIN.test(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin || "null");
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization");
    }
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
  });

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ extended: true }));

  // 대시보드 정적 파일 제공
  // 프로젝트 폴더 전체를 static 으로 열면 config.json(토큰·API 키)·sessions/·logs/ 까지
  // 누구나 내려받을 수 있다. 공개할 파일만 이름으로 골라 내보낸다(lib/safe-path.js PUBLIC_FILES).
  app.get(["/dashboard", "/dashboard.html"], (req, res) => {
    res.sendFile(path.join(__dirname, "dashboard.html"));
  });
  app.get("/favicon.ico", (req, res) => {
    const ico = path.join(__dirname, "favicon.ico");
    if (!fs.existsSync(ico)) return res.status(404).end();
    res.sendFile(ico);
  });

  console.log("🦞 NARA-CLAW Gateway 초기화 완료");
}

// ── 워크스페이스 파일 로더 ────────────────────────────────────────────────────
// Use Case 8: Workspace Files
async function loadWorkspaceContext() {
  const wsDir  = path.join(__dirname, "workspace");
  const files  = ["WORKSPACE.md", "MEMORY.md", "HEARTBEAT.md"];
  const parts  = [];

  for (const f of files) {
    try {
      const content = await fs.readFile(path.join(wsDir, f), "utf8");
      parts.push(`\n=== ${f} ===\n${content}`);
    } catch {
      // 파일 없으면 스킵
    }
  }
  return parts.join("\n");
}

// ── 커스텀 스킬 로더 ──────────────────────────────────────────────────────────
// Use Case 7: Custom Skill Development
async function loadSkills() {
  const skillDir = path.join(__dirname, "skills");
  const skills   = {};

  try {
    const entries = await fs.readdir(skillDir);
    for (const entry of entries) {
      const skillFile = path.join(skillDir, entry, "skill.md");
      try {
        skills[entry] = await fs.readFile(skillFile, "utf8");
        console.log(`  ✓ 스킬 로드: ${entry}`);
      } catch { /* 스킵 */ }
    }
  } catch { /* skills 디렉터리 없으면 스킵 */ }

  return skills;
}

// ── Claude API 호출 ───────────────────────────────────────────────────────────
async function callClaude(message, options = {}) {
  const {
    model        = cfg.anthropic.model || "claude-sonnet-4-6",
    systemExtra  = "",
    maxTokens    = 2000,
    tools        = [],
  } = options;

  const workspaceCtx = await loadWorkspaceContext();
  const skills       = await loadSkills();

  const skillText = Object.entries(skills)
    .map(([name, content]) => `\n### Skill: ${name}\n${content}`)
    .join("\n");

  const systemPrompt = `당신은 국가기록원 기록관리교육센터의 전문 AI 에이전트입니다.

${workspaceCtx}

${skillText ? `## 활성 스킬\n${skillText}` : ""}

## 응답 원칙
- 공공기록물 관리에 관한 법률을 항상 준수
- 한국어로 응답 (기술 용어는 영문 병기 가능)
- 기록물 관련 판단은 법적 근거 명시
- 간결하고 실무적인 답변 제공

${systemExtra}`;

  try {
    const response = await anthropic.messages.create({
      model,
      max_tokens: maxTokens,
      system:     systemPrompt,
      messages:   [{ role: "user", content: message }],
      ...(tools.length > 0 ? { tools } : {}),
    });

    return response.content
      .filter(b => b.type === "text")
      .map(b => b.text)
      .join("");
  } catch (err) {
    console.error("Claude API 오류:", err.message);
    throw err;
  }
}

// ── Telegram 발송 ─────────────────────────────────────────────────────────────
async function sendTelegram(text, chatId = cfg.telegram.chatId) {
  try {
    await bot.sendMessage(chatId, text, { parse_mode: "Markdown" });
    console.log(`  📱 Telegram 발송 완료 → chat_id: ${chatId}`);
  } catch (err) {
    console.error("Telegram 발송 오류:", err.message);
  }
}

// ── Use Case 1: Cron 자동 브리핑 ─────────────────────────────────────────────
function setupCronJobs() {
  console.log("\n📊 Cron 작업 등록 중...");

  // 1-1. 모닝 브리핑 (매일 08:00)
  cron.schedule(getCronCfg().morningBriefing || "0 8 * * *", async () => {
    console.log("[Cron] 모닝 브리핑 시작");
    try {
      const briefing = await callClaude(
        `오늘의 기록관리교육센터 업무 브리핑을 작성해주세요:

1. 📅 오늘 날짜: ${new Date().toLocaleDateString("ko-KR", { weekday:"long", year:"numeric", month:"long", day:"numeric" })}
2. 오늘 처리해야 할 주요 업무를 간결하게 요약
3. 보존기간 만료 예정 기록물이 있다면 안내
4. 시스템 점검 사항
5. 오늘의 교훈 (공공기록물관리 관련 한 줄)

형식: 이모지 활용, 마크다운, 간결하게`,
        { maxTokens: 800 }
      );

      await sendTelegram(
        `🌅 *일일 브리핑* | ${new Date().toLocaleDateString("ko-KR")}\n\n${briefing}`
      );
    } catch (err) {
      console.error("[Cron] 모닝 브리핑 실패:", err.message);
    }
  }, { timezone: "Asia/Seoul" });

  // 1-2. 일일 개발 로그 (평일 18:00)
  cron.schedule(getCronCfg().devLog || "0 18 * * 1-5", async () => {
    console.log("[Cron] 일일 개발 로그 생성");
    try {
      const memoryPath = path.join(__dirname, "workspace", "MEMORY.md");
      let memoryContent = "";
      try { memoryContent = await fs.readFile(memoryPath, "utf8"); } catch {}

      const devLog = await callClaude(
        `오늘의 개발 작업 일지를 작성해주세요.
현재 MEMORY.md 내용:
${memoryContent}

일지 형식:
1. 오늘 완료된 작업
2. 해결된 이슈
3. 내일 예정 작업
4. 인사이트/교훈
5. MEMORY.md 업데이트 제안

마크다운 형식으로 간결하게 작성해주세요.`,
        { maxTokens: 600 }
      );

      // 로그 파일 저장
      const logDir  = path.join(__dirname, "logs");
      await fs.mkdir(logDir, { recursive: true });
      const logFile = path.join(logDir, `dev-log-${new Date().toISOString().slice(0,10)}.md`);
      await fs.writeFile(logFile, devLog, "utf8");

      await sendTelegram(`📝 *일일 개발 로그* | ${new Date().toLocaleDateString("ko-KR")}\n\n${devLog}`);
    } catch (err) {
      console.error("[Cron] 개발 로그 실패:", err.message);
    }
  }, { timezone: "Asia/Seoul" });

  // 1-3. 주간 분석 (매주 월요일 09:00)
  cron.schedule(getCronCfg().weeklyAnalysis || "0 9 * * 1", async () => {
    console.log("[Cron] 주간 분석 시작");
    try {
      const logsDir = path.join(__dirname, "logs");
      let weekLogs  = "";
      try {
        const files = await fs.readdir(logsDir);
        const weekFiles = files.filter(f => f.startsWith("dev-log")).slice(-7);
        for (const f of weekFiles) {
          const content = await fs.readFile(path.join(logsDir, f), "utf8");
          weekLogs += `\n--- ${f} ---\n${content}`;
        }
      } catch {}

      const analysis = await callClaude(
        `지난 주 개발 활동을 분석해주세요:

주간 로그:
${weekLogs || "로그 없음"}

분석 항목:
1. 주요 성과 요약
2. 생산성 패턴 분석
3. 반복 이슈 패턴
4. 다음 주 권장 우선순위
5. 기술 부채 현황

심층 분석으로 인사이트를 제공해주세요.`,
        { model: "claude-opus-4-6", maxTokens: 1200 }
      );

      await sendTelegram(`📊 *주간 분석 리포트*\n\n${analysis}`);
    } catch (err) {
      console.error("[Cron] 주간 분석 실패:", err.message);
    }
  }, { timezone: "Asia/Seoul" });

  console.log("  ✓ Cron 작업 3개 등록 완료");
}

// ── Use Case 2: Webhook 연동 ──────────────────────────────────────────────────
function setupWebhooks() {
  console.log("\n🔗 Webhook 라우터 등록 중...");

  // 웹훅 토큰 검증 미들웨어
  function verifyToken(req, res, next) {
    const auth  = req.headers["authorization"] || "";
    const token = auth.replace("Bearer ", "");
    if (token !== cfg.webhook.token) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    next();
  }

  // 2-1. 에이전트 웹훅 (/hooks/agent)
  app.post("/hooks/agent", verifyToken, async (req, res) => {  // nextsast:ignore KR-GOV-KISA-3-04-CSRF — verifyToken(Bearer 공유 토큰) 미들웨어로 인증하는 웹훅 라우트 — 브라우저 쿠키 세션 CSRF 대상 아님
    const {
      message, name = "웹훅 에이전트",
      deliver = false, channel = "telegram",
      to, sessionKey, model,
    } = req.body;

    if (!message) return res.status(400).json({ error: "message 필드 필수" });

    // 즉시 202 응답 (비동기 처리)
    res.status(202).json({ status: "accepted", sessionKey });

    console.log(`[Webhook] /hooks/agent 수신: "${name}"`);

    try {
      const result = await callClaude(message, {
        model: model || cfg.anthropic.model,
        maxTokens: 1500,
      });

      if (deliver && channel === "telegram") {
        await sendTelegram(
          `🔔 *${name}*\n\n${result}`,
          to || cfg.telegram.chatId
        );
      }

      // 세션 결과 저장
      if (sessionKey) {
        const sessDir = path.join(__dirname, "sessions");
        await fs.mkdir(sessDir, { recursive: true });
        await fs.writeFile(
          path.join(sessDir, `${sessionKey.replace(/[:/]/g, "_")}.json`),
          JSON.stringify({ sessionKey, name, result, ts: new Date().toISOString() }),
          "utf8"
        );
      }
    } catch (err) {
      console.error("[Webhook] 에이전트 실행 오류:", err.message);
    }
  });

  // 2-2. 웨이크업 웹훅 (/hooks/wake)
  app.post("/hooks/wake", verifyToken, async (req, res) => {
    const { text, mode = "now" } = req.body;
    if (!text) return res.status(400).json({ error: "text 필드 필수" });

    res.json({ status: "ok", mode });
    console.log(`[Webhook] /hooks/wake: "${text}"`);

    if (mode === "now") {
      try {
        const response = await callClaude(
          `다음 알림을 받았습니다: ${text}\n\n상황을 분석하고 필요한 조치를 간결하게 알려주세요.`,
          { maxTokens: 500 }
        );
        await sendTelegram(`⚡ *시스템 알림*\n\n입력: ${text}\n\n분석: ${response}`);
      } catch (err) {
        console.error("[Webhook] wake 처리 오류:", err.message);
      }
    }
  });

  // 2-3. HWPX 웹훅 — lib/hwpx.js + lib/records-pipeline.js 실제 연동
  app.post("/hooks/hwpx", verifyToken, async (req, res) => {
    const { filename, fileBase64, content: textContent, metadata = {} } = req.body;
    if (!filename) return res.status(400).json({ error: "filename 필수" });
    res.status(202).json({ status: "accepted", filename });
    log.webhook("/hooks/hwpx", { filename, hasFile: !!fileBase64 });
    try {
      if (fileBase64) {
        const buf      = Buffer.from(fileBase64, "base64");
        const t        = log.time("HWPX 파이프라인");
        const pipeline = new RecordsPipeline({
          anthropicApiKey: cfg.anthropic.apiKey,
          model:           cfg.anthropic.model || "claude-sonnet-4-6",
          saveOutput: false,
          onProgress: (s, m) => log.debug(`[HWPX] ${s}: ${m}`),
        });
        const result = await pipeline.process(buf, filename, metadata);
        t.end({ recordNo: result.recordNumber });
        const cls = result.classification || {};
        await sendTelegram([
          `${result.success ? "✅" : "⚠️"} *HWPX 처리 완료*`,
          `📄 파일: \`${filename}\``,
          `🔑 관리번호: \`${result.recordNumber || "미부여"}\``,
          `📂 ${cls.document_type || "미분류"} / ⏳ ${cls.retention_period || "미정"} / 👁 ${cls.disclosure || "공개"}`,
          `📋 ${cls.legal_basis || "-"}`,
          `🔒 SHA-256: \`${result.hash?.slice(0,16) || "N/A"}...\` ${result.integrityVerified ? "✓" : "-"}`,
          result.error ? `❌ ${result.error}` : "",
        ].filter(Boolean).join("\n"));
      } else {
        const analysis = await callClaude(
          `HWPX 파일 분류: 파일명=${filename}, 메타데이터=${JSON.stringify(metadata)}\n` +
          (textContent ? `내용(일부): ${textContent.slice(0,500)}\n` : "") +
          `\nJSON 응답: { "document_type":"", "retention_period":"", "legal_basis":"", "disclosure":"", "record_number":"", "confidence":0.0 }`,
          { maxTokens: 500 }
        );
        await sendTelegram(`📄 *HWPX 분류*\n파일: \`${filename}\`\n\n${analysis}`);
      }
    } catch (err) {
      log.error("HWPX 처리 오류", err);
      await sendTelegram(`❌ HWPX 실패\n\`${filename}\`\n${err.message}`);
    }
  });

  // 2-3b. HWPX 파싱 API (/api/hwpx/parse)
  app.post("/api/hwpx/parse", async (req, res) => {
    const { fileBase64, filename = "doc.hwpx" } = req.body;
    if (!fileBase64) return res.status(400).json({ error: "fileBase64 필수" });
    try {
      const buf = Buffer.from(fileBase64, "base64");
      res.json({ filename, ...hwpxLib.parse(buf), markdown: hwpxLib.toMarkdown(buf) });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // 2-3c. HWPX 생성 API (/api/hwpx/generate)
  app.post("/api/hwpx/generate", async (req, res) => {
    const { template, data = {} } = req.body;
    try {
      const fns = {
        official:    () => hwpxLib.createOfficialDocument(data),
        transfer:    () => hwpxLib.createTransferLedger(data.records||[], data),
        certificate: () => hwpxLib.createCertificate(data),
        retention:   () => hwpxLib.createRetentionNotice(data.records||[], data),
      };
      const buf = (fns[template] || (() => hwpxLib.generate(data)))();
      res.json({ fileBase64: buf.toString("base64"), fileSize: buf.length,
                 hash: hwpxLib.computeHash(buf), template: template || "custom" });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // 2-4. GitHub PR 리뷰 웹훅 (/hooks/github)
  app.post("/hooks/github", verifyToken, async (req, res) => {
    const { action, pull_request: pr } = req.body;
    if (action !== "opened" && action !== "synchronize") {
      return res.json({ status: "ignored" });
    }

    res.status(202).json({ status: "accepted" });
    console.log(`[Webhook] GitHub PR #${pr?.number}: ${pr?.title}`);

    if (!pr) return;

    try {
      const review = await callClaude(
        `GitHub PR 리뷰를 작성해주세요:

제목: ${pr.title}
작성자: ${pr.user?.login}
브랜치: ${pr.head?.ref} → ${pr.base?.ref}
URL: ${pr.html_url}
${pr.body ? `\n설명:\n${pr.body}` : ""}

리뷰 포인트:
1. 변경 사항 요약
2. 코드 품질 고려사항
3. 기록관리 도메인 특이사항 (해당 시)
4. 테스트 권고사항
5. 승인 여부 제안

간결하고 건설적으로 작성해주세요.`,
        { maxTokens: 600 }
      );

      await sendTelegram(
        `🔍 *PR 리뷰* #${pr.number}\n\n[${pr.title}](${pr.html_url})\n\n${review}`
      );
    } catch (err) {
      console.error("[Webhook] GitHub 처리 오류:", err.message);
    }
  });

  console.log("  ✓ Webhook 4개 등록 완료 (/hooks/agent, /hooks/wake, /hooks/hwpx, /hooks/github)");
}

// ── Use Case 3: MCP 서버 연동 ─────────────────────────────────────────────────
// (실제 MCP 서버는 claude_desktop_config.json으로 Claude Code와 연동)
// 여기서는 MCP 서버 상태 모니터링과 직접 HTTP 호출 래퍼 제공

function setupMCPMonitor() {
  console.log("\n🔧 MCP 서버 모니터 등록 중...");

  const mcpServers = cfg.mcp?.servers || [];

  // MCP 서버 헬스체크 (5분마다)
  cron.schedule("*/5 * * * *", async () => {
    const statuses = {};
    for (const srv of mcpServers) {
      try {
        const resp = await fetch(`http://localhost:${srv.port}/health`, { signal: AbortSignal.timeout(3000) });
        statuses[srv.name] = resp.ok ? "online" : "error";
      } catch {
        statuses[srv.name] = "offline";
      }
    }

    const offlineServers = Object.entries(statuses)
      .filter(([, s]) => s === "offline")
      .map(([n]) => n);

    if (offlineServers.length > 0) {
      console.warn(`[MCP] 오프라인 서버: ${offlineServers.join(", ")}`);
      await sendTelegram(
        `⚠️ *MCP 서버 경고*\n\n다음 서버가 응답하지 않습니다:\n${offlineServers.map(n => `• ${n}`).join("\n")}\n\n확인이 필요합니다.`
      );
    }
  });

  // MCP 상태 API
  app.get("/api/mcp/status", async (req, res) => {
    const statuses = {};
    for (const srv of mcpServers) {
      try {
        await fetch(`http://localhost:${srv.port}/health`, { signal: AbortSignal.timeout(2000) });
        statuses[srv.name] = { status:"online", port:srv.port };
      } catch {
        statuses[srv.name] = { status:"offline", port:srv.port };
      }
    }
    res.json({ servers: statuses, ts: new Date().toISOString() });
  });

  console.log(`  ✓ MCP 모니터 등록 완료 (${mcpServers.length}개 서버 감시)`);
}

// ── Use Case 4: 멀티 에이전트 시스템 ─────────────────────────────────────────
class MultiAgentOrchestrator {
  constructor() {
    this.agents = {
      classifier: {
        name: "분류 에이전트",
        model: cfg.anthropic.model,
        systemExtra: `당신은 공공기록물관리법 전문 분류 에이전트입니다.
기록물 분류, 보존기간 판정, 관리번호 부여를 담당합니다.
판정 시 반드시 법적 근거를 명시하세요.`,
      },
      educator: {
        name: "교육 에이전트",
        model: cfg.anthropic.model,
        systemExtra: `당신은 교육과정 운영 전문 에이전트입니다.
강좌 기획, 수강생 관리, 교육 효과성 분석을 담당합니다.
교육 프로그램의 질 향상에 집중하세요.`,
      },
      researcher: {
        name: "해외기록 연구 에이전트",
        model: "claude-opus-4-6",  // 복잡한 연구는 고성능 모델
        systemExtra: `당신은 해외 기록물 발굴 연구 전문 에이전트입니다.
NARA(RG331, RG554, RG338), TNA, JACAR, NAA, LAC 등 해외 아카이브 전문가입니다.
한국 관련 미발굴 기록물 발굴에 집중하세요.`,
      },
    };
  }

  // 코디네이터: 작업을 에이전트에 분배
  async coordinate(task) {
    console.log(`[MultiAgent] 코디네이터 작업 분배: "${task}"`);

    // 1단계: 작업 분석 및 에이전트 결정
    const plan = await callClaude(
      `다음 작업을 분석하고 어떤 에이전트가 처리해야 할지 결정해주세요:

작업: ${task}

사용 가능한 에이전트:
- classifier: 기록물 분류, 보존기간, 관리번호
- educator: 교육과정, 수강생, 강좌 운영
- researcher: 해외 기록물 발굴, NARA/TNA 검색

JSON 응답:
{
  "agent": "에이전트명",
  "subtask": "구체적 지시 내용",
  "priority": "high|medium|low"
}`,
      { maxTokens: 300 }
    );

    let parsed;
    try {
      const jsonMatch = plan.match(/\{[\s\S]*\}/);
      parsed = jsonMatch ? JSON.parse(jsonMatch[0]) : { agent:"classifier", subtask:task };
    } catch {
      parsed = { agent:"classifier", subtask:task };
    }

    // 2단계: 해당 에이전트 실행
    const agentConfig = this.agents[parsed.agent] || this.agents.classifier;
    console.log(`[MultiAgent] ${agentConfig.name}에게 위임: "${parsed.subtask}"`);

    const result = await callClaude(parsed.subtask, {
      model:       agentConfig.model,
      systemExtra: agentConfig.systemExtra,
      maxTokens:   1200,
    });

    return {
      coordinator: task,
      agent:       parsed.agent,
      agentName:   agentConfig.name,
      result,
      ts:          new Date().toISOString(),
    };
  }

  // 병렬 멀티 에이전트 실행
  async runParallel(tasks) {
    console.log(`[MultiAgent] 병렬 실행: ${tasks.length}개 작업`);
    const results = await Promise.allSettled(
      tasks.map(t => this.coordinate(t))
    );
    return results.map((r, i) => ({
      task: tasks[i],
      status: r.status,
      result: r.status === "fulfilled" ? r.value : r.reason?.message,
    }));
  }
}

function setupMultiAgent() {
  console.log("\n🤖 멀티 에이전트 시스템 등록 중...");
  const orchestrator = new MultiAgentOrchestrator();

  // 멀티 에이전트 API
  app.post("/api/agent/coordinate", async (req, res) => {
    const { task } = req.body;
    if (!task) return res.status(400).json({ error: "task 필수" });

    try {
      const result = await orchestrator.coordinate(task);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/agent/parallel", async (req, res) => {
    const { tasks } = req.body;
    if (!Array.isArray(tasks) || tasks.length === 0) {
      return res.status(400).json({ error: "tasks 배열 필수" });
    }

    try {
      const results = await orchestrator.runParallel(tasks);
      res.json({ results });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 주기적 멀티 에이전트 작업 (매일 09:00)
  cron.schedule(getCronCfg().multiAgentDaily || "0 9 * * 1-5", async () => {
    console.log("[MultiAgent] 일일 병렬 작업 실행");
    try {
      const results = await orchestrator.runParallel([
        "오늘 처리 예정인 기록물 이관 현황을 분류 기준으로 정리해주세요",
        "이번 주 예정된 교육과정 현황과 수강생 준비 상태를 알려주세요",
        "NARA RG331에서 최근 디지털화된 한국 관련 기록물이 있는지 확인해주세요",
      ]);

      const summary = results
        .map(r => `### ${r.task}\n${typeof r.result === "object" ? r.result.result : r.result}`)
        .join("\n\n");

      await sendTelegram(`🤖 *멀티 에이전트 일일 리포트*\n\n${summary.slice(0, 3000)}`);
    } catch (err) {
      console.error("[MultiAgent] 일일 작업 실패:", err.message);
    }
  }, { timezone: "Asia/Seoul" });

  console.log("  ✓ 멀티 에이전트 시스템 등록 완료");
  return orchestrator;
}

// ── Use Case 5: 브라우저 자동화 (해외 기록물 수집) ────────────────────────────
function setupBrowserAutomation() {
  console.log("\n🌐 해외 기록물 수집 API 등록 중...");

  const ARCHIVES = {
    NARA:  { name:"미국 국립기록원",     url:"https://catalog.archives.gov/api/v2/records", type:"api" },
    TNA:   { name:"영국 국립기록원",     url:"https://discovery.nationalarchives.gov.uk/API/records/v1/search", type:"api" },
    JACAR: { name:"일본 아시아역사자료센터", url:"https://www.jacar.archives.go.jp/das/api", type:"scrape" },
    NAA:   { name:"호주 국립기록원",     url:"https://recordsearch.naa.gov.au/scripts/AutoSearch.asp", type:"scrape" },
    LAC:   { name:"캐나다 도서관기록원", url:"https://recherche-collection-search.bac-lac.gc.ca/eng/home", type:"scrape" },
  };

  // 아카이브 검색 API
  app.post("/api/archives/search", async (req, res) => {
    const { query, sources = ["NARA","TNA"], dateFrom, dateTo,
            topK = 12, yearHint, buildGraph = true, corpus } = req.body;
    if (!query) return res.status(400).json({ error: "query 필수" });

    log.request("POST", "/api/archives/search", { query: query.slice(0,50), sources });
    const timer = log.time("archives-search");

    try {
      // 1. HybridRetriever 검색 (내부 코퍼스)
      if (corpus?.length) _retriever.index(corpus);
      else ensureCorpusIndexed();

      const searchResult = await _retriever.search(query, {
        topK, yearHint: yearHint || dateFrom?.slice(0,4),
        archives: sources, buildGraph,
      });

      // 2. Claude 전략 + nara-search MCP 병렬 호출
      const [strategy, mcpResult] = await Promise.all([
        callClaude(
          `해외 기록물 검색 전략 수립.\n검색어: ${query}\n아카이브: ${sources.join(",")}\n기간: ${dateFrom||"미지정"}~${dateTo||"미지정"}\nJSON 배열만 응답: [{"archive":"","keywords":[],"record_groups":[],"tips":""}]`,
          { maxTokens: 400 }
        ),
        (async () => {
          try {
            const http = require("http");
            const p = JSON.stringify({ jsonrpc:"2.0",id:1,method:"tools/call",
              params:{ name:"build_search_strategy",
                arguments:{ topic:query, archives:sources,
                  period: yearHint || (dateFrom&&dateTo ? `${dateFrom}-${dateTo}` : "") }}});
            return await new Promise((ok,fail) => {
              const r = http.request({ hostname:"127.0.0.1", port:3003, path:"/",
                method:"POST", headers:{"Content-Type":"application/json"}, timeout:3000 },
                res2 => {
                  const ch=[]; res2.on("data",c=>ch.push(c));
                  res2.on("end",()=>{ try{ const d=JSON.parse(Buffer.concat(ch).toString());
                    ok(JSON.parse(d?.result?.content?.[0]?.text||"{}")); }catch{ok(null);} });
                });
              r.on("error",()=>ok(null)); r.on("timeout",()=>{r.destroy();ok(null);}); r.write(p); r.end();
            });
          } catch{ return null; }
        })(),
      ]);

      timer.end({ results: searchResult.results.length });

      res.json({
        query, sources,
        results: searchResult.results.map(r => ({
          id:r.id, title:r.doc?.title, archive:r.doc?.archive,
          recordGroup:r.doc?.recordGroup, dates:r.doc?.dates,
          description:r.doc?.description, rrfScore:r.rrfScore,
        })),
        totalFound:   searchResult.totalFound,
        searchTimeMs: searchResult.searchTimeMs,
        method:       searchResult.method,
        topNodes:     searchResult.topNodes?.slice(0,5),
        graph:        buildGraph ? searchResult.graph : null,
        strategy,
        mcpStrategy:  mcpResult?.strategy || null,
        archiveGuides: sources.map(s => ({
          ...ARCHIVES[s],
          searchUrl: s==="NARA"
            ? `https://catalog.archives.gov/search?q=${encodeURIComponent(query)}`
            : s==="TNA"
            ? `https://discovery.nationalarchives.gov.uk/results/r?_q=${encodeURIComponent(query)}`
            : null,
        })).filter(Boolean),
        ts: new Date().toISOString(),
      });
    } catch(err) {
      log.error("archives/search 오류", err);
      res.status(500).json({ error: err.message });
    }
  });;

  // 수집 결과 분석
  app.post("/api/archives/analyze", async (req, res) => {
    const { records } = req.body;
    if (!records || records.length === 0) {
      return res.status(400).json({ error: "records 배열 필수" });
    }

    const analysis = await callClaude(
      `다음 해외 기록물 수집 결과를 분석해주세요:

${JSON.stringify(records, null, 2)}

분석 내용:
1. 한국 관련 핵심 기록물 목록 (중요도 순)
2. 미발굴/미이관 기록물 식별
3. 추가 조사 권장 기록물
4. 원문 수집 우선순위 제안
5. 국가기록원 소장 기록물과의 연계 가능성`,
      { maxTokens: 1000 }
    );

    res.json({ analysis, count: records.length });
  });

  // 주간 해외 기록물 수집 스케줄 (매주 화요일 10:00)
  cron.schedule(getCronCfg().archiveSearch || "0 10 * * 2", async () => {
    console.log("[Archives] 주간 해외 기록물 자동 검색");
    try {
      const searchReport = await callClaude(
        `이번 주 해외 아카이브에서 새로 디지털화되었거나 접근 가능하게 된 한국 관련 기록물에 대해
         NARA, TNA, JACAR를 중심으로 검색 권고사항을 작성해주세요.

         특히 다음 기록 그룹에 주목해주세요:
         - NARA: RG331(SCAP), RG554(EUSA), RG338(8군), RG407(육군)
         - TNA: FO(외무부), WO(육군부), CAB(내각)
         - JACAR: C(육군), B(외무성)`,
        { model: "claude-opus-4-6", maxTokens: 1000 }
      );

      await sendTelegram(`🌐 *주간 해외기록 검색 리포트*\n\n${searchReport}`);
    } catch (err) {
      console.error("[Archives] 주간 검색 실패:", err.message);
    }
  }, { timezone: "Asia/Seoul" });

  console.log("  ✓ 해외 기록물 수집 API 등록 완료");
}

// ── Use Case 6: CCTV/센서 모니터링 (Node 시스템) ──────────────────────────────
function setupNodeMonitoring() {
  console.log("\n📷 Node 모니터링 시스템 등록 중...");

  // 센서 데이터 수신 API
  app.post("/api/nodes/sensor", async (req, res) => {
    const { nodeId, type, value, unit, threshold, location } = req.body;
    if (!nodeId || !type || value === undefined) {
      return res.status(400).json({ error: "nodeId, type, value 필수" });
    }

    console.log(`[Node] 센서 데이터: ${location}/${type} = ${value}${unit}`);
    res.json({ status: "received" });

    // 임계값 초과 시 AI 분석 및 알림
    if (threshold && (
      (threshold.max !== undefined && value > threshold.max) ||
      (threshold.min !== undefined && value < threshold.min)
    )) {
      try {
        const analysis = await callClaude(
          `기록관 센서 경보가 발생했습니다:

위치: ${location}
센서 유형: ${type}
현재값: ${value}${unit}
허용 범위: ${threshold.min ?? "-∞"}${unit} ~ ${threshold.max ?? "+∞"}${unit}
시각: ${new Date().toLocaleString("ko-KR")}

다음을 포함한 즉각 조치 안내를 3줄 이내로 작성해주세요:
1. 상황의 심각성
2. 즉각 취해야 할 조치
3. 기록물 피해 방지를 위한 주의사항`,
          { maxTokens: 300 }
        );

        await sendTelegram(
          `🚨 *센서 경보*\n\n📍 위치: ${location}\n🌡 ${type}: ${value}${unit}\n\n${analysis}`
        );
      } catch (err) {
        console.error("[Node] 센서 알림 실패:", err.message);
      }
    }
  });

  // CCTV 이벤트 수신 API
  app.post("/api/nodes/cctv", async (req, res) => {
    const { cameraId, event, location, confidence, imageBase64 } = req.body;
    if (!cameraId || !event) return res.status(400).json({ error: "cameraId, event 필수" });

    console.log(`[CCTV] 이벤트: ${location} - ${event} (신뢰도: ${confidence}%)`);  // nextsast:ignore ULTRA-AWS-003 — CCTV 이벤트의 위치·종류·신뢰도 문자열만 출력 — 개인정보·이벤트 객체 로깅 아님
    res.json({ status: "received" });

    // 높은 신뢰도의 이상 이벤트만 처리
    if (confidence >= (cfg.cctv?.alertThreshold || 80)) {
      try {
        const messageContent = [];

        // 이미지가 있으면 비전 분석
        if (imageBase64 && cfg.anthropic.useVision) {
          messageContent.push({
            type: "image",
            source: { type: "base64", media_type: "image/jpeg", data: imageBase64 },
          });
        }

        messageContent.push({
          type: "text",
          text: `기록관 CCTV 이벤트:
카메라: ${cameraId} (${location})
감지 이벤트: ${event}
신뢰도: ${confidence}%
시각: ${new Date().toLocaleString("ko-KR")}

상황을 분석하고 기록물 보안 관점에서 조치 사항을 알려주세요.`,
        });

        const analysis = await anthropic.messages.create({
          model:      cfg.anthropic.model,
          max_tokens: 400,
          messages:   [{ role: "user", content: messageContent }],
        });

        const analysisText = analysis.content[0]?.text || "";

        await sendTelegram(
          `📷 *CCTV 이상 감지*\n\n📍 ${location} (${cameraId})\n⚡ ${event} (${confidence}%)\n\n${analysisText}`
        );
      } catch (err) {
        console.error("[CCTV] 분석 실패:", err.message);
      }
    }
  });

  // HEARTBEAT 처리 (에이전트 주기적 체크)
  cron.schedule("* * * * *", async () => {
    try {
      const hbPath = path.join(__dirname, "workspace", "HEARTBEAT.md");
      const heartbeat = await fs.readFile(hbPath, "utf8");

      // HEARTBEAT_OK가 아닌 항목 체크
      if (!heartbeat.includes("HEARTBEAT_OK")) {
        const checkResult = await callClaude(
          `다음 HEARTBEAT.md를 확인하고 체크되지 않은 항목 중
           현재 시각(${new Date().toLocaleString("ko-KR")})에 해당하는 것을 알려주세요:

${heartbeat}

JSON 응답: { "pending": ["미완료 항목"], "urgent": boolean }`,
          { maxTokens: 300 }
        );

        let parsed;
        try {
          const match = checkResult.match(/\{[\s\S]*\}/);
          parsed = match ? JSON.parse(match[0]) : null;
        } catch { parsed = null; }

        if (parsed?.urgent && parsed?.pending?.length > 0) {
          await sendTelegram(
            `💓 *HEARTBEAT 긴급 알림*\n\n${parsed.pending.map(p => `• ${p}`).join("\n")}`
          );
        }
      }
    } catch { /* HEARTBEAT.md 없으면 스킵 */ }
  });

  console.log("  ✓ Node 모니터링 시스템 등록 완료");
}

// ── Use Case 7: 커스텀 스킬 API ───────────────────────────────────────────────
function setupSkillAPI() {
  console.log("\n🛠 스킬 API 등록 중...");

  // 스킬 목록 조회
  app.get("/api/skills", async (req, res) => {
    const skills = await loadSkills();
    res.json({
      skills: Object.keys(skills),
      count:  Object.keys(skills).length,
    });
  });

  // 특정 스킬 조회
  app.get("/api/skills/:name", async (req, res) => {
    const skills = await loadSkills();
    const skill  = skills[req.params.name];
    if (!skill) return res.status(404).json({ error: "스킬을 찾을 수 없습니다" });
    res.json({ name: req.params.name, content: skill });
  });

  // 스킬 기반 질의
  app.post("/api/skills/:name/ask", async (req, res) => {
    const { question } = req.body;
    if (!question) return res.status(400).json({ error: "question 필수" });

    const skills = await loadSkills();
    const skill  = skills[req.params.name];
    if (!skill) return res.status(404).json({ error: "스킬을 찾을 수 없습니다" });

    const result = await callClaude(question, {
      systemExtra: `\n## 활성 스킬: ${req.params.name}\n${skill}`,
      maxTokens:   1000,
    });

    res.json({ skill: req.params.name, question, answer: result });
  });

  console.log("  ✓ 스킬 API 등록 완료");
}

// ── Use Case 8: 워크스페이스 파일 API ────────────────────────────────────────
function setupWorkspaceAPI() {
  console.log("\n📋 워크스페이스 API 등록 중...");
  const wsDir = path.join(__dirname, "workspace");

  // 파일 목록
  app.get("/api/workspace", async (req, res) => {
    try {
      const files = await fs.readdir(wsDir);
      res.json({ files: files.filter(f => f.endsWith(".md")) });
    } catch {
      res.json({ files: [] });
    }
  });

  // 파일 읽기 — 이름은 safeJoinWithin 으로 검사(../../config.json 같은 탈출 차단)
  app.get("/api/workspace/:file", async (req, res) => {
    try {
      const target = safeJoinWithin(wsDir, req.params.file, { exts: [".md"] });
      const content = await fs.readFile(target, "utf8");
      res.json({ file: req.params.file, content });
    } catch (err) {
      if (err.code === "EUNSAFEPATH") return res.status(400).json({ error: err.message });
      res.status(404).json({ error: "파일을 찾을 수 없습니다" });
    }
  });

  // 파일 쓰기 — 경로 검사 + 쓰기는 로컬(루프백) 또는 관리자 토큰만
  app.put("/api/workspace/:file", requireLocalOrAdmin, async (req, res) => {
    const { content } = req.body;
    if (!content) return res.status(400).json({ error: "content 필수" });

    let target;
    try {
      target = safeJoinWithin(wsDir, req.params.file, { exts: [".md"] });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    await fs.mkdir(wsDir, { recursive: true });
    await fs.writeFile(target, content, "utf8");
    res.json({ status: "ok", file: req.params.file });
  });

  // AI가 MEMORY.md 자동 업데이트 — 모델 호출·파일 쓰기가 있으므로 같은 가드
  app.post("/api/workspace/memory/update", requireLocalOrAdmin, async (req, res) => {
    const { event } = req.body;
    if (!event) return res.status(400).json({ error: "event 필수" });

    try {
      const memPath = path.join(wsDir, "MEMORY.md");
      let current   = "";
      try { current = await fs.readFile(memPath, "utf8"); } catch {}

      const updated = await callClaude(
        `현재 MEMORY.md에 다음 이벤트를 반영하여 업데이트된 MEMORY.md를 작성해주세요:

현재 내용:
${current}

새 이벤트: ${event}
시각: ${new Date().toLocaleString("ko-KR")}

MEMORY.md 전체 내용만 응답 (코드 블록 없이):`,
        { maxTokens: 800 }
      );

      await fs.writeFile(memPath, updated, "utf8");
      res.json({ status: "updated" });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  console.log("  ✓ 워크스페이스 API 등록 완료");
}

// ── 채팅 API (Telegram 스타일 직접 질의) ───────────────────────────────────────
function setupChatAPI() {
  // ── 시계열 분석 API (/api/timeline) ─────────────────────────────────
  app.post("/api/timeline", async (req, res) => {
    const { events = [], options = {} } = req.body;
    if (!events.length) return res.status(400).json({ error: "events 배열 필요" });
    try {
      const analyzer = new TimelineAnalyzer(events);
      const density  = analyzer.analyzeDensity(options.binSize || 1);
      const gaps     = analyzer.detectGaps(options.minGapYears || 2);
      const corr     = analyzer.crossArchiveCorrelation(options.windowYears || 2);
      const chart    = analyzer.toChartData(options);
      const svg      = analyzer.toSVG({ title: options.title || "기록물 시계열", ...options });
      const annals   = analyzer.toAnnals();
      res.json({ density, gaps, correlations: corr, chartData: chart, svg, annals,
                 eventCount: events.length });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // ── 기록물 생애주기 시뮬레이션 (/api/timeline/lifecycle) ─────────────
  app.post("/api/timeline/lifecycle", async (req, res) => {
    const { productionYear, retentionYears, type } = req.body;
    if (!productionYear) return res.status(400).json({ error: "productionYear 필수" });
    try {
      const { renderLifecycleSVG } = require("./lib/timeline");
      const analyzer  = new TimelineAnalyzer([]);
      const lifecycle = analyzer.simulateLifecycle({ productionYear, retentionYears: retentionYears || "10년", type });
      const svg       = renderLifecycleSVG(lifecycle);
      res.json({ lifecycle, svg });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

    // ── 하이브리드 검색 API (/api/search/hybrid) ────────────────────────
  const _retriever = new HybridRetriever({ anthropic: anthropic, useReranking: true });
  let   _corpusIndexed = false;

  function ensureCorpusIndexed() {
    if (_corpusIndexed) return;
    // 기본 코퍼스 인덱싱 (실제 환경에서는 DB에서 로드)
    const defaultCorpus = [
      { id:"RG331-A1", title:"SCAP Korean War Records",        description:"한국전쟁 관련 최고연합군사령부 기록", archive:"NARA", recordGroup:"RG331", dates:"1950-1953" },
      { id:"RG554-E1", title:"POW Interrogation Records",      description:"포로 심문 보고서",                   archive:"NARA", recordGroup:"RG554", dates:"1950-1953" },
      { id:"RG389-001",title:"POW Camp Administration",        description:"포로수용소 행정 기록",               archive:"NARA", recordGroup:"RG389", dates:"1950-1954" },
      { id:"RG338-001",title:"8th Army Operations",            description:"미8군 작전 기록",                    archive:"NARA", recordGroup:"RG338", dates:"1950-1953" },
      { id:"TNA-WO",   title:"War Office Korea Records",       description:"영국 육군부 한국 기록",              archive:"TNA",  recordGroup:"WO 208",dates:"1950-1953" },
      { id:"TNA-FO",   title:"Foreign Office Korea Files",     description:"영국 외무부 한국 기록",              archive:"TNA",  recordGroup:"FO 371",dates:"1948-1955" },
      { id:"JACAR-C",  title:"朝鮮関連軍事記録",               description:"한반도 관련 일본 기록",              archive:"JACAR",dates:"1945-1950" },
      { id:"RG59-001", title:"State Dept Korea Policy",        description:"미 국무부 한국 정책",                archive:"NARA", recordGroup:"RG59", dates:"1948-1960" },
    ];
    _retriever.index(defaultCorpus);
    _corpusIndexed = true;
  }

  app.post("/api/search/hybrid", async (req, res) => {
    const { query, topK = 15, yearHint, archives, corpus, buildGraph = true } = req.body;
    if (!query) return res.status(400).json({ error: "query 필수" });

    try {
      if (corpus?.length > 0) {
        _retriever.index(corpus);
      } else {
        ensureCorpusIndexed();
      }
      const result = await _retriever.search(query, { topK, yearHint, archives, buildGraph });
      res.json({
        query,
        totalFound:   result.totalFound,
        searchTimeMs: result.searchTimeMs,
        method:       result.method,
        results:      result.results.map(r => ({
          id:         r.id,
          title:      r.doc?.title,
          archive:    r.doc?.archive,
          recordGroup:r.doc?.recordGroup,
          dates:      r.doc?.dates,
          description:r.doc?.description,
          rrfScore:   r.rrfScore,
          compositeScore: r.compositeScore,
        })),
        topNodes: result.topNodes?.map(n => ({ id:n.id, label:n.label, centrality:n.centrality })),
        graph:    buildGraph ? result.graph : null,
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // ── 논문 생성 API (/api/paper/generate) ─────────────────────────
  app.post("/api/paper/generate", async (req, res) => {
    const { topic, period, archives, authorName, affiliation, keywords, mode = "outline" } = req.body;
    if (!topic) return res.status(400).json({ error: "topic 필수" });

    // outline 모드: 빠른 응답 (동기)
    // full 모드: 시간 오래 걸리므로 비동기 + 202
    if (mode === "full") {
      res.status(202).json({ status: "accepted", message: "SSE 스트리밍 엔드포인트를 사용하세요: POST /api/paper/stream" });
      return;
    }

    try {
      const generator = new PaperGenerator({
        apiKey:      cfg.anthropic.apiKey,
        model:       cfg.anthropic.model || "claude-sonnet-4-6",
        onProgress:  (id, msg) => log.debug(`[Paper] ${id}: ${msg}`),
      });

      const paper = await generator.generate({ topic, period, archives, authorName, affiliation, keywords, mode });

      res.json({
        topic,
        mode,
        wordCount:    paper.wordCount,
        charCount:    paper.charCount,
        thesis:       paper.thesis,
        outline:      paper.outline,
        sections:     paper.sections,
        citations:    paper.citations,
        fullText:     paper.fullText,
        graphStats:   paper.graph?.stats,
        topNodes:     paper.topNodes?.slice(0, 5),
        generatedAt:  paper.generatedAt,
        elapsed:      paper.elapsed,
      });
    } catch (err) {
      log.error("논문 생성 오류", err);
      res.status(500).json({ error: err.message });
    }
  });

  // ── 스트리밍 채팅 (/api/stream) ──────────────────────────────────
  app.get("/api/stream", createStreamHandler(anthropic, async (req) => {
    const wsCtx = await loadWorkspaceContext();
    return {
      model:     cfg.anthropic.model || "claude-sonnet-4-6",
      maxTokens: 1200,
      system: `당신은 국가기록원 기록관리교육센터의 AI 에이전트입니다.
${wsCtx}`,
      messages:  [{ role:"user", content: req.query.message || "안녕하세요" }],
    };
  }));

  app.post("/api/stream", createStreamHandler(anthropic, async (req) => {
    const wsCtx = await loadWorkspaceContext();
    return {
      model:     cfg.anthropic.model || "claude-sonnet-4-6",
      maxTokens: 1500,
      system: `당신은 국가기록원 기록관리교육센터의 AI 에이전트입니다.
${wsCtx}`,
      messages:  [{ role:"user", content: req.body.message || "" }],
    };
  }));

  // ── 멀티 에이전트 스트리밍 (/api/stream/agents) ──────────────────
  app.post("/api/stream/agents", createMultiAgentStreamHandler(anthropic,
    cfg.anthropic?.model || "claude-sonnet-4-6"
  ));

  // ── 논문 스트리밍 (/api/paper/stream) ────────────────────────────
  app.post("/api/paper/stream", createPaperStreamHandler(anthropic,
    "claude-opus-4-6"  // 논문은 최고 품질 모델
  ));

  // ── 교육 DB API ─────────────────────────────────────────────────────────
  app.get("/api/education/stats", async (req, res) => {
    try {
      const db = getDB();
      res.json(db.getEducationStats(req.query.year));
    } catch(err) { res.status(500).json({ error: err.message }); }
  });

  app.post("/api/education/certificate", async (req, res) => {
    try {
      const db   = getDB();
      const cert = db.issueCertificate(req.body);
      // HWPX 수료증도 동시 생성
      const hwpxBuf = hwpxLib.createCertificate({
        name: cert.name, org: cert.org,
        course: cert.courseTitle, period: new Date().toLocaleDateString("ko-KR"),
        hours: cert.hours, certNo: cert.certNo,
      });
      res.json({ ...cert, fileBase64: hwpxBuf.toString("base64"), fileSize: hwpxBuf.length, hash: hwpxLib.computeHash(hwpxBuf) });
    } catch(err) { res.status(400).json({ error: err.message }); }
  });

  app.post("/api/records/register", async (req, res) => {
    try {
      const db  = getDB();
      const rec = db.registerRecord(req.body);
      res.json(rec);
    } catch(err) { res.status(400).json({ error: err.message }); }
  });

  app.get("/api/records/stats", async (req, res) => {
    try {
      const db = getDB();
      res.json(db.getRecordsStats());
    } catch(err) { res.status(500).json({ error: err.message }); }
  });

  app.get("/api/records/expiring", async (req, res) => {
    try {
      const db    = getDB();
      const stats = db.getRecordsStats();
      const days  = parseInt(req.query.days || "90");
      const items = stats.expiringList.filter(r => !r.daysLeft || r.daysLeft <= days);
      res.json({ items, total: items.length, daysThreshold: days });
    } catch(err) { res.status(500).json({ error: err.message }); }
  });

  // 직접 채팅
  app.post("/api/chat", async (req, res) => {
    const { message, deliver = false } = req.body;
    if (!message) return res.status(400).json({ error: "message 필수" });

    try {
      const reply = await callClaude(message, { maxTokens: 1500 });
      if (deliver) await sendTelegram(reply);
      res.json({ reply });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  // 헬스체크
  // ── 자가 진단 엔드포인트 (/api/system/diagnose) ─────────────────────
  app.get("/api/system/diagnose", async (req, res) => {
    const start  = Date.now();
    const report = {
      system:    "NARA-CLAW v1.0.0",
      timestamp: new Date().toISOString(),
      gateway:   { status:"ok", port: cfg.server?.port || 18789 },
      config:    {
        anthropic: !!cfg.anthropic?.apiKey,
        telegram:  !!cfg.telegram?.token,
        webhook:   !!cfg.webhook?.token,
      },
      libraries: {},
      mcp:       {},
      db:        {},
      elapsed:   0,
    };

    // lib 모듈 로드 확인
    const libs = ["hwpx","retrieval","timeline","db","records-pipeline","paper-generator","streaming"];
    for (const lib of libs) {
      try { require(`./lib/${lib}`); report.libraries[lib] = "ok"; }
      catch(e) { report.libraries[lib] = `error: ${e.message}`; }
    }

    // MCP 서버 핑
    const mcpPorts = { "nara-excavation":3001, "nara-vision":3002, "nara-search":3003, "nara-media":3004, "nara-data":3005 };
    await Promise.all(Object.entries(mcpPorts).map(([name, port]) =>
      new Promise(resolve => {
        const req2 = require("http").request(
          { hostname:"127.0.0.1", port, path:"/health", timeout:1000 },
          res2 => { report.mcp[name] = res2.statusCode === 200 ? "online" : "degraded"; resolve(); }
        );
        req2.on("error", () => { report.mcp[name] = "offline"; resolve(); });
        req2.on("timeout", () => { req2.destroy(); report.mcp[name] = "timeout"; resolve(); });
        req2.end();
      })
    ));

    // DB 상태
    try {
      const db = getDB();
      const edu = db.getEducationStats();
      const rec = db.getRecordsStats();
      report.db = { status:"ok", courses: edu.totalCourses, enrollments: edu.totalEnrolled,
                    records: rec.total, expiring: rec.expiring };
    } catch(e) { report.db = { status:"error", message: e.message }; }

    report.elapsed = Date.now() - start;
    const allLibsOk = Object.values(report.libraries).every(v => v === "ok");
    const mcpOnline = Object.values(report.mcp).filter(v => v === "online").length;
    report.summary  = {
      healthy: allLibsOk && report.db.status === "ok",
      mcpOnline: `${mcpOnline}/5`,
      issues: Object.entries(report.libraries).filter(([,v]) => v !== "ok").map(([k]) => k),
    };

    res.status(report.summary.healthy ? 200 : 207).json(report);
  });

  app.get("/health", (req, res) => {
    res.json({
      status:    "ok",
      version:   "1.0.0",
      name:      "NARA-CLAW",
      ts:        new Date().toISOString(),
    });
  });

  // API 목록
  app.get("/", (req, res) => {
    res.json({
      name:    "NARA-CLAW Gateway",
      version: "1.0.0",
      description: "국가기록원 기록관리교육센터 AI 에이전트 시스템",
      endpoints: {
        // 채팅·스트리밍
        chat:          "POST /api/chat",
        stream:        "GET|POST /api/stream",
        streamAgents:  "POST /api/stream/agents",
        paperStream:   "POST /api/paper/stream",
        // Webhook (Bearer 인증 필요)
        webhookAgent:  "POST /hooks/agent",
        webhookWake:   "POST /hooks/wake",
        webhookHWPX:   "POST /hooks/hwpx",
        webhookGitHub: "POST /hooks/github",
        // HWPX
        hwpxParse:     "POST /api/hwpx/parse",
        hwpxGenerate:  "POST /api/hwpx/generate",
        // 에이전트
        coordinate:    "POST /api/agent/coordinate",
        parallel:      "POST /api/agent/parallel",
        // 검색·논문·타임라인
        searchHybrid:  "POST /api/search/hybrid",
        paperGenerate: "POST /api/paper/generate",
        timeline:      "POST /api/timeline",
        lifecycle:     "POST /api/timeline/lifecycle",
        // 교육·기록물 DB
        eduStats:      "GET  /api/education/stats",
        issueCert:     "POST /api/education/certificate",
        recordsStats:  "GET  /api/records/stats",
        recordsExpiry: "GET  /api/records/expiring",
        registerRecord:"POST /api/records/register",
        // 아카이브
        archivesSearch:"POST /api/archives/search",
        archivesAnalyze:"POST /api/archives/analyze",
        // 시스템
        mcpStatus:     "GET  /api/mcp/status",
        skills:        "GET  /api/skills",
        skillAsk:      "POST /api/skills/:name/ask",
        workspace:     "GET  /api/workspace",
        workspaceFile: "GET|PUT /api/workspace/:file",
        memoryUpdate:  "POST /api/workspace/memory/update",
        // 모니터링
        sensor:        "POST /api/nodes/sensor",
        cctv:          "POST /api/nodes/cctv",
        health:        "GET  /health",
        diagnose:      "GET  /api/system/diagnose",
      },
      libraries: ["hwpx","records-pipeline","retrieval","timeline","paper-generator","streaming","db","logger","api-client","env"],
      mcpServers: ["nara-excavation:3001","nara-vision:3002","nara-search:3003","nara-media:3004","nara-data:3005"],
    });
  });
}

// ── 메인 시작 ────────────────────────────────────────────────────────────────
async function main() {
  console.log("\n🦞 ======================================");
  console.log("   NARA-CLAW Gateway v1.0.0 시작");
  console.log("   국가기록원 기록관리교육센터 AI 에이전트");
  console.log("   Soli Deo Gloria");
  console.log("========================================\n");

  await init();

  // 8가지 Use Case 모두 등록
  setupCronJobs();          // 1. Cron 자동화
  setupWebhooks();          // 2. Webhook 연동
  setupMCPMonitor();        // 3. MCP 서버 연동
  setupMultiAgent();        // 4. 멀티 에이전트
  setupBrowserAutomation(); // 5. 해외 기록물 수집
  setupNodeMonitoring();    // 6. CCTV/센서 모니터링
  setupSkillAPI();          // 7. 커스텀 스킬
  setupWorkspaceAPI();      // 8. 워크스페이스
  setupChatAPI();           // 기본 채팅 API

  const PORT = cfg.server?.port || 18789;
  app.use(createLogger.middleware("http"));
  const server = app.listen(PORT, () => {
    log.info(`NARA-CLAW Gateway 실행 중`, { port: PORT });
    log.ok(`웹훅 토큰: ${cfg.webhook?.token ? "설정됨" : "⚠️ 미설정"}`);
    log.ok(`Telegram:  ${cfg.telegram?.token ? "연결됨" : "⚠️ 미설정"}`);
    log.ok(`Claude:    ${cfg.anthropic?.apiKey ? "연결됨" : "⚠️ 미설정"}`);
    log.info("API 목록: GET http://localhost:" + PORT + "/");
  });

  server.on("error", (err) => {
    if (err.code === "EADDRINUSE") {
      log.error(`포트 ${PORT} 이미 사용 중 — 기존 프로세스를 먼저 종료하세요`, err);
      console.error(`\n  해결 방법:`);
      console.error(`    1. pm2 stop all`);
      console.error(`    2. netstat -ano | findstr :${PORT}  (Windows)`);
      console.error(`    3. 해당 PID를 taskkill /F /PID <PID>`);
      console.error(`    4. pm2 restart all\n`);
      process.exit(0);  // exit(0) = PM2 autorestart 안 함  // nextsast:ignore RELIABILITY-NO-GRACEFUL-SHUTDOWN — EADDRINUSE(포트 충돌) 오류 처리에서 bind 실패 시 종료 — 정상 가동 중 종료 경로 아님(PM2 재시작 방지용 exit(0))
    } else {
      log.error("Gateway 서버 오류", err);
      process.exit(1);
    }
  });
}

main().catch(err => {
  console.error("❌ 시작 실패:", err);
  process.exit(1);
});
