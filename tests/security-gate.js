#!/usr/bin/env node
"use strict";
/**
 * tests/security-gate.js — 보안 회귀 게이트 (의존성 없음 · 오프라인)
 *
 * lib/safe-path.js (경로 순회·정적 공개 차단)와 server.js 의 쓰기 API 가드 배선을 지킨다.
 *   ① 파일 이름 allowlist — `../../config.json` 같은 탈출 시도 거부, 정상 .md 만 허용
 *   ② 정적 공개 허용목록 — config.json·server.js·.env·sessions·logs 는 공개 대상 아님
 *   ③ 워크스페이스 쓰기 라우트(PUT /api/workspace/:file · POST /api/workspace/memory/update)에
 *      requireLocalOrAdmin 가드가 붙어 있는지 (원격 무인증 쓰기 → 코드 심기 차단 · CWE-22/CWE-306)
 *   ④ 프로젝트 폴더 전체를 여는 express.static 이 없는지
 *   ⑤ requireLocalOrAdmin 이 루프백을 허용하고, 관리자 토큰이 없으면 403, 토큰은 상수 시간 비교
 *
 * 실행: node tests/security-gate.js   (실패가 하나라도 있으면 exit 1)
 */
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const SP = require(path.join(ROOT, "lib", "safe-path"));
const serverSrc = fs.readFileSync(path.join(ROOT, "server.js"), "utf8");

let passed = 0;
const failures = [];
function check(label, fn) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${label}`);
  } catch (e) {
    failures.push({ label, message: e.message });
    console.log(`  ✗ ${label}\n      ${e.message}`);
  }
}

// ── ① 경로 순회 차단 ────────────────────────────────────────────────────────
check("safeJoinWithin — ../../config.json 등 작업 폴더 탈출 차단", () => {
  for (const name of ["../../config.json", "..%2f..%2fconfig.json", "/etc/passwd", "a.md/../b", "..\\server.js"]) {
    assert.throws(() => SP.safeJoinWithin("/tmp/ws", name), /허용되지 않은|벗어난/, `${name} 이 통과함`);
  }
});

check("safeJoinWithin — 정상 .md 는 통과", () => {
  assert.strictEqual(SP.safeJoinWithin("/tmp/ws", "MEMORY.md"), "/tmp/ws/MEMORY.md");
  assert.strictEqual(SP.safeJoinWithin("/tmp/ws", "WORKSPACE.md"), "/tmp/ws/WORKSPACE.md");
});

check("safeJoinWithin — .md 외 확장자 거부(.env · config.json · server.js · id_rsa)", () => {
  for (const name of [".env", "config.json", "server.js", "id_rsa"]) {
    assert.throws(() => SP.safeJoinWithin("/tmp/ws", name), /허용되지 않은/, `${name} 이 통과함`);
  }
});

// ── ② 정적 공개 허용목록 ────────────────────────────────────────────────────
check("isPublicFile — dashboard.html 만 공개, config.json·server.js·.env·sessions·logs 는 아님", () => {
  assert.ok(SP.isPublicFile("dashboard.html"), "dashboard.html 은 공개");
  for (const name of ["config.json", "server.js", ".env", "sessions/1.json", "logs/gateway.log"]) {
    assert.ok(!SP.isPublicFile(name), `${name} 이 공개 목록에 있음`);
  }
});

// ── ③ server.js 쓰기 라우트 가드 배선 (정적 검사) ───────────────────────────
check("PUT /api/workspace/:file 라우트에 requireLocalOrAdmin 가드", () => {
  assert.ok(
    /\bapp\.put\(\s*["']\/api\/workspace\/:file["']\s*,\s*requireLocalOrAdmin\b/.test(serverSrc),
    "PUT /api/workspace/:file 라우트에서 requireLocalOrAdmin 이 빠졌다"
  );
});

check("POST /api/workspace/memory/update 라우트에 requireLocalOrAdmin 가드", () => {
  assert.ok(
    /\bapp\.post\(\s*["']\/api\/workspace\/memory\/update["']\s*,\s*requireLocalOrAdmin\b/.test(serverSrc),
    "POST /api/workspace/memory/update 라우트에서 requireLocalOrAdmin 이 빠졌다"
  );
});

check("GET /api/workspace/:file 읽기도 safeJoinWithin 으로 이름을 검사", () => {
  assert.ok(
    /app\.get\(\s*["']\/api\/workspace\/:file["'][\s\S]{0,400}?safeJoinWithin\(wsDir,\s*req\.params\.file/.test(serverSrc),
    "GET /api/workspace/:file 에서 safeJoinWithin 검사가 빠졌다"
  );
});

// ── ④ 정적 공개 (프로젝트 폴더 전체 노출 금지) ──────────────────────────────
check("프로젝트 폴더 전체를 여는 express.static 이 없다", () => {
  assert.ok(!/\bexpress\.static\s*\(/.test(serverSrc), "express.static 이 다시 들어왔다 — config.json·sessions·logs 가 공개된다");
});

// ── ⑤ requireLocalOrAdmin 내부 ──────────────────────────────────────────────
check("requireLocalOrAdmin — 루프백 허용 · 토큰 미설정 시 403 · 해시 상수 시간 비교", () => {
  const m = serverSrc.match(/function requireLocalOrAdmin\(req, res, next\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(m, "requireLocalOrAdmin 함수를 찾지 못했다");
  const body = m[1];
  assert.ok(/if\s*\(\s*isLoopback\(req\)\s*\)\s*return\s+next\(\)/.test(body), "루프백 요청 허용 검사가 빠졌다");
  assert.ok(/if\s*\(\s*!expected\s*\)/.test(body), "관리자 토큰 미설정 시 403 차단이 빠졌다");
  assert.ok(/crypto\.timingSafeEqual\(/.test(body), "상수 시간 토큰 비교가 빠졌다");
});

console.log(`\n보안 게이트: 통과 ${passed} · 실패 ${failures.length}`);
if (failures.length) {
  for (const f of failures) console.log(`  실패 — ${f.label}: ${f.message}`);
  process.exit(1);
}
console.log("  ✓ 보안 불변식 모두 통과 — Soli Deo Gloria 🙏");
