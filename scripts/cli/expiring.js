#!/usr/bin/env node
"use strict";
const http = require("http");
const days = process.argv[2] || "90";
http.get(`http://127.0.0.1:18789/api/records/expiring?days=${days}`, (res) => {
  let data = "";
  res.on("data", c => data += c);
  res.on("end", () => {
    try {
      const d = JSON.parse(data);
      console.log(`\n[만료 예정 기록물] ${days}일 이내: ${d.total}건\n`);
      if (!d.items || d.items.length === 0) {
        console.log("  만료 예정 기록물 없음\n");
        return;
      }
      d.items.forEach(r => {
        const icon = r.daysLeft <= 30 ? "[긴급]" : r.daysLeft <= 60 ? "[주의]" : "[예정]";
        console.log(`  ${icon} ${r.title}`);
        console.log(`         만료: ${r.expiryDate} (${r.daysLeft}일 남음)`);
        if (r.retention) console.log(`         보존기간: ${r.retention}`);
        console.log();
      });
    } catch { console.log(data); }
  });
}).on("error", () => console.error("[오류] 서버가 실행 중인지 확인하세요: kyle-claw.bat start"));
