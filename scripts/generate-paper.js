#!/usr/bin/env node
/**
 * NARA-CLAW 학술 논문 자동 생성 스크립트
 *
 * 사용:
 *   node scripts/generate-paper.js \
 *     --topic "한국전쟁 포로수용소 기록 연구: 거제도를 중심으로" \
 *     --period "1950-1954" \
 *     --archives NARA,TNA \
 *     --author "홍길동" \
 *     --affiliation "국가기록원 기록관리교육센터" \
 *     --mode full
 */

"use strict";

const fs   = require("fs").promises;
const path = require("path");
const { PaperGenerator } = require("../lib/paper-generator");
const hwpx = require("../lib/hwpx");
const { getConfig } = require("../lib/env");

// ── CLI 파싱 ─────────────────────────────────────────────────────
function parseArgs() {
  const a = process.argv.slice(2);
  const g = (flag) => { const i = a.indexOf(flag); return i >= 0 ? a[i+1] : null; };
  return {
    topic:       g("--topic")       || "한국전쟁 기록 연구: NARA 소장 기록물을 중심으로",
    period:      g("--period")      || "1950-1953",
    archives:    g("--archives")    ? g("--archives").split(",") : ["NARA","TNA"],
    author:      g("--author")      || "홍길동",
    affiliation: g("--affiliation") || "국가기록원 기록관리교육센터",
    keywords:    g("--keywords")    ? g("--keywords").split(",") : [],
    mode:        g("--mode")        || "full",      // full|outline|abstract
    output:      g("--output")      || "./output/papers",
    dryRun:      a.includes("--dry-run"),
    verbose:     a.includes("--verbose"),
  };
}

// ── 진행 표시 ─────────────────────────────────────────────────────
function makeProgressBar(label, current, total, width = 30) {
  const pct    = Math.round((current / total) * 100);
  const filled = Math.round((current / total) * width);
  const bar    = "█".repeat(filled) + "░".repeat(width - filled);
  return `\r  [${bar}] ${pct}% ${label}`;
}

// ── 메인 ─────────────────────────────────────────────────────────
async function main() {
  const opts = parseArgs();
  const cfg  = getConfig();

  console.log("\n🦞 NARA-CLAW 학술 논문 자동 생성\n");
  console.log(`  주제:    ${opts.topic}`);
  console.log(`  시기:    ${opts.period}`);
  console.log(`  아카이브: ${opts.archives.join(", ")}`);
  console.log(`  저자:    ${opts.author} (${opts.affiliation})`);  // nextsast:ignore PREDICT-ISMS-WEAK-LOGGING — 'author'(저자)의 'auth' 문자열이 로그인 로그 패턴에 걸린 오탐 — 로그인 로그 아님
  console.log(`  모드:    ${opts.mode}`);
  console.log(`  출력:    ${opts.output}\n`);

  if (!cfg.anthropic.apiKey || cfg.anthropic.apiKey === "YOUR_API_KEY_HERE") {
    console.error("  ❌ ANTHROPIC_API_KEY 미설정");
    console.error("  .env 파일에 ANTHROPIC_API_KEY를 설정하고 다시 실행하세요.");

    // API 없이 CitationFormatter만 데모
    console.log("\n  [데모] API 없이 인용 형식 생성:\n");
    const { CitationFormatter } = require("../lib/paper-generator");
    const src = { title:"Korean War POW Records", archive:"NARA", recordGroup:"RG554", series:"Entry-1", dates:"1950-1953" };
    console.log("  각주:  ", CitationFormatter.footnote(src, 1));
    console.log("  참고문헌:", CitationFormatter.bibliography(src));
    return;
  }

  if (opts.dryRun) {
    console.log("  [드라이런] API 설정됨. 실제 생성 없이 종료.\n");
    return;
  }

  // ── 논문 생성 ────────────────────────────────────────────────
  const steps   = ["search","thesis","outline","abstract","introduction","background","sources","analysis","conclusion","citations"];
  let   stepIdx = 0;

  const generator = new PaperGenerator({
    apiKey:  cfg.anthropic.apiKey,
    model:   "claude-opus-4-6",  // 최고 품질 모델 사용
    onProgress: (id, msg) => {
      stepIdx++;
      process.stdout.write(makeProgressBar(msg, stepIdx, steps.length));
    },
  });

  console.log("  논문 생성 중...\n");
  const startMs = Date.now();

  let paper;
  try {
    paper = await generator.generate({
      topic:       opts.topic,
      period:      opts.period,
      archives:    opts.archives,
      authorName:  opts.author,
      affiliation: opts.affiliation,
      keywords:    opts.keywords,
      mode:        opts.mode,
    });
  } catch (err) {
    process.stdout.write("\n");
    console.error(`\n  ❌ 논문 생성 실패: ${err.message}`);
    if (opts.verbose) console.error(err.stack);
    process.exit(1);
  }

  process.stdout.write("\n\n");

  // ── 결과 저장 ────────────────────────────────────────────────
  await fs.mkdir(opts.output, { recursive: true });

  const dateStr    = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const safeTitle  = opts.topic.slice(0, 20).replace(/[^\w가-힣]/g, "_");
  const baseFile   = path.join(opts.output, `${safeTitle}_${dateStr}`);

  // Markdown 저장
  const mdPath = baseFile + ".md";
  await fs.writeFile(mdPath, paper.fullText, "utf8");

  // HWPX 저장 (한글 파일)
  const hwpxBuf = hwpx.createOfficialDocument({
    subject:   opts.topic,
    sender:    `${opts.author} (${opts.affiliation})`,
    body:      paper.fullText.slice(0, 5000),  // HWPX 본문 (앞부분)
  });
  const hwpxPath = baseFile + ".hwpx";
  await fs.writeFile(hwpxPath, hwpxBuf);

  // JSON 메타데이터 저장
  const metaPath = baseFile + "_meta.json";
  await fs.writeFile(metaPath, JSON.stringify({
    topic:       opts.topic,
    period:      opts.period,
    author:      opts.author,
    affiliation: opts.affiliation,
    mode:        opts.mode,
    wordCount:   paper.wordCount,
    charCount:   paper.charCount,
    sectionCount:paper.sectionCount,
    sourcesUsed: paper.sources?.length || 0,
    generatedAt: paper.generatedAt,
    elapsed:     paper.elapsed,
    thesis:      paper.thesis,
    graphStats:  paper.graph?.stats,
  }, null, 2), "utf8");

  // 지식그래프 JSON 저장
  if (paper.graph) {
    const graphPath = baseFile + "_graph.json";
    await fs.writeFile(graphPath, JSON.stringify(paper.graph, null, 2), "utf8");
  }

  // 결과 요약
  const elapsed = Date.now() - startMs;
  console.log(`${"─".repeat(55)}`);
  console.log(`  ✓ 논문 생성 완료`);
  console.log(`  소요시간: ${(elapsed/1000).toFixed(1)}초`);
  console.log(`  분량:     ${paper.wordCount?.toLocaleString()}단어 / ${paper.charCount?.toLocaleString()}자`);
  console.log(`  섹션:     ${paper.sectionCount}개`);
  console.log(`  사료:     ${paper.sources?.length || 0}건 활용`);
  if (paper.thesis?.researchQuestion) {
    console.log(`  연구질문: ${paper.thesis.researchQuestion}`);
  }
  console.log(`\n  생성 파일:`);
  console.log(`    📝 Markdown: ${mdPath}`);
  console.log(`    📄 HWPX:     ${hwpxPath}`);
  console.log(`    📊 메타:     ${metaPath}`);
  if (paper.graph) console.log(`    🕸  그래프:   ${baseFile}_graph.json`);

  console.log(`\n  Soli Deo Gloria 🙏\n`);
}

main().catch(err => { console.error(`\n  ❌ ${err.message}`); process.exit(1); });
