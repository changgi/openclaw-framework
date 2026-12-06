#!/usr/bin/env node
/**
 * NARA-CLAW Start All
 * PM2 없이 모든 서비스를 한 번에 시작하는 스마트 런처
 *
 * 기능:
 *  - 5개 MCP 서버 + Gateway + Telegram Bot 순서대로 시작
 *  - 각 서버 헬스체크 후 다음 단계 진행
 *  - Ctrl+C 시 모든 서버 graceful 종료
 *  - 서버 crash 시 자동 재시작 (최대 3회)
 *  - 색상 로그 출력
 *
 * 실행: node start-all.js [--no-bot] [--mcp-only]
 */

"use strict";

const { spawn } = require("child_process");
const http      = require("http");
const path      = require("path");

// ── 설정 ──────────────────────────────────────────────────────────
const ROOT  = __dirname;
const args  = process.argv.slice(2);
const NO_BOT    = args.includes("--no-bot");
const MCP_ONLY  = args.includes("--mcp-only");

const C = {
  gold:  "\x1b[33m", green: "\x1b[32m", red:   "\x1b[31m",
  cyan:  "\x1b[36m", dim:   "\x1b[2m",  bold:  "\x1b[1m",
  reset: "\x1b[0m",
};

// ── 서비스 정의 ───────────────────────────────────────────────────
const SERVICES = [
  // MCP 서버들 (먼저 시작)
  { name:"mcp-excavation", file:"mcp/nara-excavation/index.js", port:3001, color:C.cyan,   restart:true  },
  { name:"mcp-vision",     file:"mcp/nara-vision/index.js",     port:3002, color:C.cyan,   restart:true  },
  { name:"mcp-search",     file:"mcp/nara-search/index.js",     port:3003, color:C.cyan,   restart:true  },
  { name:"mcp-media",      file:"mcp/nara-media/index.js",      port:3004, color:C.cyan,   restart:true  },
  { name:"mcp-data",       file:"mcp/nara-data/index.js",       port:3005, color:C.cyan,   restart:true  },
  // Gateway (MCP 이후)
  ...(!MCP_ONLY ? [
    { name:"gateway",      file:"server.js",                    port:18789, color:C.gold,  restart:true  },
  ] : []),
  // Telegram Bot (Gateway 이후)
  ...(!MCP_ONLY && !NO_BOT ? [
    { name:"telegram-bot", file:"telegram-bot.js",              port:null,  color:"\x1b[35m", restart:true },
  ] : []),
];

// ── 프로세스 추적 ─────────────────────────────────────────────────
const processes   = new Map();   // name → { proc, restarts }
let   shuttingDown = false;

// ── 유틸 ──────────────────────────────────────────────────────────
const ts  = () => new Date().toLocaleTimeString("ko-KR");
const pad = (s, n) => s.padEnd(n);

function log(svcName, color, msg) {
  const name = pad(svcName, 14);
  process.stdout.write(`${C.dim}${ts()}${C.reset} ${color}${name}${C.reset} ${msg}\n`);
}

// ── 포트 헬스체크 ─────────────────────────────────────────────────
function waitForPort(port, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const check = () => {
      const req = http.request({ hostname:"127.0.0.1", port, path:"/health", timeout:1000 }, res => {
        if (res.statusCode === 200) return resolve(true);
        tryAgain();
      });
      req.on("error", tryAgain);
      req.end();
    };
    const tryAgain = () => {
      if (Date.now() - start > timeoutMs) return reject(new Error(`포트 ${port} 타임아웃`));
      setTimeout(check, 500);
    };
    check();
  });
}

// ── 서비스 시작 ───────────────────────────────────────────────────
function startService(svc) {
  const scriptPath = path.join(ROOT, svc.file);
  const proc       = spawn(process.execPath, [scriptPath], {
    cwd:   ROOT,
    env:   { ...process.env, NODE_ENV:"production", TZ:"Asia/Seoul", FORCE_COLOR:"1" },
    stdio: ["ignore", "pipe", "pipe"],
  });

  // stdout 출력
  proc.stdout.on("data", data => {
    const lines = data.toString().split("\n").filter(l => l.trim());
    lines.forEach(l => log(svc.name, svc.color, C.dim + l + C.reset));
  });

  // stderr 출력
  proc.stderr.on("data", data => {
    const lines = data.toString().split("\n").filter(l => l.trim());
    lines.forEach(l => log(svc.name, C.red, l));
  });

  // 프로세스 종료 처리
  proc.on("exit", (code, signal) => {
    if (shuttingDown) return;
    const state = processes.get(svc.name) || { restarts: 0 };
    log(svc.name, C.red, `프로세스 종료 (code=${code}, signal=${signal})`);

    if (svc.restart && state.restarts < 3) {
      state.restarts++;
      log(svc.name, C.gold, `${state.restarts}초 후 재시작... (${state.restarts}/3)`);
      setTimeout(() => {
        if (!shuttingDown) startService(svc);
      }, state.restarts * 1000);
    } else if (state.restarts >= 3) {
      log(svc.name, C.red, `재시작 한도(3회) 초과. 수동 확인 필요.`);
    }
  });

  processes.set(svc.name, { proc, restarts: 0 });
  return proc;
}

// ── graceful shutdown ─────────────────────────────────────────────
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(`\n${C.gold}NARA-CLAW 종료 중...${C.reset}\n`);

  for (const [name, { proc }] of processes) {
    try {
      proc.kill("SIGTERM");
      process.stdout.write(`  ${C.dim}종료: ${name}${C.reset}\n`);
    } catch {}
  }

  setTimeout(() => {
    // 강제 종료 (2초 후)
    for (const [, { proc }] of processes) {
      try { proc.kill("SIGKILL"); } catch {}
    }
    process.exit(0);
  }, 2000);
}

process.on("SIGINT",  shutdown);
process.on("SIGTERM", shutdown);

// ── 메인 ─────────────────────────────────────────────────────────
async function main() {
  process.stdout.write(`\n${C.bold}${C.gold}`);
  process.stdout.write("🦞 ══════════════════════════════════════\n");
  process.stdout.write("   NARA-CLAW 통합 런처\n");
  process.stdout.write("   국가기록원 기록관리교육센터 AI 에이전트\n");
  process.stdout.write(`   ${MCP_ONLY ? "[MCP Only 모드]" : NO_BOT ? "[Bot 제외 모드]" : "[전체 모드]"}\n`);
  process.stdout.write("════════════════════════════════════════\n");
  process.stdout.write(`${C.reset}\n`);

  for (const svc of SERVICES) {
    log(svc.name, svc.color, "시작 중...");
    startService(svc);

    // 포트가 있는 서버는 헬스체크 대기
    if (svc.port) {
      try {
        await waitForPort(svc.port, 12_000);
        log(svc.name, C.green, `✓ 준비 완료 :${svc.port}`);
      } catch {
        log(svc.name, C.gold, `⚠ 헬스체크 타임아웃 — 계속 진행`);
      }
    } else {
      // Telegram Bot은 짧게 대기
      await new Promise(r => setTimeout(r, 1500));
      log(svc.name, C.green, "✓ 시작됨 (폴링 방식)");
    }
  }

  process.stdout.write(`\n${C.green}${C.bold}✓ 모든 서비스 시작 완료${C.reset}\n`);
  process.stdout.write(`${C.dim}  종료: Ctrl+C${C.reset}\n\n`);

  // 상태 요약 출력
  const mcp = SERVICES.filter(s => s.name.startsWith("mcp"));
  process.stdout.write(`  MCP 서버: ${mcp.length}개 (포트 3001-3005)\n`);
  if (!MCP_ONLY) {
    process.stdout.write(`  Gateway:  http://localhost:18789\n`);
    process.stdout.write(`  대시보드: file://${path.join(ROOT, "dashboard.html")}\n`);
  }
  process.stdout.write("\n");

  // 프로세스 유지
  process.stdin.resume();
}

main().catch(err => {
  process.stderr.write(`${C.red}시작 실패: ${err.message}${C.reset}\n`);
  shutdown();
});
