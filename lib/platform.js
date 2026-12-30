/**
 * NARA-CLAW Platform Utilities v1.0
 *
 * Windows / macOS / Linux 모든 OS에서 동일하게 동작하는
 * 크로스 플랫폼 유틸리티 모음
 *
 * 사용:
 *   const P = require('./lib/platform');
 *   P.homeDir()              // 홈 디렉터리
 *   P.isWindows              // true/false
 *   P.path(dir, file)        // 안전한 경로 조합
 *   P.clearScreen()          // 터미널 클리어
 *   P.openBrowser(url)       // 기본 브라우저 열기
 *   P.openFile(filePath)     // 파일 탐색기로 열기
 */

"use strict";

const os      = require("os");
const path    = require("path");
const { execSync, spawn } = require("child_process");
const fs      = require("fs");

// ── OS 감지 ──────────────────────────────────────────────────────
const IS_WINDOWS = process.platform === "win32";
const IS_MACOS   = process.platform === "darwin";
const IS_LINUX   = process.platform === "linux";

/** 현재 플랫폼 이름 */
function platformName() {
  if (IS_WINDOWS) return "Windows";
  if (IS_MACOS)   return "macOS";
  if (IS_LINUX)   return "Linux";
  return process.platform;
}

// ── 경로 유틸리티 ────────────────────────────────────────────────

/** 홈 디렉터리 (Windows: %USERPROFILE%, Unix: $HOME) */
function homeDir() {
  return os.homedir();
}

/** 안전한 경로 조합 (플랫폼 구분자 자동 처리) */
function joinPath(...parts) {
  return path.join(...parts);
}

/** 절대 경로 변환 */
function resolvePath(...parts) {
  return path.resolve(...parts);
}

/** 경로에서 파일명만 추출 */
function basename(p, ext) { return path.basename(p, ext); }

/** 경로에서 디렉터리 부분 추출 */
function dirname(p) { return path.dirname(p); }

/** 파일 확장자 추출 (.hwpx 등) */
function extname(p) { return path.extname(p); }

/** ~ 를 실제 홈 디렉터리로 변환 */
function expandHome(p) {
  if (!p || !p.startsWith("~")) return p;
  return path.join(homeDir(), p.slice(1));
}

// ── 파일 시스템 ──────────────────────────────────────────────────

/** 디렉터리를 재귀적으로 생성 (없으면 생성, 있으면 무시) */
function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
  return dirPath;
}

/** 파일 존재 여부 */
function exists(filePath) {
  try { fs.accessSync(filePath); return true; } catch { return false; }
}

/** 임시 디렉터리 경로 */
function tempDir() {
  return os.tmpdir();
}

/** 임시 파일 경로 생성 */
function tempFile(prefix = "nara-claw", ext = ".tmp") {
  const rand = Math.random().toString(36).slice(2, 8);  // nextsast:ignore KR-GOV-KISA-2-09-RAND-001, ULTRA-CRYPTO-006 — 임시 파일 이름 접미사 난수 — 자격증명 아님
  return path.join(os.tmpdir(), `${prefix}-${Date.now()}-${rand}${ext}`);
}

// ── 터미널 / UI ──────────────────────────────────────────────────

/** 터미널 화면 지우기 */
function clearScreen() {
  process.stdout.write(IS_WINDOWS ? "\x1Bc" : "\x1B[2J\x1B[3J\x1B[H");
}

/** 색상 지원 여부 */
function supportsColor() {
  if (IS_WINDOWS) return process.env.ANSICON !== undefined || process.env.ConEmuANSI === "ON" || process.env.WT_SESSION !== undefined;
  return process.stdout.isTTY;
}

// ── 프로세스 ─────────────────────────────────────────────────────

/** 기본 웹 브라우저 열기 */
function openBrowser(url) {
  try {
    const cmd = IS_WINDOWS ? `start "" "${url}"` : IS_MACOS ? `open "${url}"` : `xdg-open "${url}"`;
    execSync(cmd, { stdio: "ignore" });
    return true;
  } catch { return false; }
}

/** 파일 탐색기로 파일 열기 */
function openFile(filePath) {
  try {
    const abs = path.resolve(filePath);
    const cmd = IS_WINDOWS ? `start "" "${abs}"` : IS_MACOS ? `open "${abs}"` : `xdg-open "${abs}"`;
    execSync(cmd, { stdio: "ignore" });
    return true;
  } catch { return false; }
}

/** Node.js 스크립트를 백그라운드로 실행 */
function spawnBackground(scriptPath, args = [], env = {}) {
  const opts = {
    detached: !IS_WINDOWS,
    stdio:    "ignore",
    env:      { ...process.env, ...env },
  };
  const child = spawn(process.execPath, [scriptPath, ...args], opts);
  if (!IS_WINDOWS) child.unref();
  return child.pid;
}

// ── 네트워크 ─────────────────────────────────────────────────────

/** 로컬호스트 주소 (IPv4) */
function localhost() { return "127.0.0.1"; }

/** 로컬 IP 주소 (LAN) */
function localIP() {
  const ifaces = os.networkInterfaces();
  for (const iface of Object.values(ifaces)) {
    for (const addr of iface) {
      if (addr.family === "IPv4" && !addr.internal) return addr.address;
    }
  }
  return "127.0.0.1";
}

// ── 시스템 정보 ──────────────────────────────────────────────────

/** CPU 코어 수 */
function cpuCount() { return os.cpus().length; }

/** 가용 메모리 (MB) */
function freeMemoryMB() { return Math.round(os.freemem() / 1024 / 1024); }

/** 전체 메모리 (MB) */
function totalMemoryMB() { return Math.round(os.totalmem() / 1024 / 1024); }

/** 사용자 이름 */
function username() {
  try {
    return IS_WINDOWS
      ? (process.env.USERNAME || process.env.USER || "user")
      : (os.userInfo().username || "user");
  } catch { return "user"; }
}

/** 시스템 요약 정보 */
function systemInfo() {
  return {
    platform:  platformName(),
    os:        `${os.type()} ${os.release()}`,
    arch:      os.arch(),
    node:      process.version,
    cpus:      cpuCount(),
    memoryMB:  totalMemoryMB(),
    freeMB:    freeMemoryMB(),
    hostname:  os.hostname(),
    username:  username(),
    tempDir:   tempDir(),
    homeDir:   homeDir(),
    cwd:       process.cwd(),
  };
}

// ── 타임스탬프 ───────────────────────────────────────────────────

/** ISO 타임스탬프 (로그용) */
function timestamp() {
  return new Date().toISOString();
}

/** 한국 시간 포맷 타임스탬프 */
function timestampKST() {
  return new Date().toLocaleString("ko-KR", {
    timeZone: "Asia/Seoul",
    year:"numeric", month:"2-digit", day:"2-digit",
    hour:"2-digit", minute:"2-digit", second:"2-digit",
    hour12: false,
  }).replace(/\. /g, "-").replace(/\./g, "").replace(" ", " ");
}

/** 경과 시간 포매터 */
function elapsed(ms) {
  if (ms < 1000)   return `${ms}ms`;
  if (ms < 60000)  return `${(ms/1000).toFixed(1)}s`;
  if (ms < 3600000)return `${Math.floor(ms/60000)}m ${Math.floor((ms%60000)/1000)}s`;
  return `${Math.floor(ms/3600000)}h ${Math.floor((ms%3600000)/60000)}m`;
}

// ── 오류 포매터 ───────────────────────────────────────────────────

/**
 * 상세 에러 정보 추출
 * @param {Error|unknown} err
 * @returns {{ message, code, stack, type }}
 */
function formatError(err) {
  if (!err) return { message:"알 수 없는 오류", code:null, stack:null, type:"Unknown" };
  if (typeof err === "string") return { message:err, code:null, stack:null, type:"String" };
  return {
    message: err.message || String(err),
    code:    err.code    || null,
    stack:   err.stack   || null,
    type:    err.constructor?.name || "Error",
    // 일반적인 에러 코드 한국어 설명
    description: describeErrorCode(err.code),
  };
}

function describeErrorCode(code) {
  const codes = {
    ENOENT:    "파일 또는 디렉터리를 찾을 수 없음",
    EACCES:    "권한 거부 — 관리자 권한으로 실행하거나 파일 권한을 확인하세요",
    EADDRINUSE:"포트가 이미 사용 중 — 다른 프로세스가 실행 중인지 확인하세요",
    ECONNREFUSED:"연결 거부 — 대상 서버가 실행 중인지 확인하세요",
    ETIMEDOUT: "연결 타임아웃 — 네트워크 또는 방화벽을 확인하세요",
    EPERM:     "권한 없음 — 관리자 권한이 필요합니다",
    EMFILE:    "열린 파일이 너무 많음 — ulimit 설정을 확인하세요",
    ENOTFOUND: "호스트를 찾을 수 없음 — DNS 또는 네트워크를 확인하세요",
    MODULE_NOT_FOUND: "모듈을 찾을 수 없음 — npm install을 실행하세요",
  };
  return codes[code] || null;
}

// ── Node.js 버전 확인 ────────────────────────────────────────────

/** Node.js 최소 버전 확인 */
function checkNodeVersion(minMajor = 22) {
  const major = parseInt(process.version.slice(1));
  if (major < minMajor) {
    throw new Error(
      `Node.js ${minMajor}+ 필요. 현재: ${process.version}\n` +
      `설치: https://nodejs.org/`
    );
  }
  return true;
}

// ── module.exports ───────────────────────────────────────────────
module.exports = {
  // OS 감지
  IS_WINDOWS, IS_MACOS, IS_LINUX,
  platformName,

  // 경로
  homeDir, joinPath, resolvePath,
  basename, dirname, extname, expandHome,

  // 파일 시스템
  ensureDir, exists, tempDir, tempFile,

  // 터미널
  clearScreen, supportsColor,

  // 브라우저/파일 열기
  openBrowser, openFile, spawnBackground,

  // 네트워크
  localhost, localIP,

  // 시스템 정보
  cpuCount, freeMemoryMB, totalMemoryMB,
  username, systemInfo,

  // 타임스탬프
  timestamp, timestampKST, elapsed,

  // 오류
  formatError, describeErrorCode,

  // 버전 검사
  checkNodeVersion,

  // 별칭
  path: joinPath,
};

// ── 직접 실행 시 시스템 정보 출력 ────────────────────────────────
if (require.main === module) {
  const info = systemInfo();
  console.log("\n🖥  NARA-CLAW 시스템 정보\n");
  Object.entries(info).forEach(([k, v]) => {
    console.log(`  ${k.padEnd(12)}: ${v}`);
  });
  console.log(`\n  타임스탬프 (UTC): ${timestamp()}`);
  console.log(`  타임스탬프 (KST): ${timestampKST()}`);
  console.log(`\n  플랫폼: ${platformName()} | 색상지원: ${supportsColor()}`);
  console.log(`  Node: ${process.version} | 최소요구: v22`);
  console.log();
}
