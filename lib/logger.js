/**
 * NARA-CLAW Production Logger v2.0
 * Windows/macOS/Linux 크로스플랫폼 + 상세 에러 추적
 */
"use strict";
const fs   = require("fs");
const path = require("path");
const os   = require("os");

const IS_WINDOWS = process.platform === "win32";
const LOG_DIR    = path.join(__dirname, "..", "logs");
const MAX_SIZE_MB = 10;
const MAX_FILES   = 7;
const LOG_LEVEL   = (process.env.LOG_LEVEL || "info").toLowerCase();
const LEVELS      = { debug:0, info:1, warn:2, error:3, silent:99 };

const USE_COLOR = (() => {
  if (process.env.NO_COLOR) return false;
  if (IS_WINDOWS) return !!(process.env.ANSICON || process.env.ConEmuANSI === "ON" || process.env.WT_SESSION);
  return !!process.stdout.isTTY;
})();

const C = USE_COLOR ? {
  debug:"\x1b[2m", info:"\x1b[36m", warn:"\x1b[33m", error:"\x1b[31m",
  ok:"\x1b[32m", reset:"\x1b[0m", bold:"\x1b[1m", dim:"\x1b[2m",
} : { debug:"",info:"",warn:"",error:"",ok:"",reset:"",bold:"",dim:"" };

const ERROR_CODES = {
  ENOENT:"파일/디렉터리 없음", EACCES:"권한 거부", EADDRINUSE:"포트 사용 중",
  ECONNREFUSED:"연결 거부", ETIMEDOUT:"연결 타임아웃", EPERM:"권한 없음",
  EMFILE:"열린 파일 초과", ENOTFOUND:"호스트 없음",
  MODULE_NOT_FOUND:"모듈 없음 (npm install 실행)", ECONNRESET:"연결 재설정",
};

function describeError(err) {
  if (!err) return "알 수 없는 오류";
  const code = err.code || err.errno;
  const desc = code ? ERROR_CODES[code] : null;
  const msg  = err.message || String(err);
  return desc ? `${msg} [${code}: ${desc}]` : msg;
}

function getCallerInfo(depth = 3) {
  try {
    const lines = new Error().stack?.split("\n") || [];
    const line  = lines[depth] || "";
    const m = line.match(/\((.+):(\d+):\d+\)/) || line.match(/at (.+):(\d+):\d+/);
    if (m) return `${path.basename(m[1])}:${m[2]}`;
  } catch {}
  return null;
}

try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch {}

const streams = new Map();
function getStream(module) {
  const date = new Date().toISOString().slice(0, 10);
  const key  = `${module}-${date}`;
  if (streams.has(key)) return streams.get(key);
  for (const [k, s] of streams) {
    if (k.startsWith(module) && k !== key) { try{s.end();}catch{} streams.delete(k); }
  }
  try {
    const files = fs.readdirSync(LOG_DIR).filter(f => f.startsWith(module) && f.endsWith(".log")).sort().reverse();
    files.slice(MAX_FILES).forEach(f => { try{fs.unlinkSync(path.join(LOG_DIR, f));}catch{} });
  } catch {}
  const s = fs.createWriteStream(path.join(LOG_DIR, `${key}.log`), { flags:"a", encoding:"utf8" });
  s.on("error", e => process.stderr.write(`[logger] 파일 오류: ${e.message}\n`));
  streams.set(key, s); return s;
}

function getTimestamp() {
  try {
    return new Date().toLocaleString("ko-KR", {
      timeZone:"Asia/Seoul", year:"numeric", month:"2-digit", day:"2-digit",
      hour:"2-digit", minute:"2-digit", second:"2-digit", hour12:false,
    }).replace(/\. /g,"-").replace(/\./g,"").trim();
  } catch { return new Date().toISOString(); }
}

function writeLog(level, module, msg, data, caller) {
  if ((LEVELS[level]??99) < (LEVELS[LOG_LEVEL]??1)) return;
  const ts  = getTimestamp();
  const iso = new Date().toISOString();
  const col = C[level] || C.reset;
  let out = `${C.dim}${ts}${C.reset} ${col}${level.toUpperCase().padEnd(5)}${C.reset} ${C.bold}[${module}]${C.reset} ${msg}`;
  if (caller) out += ` ${C.dim}(${caller})${C.reset}`;
  if (data && Object.keys(data).length > 0) {
    const raw = JSON.stringify(data);
    out += raw.length <= 200 ? ` ${C.dim}${raw}${C.reset}` : `\n${C.dim}  ${JSON.stringify(data,null,2).split("\n").slice(0,6).join("\n  ")}${C.reset}`;
  }
  if (level==="error" && data?.stack) out += `\n${C.dim}  → ${data.stack.split("\n").slice(1,4).join("\n  → ")}${C.reset}`;
  (level==="error"||level==="warn" ? process.stderr : process.stdout).write(out + "\n");
  try {
    const s = getStream(module);
    s.write(JSON.stringify({ ts:iso, tsKST:ts, level, module, msg, ...(caller?{caller}:{}), ...(data&&Object.keys(data).length?{data}:{}) }) + "\n");
    const lf = path.join(LOG_DIR, `${module}-${iso.slice(0,10)}.log`);
    try { if(fs.statSync(lf).size > MAX_SIZE_MB*1024*1024){const a=lf.replace(".log",`-${Date.now()}.log`);fs.renameSync(lf,a);streams.delete(`${module}-${iso.slice(0,10)}`);} } catch {}
  } catch(e) { process.stderr.write(`[logger] 파일 쓰기 실패: ${e.message}\n`); }
}

function createLogger(module) {
  return {
    debug:   (msg, data={}) => writeLog("debug", module, msg, data),
    info:    (msg, data={}) => writeLog("info",  module, msg, data),
    warn:    (msg, data={}) => writeLog("warn",  module, msg, data),
    error:   (msg, err={}) => {
      const ed = err instanceof Error
        ? { message:err.message, code:err.code||null, description:err.code?ERROR_CODES[err.code]:null, type:err.constructor?.name||"Error", stack:err.stack||null, timestamp:new Date().toISOString() }
        : (typeof err==="object"?err:{detail:String(err)});
      writeLog("error", module, `${msg} — ${describeError(err)}`, ed, getCallerInfo(3));
    },
    ok:      (msg, data={}) => writeLog("info",  module, `✓ ${msg}`, data),
    request: (m, p, d={})  => writeLog("info",  module, `→ ${m} ${p}`, d),
    response:(s, p, ms=0)  => writeLog(s>=500?"error":s>=400?"warn":"info", module, `← ${s} ${p} (${ms}ms)`, {}),
    webhook: (ep, d={})    => writeLog("info",  module, `🔗 webhook ${ep}`, d),
    claude:  (d={})        => writeLog("info",  module, "🤖 Claude API", { model:d.model||"?", tokens:d.tokens||0, ms:d.duration?`${d.duration}ms`:"?", cached:d.cached||false }),
    mcp:     (s, t, d={}) => writeLog("debug", module, `🔧 MCP ${s}.${t}()`, d),
    telegram:(c, p="")     => writeLog("info",  module, `📱 Telegram → ${c}`, { preview:p.slice(0,60) }),
    cron:    (j, s="started") => writeLog("info", module, `⏰ Cron [${j}] ${s}`, { timestamp:new Date().toISOString() }),
    db:      (op, st, d={}) => writeLog("debug", module, `🗄 DB ${op}(${st})`, d),
    time:    (label) => {
      const start = Date.now(), startISO = new Date().toISOString();
      writeLog("debug", module, `⏱ START ${label}`, { startedAt:startISO });
      return { end: (ex={}) => { const ms=Date.now()-start; writeLog("debug",module,`⏱ END ${label} (${ms}ms)`,{...ex,durationMs:ms,startedAt:startISO}); return ms; } };
    },
    sysInfo: () => writeLog("info", module, "🖥 시스템 정보", {
      platform:process.platform, node:process.version, arch:process.arch,
      pid:process.pid, memMB:Math.round(process.memoryUsage().heapUsed/1024/1024),
      uptime:Math.round(process.uptime()),
    }),
  };
}

createLogger.middleware = function(moduleName="http") {
  const log = createLogger(moduleName);
  return (req, res, next) => {
    const start = Date.now(), ip = req.ip||req.socket?.remoteAddress||"?";
    log.request(req.method, req.path, { ip, ua:(req.headers["user-agent"]||"").slice(0,60)||undefined });
    const orig = res.end.bind(res);
    res.end = (...args) => { log.response(res.statusCode, req.path, Date.now()-start); return orig(...args); };
    next();
  };
};

function shutdown() { for(const[,s]of streams){try{s.end();}catch{}} streams.clear(); }
process.on("exit", shutdown);
process.on("SIGINT",  ()=>{shutdown();process.exit(0);});
process.on("SIGTERM", ()=>{shutdown();process.exit(0);});

const rootLog = createLogger("process");
process.on("uncaughtException", err => {
  // EPIPE: 파이프 깨짐 (stdout/stderr 닫힘) — 루프 방지를 위해 무시
  if (err.code === "EPIPE" || err.code === "ERR_STREAM_DESTROYED") return;
  // 다른 예외는 stderr에 직접 쓰기 (logger 루프 방지)
  try {
    const ts = new Date().toISOString();
    process.stderr.write(`${ts} FATAL [process] 미처리 예외: ${err.message}\n  ${err.stack?.split("\n")[1]||""}\n`);
    // 로그 파일에만 기록
    const s = getStream("process");
    s.write(JSON.stringify({ ts, level:"fatal", module:"process", msg:err.message, stack:err.stack }) + "\n");
  } catch {}
  setTimeout(() => process.exit(1), 1000);
});
process.on("unhandledRejection", reason => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  if (err.code === "EPIPE") return;
  try {
    const ts = new Date().toISOString();
    process.stderr.write(`${ts} WARN  [process] 미처리 Promise 거부: ${err.message}\n`);
    const s = getStream("process");
    s.write(JSON.stringify({ ts, level:"error", module:"process", msg:"미처리 Promise 거부", data:{ message:err.message } }) + "\n");
  } catch {}
});

module.exports = createLogger;
