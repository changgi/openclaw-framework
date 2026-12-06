#!/usr/bin/env node
"use strict";
const http = require("http");
const q    = process.argv.slice(2).join(" ") || "한국전쟁 포로 기록";
const body = JSON.stringify({ query: q, topK: 5 });
const req  = http.request({
  hostname: "127.0.0.1", port: 18789, path: "/api/search/hybrid", method: "POST",
  headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
}, (res) => {
  let data = "";
  res.on("data", c => data += c);
  res.on("end", () => {
    try {
      const r = JSON.parse(data);
      console.log(`\n검색결과: ${r.totalFound}건 (${r.searchTimeMs}ms) [${r.method}]\n`);
      (r.results || []).slice(0, 5).forEach((item, i) => {
        console.log(`  ${i+1}. [${item.archive}] ${item.title}`);
        if (item.dates) console.log(`     날짜: ${item.dates}`);
        if (item.description) console.log(`     ${item.description.slice(0, 80)}...`);
      });
    } catch { console.log(data); }
  });
});
req.on("error", () => console.error("[오류] 서버가 실행 중인지 확인하세요: kyle-claw.bat start"));
req.write(body);
req.end();
