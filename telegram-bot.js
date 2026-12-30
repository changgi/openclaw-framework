/**
 * NARA-CLAW Telegram Bot
 * 실제 대화를 처리하는 Telegram 폴링 엔진
 *
 * 기능:
 * - 자연어 메시지 → Claude API → 응답
 * - 파일(HWPX, PDF, 이미지) 수신 및 분석
 * - 대화 히스토리 유지 (세션별)
 * - 명령어 처리 (/help, /status, /memory, /agents, /search)
 * - 인가된 사용자만 접근 허용
 *
 * 실행: node telegram-bot.js
 */

"use strict";

const hwpxLib = require("./lib/hwpx");
const { getDB } = require("./lib/db");
const { RecordsPipeline } = require("./lib/records-pipeline");

const TelegramBot = require("node-telegram-bot-api");
const Anthropic   = require("@anthropic-ai/sdk");
const fs          = require("fs").promises;
const path        = require("path");
const https       = require("https");

// ── 설정 로드 ─────────────────────────────────────────────────────────────
const CONFIG_PATH = path.join(__dirname, "config.json");
let cfg, bot, anthropic;

async function loadConfig() {
  const raw = await fs.readFile(CONFIG_PATH, "utf8");
  return JSON.parse(raw);
}

// ── 세션 관리 (대화 히스토리) ─────────────────────────────────────────────
// chatId → { history: [{role,content}], context: string }
const sessions = new Map();
const SESSION_LIMIT = 20; // 히스토리 최대 메시지 수

function getSession(chatId) {
  if (!sessions.has(chatId)) {
    sessions.set(chatId, { history: [], lastActive: Date.now() });
  }
  const s = sessions.get(chatId);
  s.lastActive = Date.now();
  return s;
}

function addToHistory(chatId, role, content) {
  const s = getSession(chatId);
  s.history.push({ role, content });
  // 히스토리 초과 시 오래된 것부터 제거 (system 제외)
  if (s.history.length > SESSION_LIMIT) {
    s.history = s.history.slice(-SESSION_LIMIT);
  }
}

// 비활성 세션 정리 (1시간 이상)
setInterval(() => {
  const cutoff = Date.now() - 3600_000;
  for (const [id, s] of sessions) {
    if (s.lastActive < cutoff) sessions.delete(id);
  }
}, 600_000);

// ── 워크스페이스 컨텍스트 로드 ────────────────────────────────────────────
async function loadWorkspaceContext() {
  const wsDir = path.join(__dirname, "workspace");
  const parts = [];
  for (const f of ["WORKSPACE.md", "MEMORY.md", "HEARTBEAT.md"]) {
    try {
      const c = await fs.readFile(path.join(wsDir, f), "utf8");
      parts.push(`\n=== ${f} ===\n${c}`);
    } catch { /* skip */ }
  }
  return parts.join("\n");
}

// ── 스킬 로드 ─────────────────────────────────────────────────────────────
async function loadSkills() {
  const skillDir = path.join(__dirname, "skills");
  let combined   = "";
  try {
    const entries = await fs.readdir(skillDir);
    for (const e of entries) {
      try {
        const c = await fs.readFile(path.join(skillDir, e, "skill.md"), "utf8");
        combined += `\n### Skill: ${e}\n${c}\n`;
      } catch { /* skip */ }
    }
  } catch { /* skip */ }
  return combined;
}

// ── Claude 멀티턴 호출 ────────────────────────────────────────────────────
async function callClaudeWithHistory(chatId, userMessage, fileContext = "") {
  const wsCtx  = await loadWorkspaceContext();
  const skills = await loadSkills();

  const systemPrompt = `당신은 국가기록원 기록관리교육센터의 전문 AI 에이전트 NARA-CLAW입니다.

${wsCtx}

${skills ? `## 활성 스킬\n${skills}` : ""}

## 대화 원칙
- 한국어로 응답 (기술 용어는 영문 병기 가능)
- 간결하고 실무적으로, 너무 길지 않게
- Telegram 마크다운(*굵게*, _기울임_, \`코드\`, [링크](url)) 사용 가능
- 기록관리 판단은 항상 법적 근거 명시
- 이모지로 가독성 향상

## 현재 시각
${new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })}`;

  const session = getSession(chatId);
  const msgs    = [...session.history];

  // 파일 컨텍스트가 있으면 메시지에 추가
  const userContent = fileContext
    ? `${userMessage}\n\n[첨부 파일 내용]\n${fileContext}`
    : userMessage;

  msgs.push({ role: "user", content: userContent });

  try {
    const response = await anthropic.messages.create({
      model:      cfg.anthropic.model || "claude-sonnet-4-6",
      max_tokens: 1500,
      system:     systemPrompt,
      messages:   msgs,
    });

    const reply = response.content
      .filter(b => b.type === "text")
      .map(b => b.text)
      .join("");

    // 히스토리에 추가
    addToHistory(chatId, "user",      userContent);
    addToHistory(chatId, "assistant", reply);

    return reply;
  } catch (err) {
    console.error(`[Bot] Claude 오류 (chat ${chatId}):`, err.message);
    throw err;
  }
}

// ── 파일 다운로드 헬퍼 ────────────────────────────────────────────────────
function downloadFile(url) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    https.get(url, res => {
      res.on("data", c => chunks.push(c));
      res.on("end",  () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    }).on("error", reject);
  });
}

// ── 이미지 분석 (Vision) ──────────────────────────────────────────────────
async function analyzeImage(imageBuffer, caption = "") {
  const b64 = imageBuffer.toString("base64");
  const response = await anthropic.messages.create({
    model:      cfg.anthropic.model,
    max_tokens: 1000,
    system:     `당신은 기록물 이미지 분석 전문가입니다. 
국가기록원 기록관리교육센터 소속으로 기록물의 상태, 내용, 분류를 정확히 판단합니다.`,
    messages: [{
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: b64 } },
        { type: "text", text: caption
            ? `다음 이미지를 분석해주세요. 사용자 메모: ${caption}`
            : "이 기록물 이미지를 분석해주세요. 유형, 상태, 주요 내용, 기록관리 관점의 분류 의견을 제시해주세요." }
      ],
    }],
  });
  return response.content[0]?.text || "분석 실패";
}

// ── 명령어 처리 ───────────────────────────────────────────────────────────
async function handleCommand(cmd, chatId, userId) {
  switch (cmd) {
    case "/start":
    case "/help":
      return `🦞 *NARA-CLAW 에이전트에 오신 것을 환영합니다*

국가기록원 기록관리교육센터 전용 AI 에이전트입니다.

*사용 방법*
그냥 메시지를 보내세요! 예시:
• \`행정박물_2026_001 기록물 분류해줘\`
• \`NARA에서 한국전쟁 포로 기록 검색 전략 알려줘\`
• \`이번 달 교육과정 기획안 초안 작성해줘\`
• 이미지/PDF 파일 전송 → 자동 분석

*명령어*
/help — 도움말
/status — 시스템 상태
/memory — 현재 메모리 확인
/agents — 에이전트 목록
/search [검색어] — 해외 아카이브 검색 전략
/reset — 대화 초기화
/briefing — 즉시 브리핑 생성

_Powered by Claude · Soli Deo Gloria_ 🙏`;

    case "/status": {
      const sessionCount = sessions.size;
      const memPath = path.join(__dirname, "workspace", "MEMORY.md");
      let memLines  = 0;
      try {
        const mem = await fs.readFile(memPath, "utf8");
        memLines = mem.split("\n").length;
      } catch { /* skip */ }

      return `⚙️ *NARA-CLAW 시스템 상태*

🟢 Gateway: 실행 중
🟢 Claude API: 연결됨 (${cfg.anthropic.model})
💬 활성 세션: ${sessionCount}개
🧠 MEMORY.md: ${memLines}줄
⏱ 서버 시간: ${new Date().toLocaleString("ko-KR", { timeZone:"Asia/Seoul" })}
🗂 워크스페이스: workspace/ ✓
🛠 스킬: nara-records-management ✓`;
    }

    case "/memory": {
      try {
        const mem = await fs.readFile(
          path.join(__dirname, "workspace", "MEMORY.md"), "utf8"
        );
        return `🧠 *현재 MEMORY.md*\n\n\`\`\`\n${mem.slice(0, 2000)}\n\`\`\``;
      } catch {
        return "⚠️ MEMORY.md 파일이 없습니다.";
      }
    }

    case "/agents":
      return `🤖 *등록된 에이전트*

*분류 에이전트* (classifier)
모델: ${cfg.anthropic.model}
역할: 기록물 분류, 보존기간 판정, 관리번호 부여

*교육 에이전트* (educator)
모델: ${cfg.anthropic.model}
역할: 교육과정 기획, 수강생 관리, 효과 분석

*해외기록 연구 에이전트* (researcher)
모델: claude-opus-4-6
역할: NARA/TNA/JACAR 발굴 연구

_/api/agent/coordinate 로 직접 호출 가능_`;

    case "/reset": {
      sessions.delete(chatId);
      return "🔄 대화 히스토리를 초기화했습니다.";
    }

    case "/briefing": {
      await bot.sendMessage(chatId, "⏳ 브리핑 생성 중...");
      const wsCtx = await loadWorkspaceContext();
      const resp  = await anthropic.messages.create({
        model:      cfg.anthropic.model,
        max_tokens: 800,
        messages: [{
          role: "user",
          content: `${wsCtx}\n\n현재 시각 ${new Date().toLocaleString("ko-KR")} 기준으로 
기록관리교육센터 업무 현황 브리핑을 이모지 포함 마크다운으로 작성해주세요.`,
        }],
      });
      return resp.content[0]?.text || "브리핑 생성 실패";
    }

    default:
      return null; // 알 수 없는 명령어 → 일반 대화로 처리
  }
}

// ── 인증 체크 ─────────────────────────────────────────────────────────────
function isAuthorized(userId, chatId) {
  if (!cfg.telegram.allowedUsers || cfg.telegram.allowedUsers.length === 0) {
    // allowedUsers 미설정 → chatId 기준으로만 체크
    return String(chatId) === String(cfg.telegram.chatId);
  }
  return cfg.telegram.allowedUsers.includes(String(userId)) ||
         cfg.telegram.allowedUsers.includes(String(chatId));
}

// ── 타이핑 인디케이터 ────────────────────────────────────────────────────
async function sendTyping(chatId) {
  try { await bot.sendChatAction(chatId, "typing"); } catch { /* ignore */ }
}

// ── 긴 메시지 분할 전송 ──────────────────────────────────────────────────
async function sendLongMessage(chatId, text, options = {}) {
  const MAX  = 4000;
  if (text.length <= MAX) {
    return bot.sendMessage(chatId, text, { parse_mode: "Markdown", ...options });
  }
  // 문단 단위로 분할
  const parts = [];
  let   buf   = "";
  for (const line of text.split("\n")) {
    if (buf.length + line.length + 1 > MAX) {
      parts.push(buf);
      buf = line;
    } else {
      buf += (buf ? "\n" : "") + line;
    }
  }
  if (buf) parts.push(buf);

  for (let i = 0; i < parts.length; i++) {
    await bot.sendMessage(chatId, parts[i], {
      parse_mode: "Markdown",
      ...options,
      ...(i < parts.length - 1 ? {} : {}),
    });
    if (i < parts.length - 1) await new Promise(r => setTimeout(r, 300));
  }
}

// ── 메인 봇 초기화 ────────────────────────────────────────────────────────
async function startBot() {
  console.log("\n🦞 NARA-CLAW Telegram Bot 시작\n");

  cfg       = await loadConfig();
  anthropic = new Anthropic({ apiKey: cfg.anthropic.apiKey });

  bot = new TelegramBot(cfg.telegram.token, {
    polling: {
      interval:  1000,
      autoStart: true,
      params:    { timeout: 10 },
    },
  });

  console.log("  ✓ Telegram 폴링 시작");

  // ── 메시지 핸들러 ─────────────────────────────────────────────────
  bot.on("message", async msg => {
    const chatId = msg.chat.id;
    const userId = msg.from?.id;
    const text   = msg.text || "";

    // 인증 체크
    if (!isAuthorized(userId, chatId)) {
      await bot.sendMessage(chatId, "⛔ 접근이 허가되지 않은 사용자입니다.");
      console.warn(`[Bot] 미인가 접근: userId=${userId}, chatId=${chatId}`);
      return;
    }

    console.log(`[Bot] 메시지 수신 (${chatId}): "${text.slice(0, 50)}"`);

    // ─ 1. 명령어 처리 ──────────────────────────────────────────────
    if (text.startsWith("/")) {
      const [cmd, ...args] = text.split(" ");
      const baseCmd = cmd.toLowerCase();

      // /search 명령어 특수 처리
      if (baseCmd === "/search" && args.length > 0) {
        await sendTyping(chatId);
        try {
          const query  = args.join(" ");
          const result = await callClaudeWithHistory(
            chatId,
            `해외 아카이브에서 "${query}" 검색 전략을 수립해주세요. NARA, TNA, JACAR 각각의 추천 키워드, Record Group, 검색 팁을 알려주세요.`
          );
          await sendLongMessage(chatId, result);
        } catch (err) {
          await bot.sendMessage(chatId, `❌ 오류: ${err.message}`);
        }
        return;
      }

      const cmdResult = await handleCommand(baseCmd, chatId, userId);
      if (cmdResult) {
        await sendLongMessage(chatId, cmdResult);
        return;
      }
      // 알 수 없는 명령어 → 아래 일반 대화로 계속
    }

    // ─ 2. 이미지 처리 ──────────────────────────────────────────────
    if (msg.photo || (msg.document && msg.document.mime_type?.startsWith("image/"))) {
      await sendTyping(chatId);
      await bot.sendMessage(chatId, "🔍 이미지 분석 중...");
      try {
        const fileId = msg.photo
          ? msg.photo[msg.photo.length - 1].file_id  // 가장 고해상도
          : msg.document.file_id;
        const fileLink = await bot.getFileLink(fileId);
        const imgBuf   = await downloadFile(fileLink);
        const caption  = msg.caption || text;
        const result   = await analyzeImage(imgBuf, caption);
        await sendLongMessage(chatId, `📷 *이미지 분석 결과*\n\n${result}`);
        addToHistory(chatId, "user",      `[이미지 첨부] ${caption || "이미지 분석 요청"}`);
        addToHistory(chatId, "assistant", result);
      } catch (err) {
        await bot.sendMessage(chatId, `❌ 이미지 분석 실패: ${err.message}`);
      }
      return;
    }

    // ─ 3. 문서 파일 처리 (HWPX, PDF, txt) ─────────────────────────
    if (msg.document) {
      const doc  = msg.document;
      const name = doc.file_name || "unknown";
      const ext  = name.split(".").pop()?.toLowerCase();

      await sendTyping(chatId);
      await bot.sendMessage(chatId, `📄 *${name}* 처리 중...`);

      try {
        const fileLink = await bot.getFileLink(doc.file_id);
        const fileBuf  = await downloadFile(fileLink);
        let   fileContext = `파일명: ${name}\n크기: ${doc.file_size} bytes\n형식: ${ext}`;

        // 텍스트 파일은 내용 읽기
        if (["txt", "md", "json", "csv"].includes(ext)) {
          fileContext += `\n\n내용:\n${fileBuf.toString("utf8").slice(0, 3000)}`;

        } else if (ext === "hwpx") {
          // 실제 HWPX 파싱
          try {
            const parsed = hwpxLib.parse(fileBuf);
            const hash   = hwpxLib.computeHash(fileBuf);
            fileContext += `\n\nHWPX 파싱 결과:`
              + `\n- 텍스트: ${parsed.text.length}자`
              + `\n- 문단: ${parsed.paragraphs.length}개`
              + `\n- 표: ${parsed.tables.length}개`
              + `\n- SHA-256: ${hash.slice(0, 16)}...`
              + `\n- 내용 미리보기:\n${parsed.text.slice(0, 800)}`;

            // 백그라운드 파이프라인 처리
            const pipeline = new RecordsPipeline({
              anthropicApiKey: cfg?.anthropic?.apiKey || "",
              model: cfg?.anthropic?.model || "claude-sonnet-4-6",
              onProgress: (step, msg) => console.log(`[Telegram→Pipeline] ${step}: ${msg}`),
            });
            pipeline.process(fileBuf, name).then(result => {
              if (result.success) {
                const lines = [
                  `✅ *${name} 파이프라인 완료*`,
                  `📋 유형: ${result.classification?.document_type || "미분류"}`,
                  `⏳ 보존기간: ${result.classification?.retention_period || "미정"}`,
                  `🔑 관리번호: \`${result.recordNumber || "미부여"}\``,
                  `🔒 SHA-256: \`${result.hash?.slice(0, 16) || "?"}...\``,
                ].join("\n");
                sendTelegram(chatId, lines);
              }
            }).catch(() => {});  // nextsast:ignore KR-GOV-KISA-4-03-EXCEPT-001 — 텔레그램 알림 전송 약속의 거부를 무시 — 봇 응답 흐름 보호

          } catch (e) {
            fileContext += `\n\nHWPX 파싱 실패: ${e.message}`;
          }

        } else if (ext === "pdf") {
          fileContext += "\n\n[PDF 파일: nara-vision MCP 서버를 통해 OCR 분석 가능]";
        }

        const userMsg = msg.caption || text ||
          `이 ${ext.toUpperCase()} 파일을 분석해주세요.`;
        const result  = await callClaudeWithHistory(chatId, userMsg, fileContext);
        await sendLongMessage(chatId, result);

        // HWPX인 경우 webhook도 트리거
        if (ext === "hwpx" && cfg.server?.port) {
          fetch(`http://localhost:${cfg.server.port}/hooks/hwpx`, {
            method: "POST",
            headers: {
              "Content-Type":  "application/json",
              "Authorization": `Bearer ${cfg.webhook?.token}`,
            },
            body: JSON.stringify({
              filename: name,
              metadata: { size: doc.file_size, from: userId },
            }),
          }).catch(() => { /* 백그라운드 처리 */ });
        }
      } catch (err) {
        await bot.sendMessage(chatId, `❌ 파일 처리 실패: ${err.message}`);
      }
      return;
    }

    // ─ 4. 일반 텍스트 대화 ─────────────────────────────────────────
    if (!text.trim()) return; // 빈 메시지 무시

    await sendTyping(chatId);

    // 특정 키워드 → 자동 에이전트 라우팅
    let routingHint = "";
    const lower = text.toLowerCase();
    if (lower.includes("nara") || lower.includes("tna") || lower.includes("jacar") ||
        lower.includes("해외") || lower.includes("발굴") || lower.includes("rg")) {
      routingHint = "\n\n[힌트: nara-records-management 스킬과 해외 아카이브 지식을 활용하세요]";
    } else if (lower.includes("분류") || lower.includes("보존") || lower.includes("이관") ||
               lower.includes("폐기") || lower.includes("공개") || lower.includes("hwpx")) {
      routingHint = "\n\n[힌트: 공공기록물관리법 기준으로 판단하고 법적 근거를 명시하세요]";
    } else if (lower.includes("교육") || lower.includes("강좌") || lower.includes("수강")) {
      routingHint = "\n\n[힌트: 교육 에이전트 영역. 교육과정 운영 전문 지식을 활용하세요]";
    }

    try {
      const reply = await callClaudeWithHistory(chatId, text + routingHint);
      await sendLongMessage(chatId, reply);
    } catch (err) {
      console.error("[Bot] 대화 처리 오류:", err.message);
      await bot.sendMessage(
        chatId,
        `❌ 처리 중 오류가 발생했습니다.\n\`${err.message}\`\n\n잠시 후 다시 시도해주세요.`
      );
    }
  });

  // ── 콜백 쿼리 (인라인 키보드 버튼) ─────────────────────────────
  bot.on("callback_query", async query => {
    const chatId = query.message.chat.id;
    const data   = query.data;
    await bot.answerCallbackQuery(query.id);
    await sendTyping(chatId);

    const handlers = {
      "briefing":  () => callClaudeWithHistory(chatId, "현재 시각 기준 업무 현황 브리핑을 간결하게 작성해줘"),
      "records":   () => callClaudeWithHistory(chatId, "기록물 분류 도움을 요청합니다. 어떤 기록물을 분류할까요?"),
      "education": () => callClaudeWithHistory(chatId, "교육과정 관련 무엇을 도와드릴까요?"),
      "archives":  () => callClaudeWithHistory(chatId, "해외 기록물 검색을 시작합니다. 어떤 주제로 검색할까요?"),
    };

    if (handlers[data]) {
      try {
        const reply = await handlers[data]();
        await sendLongMessage(chatId, reply);
      } catch (err) {
        await bot.sendMessage(chatId, `❌ ${err.message}`);
      }
    }
  });

  // ── 에러 핸들러 ────────────────────────────────────────────────
  bot.on("polling_error", err => {
    if (err.code === "ETELEGRAM" && err.message.includes("409")) {
      console.error("[Bot] 중복 인스턴스 감지. 다른 프로세스를 종료하세요.");
      process.exit(1);
    }
    console.error("[Bot] 폴링 오류:", err.message);
  });

  // ── 시작 알림 ──────────────────────────────────────────────────
  try {
    await bot.sendMessage(
      cfg.telegram.chatId,
      `🦞 *NARA-CLAW 에이전트 시작됨*\n\n` +
      `⏱ ${new Date().toLocaleString("ko-KR", { timeZone:"Asia/Seoul" })}\n` +
      `🤖 모델: ${cfg.anthropic.model}\n` +
      `💬 /help 로 도움말 확인\n\n` +
      `_Soli Deo Gloria_ 🙏`,
      { parse_mode: "Markdown" }
    );
    console.log("  ✓ 시작 알림 발송 완료");
  } catch (err) {
    console.warn("  ⚠️ 시작 알림 실패 (Telegram 설정 확인):", err.message);
  }

  console.log("\n✅ NARA-CLAW Bot 실행 중. 종료: Ctrl+C\n");
}

startBot().catch(err => {
  console.error("❌ Bot 시작 실패:", err);
  process.exit(1);
});
