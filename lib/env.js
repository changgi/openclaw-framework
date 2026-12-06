/**
 * NARA-CLAW 환경변수 로더
 * 우선순위: process.env > .env 파일 > config.json
 */

"use strict";

const fs   = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");

/** .env 파일 파싱 (dotenv 없이) */
function parseDotEnv(content) {
  const env = {};
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq  = trimmed.indexOf("=");
    if (eq < 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let   val = trimmed.slice(eq + 1).trim();
    // 따옴표 제거
    if ((val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    env[key] = val;
  }
  return env;
}

/** .env 파일 로드 */
function loadDotEnv() {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return {};
  try {
    return parseDotEnv(fs.readFileSync(envPath, "utf8"));
  } catch(e) {
    process.stderr.write(`[${new Date().toISOString()}] [env] .env 파싱 오류: ${e.message}\n`);
    return {};
  }
}

/** config.json 로드 */
function loadConfigJson() {
  const cfgPath = path.join(ROOT, "config.json");
  if (!fs.existsSync(cfgPath)) return {};
  try {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    // config.json → 환경변수 매핑
    return {
      ANTHROPIC_API_KEY:  cfg.anthropic?.apiKey,
      ANTHROPIC_MODEL:    cfg.anthropic?.model,
      TELEGRAM_BOT_TOKEN: cfg.telegram?.token,
      TELEGRAM_CHAT_ID:   String(cfg.telegram?.chatId || ""),
      NARA_HOOK_TOKEN:    cfg.webhook?.token,
      NARA_GATEWAY_PORT:  String(cfg.server?.port || 18789),
      AWS_S3_BUCKET:      cfg.aws?.bucket,
      AWS_REGION:         cfg.aws?.region,
      DPLA_API_KEY:       cfg.dpla?.apiKey,
      LOG_LEVEL:          cfg.log?.level,
    };
  } catch(e) {
    process.stderr.write(`[${new Date().toISOString()}] [env] config.json 파싱 오류: ${e.message}\n`);
    return {};
  }
}

/**
 * 통합 설정 객체를 반환합니다.
 * 우선순위: process.env > .env > config.json
 */
function getConfig() {
  const dotEnv    = loadDotEnv();
  const cfgJson   = loadConfigJson();

  const merged = {
    ...cfgJson,
    ...dotEnv,
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        k.startsWith("ANTHROPIC_") || k.startsWith("TELEGRAM_") ||
        k.startsWith("NARA_")      || k.startsWith("AWS_")      ||
        k.startsWith("DPLA_")      || k === "LOG_LEVEL" || k === "NODE_ENV" || k === "TZ"
      )
    ),
  };

  return {
    anthropic: {
      apiKey: merged.ANTHROPIC_API_KEY || "",
      model:  merged.ANTHROPIC_MODEL   || "claude-sonnet-4-6",
    },
    telegram: {
      token:  merged.TELEGRAM_BOT_TOKEN || "",
      chatId: merged.TELEGRAM_CHAT_ID   || "",
    },
    webhook: {
      token:   merged.NARA_HOOK_TOKEN || "",
      enabled: true,
    },
    server: {
      port: parseInt(merged.NARA_GATEWAY_PORT || "18789"),
    },
    aws: {
      bucket: merged.AWS_S3_BUCKET || "nara-education-media",
      region: merged.AWS_REGION    || "ap-northeast-2",
    },
    dpla: {
      apiKey: merged.DPLA_API_KEY || "",
    },
    log: {
      level: merged.LOG_LEVEL || "info",
    },
    _source: {
      dotEnvLoaded:   fs.existsSync(path.join(ROOT, ".env")),
      configJsonLoaded: fs.existsSync(path.join(ROOT, "config.json")),
    },
  };
}

module.exports = { getConfig, loadDotEnv, loadConfigJson };
