/**
 * NARA-CLAW Streaming Engine v1.0
 * Server-Sent Events (SSE)로 Claude 응답을 실시간 스트리밍
 *
 * 클라이언트 수신 예시 (JavaScript):
 *   const es = new EventSource('/api/stream?message=...&token=...');
 *   es.onmessage = e => process(JSON.parse(e.data));
 *   es.addEventListener('done', () => es.close());
 */

"use strict";

const Anthropic = require("@anthropic-ai/sdk");
const createLogger = require("./logger");
const log = createLogger("streaming");

/**
 * SSE 헤더 설정
 */
function setupSSE(res) {
  res.setHeader("Content-Type",  "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection",    "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");  // Nginx 버퍼링 비활성화
  res.flushHeaders();
}

/**
 * SSE 이벤트 전송
 */
function sendSSE(res, eventType, data) {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  res.write(`event: ${eventType}\ndata: ${payload}\n\n`);
}

/**
 * Claude 스트리밍 응답을 SSE로 전달하는 Express 핸들러 팩토리
 *
 * @param {Anthropic} anthropic   Anthropic 클라이언트
 * @param {Function}  getMsgFn    (req) → { messages, system, model, maxTokens }
 * @param {object}    [opts]
 * @param {Function}  [opts.onToken]     토큰 수신 콜백
 * @param {Function}  [opts.onComplete]  완료 콜백
 */
function createStreamHandler(anthropic, getMsgFn, opts = {}) {
  return async (req, res) => {
    setupSSE(res);

    const startMs = Date.now();
    let   fullText = "";
    let   tokenCount = 0;

    // 클라이언트 연결 해제 감지
    let   closed = false;
    req.on("close", () => { closed = true; });

    try {
      const { messages, system, model = "claude-sonnet-4-6", maxTokens = 1500 } = await getMsgFn(req);

      // 시작 이벤트
      sendSSE(res, "start", { model, timestamp: new Date().toISOString() });

      // 스트리밍 API 호출
      const stream = anthropic.messages.stream({
        model,
        max_tokens: maxTokens,
        system:     system || "",
        messages,
      });

      // 토큰 단위 스트리밍
      for await (const chunk of stream) {
        if (closed) break;

        if (chunk.type === "content_block_delta" && chunk.delta?.type === "text_delta") {
          const token = chunk.delta.text;
          fullText   += token;
          tokenCount++;

          sendSSE(res, "token", { token, index: tokenCount });

          if (opts.onToken) opts.onToken(token, tokenCount);
        }
      }

      const elapsed = Date.now() - startMs;
      log.claude({ model, tokens: tokenCount, duration: elapsed });

      // 완료 이벤트
      sendSSE(res, "done", {
        fullText,
        tokenCount,
        elapsed,
        model,
      });

      if (opts.onComplete) opts.onComplete(fullText, tokenCount);

    } catch (err) {
      log.error("스트리밍 오류", err);
      if (!closed) {
        sendSSE(res, "error", { message: err.message });
      }
    } finally {
      if (!closed) res.end();
    }
  };
}

/**
 * 멀티-에이전트 스트리밍 핸들러
 * 여러 에이전트가 병렬 실행되며 각각 SSE 이벤트 전송
 */
// 멀티 에이전트 공통 시스템 프롬프트 — 클라이언트가 보낸 systemPrompt는 쓰지 않는다(프롬프트 인젝션 차단).
const MULTI_AGENT_SYSTEM_PROMPT = "당신은 국가기록원 기록관리교육센터의 AI 에이전트입니다. 주어진 작업을 한국어로 정확하게 수행하고, 근거가 없으면 모른다고 답하세요.";

function createMultiAgentStreamHandler(anthropic, model = "claude-sonnet-4-6") {
  return async (req, res) => {
    setupSSE(res);
    const { tasks = [] } = req.body || {};

    if (tasks.length === 0) {
      sendSSE(res, "error", { message: "tasks 배열 필요" });
      return res.end();
    }

    sendSSE(res, "start", { agentCount: tasks.length, timestamp: new Date().toISOString() });

    let closed = false;
    req.on("close", () => { closed = true; });

    // 모든 에이전트 병렬 스트리밍
    const agentPromises = tasks.map(async (task, agentIdx) => {
      const agentId = `agent_${agentIdx}`;
      sendSSE(res, "agent_start", { agentId, task: task.slice(0, 50) });

      let agentText = "";
      try {
        const stream = anthropic.messages.stream({
          model,
          max_tokens: 800,
          system:     MULTI_AGENT_SYSTEM_PROMPT,
          messages:   [{ role:"user", content: task }],
        });

        for await (const chunk of stream) {
          if (closed) break;
          if (chunk.type === "content_block_delta" && chunk.delta?.type === "text_delta") {
            const token = chunk.delta.text;
            agentText  += token;
            sendSSE(res, "agent_token", { agentId, token });
          }
        }

        sendSSE(res, "agent_done", { agentId, task, result: agentText });
      } catch (err) {
        sendSSE(res, "agent_error", { agentId, error: err.message });
      }

      return { agentId, task, result: agentText };
    });

    const results = await Promise.allSettled(agentPromises);

    sendSSE(res, "all_done", {
      results: results.map(r => r.status === "fulfilled" ? r.value : { error: r.reason?.message }),
      timestamp: new Date().toISOString(),
    });

    if (!closed) res.end();
  };
}

/**
 * 논문 생성 스트리밍 핸들러
 * 섹션별로 진행상황을 SSE로 전송
 */
function createPaperStreamHandler(anthropic, model = "claude-opus-4-6") {
  return async (req, res) => {
    setupSSE(res);
    const { topic, period, authorName, affiliation } = req.body || {};

    if (!topic) {
      sendSSE(res, "error", { message: "topic 필요" });
      return res.end();
    }

    let closed = false;
    req.on("close", () => { closed = true; });

    sendSSE(res, "start", { topic, mode: "paper", timestamp: new Date().toISOString() });

    const sections = [
      { id:"intro",    label:"서론",      prompt: `"${topic}" 논문의 서론을 300자로 작성` },
      { id:"analysis", label:"분석",      prompt: `"${topic}" 핵심 분석 내용 500자로 작성 (${period || ""})` },
      { id:"conclude", label:"결론",      prompt: `"${topic}" 논문의 결론을 200자로 작성` },
    ];

    for (const section of sections) {
      if (closed) break;
      sendSSE(res, "section_start", { sectionId: section.id, label: section.label });

      let sectionText = "";
      try {
        const stream = anthropic.messages.stream({
          model,
          max_tokens: 600,
          system:     `학술 논문 작성자. 저자: ${authorName || "연구자"} (${affiliation || "기관"})`,
          messages:   [{ role:"user", content: section.prompt }],
        });

        for await (const chunk of stream) {
          if (closed) break;
          if (chunk.type === "content_block_delta" && chunk.delta?.type === "text_delta") {
            const token = chunk.delta.text;
            sectionText += token;
            sendSSE(res, "token", { sectionId: section.id, token });
          }
        }
      } catch (err) {
        sendSSE(res, "section_error", { sectionId: section.id, error: err.message });
      }

      sendSSE(res, "section_done", { sectionId: section.id, label: section.label, text: sectionText });
    }

    sendSSE(res, "done", { topic, timestamp: new Date().toISOString() });
    if (!closed) res.end();
  };
}

module.exports = {
  setupSSE,
  sendSSE,
  createStreamHandler,
  createMultiAgentStreamHandler,
  createPaperStreamHandler,
};
