#!/usr/bin/env node
"use strict";
const http = require("http");

function check(port, label) {
  return new Promise(resolve => {
    const req = http.request({ hostname:"127.0.0.1", port, path:"/health", method:"GET" }, (res) => {
      resolve({ label, port, online: res.statusCode === 200 });
    });
    req.setTimeout(2000, () => { req.destroy(); resolve({ label, port, online: false }); });
    req.on("error", () => resolve({ label, port, online: false }));
    req.end();
  });
}

(async () => {
  console.log("\n[NARA-CLAW 서비스 상태]\n");
  const checks = [
    check(18789, "Gateway"),
    check(3001,  "MCP nara-excavation"),
    check(3002,  "MCP nara-vision"),
    check(3003,  "MCP nara-search"),
    check(3004,  "MCP nara-media"),
    check(3005,  "MCP nara-data"),
  ];
  const results = await Promise.all(checks);
  results.forEach(r => {
    const icon   = r.online ? "[ONLINE]  " : "[OFFLINE] ";
    const detail = r.online ? `http://127.0.0.1:${r.port}` : "시작 필요";
    console.log(`  ${icon} ${r.label.padEnd(22)} :${r.port}  ${detail}`);
  });
  const online = results.filter(r => r.online).length;
  console.log(`\n  전체: ${results.length}개 | 온라인: ${online}개 | 오프라인: ${results.length - online}개`);
  if (online === 0) {
    console.log("\n  서비스 시작: kyle-claw.bat start");
  } else if (online < results.length) {
    console.log("\n  일부 서비스 오프라인. 재시작: kyle-claw.bat restart");
  }
  console.log();
})();
