/**
 * NARA-CLAW API Client Library v1.0
 * 외부 시스템에서 NARA-CLAW Gateway를 쉽게 호출하는 클라이언트
 *
 * Node.js / 브라우저 모두 지원 (fetch 기반)
 *
 * 사용 예시:
 *
 *   // Node.js
 *   const NaraClawClient = require('./lib/api-client');
 *   const client = new NaraClawClient({ baseUrl:'http://localhost:18789', token:'...' });
 *
 *   // 채팅
 *   const reply = await client.chat('기록물 보존기간 알려줘');
 *
 *   // 에이전트 실행
 *   await client.runAgent({ message:'RG331 현황', deliver:true });
 *
 *   // 멀티 에이전트
 *   const results = await client.runParallel(['교육현황', '기록물이관현황']);
 *
 *   // 해외기록물 검색
 *   const strategy = await client.searchArchives('한국전쟁 포로');
 *
 *   // MCP 툴 직접 호출
 *   const data = await client.callMCPTool('nara-data', 'query_education', { year:2026 });
 */

"use strict";

class NaraClawClient {
  /**
   * @param {object} options
   * @param {string} options.baseUrl    - Gateway URL (기본: http://localhost:18789)
   * @param {string} [options.token]   - 웹훅 Bearer 토큰
   * @param {number} [options.timeout] - 타임아웃 ms (기본: 30000)
   * @param {boolean}[options.verbose] - 요청/응답 로그 출력
   */
  constructor(options = {}) {
    this.baseUrl = (options.baseUrl || "http://localhost:18789").replace(/\/$/, "");
    this.token   = options.token   || process.env.NARA_HOOK_TOKEN || "";
    this.timeout = options.timeout || 30_000;
    this.verbose = options.verbose || false;
    this._fetch  = typeof fetch !== "undefined" ? fetch : this._nodeFetch.bind(this);
  }

  // ── 내부 HTTP 헬퍼 ──────────────────────────────────────────────

  /** Node.js 18+ 내장 fetch 래퍼 (타임아웃 지원) */
  async _nodeFetch(url, opts = {}) {
    const controller = new AbortController();
    const timer      = setTimeout(() => controller.abort(), this.timeout);
    try {
      return await fetch(url, { ...opts, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async _request(method, path, body = null, auth = false) {
    const url     = `${this.baseUrl}${path}`;
    const headers = { "Content-Type": "application/json" };
    if (auth && this.token) headers["Authorization"] = `Bearer ${this.token}`;

    if (this.verbose) console.log(`[NaraClawClient] ${method} ${url}`);

    const opts = { method, headers };
    if (body) opts.body = JSON.stringify(body);

    const res = await this._fetch(url, opts);

    let data;
    try { data = await res.json(); }
    catch { data = { error: "응답 파싱 실패", status: res.status }; }

    if (!res.ok && res.status !== 202) {
      throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), {
        status: res.status, data,
      });
    }
    return data;
  }

  _get  = (path)        => this._request("GET",  path);
  _post = (path, body, auth = false) => this._request("POST", path, body, auth);
  _put  = (path, body)  => this._request("PUT",  path, body);

  // ── 1. 채팅 API ─────────────────────────────────────────────────

  /**
   * 에이전트에 메시지를 보내고 응답을 받습니다.
   * @param {string} message
   * @param {boolean} [deliver=false] - Telegram으로도 전송
   * @returns {Promise<string>} 응답 텍스트
   */
  async chat(message, deliver = false) {
    const res = await this._post("/api/chat", { message, deliver });
    return res.reply || res.error || "";
  }

  // ── 2. Webhook API ──────────────────────────────────────────────

  /**
   * 에이전트 웹훅을 실행합니다 (비동기 202).
   * @param {object} params
   * @param {string} params.message
   * @param {string} [params.name]
   * @param {boolean}[params.deliver]
   * @param {string} [params.channel]
   * @param {string} [params.to]
   * @param {string} [params.model]
   */
  async runAgent(params) {
    return this._post("/hooks/agent", params, true);
  }

  /**
   * 즉각 에이전트를 깨웁니다.
   * @param {string} text   경보 메시지
   * @param {string} [mode] "now" | "queue"
   */
  async wake(text, mode = "now") {
    return this._post("/hooks/wake", { text, mode }, true);
  }

  /**
   * HWPX 파일 자동 처리를 트리거합니다.
   * @param {string} filename
   * @param {object} [metadata]
   */
  async processHWPX(filename, metadata = {}) {
    return this._post("/hooks/hwpx", { filename, metadata }, true);
  }

  /**
   * GitHub PR 리뷰를 요청합니다.
   * @param {object} prPayload  GitHub PR 웹훅 payload
   */
  async reviewGitHubPR(prPayload) {
    return this._post("/hooks/github", prPayload, true);
  }

  // ── 3. 멀티 에이전트 API ────────────────────────────────────────

  /**
   * 단일 작업을 최적 에이전트에 위임합니다.
   * @param {string} task
   * @returns {Promise<{agent, agentName, result}>}
   */
  async coordinate(task) {
    return this._post("/api/agent/coordinate", { task });
  }

  /**
   * 여러 작업을 병렬로 실행합니다.
   * @param {string[]} tasks
   * @returns {Promise<{results: Array}>}
   */
  async runParallel(tasks) {
    return this._post("/api/agent/parallel", { tasks });
  }

  // ── 4. 아카이브 검색 API ────────────────────────────────────────

  /**
   * 해외 아카이브 검색 전략을 수립합니다.
   * @param {string} query
   * @param {string[]} [sources=["NARA","TNA"]]
   * @returns {Promise<{strategy, archives}>}
   */
  async searchArchives(query, sources = ["NARA", "TNA"]) {
    return this._post("/api/archives/search", { query, sources });
  }

  /**
   * 수집된 해외 기록물 목록을 분석합니다.
   * @param {object[]} records
   */
  async analyzeArchiveResults(records) {
    return this._post("/api/archives/analyze", { records });
  }

  // ── 5. MCP 서버 API ─────────────────────────────────────────────

  /**
   * MCP 서버 상태를 조회합니다.
   * @returns {Promise<{servers: object}>}
   */
  async getMCPStatus() {
    return this._get("/api/mcp/status");
  }

  /**
   * MCP 서버의 툴을 직접 호출합니다.
   * (MCP 서버가 직접 노출된 HTTP 포트 사용)
   * @param {string} serverName  서버 이름 (nara-data, nara-search 등)
   * @param {string} toolName    툴 이름
   * @param {object} args        툴 인자
   */
  async callMCPTool(serverName, toolName, args = {}) {
    const PORT_MAP = {
      "nara-excavation": 3001,
      "nara-vision":     3002,
      "nara-search":     3003,
      "nara-media":      3004,
      "nara-data":       3005,
    };
    const port = PORT_MAP[serverName];
    if (!port) throw new Error(`알 수 없는 MCP 서버: ${serverName}`);

    const mcpBase = this.baseUrl.replace(/:\d+/, `:${port}`);
    const headers = { "Content-Type": "application/json" };
    const payload = JSON.stringify({
      jsonrpc: "2.0", id: Date.now(),
      method: "tools/call",
      params: { name: toolName, arguments: args },
    });

    const res  = await this._fetch(mcpBase + "/", {
      method: "POST", headers, body: payload,
    });
    const data = await res.json();
    const text = data?.result?.content?.[0]?.text;
    if (!text) throw new Error(JSON.stringify(data?.error || "MCP 응답 없음"));

    try { return JSON.parse(text); } catch { return text; }
  }

  // ── 6. 스킬 API ─────────────────────────────────────────────────

  /**
   * 등록된 스킬 목록을 조회합니다.
   */
  async listSkills() {
    return this._get("/api/skills");
  }

  /**
   * 특정 스킬을 활성화하여 질문합니다.
   * @param {string} skillName
   * @param {string} question
   */
  async askWithSkill(skillName, question) {
    return this._post(`/api/skills/${skillName}/ask`, { question });
  }

  // ── 7. 워크스페이스 API ─────────────────────────────────────────

  /**
   * 워크스페이스 파일 목록을 조회합니다.
   */
  async listWorkspaceFiles() {
    return this._get("/api/workspace");
  }

  /**
   * 워크스페이스 파일 내용을 읽습니다.
   * @param {string} filename  (예: "WORKSPACE.md")
   */
  async readWorkspaceFile(filename) {
    const res = await this._get(`/api/workspace/${filename}`);
    return res.content || "";
  }

  /**
   * 워크스페이스 파일을 씁니다.
   * @param {string} filename
   * @param {string} content
   */
  async writeWorkspaceFile(filename, content) {
    return this._put(`/api/workspace/${filename}`, { content });
  }

  /**
   * MEMORY.md를 이벤트로 자동 업데이트합니다.
   * @param {string} event  기록할 이벤트 설명
   */
  async updateMemory(event) {
    return this._post("/api/workspace/memory/update", { event });
  }

  // ── 8. 노드(CCTV/센서) API ─────────────────────────────────────

  /**
   * 센서 데이터를 전송합니다.
   * @param {object} data
   * @param {string} data.nodeId
   * @param {string} data.type       온도|습도|동작|연기 등
   * @param {number} data.value
   * @param {string} data.unit
   * @param {object} [data.threshold] { min, max }
   * @param {string} data.location
   */
  async sendSensorData(data) {
    return this._post("/api/nodes/sensor", data);
  }

  /**
   * CCTV 이벤트를 전송합니다.
   * @param {object} data
   * @param {string} data.cameraId
   * @param {string} data.event        이상 이벤트 설명
   * @param {string} data.location
   * @param {number} data.confidence   신뢰도 (0-100)
   * @param {string} [data.imageBase64] JPEG 이미지 (선택)
   */
  async sendCCTVEvent(data) {
    return this._post("/api/nodes/cctv", data);
  }

  // ── 9. 시스템 API ───────────────────────────────────────────────

  /**
   * 시스템 헬스체크
   * @returns {Promise<{status:'ok', name, version, ts}>}
   */
  async health() {
    return this._get("/health");
  }

  /**
   * 연결 가능 여부를 확인합니다.
   * @returns {Promise<boolean>}
   */
  async isOnline() {
    try { await this.health(); return true; }
    catch { return false; }
  }

  // ── 10. 배치 유틸리티 ───────────────────────────────────────────

  /**
   * 여러 채팅 메시지를 순차 처리합니다.
   * @param {string[]} messages
   * @param {number}   [delayMs=500]  메시지 간 딜레이
   * @returns {Promise<string[]>}
   */
  async batchChat(messages, delayMs = 500) {
    const results = [];
    for (const msg of messages) {
      results.push(await this.chat(msg));
      if (delayMs > 0 && messages.indexOf(msg) < messages.length - 1) {
        await new Promise(r => setTimeout(r, delayMs));
      }
    }
    return results;
  }

  /**
   * 연결될 때까지 재시도합니다.
   * @param {number} maxRetries  최대 시도 횟수 (기본: 10)
   * @param {number} intervalMs  간격 ms (기본: 3000)
   */
  async waitUntilOnline(maxRetries = 10, intervalMs = 3_000) {
    for (let i = 0; i < maxRetries; i++) {
      if (await this.isOnline()) return true;
      if (i < maxRetries - 1) await new Promise(r => setTimeout(r, intervalMs));
    }
    throw new Error(`NARA-CLAW Gateway에 ${maxRetries}번 연결 실패 (${this.baseUrl})`);
  }
}

// ── 편의 싱글턴 ────────────────────────────────────────────────────
NaraClawClient.default = null;

/**
 * 기본 클라이언트 인스턴스를 가져옵니다.
 * 환경변수 NARA_GATEWAY_URL, NARA_HOOK_TOKEN 사용
 */
NaraClawClient.getInstance = function() {
  if (!NaraClawClient.default) {
    NaraClawClient.default = new NaraClawClient({
      baseUrl: process.env.NARA_GATEWAY_URL || "http://localhost:18789",
      token:   process.env.NARA_HOOK_TOKEN  || "",
    });
  }
  return NaraClawClient.default;
};

module.exports = NaraClawClient;

// ── 사용 예시 (직접 실행 시) ───────────────────────────────────────
if (require.main === module) {
  (async () => {
    const client = NaraClawClient.getInstance();
    console.log("NARA-CLAW API Client v1.0 — 연결 테스트\n");

    try {
      const health = await client.health();
      console.log("✓ 연결 성공:", health);

      const skills = await client.listSkills();
      console.log("✓ 스킬 목록:", skills.skills?.join(", "));

      const mcpStatus = await client.getMCPStatus();
      const servers   = Object.entries(mcpStatus.servers || {});
      servers.forEach(([n, s]) =>
        console.log(`${s.status === "online" ? "✓" : "✗"} MCP ${n}: ${s.status}`)
      );

      console.log("\n채팅 테스트...");
      const reply = await client.chat("안녕하세요. 간단한 테스트입니다.");
      console.log("응답:", reply.slice(0, 100));

    } catch (err) {
      console.error("✗ 연결 실패:", err.message);
      console.error("  서버 실행 확인: ./kyle-claw start");
    }
  })();
}
