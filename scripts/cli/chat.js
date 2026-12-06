#!/usr/bin/env node
"use strict";
const http = require("http");
const msg  = process.argv.slice(2).join(" ");
if (!msg) { console.error("사용법: node chat.js <메시지>"); process.exit(1); }

const body = JSON.stringify({ message: msg });
const req  = http.request({
  hostname: "127.0.0.1", port: 18789, path: "/api/chat", method: "POST",
  headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
}, (res) => {
  let data = "";
  res.on("data", c => data += c);
  res.on("end", () => {
    try { const x = JSON.parse(data); console.log(x.reply || x.error || data); }
    catch { console.log(data); }
  });
});
req.on("error", () => console.error("[오류] 서버가 실행 중인지 확인하세요: kyle-claw.bat start"));
req.write(body);
req.end();
