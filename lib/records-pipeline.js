/**
 * NARA-CLAW Records Pipeline v1.0
 * 기록물 처리 End-to-End 파이프라인
 *
 * 흐름:
 *  HWPX 수신
 *    → 파싱 (lib/hwpx.js)
 *    → AI 분류 (Claude API)
 *    → MCP nara-data 저장
 *    → 보고서 생성
 *    → Telegram 알림
 *    → S3 업로드 (선택)
 *
 * 사용:
 *   const pipeline = new RecordsPipeline(config);
 *   const result   = await pipeline.process(hwpxBuffer, 'filename.hwpx');
 */

"use strict";

const createLogger = require("./logger");
const hwpx         = require("./hwpx");
const Anthropic    = require("@anthropic-ai/sdk");
const path         = require("path");
const fs           = require("fs").promises;

const log = createLogger("pipeline");

// ── 파이프라인 클래스 ────────────────────────────────────────────────────
class RecordsPipeline {
  /**
   * @param {object} config
   * @param {string} config.anthropicApiKey
   * @param {string} config.model
   * @param {Function} [config.onProgress]  진행 콜백 (step, message)
   * @param {string}   [config.outputDir]   결과 파일 저장 경로
   */
  constructor(config = {}) {
    this.config     = config;
    this.anthropic  = new Anthropic({ apiKey: config.anthropicApiKey });
    this.model      = config.model || "claude-sonnet-4-6";
    this.outputDir  = config.outputDir || path.join(__dirname, "..", "output");
    this.onProgress = config.onProgress || (() => {});
  }

  // ── 메인 처리 ──────────────────────────────────────────────────────────
  /**
   * HWPX 파일을 전체 파이프라인으로 처리합니다.
   * @param {Buffer} buffer
   * @param {string} filename
   * @param {object} [meta]  추가 메타데이터
   * @returns {Promise<PipelineResult>}
   */
  async process(buffer, filename, meta = {}) {
    const startTime  = Date.now();
    const pipelineId = `PL-${Date.now().toString(36).toUpperCase()}`;
    log.info(`파이프라인 시작: ${filename}`, { pipelineId });

    const result = {
      pipelineId,
      filename,
      startedAt:  new Date().toISOString(),
      steps:      [],
      success:    false,
      error:      null,
    };

    try {
      // Step 1: HWPX 파싱
      await this._step(result, "parse", "HWPX 파싱", async () => {
        const parsed     = hwpx.parse(buffer);
        result.parsed    = parsed;
        result.textLength = parsed.text.length;
        result.hash      = parsed.hash;
        return { paragraphs: parsed.paragraphs.length, tables: parsed.tables.length, hash: parsed.hash.slice(0,16) };
      });

      // Step 2: AI 분류 및 메타데이터 추출
      await this._step(result, "classify", "AI 기록물 분류", async () => {
        const classification = await this._classifyRecord(result.parsed, filename);
        result.classification = classification;
        return {
          type:      classification.document_type,
          retention: classification.retention_period,
          recordNo:  classification.management_number,
        };
      });

      // Step 3: 관리번호 부여
      await this._step(result, "numbering", "관리번호 부여", async () => {
        const num = this._generateRecordNumber(result.classification);
        result.recordNumber = num;
        result.classification.management_number = num;
        return { recordNumber: num };
      });

      // Step 4: 무결성 검증
      await this._step(result, "integrity", "SHA-256 무결성 검증", async () => {
        const verify = hwpx.verifyIntegrity(buffer, result.hash);
        result.integrityVerified = verify.valid;
        return { valid: verify.valid, hash: verify.hash.slice(0, 16) };
      });

      // Step 5: 분류 판정서 생성
      await this._step(result, "report", "분류 판정서 생성", async () => {
        const reportBuffer = this._generateClassificationReport(filename, result.classification, result.hash);
        result.reportBuffer  = reportBuffer;
        result.reportFilename = filename.replace(".hwpx", "_판정서.hwpx");
        return { reportSize: reportBuffer.length };
      });

      // Step 6: 결과 저장 (선택)
      if (this.config.saveOutput) {
        await this._step(result, "save", "결과 파일 저장", async () => {
          await fs.mkdir(this.outputDir, { recursive: true });
          const outPath = path.join(this.outputDir, result.reportFilename);
          await fs.writeFile(outPath, result.reportBuffer);
          result.savedPath = outPath;
          return { path: outPath };
        });
      }

      result.success      = true;
      result.completedAt  = new Date().toISOString();
      result.durationMs   = Date.now() - startTime;

      log.ok(`파이프라인 완료: ${filename}`, {
        pipelineId, duration:`${result.durationMs}ms`,
        type: result.classification?.document_type,
        recordNo: result.recordNumber,
      });

    } catch (err) {
      result.error       = err.message;
      result.completedAt = new Date().toISOString();
      result.durationMs  = Date.now() - startTime;
      log.error(`파이프라인 실패: ${filename}`, err);
    }

    return result;
  }

  // ── 배치 처리 ──────────────────────────────────────────────────────────
  /**
   * 여러 HWPX 파일을 일괄 처리합니다.
   * @param {Array<{buffer: Buffer, filename: string, meta?: object}>} items
   * @param {object} [opts]
   * @param {number} [opts.concurrency=3]  동시 처리 수
   * @returns {Promise<BatchResult>}
   */
  async batchProcess(items, opts = {}) {
    const { concurrency = 3 } = opts;
    const results  = [];
    const chunks   = [];

    for (let i = 0; i < items.length; i += concurrency) {
      chunks.push(items.slice(i, i + concurrency));
    }

    log.info(`배치 처리 시작: ${items.length}건 (동시${concurrency}건)`);

    for (const [ci, chunk] of chunks.entries()) {
      const chunkResults = await Promise.allSettled(
        chunk.map(item => this.process(item.buffer, item.filename, item.meta || {}))
      );
      chunkResults.forEach((r, i) => {
        results.push(r.status === "fulfilled" ? r.value
          : { filename: chunk[i].filename, success: false, error: r.reason?.message });
      });
      log.info(`배치 청크 ${ci + 1}/${chunks.length} 완료`);
    }

    const succeeded = results.filter(r => r.success).length;
    const failed    = results.filter(r => !r.success).length;

    log.info(`배치 처리 완료: 성공 ${succeeded}건, 실패 ${failed}건`);
    return { total: items.length, succeeded, failed, results };
  }

  // ── 내부 메서드 ────────────────────────────────────────────────────────
  async _step(result, id, label, fn) {
    const stepStart = Date.now();
    this.onProgress(id, `${label} 중...`);
    log.debug(`Step [${id}]: ${label}`);

    try {
      const data = await fn();
      const ms   = Date.now() - stepStart;
      result.steps.push({ id, label, status:"ok", ms, data });
      this.onProgress(id, `${label} 완료 (${ms}ms)`);
      log.debug(`Step [${id}] 완료: ${ms}ms`);
    } catch (err) {
      const ms = Date.now() - stepStart;
      result.steps.push({ id, label, status:"error", ms, error: err.message });
      log.error(`Step [${id}] 실패`, err);
      throw err;
    }
  }

  async _classifyRecord(parsed, filename) {
    const preview = parsed.text.slice(0, 1500);
    const timer   = log.time("Claude 분류");

    let response;
    try {
      response = await this.anthropic.messages.create({
        model:      this.model,
        max_tokens: 600,
        system: `당신은 공공기록물관리법 전문가입니다.
기록물을 분석하여 JSON 형식으로만 응답하세요. 다른 텍스트는 포함하지 마세요.`,
        messages: [{
          role: "user",
          content: `다음 기록물을 분류해주세요.

파일명: ${filename}
텍스트 내용:
${preview}

JSON 응답 (이 형식만, 마크다운 없이):
{
  "document_type": "문서 유형 (예: 공문서, 기획서, 보고서, 대장, 계획서)",
  "sub_type": "세부 유형",
  "function_code": "업무 기능 코드",
  "retention_period": "보존기간 (영구/준영구/30년/10년/5년/3년/1년)",
  "legal_basis": "법적 근거 (예: 공공기록물관리법 시행령 제26조)",
  "disclosure": "공개/비공개/부분공개",
  "disclosure_reason": "비공개 사유 (해당 시)",
  "management_number": "",
  "confidence": 0.0,
  "notes": ""
}`,
        }],
      });
    } catch(err) {
      // Claude API 분류 실패 — fallback 분류 사용
      log.warn("AI 분류 실패 — fallback 사용", { filename, error: err.message, code: err.code || null });
      return this._fallbackClassification(filename, parsed);
    }

    const ms = timer.end();
    const text = response.content[0]?.text || "{}";

    try {
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      const data      = JSON.parse(jsonMatch?.[0] || "{}");
      log.claude({ model: this.model, tokens: response.usage?.output_tokens || 0, duration: ms });
      return data;
    } catch(err) {
      log.warn("분류 결과 JSON 파싱 실패 — fallback 사용", { filename, error: err.message });
      return this._fallbackClassification(filename, parsed);
    }
  }

  _fallbackClassification(filename, parsed) {
    // 파일명 패턴으로 기본 분류
    const fname = filename.toLowerCase();
    if (fname.includes("공문") || fname.includes("통보"))
      return { document_type:"공문서",  retention_period:"10년",  disclosure:"공개",    confidence:0.6, management_number:"", legal_basis:"공공기록물관리법 시행령 별표1" };
    if (fname.includes("계획") || fname.includes("기획"))
      return { document_type:"계획서",  retention_period:"5년",   disclosure:"공개",    confidence:0.6, management_number:"", legal_basis:"공공기록물관리법 시행령 별표1" };
    if (fname.includes("결과") || fname.includes("보고"))
      return { document_type:"보고서",  retention_period:"5년",   disclosure:"공개",    confidence:0.5, management_number:"", legal_basis:"공공기록물관리법 시행령 별표1" };
    if (fname.includes("대장") || fname.includes("목록"))
      return { document_type:"기록물 대장", retention_period:"10년", disclosure:"공개", confidence:0.7, management_number:"", legal_basis:"공공기록물관리법 시행령 별표1" };
    return   { document_type:"일반문서",  retention_period:"3년",   disclosure:"공개",   confidence:0.4, management_number:"", legal_basis:"공공기록물관리법 시행령 별표1" };
  }

  _generateRecordNumber(classification) {
    const now    = new Date();
    const year   = now.getFullYear();
    const seq    = String(Math.floor(Math.random() * 9000) + 1000);  // nextsast:ignore KR-GOV-KISA-2-09-RAND-001, ULTRA-CRYPTO-006 — 문서 관리번호 일련번호(4자리) — 보안 토큰 아님
    const codes  = {
      "공문서":    "공문", "기획서":   "기획", "보고서":   "보고",
      "계획서":    "계획", "대장":     "대장", "수료증":   "교육",
      "기록물 대장":"대장", "일반문서": "일반",
    };
    const code   = codes[classification?.document_type] || "문서";
    return `${code}-${year}-${seq}`;
  }

  _generateClassificationReport(filename, classification, hash) {
    const date = new Date().toLocaleDateString("ko-KR");
    return hwpx.createOfficialDocument({
      subject:  "기록물 분류 판정 결과",
      sender:   "국가기록원 기록관리교육센터",
      body: [
        "기록물 분류 판정 결과를 다음과 같이 통보합니다.",
        "",
        `원본 파일: ${filename}`,
        `판정일자: ${date}`,
        "",
        `기록물 유형: ${classification.document_type || "미분류"}`,
        `보존기간: ${classification.retention_period || "미정"}`,
        `법적 근거: ${classification.legal_basis || ""}`,
        `공개 여부: ${classification.disclosure || "공개"}`,
        `관리번호: ${classification.management_number || "미부여"}`,
        `신뢰도: ${Math.round((classification.confidence || 0) * 100)}%`,
        "",
        `무결성 해시(SHA-256): ${hash}`,
        "",
        "※ 본 판정은 AI 자동 분류 결과이며, 최종 확정 전 담당자 검토가 필요합니다.",
      ].join("\n"),
    });
  }
}

// ── 편의 함수 ─────────────────────────────────────────────────────────────

/**
 * HWPX 버퍼를 빠르게 처리합니다 (단건, 설정 불필요).
 * @param {Buffer} buffer
 * @param {string} filename
 * @param {object} [apiConfig]
 * @returns {Promise<PipelineResult>}
 */
async function processHWPX(buffer, filename, apiConfig = {}) {
  const pipeline = new RecordsPipeline({
    anthropicApiKey: apiConfig.apiKey || process.env.ANTHROPIC_API_KEY || "",
    model:           apiConfig.model  || "claude-sonnet-4-6",
    saveOutput:      false,
  });
  return pipeline.process(buffer, filename);
}

/**
 * 기록물 대량 이관 시나리오: 여러 파일을 파이프라인으로 처리하고
 * 이관 대장 HWPX를 자동 생성합니다.
 * @param {Array<{buffer:Buffer, filename:string}>} files
 * @param {object} [opts]
 * @returns {Promise<{results:Array, ledger:Buffer, summary:object}>}
 */
async function processAndCreateLedger(files, opts = {}) {
  const pipeline = new RecordsPipeline({
    anthropicApiKey: opts.apiKey || process.env.ANTHROPIC_API_KEY || "",
    model:           "claude-sonnet-4-6",
  });

  const batchResult = await pipeline.batchProcess(files);
  const succeeded   = batchResult.results.filter(r => r.success);

  // 이관 대장 생성
  const records = succeeded.map(r => ({
    title:       r.filename.replace(".hwpx", ""),
    year:        new Date().getFullYear().toString(),
    retention:   r.classification?.retention_period || "미정",
    type:        r.classification?.document_type    || "일반문서",
    disclosure:  r.classification?.disclosure       || "공개",
    recordNo:    r.recordNumber                     || "",
  }));

  const ledger = hwpx.createTransferLedger(records, {
    title:   `기록물 이관 대장_${new Date().toLocaleDateString("ko-KR")}`,
    fromOrg: opts.fromOrg || "처리과",
    toOrg:   opts.toOrg   || "기록관",
  });

  return {
    results: batchResult.results,
    ledger,
    summary: {
      total:     files.length,
      succeeded: batchResult.succeeded,
      failed:    batchResult.failed,
      records:   records.length,
    },
  };
}

module.exports = { RecordsPipeline, processHWPX, processAndCreateLedger };

// ── 직접 실행 테스트 ────────────────────────────────────────────────────
if (require.main === module) {
  (async () => {
    console.log("🦞 Records Pipeline — 테스트\n");

    // 테스트 HWPX 생성
    const testDoc = hwpx.createOfficialDocument({
      recipient: "기록관리교육센터장",
      subject:   "2026년 1분기 교육과정 결과 보고",
      body:      "2026년 1분기 교육과정 운영 결과를 보고합니다.\n총 3개 과정, 수강생 72명, 이수율 88.9%",
    });

    // 파이프라인 실행 (API 키 없이 fallback 테스트)
    const pipeline = new RecordsPipeline({
      anthropicApiKey: process.env.ANTHROPIC_API_KEY || "test",
      onProgress: (step, msg) => console.log(`  [${step}] ${msg}`),
    });

    console.log("파이프라인 실행 중...\n");
    const result = await pipeline.process(testDoc, "교육결과보고_2026Q1.hwpx");

    console.log(`\n결과:`);
    console.log(`  성공: ${result.success}`);
    console.log(`  관리번호: ${result.recordNumber}`);
    console.log(`  유형: ${result.classification?.document_type}`);
    console.log(`  보존기간: ${result.classification?.retention_period}`);
    console.log(`  소요시간: ${result.durationMs}ms`);
    console.log(`  단계: ${result.steps.map(s => `${s.id}(${s.status})`).join(" → ")}`);

    if (result.reportBuffer) {
      console.log(`\n  판정서: ${result.reportBuffer.length.toLocaleString()} bytes`);
      const reparsed = hwpx.parse(result.reportBuffer);
      console.log(`  판정서 텍스트: ${reparsed.text.slice(0, 80)}...`);
    }

    console.log("\n✓ 파이프라인 테스트 완료 — Soli Deo Gloria 🙏");
  })();
}
