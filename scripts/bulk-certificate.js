#!/usr/bin/env node
/**
 * NARA-CLAW 수료증 대량 발급 스크립트
 * 
 * CSV 파일에서 수강생 목록을 읽어 HWPX 수료증을 일괄 생성하고
 * 지정 디렉터리에 저장합니다.
 *
 * 사용:
 *   node scripts/bulk-certificate.js --input students.csv --output ./certificates
 *   node scripts/bulk-certificate.js --course "기록관리 기초과정" --date "2026.04.07-08"
 *
 * CSV 형식 (students.csv):
 *   이름,소속기관,과정명,교육기간,이수시간
 *   홍길동,행정안전부,기록관리 기초과정,2026.04.07-08,16시간
 *   김기록,국가기록원,기록관리 기초과정,2026.04.07-08,16시간
 */

"use strict";

const fs      = require("fs").promises;
const path    = require("path");
const hwpx    = require("../lib/hwpx");
const logger  = require("../lib/logger");
const log     = logger("bulk-cert");

// ── CLI 인자 파싱 ────────────────────────────────────────────────
function parseArgs() {
  const args = process.argv.slice(2);
  const opts = {
    input:   null,
    output:  "./certificates",
    course:  "기록관리 전문 교육과정",
    date:    new Date().toLocaleDateString("ko-KR"),
    hours:   "16시간",
    dryRun:  false,
    verbose: false,
  };

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--input":   opts.input   = args[++i]; break;
      case "--output":  opts.output  = args[++i]; break;
      case "--course":  opts.course  = args[++i]; break;
      case "--date":    opts.date    = args[++i]; break;
      case "--hours":   opts.hours   = args[++i]; break;
      case "--dry-run": opts.dryRun  = true;       break;
      case "--verbose": opts.verbose = true;        break;
      case "--help":
        console.log(`
수료증 대량 발급 스크립트

사용법: node scripts/bulk-certificate.js [옵션]

옵션:
  --input   <파일>    수강생 CSV 파일 경로 (없으면 예시 데이터 사용)
  --output  <디렉터리> 수료증 저장 경로 (기본: ./certificates)
  --course  <과정명>  교육과정명
  --date    <기간>    교육 기간 (예: 2026.04.07-08)
  --hours   <시간>    이수 시간 (기본: 16시간)
  --dry-run           실제 파일 생성 없이 미리보기
  --verbose           상세 출력
  --help              도움말
        `);
        process.exit(0);
    }
  }
  return opts;
}

// ── CSV 파싱 ─────────────────────────────────────────────────────
function parseCSV(content) {
  const lines   = content.split("\n").filter(l => l.trim());
  const headers = lines[0].split(",").map(h => h.trim());
  return lines.slice(1).map(line => {
    const values = line.split(",").map(v => v.trim());
    const obj    = {};
    headers.forEach((h, i) => { obj[h] = values[i] || ""; });
    return obj;
  });
}

// ── 예시 수강생 데이터 ────────────────────────────────────────────
const SAMPLE_STUDENTS = [
  { 이름:"홍길동",  소속기관:"행정안전부",     과정명:"기록관리 기초과정", 교육기간:"2026.04.07-08", 이수시간:"16시간" },
  { 이름:"김기록",  소속기관:"국가기록원",     과정명:"기록관리 기초과정", 교육기간:"2026.04.07-08", 이수시간:"16시간" },
  { 이름:"이보존",  소속기관:"문화재청",       과정명:"기록관리 기초과정", 교육기간:"2026.04.07-08", 이수시간:"16시간" },
  { 이름:"박이관",  소속기관:"교육부",         과정명:"기록관리 기초과정", 교육기간:"2026.04.07-08", 이수시간:"16시간" },
  { 이름:"최전자",  소속기관:"과학기술정보통신부",과정명:"기록관리 기초과정",교육기간:"2026.04.07-08",이수시간:"16시간" },
];

// ── 메인 ─────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs();
  
  console.log("\n🦞 NARA-CLAW 수료증 대량 발급\n");
  console.log(`  과정명: ${opts.course}`);
  console.log(`  교육기간: ${opts.date}`);
  console.log(`  이수시간: ${opts.hours}`);
  console.log(`  출력 경로: ${opts.output}`);
  console.log(`  드라이런: ${opts.dryRun ? "예" : "아니오"}\n`);

  // 수강생 목록 로드
  let students;
  if (opts.input) {
    try {
      const csv = await fs.readFile(opts.input, "utf8");
      students  = parseCSV(csv);
      console.log(`  CSV 로드: ${opts.input} (${students.length}명)\n`);
    } catch (err) {
      console.error(`CSV 파일 로드 실패: ${err.message}`);
      process.exit(1);
    }
  } else {
    students = SAMPLE_STUDENTS;
    console.log(`  예시 데이터 사용 (${students.length}명)\n`);
  }

  if (students.length === 0) {
    console.error("수강생 데이터가 없습니다.");
    process.exit(1);
  }

  // 출력 디렉터리 생성
  if (!opts.dryRun) {
    await fs.mkdir(opts.output, { recursive: true });
  }

  // 발급 처리
  const results   = [];
  const startTime = Date.now();

  for (const [i, student] of students.entries()) {
    const name    = student.이름    || student.name    || `수강생${i+1}`;
    const org     = student.소속기관 || student.org     || "";
    const course  = student.과정명  || student.course  || opts.course;
    const period  = student.교육기간 || student.period  || opts.date;
    const hours   = student.이수시간 || student.hours   || opts.hours;

    // 수료증 번호 생성
    const certNo  = `NARA-${new Date().getFullYear()}-${String(i + 1).padStart(4, "0")}`;
    const filename = `수료증_${name}_${certNo}.hwpx`;
    const outPath  = path.join(opts.output, filename);

    try {
      const buf = hwpx.createCertificate({ name, org, course, period, hours, certNo });
      const hash = hwpx.computeHash(buf);

      if (!opts.dryRun) {
        await fs.writeFile(outPath, buf);
      }

      results.push({ success:true, name, org, certNo, filename, hash: hash.slice(0,16), size:buf.length });

      if (opts.verbose || opts.dryRun) {
        console.log(`  ✓ [${i+1}/${students.length}] ${name} (${org}) → ${filename} (${buf.length}B)`);
      } else {
        process.stdout.write(`\r  처리 중... ${i+1}/${students.length}`);
      }

    } catch (err) {
      results.push({ success:false, name, org, certNo, error:err.message });
      console.error(`\n  ✗ [${i+1}/${students.length}] ${name}: ${err.message}`);
    }
  }

  const elapsed  = Date.now() - startTime;
  const succeeded = results.filter(r => r.success).length;
  const failed    = results.filter(r => !r.success).length;

  // 결과 요약
  console.log(`\n\n${"─".repeat(50)}`);
  console.log(`  완료: ${succeeded}명 성공 / ${failed}명 실패`);
  console.log(`  소요시간: ${elapsed}ms`);
  console.log(`  평균: ${(elapsed / students.length).toFixed(1)}ms/건`);
  if (!opts.dryRun) {
    console.log(`  저장 경로: ${path.resolve(opts.output)}/`);
  }

  // 발급 대장 생성 (HWPX)
  if (!opts.dryRun && succeeded > 0) {
    const ledgerRecords = results.filter(r => r.success).map(r => ({
      title:       `${r.name} 수료증`,
      year:        String(new Date().getFullYear()),
      retention:   "5년",
      type:        "수료증",
      disclosure:  "공개",
      recordNo:    r.certNo,
    }));

    const ledger     = hwpx.createTransferLedger(ledgerRecords, {
      title:   `수료증 발급 대장_${opts.course}_${new Date().toLocaleDateString("ko-KR")}`,
      fromOrg: "기록관리교육센터",
      toOrg:   "기록관",
    });
    const ledgerPath = path.join(opts.output, "발급대장.hwpx");
    await fs.writeFile(ledgerPath, ledger);
    console.log(`  발급대장: ${ledgerPath}`);
  }

  // JSON 결과 저장
  if (!opts.dryRun) {
    const reportPath = path.join(opts.output, "발급결과.json");
    await fs.writeFile(reportPath, JSON.stringify({
      course:   opts.course,
      date:     opts.date,
      total:    students.length,
      succeeded, failed,
      elapsed,
      generatedAt: new Date().toISOString(),
      results,
    }, null, 2), "utf8");
    console.log(`  결과 리포트: ${reportPath}`);
  }

  console.log(`\n  Soli Deo Gloria 🙏\n`);
  if (failed > 0) process.exit(1);
}

main().catch(err => { console.error(err.message); process.exit(1); });
