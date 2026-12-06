#!/usr/bin/env node
"use strict";
const http = require("http");
const body = JSON.stringify({ events: [
  { id:"1", title:"한국전쟁 발발", date:"1950", archive:"NARA", importance:3 },
  { id:"2", title:"정전 협정",     date:"1953", archive:"TNA",  importance:3 },
  { id:"3", title:"기록관리법 제정", date:"1999", archive:"KNA", importance:2 },
  { id:"4", title:"전자정부법",     date:"2001", archive:"KNA", importance:2 },
], options: { title: "기록물 타임라인" } });
const req = http.request({
  hostname: "127.0.0.1", port: 18789, path: "/api/timeline", method: "POST",
  headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
}, (res) => {
  let data = "";
  res.on("data", c => data += c);
  res.on("end", () => {
    try {
      const r = JSON.parse(data);
      console.log(`\n[시계열 분석]\n`);
      console.log(`  이벤트: ${r.eventCount}건 | 기간: ${r.span}`);
      if (r.peaks && r.peaks.length > 0)
        console.log(`  피크 구간: ${r.peaks.map(p => p.year).join(", ")}`);
      if (r.gaps && r.gaps.length > 0) {
        console.log("\n  기록 공백:");
        r.gaps.forEach(g => console.log(`    [${g.severity}] ${g.from}~${g.to}: ${g.gapYears}년`));
      }
      if (r.annals) {
        console.log("\n  연보 (일부):");
        r.annals.split("\n").slice(0, 8).forEach(l => console.log("  " + l));
      }
      console.log();
    } catch { console.log(data); }
  });
});
req.on("error", () => console.error("[오류] 서버가 실행 중인지 확인하세요: kyle-claw.bat start"));
req.write(body);
req.end();
