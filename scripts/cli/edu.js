#!/usr/bin/env node
"use strict";
const http = require("http");
http.get("http://127.0.0.1:18789/api/education/stats?year=2026", (res) => {
  let data = "";
  res.on("data", c => data += c);
  res.on("end", () => {
    try {
      const d = JSON.parse(data);
      console.log("\n[2026년 교육 현황]\n");
      console.log(`  과정: ${d.totalCourses}개 (활성: ${d.activeCourses}개)`);
      console.log(`  수강생: ${d.totalEnrolled}명`);
      console.log(`  이수: ${d.totalComplete}명 (이수율: ${d.avgCompletion})`);
      if (d.byCategory) {
        console.log("\n  카테고리별:");
        Object.entries(d.byCategory).forEach(([cat, v]) => {
          console.log(`    ${cat}: ${v.count}과정 / ${v.enrolled}명`);
        });
      }
      if (d.courses && d.courses.length > 0) {
        console.log("\n  과정 목록:");
        d.courses.forEach(c => {
          const status = c.status === "active" ? "[진행중]" : c.status === "completed" ? "[완료]" : "[예정]";
          console.log(`    ${status} ${c.title} - ${c.enrolled}명 (${c.completionRate})`);
        });
      }
      console.log();
    } catch { console.log(data); }
  });
}).on("error", () => console.error("[오류] 서버가 실행 중인지 확인하세요: kyle-claw.bat start"));
