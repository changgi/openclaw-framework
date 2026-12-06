#!/usr/bin/env node
/**
 * NARA-CLAW 기록물 대량 이관 처리 스크립트
 *
 * 디렉터리의 HWPX 파일을 일괄 분류하고
 * 이관 대장·분류 판정서를 자동 생성합니다.
 *
 * 사용:
 *   node scripts/bulk-transfer.js --dir ./hwpx-inbox --output ./transfer-output
 *   node scripts/bulk-transfer.js --dry-run   # 실제 처리 없이 미리보기
 */

"use strict";

const fs      = require("fs").promises;
const path    = require("path");
const hwpx    = require("../lib/hwpx");
const { RecordsPipeline, processAndCreateLedger } = require("../lib/records-pipeline");
const logger  = require("../lib/logger");
const log     = logger("bulk-transfer");

// ── CLI 파싱 ─────────────────────────────────────────────────────
function parseArgs() {
  const args = process.argv.slice(2);
  const opts = { dir:"./hwpx-inbox", output:"./transfer-output", dryRun:false, concurrency:3, verbose:false };
  for (let i = 0; i < args.length; i++) {
    if (args[i]==="--dir")         opts.dir         = args[++i];
    else if (args[i]==="--output") opts.output      = args[++i];
    else if (args[i]==="--dry-run")opts.dryRun      = true;
    else if (args[i]==="--concurrency") opts.concurrency = parseInt(args[++i]);
    else if (args[i]==="--verbose")opts.verbose     = true;
    else if (args[i]==="--help") {
      console.log(`
기록물 대량 이관 처리 스크립트

사용법: node scripts/bulk-transfer.js [옵션]

옵션:
  --dir         <경로>   HWPX 파일 입력 디렉터리 (기본: ./hwpx-inbox)
  --output      <경로>   처리 결과 출력 경로 (기본: ./transfer-output)
  --dry-run              실제 파일 처리 없이 미리보기
  --concurrency <숫자>   동시 처리 수 (기본: 3)
  --verbose              상세 출력
  --help                 도움말
      `);
      process.exit(0);
    }
  }
  return opts;
}

// ── 예시 HWPX 파일 생성 (입력 디렉터리가 없을 때) ─────────────────
async function createSampleFiles(dir) {
  await fs.mkdir(dir, { recursive: true });
  const samples = [
    { name:"교육계획서_2026.hwpx",     subject:"2026년 교육과정 운영 계획",  body:"교육과정 운영 계획입니다." },
    { name:"기록물이관대장_2025.hwpx", subject:"2025년 기록물 이관 대장",    body:"이관 기록물 목록입니다." },
    { name:"회의록_2026_001.hwpx",     subject:"기록관리위원회 회의록",      body:"회의 결과를 기록합니다." },
    { name:"업무보고_2026Q1.hwpx",     subject:"2026년 1분기 업무 보고",     body:"1분기 업무 성과입니다." },
    { name:"예산집행내역_2026.hwpx",   subject:"2026년 예산 집행 내역서",    body:"예산 집행 현황입니다." },
  ];
  for (const s of samples) {
    const buf = hwpx.createOfficialDocument({ subject:s.subject, body:s.body });
    await fs.writeFile(path.join(dir, s.name), buf);
  }
  console.log(`  예시 파일 ${samples.length}개 생성됨: ${dir}/\n`);
}

// ── 메인 ─────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs();

  console.log("\n🦞 NARA-CLAW 기록물 대량 이관 처리\n");
  console.log(`  입력 디렉터리: ${opts.dir}`);
  console.log(`  출력 경로:    ${opts.output}`);
  console.log(`  동시 처리:    ${opts.concurrency}건`);
  console.log(`  드라이런:     ${opts.dryRun ? "예" : "아니오"}\n`);

  // 입력 디렉터리 확인
  let inputFiles;
  try {
    const entries = await fs.readdir(opts.dir);
    inputFiles    = entries.filter(e => e.endsWith(".hwpx"));
  } catch {
    console.log(`  입력 디렉터리 없음 — 예시 파일 생성 중...`);
    await createSampleFiles(opts.dir);
    const entries = await fs.readdir(opts.dir);
    inputFiles    = entries.filter(e => e.endsWith(".hwpx"));
  }

  if (inputFiles.length === 0) {
    console.error("  처리할 HWPX 파일이 없습니다.");
    process.exit(1);
  }

  console.log(`  발견된 HWPX 파일: ${inputFiles.length}개\n`);
  if (opts.verbose) {
    inputFiles.forEach((f, i) => console.log(`    ${i+1}. ${f}`));
    console.log();
  }

  if (opts.dryRun) {
    console.log("  [드라이런] 실제 처리 없이 종료합니다.");
    return;
  }

  // 파일 읽기
  const items = await Promise.all(
    inputFiles.map(async filename => ({
      filename,
      buffer: await fs.readFile(path.join(opts.dir, filename)),
    }))
  );

  // 파이프라인 실행
  console.log("  파이프라인 처리 중...\n");
  const startTime = Date.now();

  const { results, ledger, summary } = await processAndCreateLedger(items, {
    apiKey:  process.env.ANTHROPIC_API_KEY || "",
    fromOrg: "처리과",
    toOrg:   "기록관",
  });

  const elapsed = Date.now() - startTime;

  // 결과 출력
  results.forEach((r, i) => {
    const icon = r.success ? "✓" : "✗";
    const cls  = r.classification;
    if (opts.verbose || !r.success) {
      console.log(`  ${icon} ${r.filename}`);
      if (r.success && cls) {
        console.log(`       유형: ${cls.document_type} | 보존: ${cls.retention_period} | 번호: ${r.recordNumber}`);
      }
      if (r.error) console.log(`       오류: ${r.error}`);
    } else {
      process.stdout.write(`\r  완료: ${i+1}/${results.length}`);
    }
  });

  // 출력 파일 저장
  await fs.mkdir(opts.output, { recursive: true });

  // 이관 대장 저장
  const ledgerPath = path.join(opts.output, `이관대장_${new Date().toLocaleDateString("ko-KR").replace(/\./g,"")}.hwpx`);
  await fs.writeFile(ledgerPath, ledger);

  // 분류 판정서 저장
  for (const r of results) {
    if (r.success && r.reportBuffer) {
      const rptPath = path.join(opts.output, r.reportFilename || `판정서_${r.filename}`);
      await fs.writeFile(rptPath, r.reportBuffer);
    }
  }

  // JSON 결과 저장
  const jsonPath = path.join(opts.output, "처리결과.json");
  await fs.writeFile(jsonPath, JSON.stringify({
    processedAt: new Date().toISOString(),
    elapsed,
    ...summary,
    results: results.map(r => ({
      filename:    r.filename,
      success:     r.success,
      recordNumber:r.recordNumber,
      type:        r.classification?.document_type,
      retention:   r.classification?.retention_period,
      disclosure:  r.classification?.disclosure,
      hash:        r.hash?.slice(0, 16),
      error:       r.error,
    })),
  }, null, 2), "utf8");

  // 요약
  console.log(`\n\n${"─".repeat(50)}`);
  console.log(`  처리 결과: ${summary.succeeded}건 성공 / ${summary.failed}건 실패`);
  console.log(`  소요시간:  ${elapsed}ms (평균 ${(elapsed/items.length).toFixed(0)}ms/건)`);
  console.log(`\n  생성 파일:`);
  console.log(`    📋 이관대장: ${ledgerPath}`);
  console.log(`    📄 판정서:   ${opts.output}/판정서_*.hwpx`);
  console.log(`    📊 결과:     ${jsonPath}`);
  console.log(`\n  Soli Deo Gloria 🙏\n`);

  if (summary.failed > 0) process.exit(1);
}

main().catch(err => { console.error(err.message); process.exit(1); });
