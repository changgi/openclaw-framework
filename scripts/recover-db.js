#!/usr/bin/env node
/**
 * NARA-CLAW DB 복구·진단 스크립트
 *
 * 기능:
 *   - WAL 파일에서 DB 복구
 *   - DB 무결성 검사
 *   - 통계 요약
 *   - 데이터 백업
 *   - 데이터 초기화 (--reset)
 *
 * 사용:
 *   node scripts/recover-db.js            # 진단 + 복구
 *   node scripts/recover-db.js --backup   # 백업만
 *   node scripts/recover-db.js --reset    # 초기화 (시드 재생성)
 *   node scripts/recover-db.js --stats    # 통계만
 */

"use strict";

const fs   = require("fs");
const path = require("path");
const { getDB, JSONStore, recoverFromWAL } = require("../lib/db");

const args     = process.argv.slice(2);
const doBackup = args.includes("--backup");
const doReset  = args.includes("--reset");
const statsOnly= args.includes("--stats");

const DATA_DIR = path.join(__dirname, "..", "data");
const STORES   = ["courses","enrollments","completions","records","transfers","certificates","timeline_events"];

const C = {
  gold:  "\x1b[33m", green:"\x1b[32m", red:  "\x1b[31m",
  cyan:  "\x1b[36m", dim:  "\x1b[2m",  bold: "\x1b[1m", reset:"\x1b[0m",
};

console.log(`\n${C.bold}${C.gold}🗄  NARA-CLAW DB 복구·진단${C.reset}\n`);

// ── 백업 ─────────────────────────────────────────────────────────
if (doBackup) {
  const backupDir = path.join(DATA_DIR, `backup_${Date.now()}`);
  fs.mkdirSync(backupDir, { recursive: true });
  let backed = 0;
  for (const store of STORES) {
    const src = path.join(DATA_DIR, `${store}.json`);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(backupDir, `${store}.json`));
      backed++;
    }
  }
  console.log(`${C.green}  ✓ 백업 완료: ${backupDir} (${backed}개 파일)${C.reset}`);
  if (!doReset && statsOnly === false) process.exit(0);
}

// ── 초기화 ───────────────────────────────────────────────────────
if (doReset) {
  console.log(`${C.red}  ⚠️  DB 초기화를 진행합니다...${C.reset}`);
  for (const store of STORES) {
    const storePath = path.join(DATA_DIR, `${store}.json`);
    try { fs.unlinkSync(storePath); } catch {}
  }
  // WAL도 정리
  const walDir = path.join(DATA_DIR, "wal");
  if (fs.existsSync(walDir)) {
    fs.readdirSync(walDir).forEach(f => {
      try { fs.unlinkSync(path.join(walDir, f)); } catch {}
    });
  }
  console.log(`${C.green}  ✓ 초기화 완료 — 시드 데이터 재생성 중...${C.reset}`);
  // 새 DB 인스턴스 생성 → 자동 시드
  const { EducationDB } = require("../lib/db");
  const newDb = new EducationDB();
  console.log(`${C.green}  ✓ 시드 완료: 과정 ${newDb.courses.count()}개, 기록물 ${newDb.records.count()}건${C.reset}`);
}

// ── WAL 복구 ─────────────────────────────────────────────────────
if (!statsOnly && !doReset) {
  console.log(`${C.cyan}  WAL 복구 실행...${C.reset}`);
  let totalRecovered = 0;
  for (const store of STORES) {
    try {
      const result = recoverFromWAL(store);
      if (result.recovered > 0) {
        console.log(`    ${C.green}✓${C.reset} ${store}: ${result.recovered}건 복구 (오류 ${result.errors}건)`);
        totalRecovered += result.recovered;
      }
    } catch (e) {
      console.log(`    ${C.red}✗${C.reset} ${store}: ${e.message}`);
    }
  }
  if (totalRecovered === 0) {
    console.log(`    ${C.dim}복구할 항목 없음 (정상 상태)${C.reset}`);
  }
}

// ── 무결성 검사 ──────────────────────────────────────────────────
console.log(`\n${C.cyan}  무결성 검사...${C.reset}`);
let issues = 0;

for (const storeName of STORES) {
  const storePath = path.join(DATA_DIR, `${storeName}.json`);
  if (!fs.existsSync(storePath)) {
    console.log(`    ${C.dim}⊘${C.reset} ${storeName}: 파일 없음 (정상)`);
    continue;
  }

  try {
    const data  = JSON.parse(fs.readFileSync(storePath, "utf8"));
    const count = data.rows?.length || 0;
    const meta  = data.meta?.count;

    // 카운트 불일치 감지
    if (meta !== undefined && meta !== count) {
      console.log(`    ${C.red}✗${C.reset} ${storeName}: count 불일치 (meta=${meta}, actual=${count})`);
      // 자동 수정
      data.meta.count = count;
      fs.writeFileSync(storePath, JSON.stringify(data, null, 2));
      console.log(`      → 자동 수정 완료`);
      issues++;
    } else {
      console.log(`    ${C.green}✓${C.reset} ${storeName}: ${count}건 (정상)`);
    }

    // 중복 _id 감지
    const ids   = data.rows.map(r => r._id);
    const uniq  = new Set(ids);
    if (uniq.size < ids.length) {
      console.log(`      ${C.red}⚠ _id 중복: ${ids.length - uniq.size}건${C.reset}`);
      issues++;
    }

  } catch (e) {
    console.log(`    ${C.red}✗${C.reset} ${storeName}: JSON 파싱 오류 — ${e.message}`);
    issues++;
  }
}

// ── 통계 요약 ────────────────────────────────────────────────────
console.log(`\n${C.cyan}  DB 통계 요약...${C.reset}`);

try {
  const db    = getDB();
  const edu   = db.getEducationStats();
  const rec   = db.getRecordsStats();
  const evts  = db.getTimelineEvents();

  console.log(`\n  ${C.bold}교육${C.reset}`);
  console.log(`    과정: ${edu.totalCourses}개 (활성: ${edu.activeCourses}개)`);
  console.log(`    수강신청: ${edu.totalEnrolled}명`);
  console.log(`    이수완료: ${edu.totalComplete}명`);
  console.log(`    이수율:   ${edu.avgCompletion}`);

  if (edu.byCategory) {
    Object.entries(edu.byCategory).forEach(([cat, d]) => {
      console.log(`    ${C.dim}[${cat}] ${d.count}과정 / ${d.enrolled}명${C.reset}`);
    });
  }

  console.log(`\n  ${C.bold}기록물${C.reset}`);
  console.log(`    총계:    ${rec.total}건`);
  console.log(`    활성:    ${rec.active}건`);
  console.log(`    만료예정:${rec.expiring}건`);

  if (rec.expiringList?.length > 0) {
    console.log(`\n  ${C.bold}${C.red}⚠️  만료 예정 기록물${C.reset}`);
    rec.expiringList.forEach(r => {
      const urgency = r.daysLeft <= 30 ? C.red : r.daysLeft <= 60 ? C.gold : C.dim;
      console.log(`    ${urgency}${r.title} → ${r.daysLeft}일 (${r.expiryDate})${C.reset}`);
    });
  }

  console.log(`\n  ${C.bold}타임라인${C.reset}`);
  console.log(`    이벤트: ${evts.length}건`);
  if (evts.length > 0) {
    const years = evts.map(e => parseInt(e.date)).filter(Boolean);
    console.log(`    기간:   ${Math.min(...years)} – ${Math.max(...years)}`);
  }

} catch (e) {
  console.log(`  ${C.red}통계 조회 실패: ${e.message}${C.reset}`);
}

// ── 파일 크기 요약 ────────────────────────────────────────────────
console.log(`\n  ${C.bold}파일 크기${C.reset}`);
if (fs.existsSync(DATA_DIR)) {
  fs.readdirSync(DATA_DIR).filter(f => f.endsWith(".json")).forEach(f => {
    const stats = fs.statSync(path.join(DATA_DIR, f));
    console.log(`    ${f.padEnd(30)} ${(stats.size / 1024).toFixed(1)} KB`);
  });
}

// ── 결과 ─────────────────────────────────────────────────────────
console.log(`\n${C.bold}${"─".repeat(44)}${C.reset}`);
if (issues === 0) {
  console.log(`${C.green}${C.bold}  ✓ DB 상태 정상 — Soli Deo Gloria 🙏${C.reset}\n`);
} else {
  console.log(`${C.gold}  ⚠ ${issues}개 이슈 자동 수정됨${C.reset}\n`);
}
