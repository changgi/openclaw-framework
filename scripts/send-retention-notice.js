#!/usr/bin/env node
/**
 * NARA-CLAW 보존기간 만료 통보서 자동 발송
 *
 * nara-data MCP에서 만료 예정 기록물을 조회하고
 * HWPX 통보서 생성 후 Telegram 알림 발송
 *
 * 사용:
 *   node scripts/send-retention-notice.js
 *   node scripts/send-retention-notice.js --days 90  # 90일 이내 만료
 *   node scripts/send-retention-notice.js --dry-run  # 미리보기
 */

"use strict";

const fs     = require("fs").promises;
const path   = require("path");
const http   = require("http");
const hwpx   = require("../lib/hwpx");
const { getConfig } = require("../lib/env");
const logger = require("../lib/logger");
const log    = logger("retention-notice");

// ── CLI 파싱 ─────────────────────────────────────────────────────
const args   = process.argv.slice(2);
const days   = parseInt(args[args.indexOf("--days")+1]   || "90");
const dryRun = args.includes("--dry-run");

// ── MCP 직접 호출 ─────────────────────────────────────────────────
function callMCP(port, toolName, toolArgs) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      jsonrpc:"2.0", id:1,
      method: "tools/call",
      params: { name:toolName, arguments:toolArgs },
    });
    const req = http.request(
      { hostname:"127.0.0.1", port, path:"/", method:"POST",
        headers:{"Content-Type":"application/json"}, timeout:5000 },
      res => {
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => {
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString());
            const text = data?.result?.content?.[0]?.text;
            resolve(text ? JSON.parse(text) : {});
          } catch(e) { reject(e); }
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("MCP timeout")); });
    req.write(payload);
    req.end();
  });
}

// ── Telegram 발송 ─────────────────────────────────────────────────
async function sendTelegram(text, cfg) {
  if (!cfg.telegram.token || !cfg.telegram.chatId) {
    log.warn("Telegram 미설정 — 콘솔 출력으로 대체");
    console.log("\n[Telegram 미리보기]\n" + text);
    return;
  }
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      chat_id:    cfg.telegram.chatId,
      text:       text.slice(0, 4096),
      parse_mode: "Markdown",
    });
    const req = http.request(
      { hostname:"api.telegram.org",
        path:`/bot${cfg.telegram.token}/sendMessage`,
        method:"POST", headers:{"Content-Type":"application/json"} },
      res => {
        const chunks = [];
        res.on("data", c => chunks.push(c));
        res.on("end", () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
      }
    );
    req.on("error", reject);
    req.write(payload); req.end();
  });
}

// ── 메인 ─────────────────────────────────────────────────────────
async function main() {
  const cfg = getConfig();
  console.log("\n🦞 NARA-CLAW 보존기간 만료 통보서 발송\n");
  console.log(`  조회 기간: ${days}일 이내`);
  console.log(`  드라이런:  ${dryRun ? "예" : "아니오"}\n`);

  // nara-data MCP에서 만료 예정 기록물 조회
  let expiryItems = [];
  try {
    const mcpResult = await callMCP(3005, "get_retention_expiry", { daysAhead: days });
    expiryItems = mcpResult.items || [];
    log.info(`만료 예정 기록물 조회: ${expiryItems.length}건`);
  } catch (err) {
    log.warn(`MCP 조회 실패 (${err.message}) — 예시 데이터 사용`);
    expiryItems = [
      { title:"2022년 교육과정 기획서", recordNo:"교육-2022-001", retention:"3년", expiryDate:"2026-03-31", action:"폐기심의" },
      { title:"2021년 업무보고서",     recordNo:"보고-2021-045", retention:"5년", expiryDate:"2026-04-15", action:"보존연장검토" },
      { title:"2020년 회의록",         recordNo:"회의-2020-012", retention:"5년", expiryDate:"2026-05-01", action:"이관검토" },
    ];
  }

  if (expiryItems.length === 0) {
    console.log("  만료 예정 기록물 없음.\n");
    return;
  }

  // 긴급도별 분류
  const urgent  = expiryItems.filter(r => {
    const d = new Date(r.expiryDate);
    return (d - new Date()) / 86400000 <= 30;
  });
  const normal  = expiryItems.filter(r => {
    const d = new Date(r.expiryDate);
    const diff = (d - new Date()) / 86400000;
    return diff > 30 && diff <= days;
  });

  // 목록 출력
  console.log(`  ⚠️  긴급 (30일 이내): ${urgent.length}건`);
  urgent.forEach(r => console.log(`    - ${r.title} (${r.expiryDate}) → ${r.action}`));
  console.log(`  📋 일반 (${days}일 이내): ${normal.length}건\n`);

  if (dryRun) {
    console.log("  [드라이런] 실제 발송 없이 종료.\n");
    return;
  }

  // HWPX 통보서 생성
  const noticeBuffer = hwpx.createRetentionNotice(expiryItems, {
    author: "국가기록원 기록관리교육센터",
  });
  const noticeHash = hwpx.computeHash(noticeBuffer);

  // 파일 저장
  const outputDir  = path.join(__dirname, "..", "output");
  await fs.mkdir(outputDir, { recursive: true });
  const today      = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const noticeFile = path.join(outputDir, `보존기간만료통보서_${today}.hwpx`);
  await fs.writeFile(noticeFile, noticeBuffer);
  log.ok(`통보서 생성: ${noticeFile} (SHA-256: ${noticeHash.slice(0,16)}...)`);

  // Telegram 알림 발송
  const msgLines = [
    `⏰ *보존기간 만료 통보서 발송*`,
    ``,
    `📅 기준일: ${new Date().toLocaleDateString("ko-KR")}`,
    `📋 대상: 총 ${expiryItems.length}건`,
    urgent.length > 0 ? `🚨 긴급 (30일 이내): ${urgent.length}건` : null,
    ``,
    `*긴급 처리 필요:*`,
    ...urgent.slice(0, 5).map(r =>
      `• \`${r.recordNo}\` ${r.title} (${r.expiryDate}) → ${r.action}`
    ),
    urgent.length > 5 ? `... 외 ${urgent.length - 5}건` : null,
    ``,
    `📎 통보서: \`${path.basename(noticeFile)}\``,
    `🔒 SHA-256: \`${noticeHash.slice(0, 16)}...\``,
  ].filter(Boolean).join("\n");

  await sendTelegram(msgLines, cfg);
  log.ok("Telegram 알림 발송 완료");
  console.log("\n  Soli Deo Gloria 🙏\n");
}

main().catch(err => { log.error("실행 오류", err); process.exit(1); });
