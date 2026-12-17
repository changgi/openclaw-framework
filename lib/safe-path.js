"use strict";
/**
 * lib/safe-path.js — 사용자가 준 파일 이름을 안전하게 경로로 바꾼다
 *
 * /api/workspace/:file 처럼 요청에서 온 이름을 그대로 path.join 하면
 * `../../config.json` 같은 값으로 작업 폴더를 벗어나 다른 파일을 읽거나 덮어쓸 수 있다
 * (CWE-22 경로 순회 · 코드 디렉터리로 쓰면 원격 코드 실행).
 * 이름 규칙(allowlist)과 최종 경로가 기준 폴더 안인지 두 번 확인한다.
 */
const path = require("node:path");

// 한글·영문·숫자로 시작하고, 그 뒤로 한글·영문·숫자·점·밑줄·하이픈만 — 구분자(/, \)와 상위 이동(..)이 들어올 수 없다
const SAFE_NAME = /^[A-Za-z0-9가-힣][A-Za-z0-9가-힣._-]{0,63}$/;

class UnsafePathError extends Error {
  constructor(message) {
    super(message);
    this.name = "UnsafePathError";
    this.code = "EUNSAFEPATH";
    this.status = 400;
  }
}

/**
 * 파일 이름 하나를 검사해 돌려준다.
 * @param {string} name 요청에서 온 이름
 * @param {{exts?: string[], allowBare?: boolean}} [opts] 허용 확장자(기본 .md), 확장자 없는 이름 허용
 * @returns {string} 정규화된 이름
 */
function safeName(name, opts = {}) {
  const exts = opts.exts || [".md"];
  const allowBare = opts.allowBare === true;
  const raw = String(name ?? "").trim();
  if (!raw) throw new UnsafePathError("파일 이름이 비었습니다");
  if (raw.includes("..") || raw.includes("/") || raw.includes("\\") || raw.includes("\0")) {
    throw new UnsafePathError("허용되지 않은 파일 이름입니다");
  }
  if (!SAFE_NAME.test(raw)) throw new UnsafePathError("허용되지 않은 파일 이름입니다");
  const ext = path.extname(raw).toLowerCase();
  if (exts.length) {
    if (!ext && allowBare) return raw;
    if (!exts.includes(ext)) {
      throw new UnsafePathError(`허용되지 않은 확장자입니다 (${exts.join(", ")})`);
    }
  }
  return raw;
}

/**
 * 기준 폴더 안의 파일 경로를 만든다. 두 겹으로 확인한다.
 * @param {string} baseDir 기준 폴더
 * @param {string} name 요청에서 온 이름
 * @param {{exts?: string[], allowBare?: boolean}} [opts]
 * @returns {string} 절대 경로
 */
function safeJoinWithin(baseDir, name, opts) {
  const base = path.resolve(baseDir);
  const clean = safeName(name, opts);
  const full = path.resolve(base, clean);
  const rel = path.relative(base, full);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new UnsafePathError("기준 폴더를 벗어난 경로입니다");
  }
  return full;
}

/**
 * 정적 제공해도 되는 파일 이름인지 — 프로젝트 폴더 전체를 express.static 으로 열면
 * config.json(토큰·API 키)·sessions/·logs/ 까지 내려간다.
 */
const PUBLIC_FILES = new Set(["dashboard.html", "favicon.ico"]);
function isPublicFile(name) {
  return PUBLIC_FILES.has(String(name ?? "").toLowerCase());
}

module.exports = { safeName, safeJoinWithin, isPublicFile, PUBLIC_FILES, UnsafePathError };
