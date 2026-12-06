#!/usr/bin/env node
/**
 * NARA-CLAW Claude Code Hooks
 *
 * Claude Code의 훅 시스템을 활용해 세션 작업 내용을 
 * 자동으로 MEMORY.md에 저장합니다.
 *
 * 설치:
 *   ~/.claude/hooks/post_session.js  (세션 종료 시 자동 실행)
 *   ~/.claude/hooks/pre_session.js   (세션 시작 시 자동 실행)
 *
 * 또는 CLAUDE.md에 다음 추가:
 *   ## Hooks
 *   - post_session: node ~/.nara-claw/hooks/post_session.js
 *
 * 환경변수:
 *   NARA_CLAW_DIR: NARA-CLAW 설치 디렉터리 (기본: ~/nara-claw)
 *   ANTHROPIC_API_KEY: Anthropic API 키
 */

"use strict";

const fs        = require("fs").promises;
const path      = require("path");
const https     = require("https");
const readline  = require("readline");

const os = require("os");
const NARA_DIR  = process.env.NARA_CLAW_DIR || path.join(os.homedir(), "nara-claw");
const MEM_PATH  = path.join(NARA_DIR, "workspace", "MEMORY.md");
const LOG_DIR   = path.join(NARA_DIR, "logs");

// ── 현재 Claude Code 세션 내용 읽기 (stdin) ──────────────────────────────
async function readSessionFromStdin() {
  return new Promise((resolve) => {
    const lines = [];
    const rl    = readline.createInterface({ input: process.stdin, terminal: false });
    const timer = setTimeout(() => { rl.close(); resolve(lines.join("\n")); }, 2000);

    rl.on("line",  line => lines.push(line));
    rl.on("close", () => { clearTimeout(timer); resolve(lines.join("\n")); });

    // stdin이 TTY면 즉시 반환 (직접 실행)
    if (process.stdin.isTTY) {
      clearTimeout(timer); rl.close();
    }
  });
}

// ── MEMORY.md 로드 ────────────────────────────────────────────────────────
async function loadMemory() {
  try {
    return await fs.readFile(MEM_PATH, "utf8");
  } catch {
    return `# MEMORY.md — NARA-CLAW 에이전트 장기 메모리\n\n## 진행 중인 프로젝트\n(없음)\n\n## 최근 주요 결정\n(없음)\n`;
  }
}

// ── Claude API로 MEMORY.md 업데이트 ─────────────────────────────────────
async function updateMemoryWithClaude(sessionContent, currentMemory) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error("[hooks] ANTHROPIC_API_KEY 미설정");
    return null;
  }

  const payload = JSON.stringify({
    model:      "claude-sonnet-4-6",
    max_tokens: 1000,
    messages:   [{
      role:    "user",
      content: `다음 Claude Code 세션에서 MEMORY.md에 기억할 중요한 내용을 추출하고, 
현재 MEMORY.md를 업데이트해주세요.

## 현재 MEMORY.md
${currentMemory}

## 이번 세션 내용 요약
${sessionContent.slice(0, 3000)}

## 지시
1. 새로 완료된 작업, 결정사항, 인사이트를 MEMORY.md에 추가
2. 완료된 TODO는 체크 처리 [ ] → [x]
3. 더 이상 유효하지 않은 내용은 삭제
4. 새로운 진행 중 프로젝트 항목 추가
5. 세션 날짜와 함께 기록

MEMORY.md 전체 내용만 응답하세요 (코드 블록, 설명 없이):`,
    }],
  });

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: "api.anthropic.com",
      path:     "/v1/messages",
      method:   "POST",
      headers: {
        "Content-Type":      "application/json",
        "x-api-key":         apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Length":    Buffer.byteLength(payload),
      },
      timeout: 30000,
    }, res => {
      const chunks = [];
      res.on("data",  c => chunks.push(c));
      res.on("end",  () => {
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString());
          const text = data.content?.[0]?.text;
          resolve(text || null);
        } catch { resolve(null); }
      });
    });
    req.on("error",   reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
    req.write(payload);
    req.end();
  });
}

// ── 작업 로그 저장 ────────────────────────────────────────────────────────
async function saveSessionLog(summary) {
  await fs.mkdir(LOG_DIR, { recursive: true });
  const date    = new Date().toISOString().slice(0, 10);
  const logFile = path.join(LOG_DIR, `session-${date}.md`);

  const entry = `\n## ${new Date().toLocaleString("ko-KR")}\n${summary}\n---\n`;

  try {
    await fs.appendFile(logFile, entry, "utf8");
  } catch { /* skip */ }
}

// ── 메인 훅 실행 ─────────────────────────────────────────────────────────
async function runPostSessionHook() {
  console.log("[NARA-CLAW Hook] 세션 종료 훅 실행 중...");

  // 1. stdin에서 세션 요약 읽기
  const sessionContent = await readSessionFromStdin();

  // stdin이 비어있으면 (직접 실행 테스트) 가상 내용 사용
  const content = sessionContent.trim() ||
    `[직접 실행 테스트] ${new Date().toLocaleString("ko-KR")} — 훅 정상 작동 확인`;

  // 2. 현재 MEMORY.md 로드
  const currentMemory = await loadMemory();

  // 3. Claude로 MEMORY.md 업데이트
  try {
    const updatedMemory = await updateMemoryWithClaude(content, currentMemory);
    if (updatedMemory) {
      await fs.writeFile(MEM_PATH, updatedMemory, "utf8");
      console.log(`[NARA-CLAW Hook] MEMORY.md 업데이트 완료 (${updatedMemory.length}자)`);
    } else {
      console.log("[NARA-CLAW Hook] 업데이트 내용 없음");
    }
  } catch (err) {
    console.error(`[NARA-CLAW Hook] MEMORY.md 업데이트 실패: ${err.message}`);
  }

  // 4. 세션 로그 저장
  await saveSessionLog(content.slice(0, 500));

  // 5. Gateway에 메모리 업데이트 이벤트 발송 (선택)
  try {
    const gatewayPort = process.env.NARA_GATEWAY_PORT || "18789";
    const payload     = JSON.stringify({ event: `Claude Code 세션 완료: ${content.slice(0, 100)}` });

    const req = require("http").request({
      host:    "127.0.0.1",
      port:    parseInt(gatewayPort),
      path:    "/api/workspace/memory/update",
      method:  "POST",
      headers: { "Content-Type":"application/json", "Content-Length": Buffer.byteLength(payload) },
      timeout: 3000,
    });
    req.on("error", () => { /* silent */ });
    req.write(payload); req.end();
  } catch { /* silent */ }

  console.log("[NARA-CLAW Hook] 완료");
}

// ── Pre-session 훅: WORKSPACE.md + MEMORY.md를 Claude Code에 주입 ────────
async function runPreSessionHook() {
  console.log("[NARA-CLAW Hook] 세션 시작 훅 실행 중...");

  const wsPath = path.join(NARA_DIR, "workspace", "WORKSPACE.md");
  const hbPath = path.join(NARA_DIR, "workspace", "HEARTBEAT.md");

  try {
    const ws = await fs.readFile(wsPath, "utf8");
    const hb = await fs.readFile(hbPath, "utf8");
    const mem = await loadMemory();

    // Claude Code가 읽을 수 있도록 stdout으로 출력
    console.log("=== NARA-CLAW 컨텍스트 로드됨 ===");
    console.log(`WORKSPACE: ${ws.length}자 | MEMORY: ${mem.length}자`);

    // HEARTBEAT 미완료 항목 체크
    const pendingItems = hb.split("\n")
      .filter(l => l.includes("- [ ]"))
      .map(l => l.replace("- [ ]", "•").trim());

    if (pendingItems.length > 0) {
      console.log(`\n⚡ HEARTBEAT 체크 필요 항목 (${pendingItems.length}개):`);
      pendingItems.forEach(p => console.log(`  ${p}`));
    }
  } catch (err) {
    console.warn(`[NARA-CLAW Hook] 컨텍스트 로드 실패: ${err.message}`);
  }
}

// ── CLI 실행 ─────────────────────────────────────────────────────────────
const hookType = process.argv[2] || "post";

if (hookType === "pre") {
  runPreSessionHook().catch(console.error);
} else {
  runPostSessionHook().catch(console.error);
}
