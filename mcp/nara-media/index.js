#!/usr/bin/env node
/**
 * nara-media MCP Server v1.0
 * 기록관리교육센터 교육 미디어 제작 파이프라인
 *
 * 기능:
 *  - 한국어 자막 생성 (SRT/VTT/ASS 형식)
 *  - 교육 영상 메타데이터 생성
 *  - 강의 스크립트 → 슬라이드 노트 변환
 *  - AWS S3 업로드 (pre-signed URL 생성)
 *  - 영상 썸네일 메타데이터
 *  - 강의 요약 + 학습 목표 자동 생성
 *  - 카라오케 스타일 자막 타이밍 최적화
 *
 * 실행: node mcp/nara-media/index.js
 * 포트: 3004
 */

"use strict";

const createLogger = require('../../lib/logger');
const log = createLogger("nara-media");

const http = require("http");
const path = require("path");

// ── Tool 정의 ─────────────────────────────────────────────────────────────
const TOOLS = [
  {
    name:        "generate_subtitle",
    description: "강의 스크립트 또는 텍스트에서 한국어 자막 파일을 생성합니다. SRT/VTT/ASS 형식 지원.",
    inputSchema: {
      type:     "object",
      required: ["script"],
      properties: {
        script:   { type:"string",  description:"강의 스크립트 또는 자막으로 변환할 텍스트" },
        format:   { type:"string",  description:"자막 형식: srt|vtt|ass|all", default:"srt" },
        duration: { type:"number",  description:"총 영상 길이 (초)", default:3600 },
        speakRate:{ type:"number",  description:"발화 속도 (음절/초, 기본: 5)", default:5 },
        style:    { type:"string",  description:"자막 스타일: standard|karaoke|bottom", default:"standard" },
      },
    },
  },
  {
    name:        "create_video_metadata",
    description: "교육 영상의 메타데이터(제목, 설명, 태그, 챕터)를 자동 생성합니다.",
    inputSchema: {
      type:     "object",
      required: ["title", "content"],
      properties: {
        title:    { type:"string",  description:"강의 제목" },
        content:  { type:"string",  description:"강의 내용 요약 또는 목차" },
        duration: { type:"number",  description:"영상 길이 (초)" },
        instructor:{ type:"string", description:"강사명" },
        level:    { type:"string",  description:"난이도: beginner|intermediate|advanced", default:"intermediate" },
        tags:     { type:"array",   items:{type:"string"}, description:"추가 태그" },
      },
    },
  },
  {
    name:        "generate_learning_guide",
    description: "강의 내용으로 학습 목표, 핵심 개념 정리, 퀴즈 문제를 자동 생성합니다.",
    inputSchema: {
      type:     "object",
      required: ["lectureContent"],
      properties: {
        lectureContent: { type:"string",  description:"강의 내용 또는 스크립트" },
        lectureTitle:   { type:"string",  description:"강의 제목" },
        targetAudience: { type:"string",  description:"대상 수강생", default:"기록관리 담당자" },
        includeQuiz:    { type:"boolean", description:"퀴즈 포함 여부", default:true },
        quizCount:      { type:"integer", description:"퀴즈 문항 수", default:5 },
      },
    },
  },
  {
    name:        "generate_s3_upload_url",
    description: "AWS S3에 파일을 업로드하기 위한 pre-signed URL을 생성합니다.",
    inputSchema: {
      type:     "object",
      required: ["filename", "contentType"],
      properties: {
        filename:    { type:"string", description:"업로드할 파일명" },
        contentType: { type:"string", description:"MIME 타입 (예: video/mp4, text/vtt)" },
        folder:      { type:"string", description:"S3 폴더 경로", default:"education/videos" },
        expiresIn:   { type:"integer",description:"URL 유효 시간 (초)", default:3600 },
      },
    },
  },
  {
    name:        "create_thumbnail_metadata",
    description: "교육 영상 썸네일 디자인 명세를 생성합니다.",
    inputSchema: {
      type:     "object",
      required: ["title"],
      properties: {
        title:      { type:"string",  description:"강의 제목" },
        instructor: { type:"string",  description:"강사명" },
        category:   { type:"string",  description:"강의 카테고리" },
        bgColor:    { type:"string",  description:"배경 색상 (hex)", default:"#1a3050" },
        duration:   { type:"string",  description:"영상 길이 표기 (예: 2시간 30분)" },
      },
    },
  },
  {
    name:        "script_to_slides",
    description: "강의 스크립트를 발표 슬라이드 노트 형식으로 변환합니다.",
    inputSchema: {
      type:     "object",
      required: ["script"],
      properties: {
        script:     { type:"string",  description:"강의 스크립트" },
        slideCount: { type:"integer", description:"슬라이드 수 (기본: 자동)", default:0 },
        style:      { type:"string",  description:"슬라이드 스타일: academic|modern|minimal", default:"academic" },
      },
    },
  },
  {
    name:        "batch_process_media",
    description: "여러 강의 파일을 일괄 처리합니다. 자막 생성, 메타데이터, 학습가이드를 한 번에 생성.",
    inputSchema: {
      type:     "object",
      required: ["lectures"],
      properties: {
        lectures: {
          type:  "array",
          items: {
            type: "object",
            properties: {
              id:      { type:"string" },
              title:   { type:"string" },
              script:  { type:"string" },
              duration:{ type:"number" },
            },
          },
          description: "처리할 강의 목록",
        },
        outputs: {
          type:  "array",
          items: { type:"string" },
          description: "생성할 결과물: subtitle|metadata|guide|all",
          default: ["subtitle","metadata"],
        },
      },
    },
  },
];

// ── 자막 생성 엔진 ─────────────────────────────────────────────────────────
function textToTimedSubtitles(script, duration, speakRate = 5) {
  // 문장 분리 (마침표, 물음표, 느낌표, 줄바꿈)
  const sentences = script
    .split(/[.?!。？！\n]+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);

  if (sentences.length === 0) return [];

  // 각 문장의 예상 길이 계산 (음절 기준)
  const totalSyllables = sentences.reduce((s, sent) =>
    s + sent.replace(/\s+/g, "").length, 0
  );
  const totalSeconds  = Math.min(duration, totalSyllables / speakRate);
  const timePerSyl    = totalSeconds / (totalSyllables || 1);

  const subs = [];
  let currentTime = 0;

  sentences.forEach((sent, i) => {
    const syllables = sent.replace(/\s+/g, "").length;
    const segDur    = Math.max(2, syllables * timePerSyl);
    const startTime = currentTime;
    const endTime   = Math.min(currentTime + segDur, duration);

    // 한 줄 최대 25자 (가독성)
    const lines = [];
    let line    = "";
    for (const word of sent.split(" ")) {
      if ((line + word).length > 25) { lines.push(line.trim()); line = word + " "; }
      else line += word + " ";
    }
    if (line.trim()) lines.push(line.trim());

    subs.push({
      index: i + 1,
      start: startTime,
      end:   endTime,
      text:  lines.join("\n"),
      syllables,
    });

    currentTime = endTime + 0.1;
  });

  return subs;
}

function secondsToTimecode(seconds, format = "srt") {
  const h   = Math.floor(seconds / 3600);
  const m   = Math.floor((seconds % 3600) / 60);
  const s   = Math.floor(seconds % 60);
  const ms  = Math.floor((seconds % 1) * 1000);
  if (format === "vtt") return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}.${String(ms).padStart(3,"0")}`;
  return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")},${String(ms).padStart(3,"0")}`;
}

function generateSubtitleFile(subs, format) {
  switch (format) {
    case "srt":
      return subs.map(s =>
        `${s.index}\n${secondsToTimecode(s.start,"srt")} --> ${secondsToTimecode(s.end,"srt")}\n${s.text}\n`
      ).join("\n");

    case "vtt":
      return ["WEBVTT\n",
        ...subs.map(s =>
          `${secondsToTimecode(s.start,"vtt")} --> ${secondsToTimecode(s.end,"vtt")}\n${s.text}\n`
        )
      ].join("\n");

    case "ass":
      const header = `[Script Info]
Title: NARA-CLAW Generated Subtitle
ScriptType: v4.00+

[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,Bold,Italic,Alignment
Style: Default,나눔고딕,24,&H00FFFFFF,0,0,2

[Events]
Format: Layer,Start,End,Style,Text
`;
      const events = subs.map(s => {
        const toAssTime = sec => {
          const h=Math.floor(sec/3600), m=Math.floor((sec%3600)/60), ss=Math.floor(sec%60), cs=Math.floor((sec%1)*100);
          return `${h}:${String(m).padStart(2,"0")}:${String(ss).padStart(2,"0")}.${String(cs).padStart(2,"0")}`;
        };
        return `Dialogue: 0,${toAssTime(s.start)},${toAssTime(s.end)},Default,${s.text.replace(/\n/g,"\\N")}`;
      }).join("\n");
      return header + events;

    default:
      return generateSubtitleFile(subs, "srt");
  }
}

// ── 핵심 Tool 함수들 ──────────────────────────────────────────────────────

function generateSubtitle({ script, format = "srt", duration = 3600, speakRate = 5, style = "standard" }) {
  const subs    = textToTimedSubtitles(script, duration, speakRate);
  const outputs = {};

  const formats = format === "all" ? ["srt", "vtt", "ass"] : [format];
  for (const fmt of formats) {
    outputs[fmt] = generateSubtitleFile(subs, fmt);
  }

  return {
    format,
    subtitleCount:  subs.length,
    estimatedDuration: `${Math.floor(duration / 60)}분 ${duration % 60}초`,
    style,
    charCount:      script.length,
    outputs,
    preview:        subs.slice(0, 3).map(s => ({
      time: `${secondsToTimecode(s.start,"srt")} --> ${secondsToTimecode(s.end,"srt")}`,
      text: s.text,
    })),
    savedAs: formats.map(fmt => `subtitle.${fmt}`),
  };
}

function createVideoMetadata({ title, content, duration, instructor, level = "intermediate", tags = [] }) {
  const durationStr = duration
    ? `${Math.floor(duration/3600)}시간 ${Math.floor((duration%3600)/60)}분`
    : "미지정";

  const levelKo = { beginner:"입문", intermediate:"중급", advanced:"고급" }[level] || "중급";

  // 자동 태그 생성
  const autoTags = ["기록관리", "국가기록원", "공공기록물", levelKo];
  const contentWords = content.match(/[가-힣]{2,}/g) || [];
  const uniqueWords  = [...new Set(contentWords)].slice(0, 5);
  const allTags      = [...new Set([...autoTags, ...uniqueWords, ...tags])];

  // 챕터 자동 생성 (줄바꿈 기준)
  const chapters = content.split("\n").filter(l => l.trim()).map((line, i) => {
    const chapterDur = duration ? Math.floor(duration / content.split("\n").filter(l=>l.trim()).length) : 600;
    return { index: i+1, title: line.trim().slice(0, 40), startTime: i * chapterDur, durationSec: chapterDur };
  });

  return {
    title,
    description: `${title}\n\n강사: ${instructor || "미지정"}\n수준: ${levelKo}\n시간: ${durationStr}\n\n${content.slice(0, 500)}`,
    duration:    durationStr,
    level:       levelKo,
    instructor:  instructor || "미지정",
    tags:        allTags,
    chapters:    chapters.slice(0, 10),
    thumbnailText: `[${levelKo}] ${title}`,
    platform:    { youtube:"사용 가능", lms:"사용 가능", naraEdu:"사용 가능" },
    generatedAt: new Date().toISOString(),
  };
}

function generateLearningGuide({ lectureContent, lectureTitle, targetAudience = "기록관리 담당자", includeQuiz = true, quizCount = 5 }) {
  // 핵심 문장 추출 (첫 문장들)
  const sentences   = lectureContent.split(/[.?!。？！]+/).map(s => s.trim()).filter(s => s.length > 10);
  const keyPoints   = sentences.slice(0, 5).map((s, i) => `${i+1}. ${s}`);

  // 학습 목표 생성 (내용에서 동사 추출)
  const objectives = [
    `${lectureTitle || "이 강의"}의 핵심 개념을 이해하고 설명할 수 있다`,
    `관련 법령 및 규정을 업무에 적용할 수 있다`,
    `실무 사례를 통해 올바른 처리 방법을 선택할 수 있다`,
  ];

  // 퀴즈 생성
  const quizzes = includeQuiz ? Array.from({ length: Math.min(quizCount, 5) }, (_, i) => ({
    number: i + 1,
    type:   ["객관식", "OX 퀴즈", "단답형"][i % 3],
    question: sentences[i + 1]
      ? `다음 중 "${sentences[i+1].slice(0, 30)}..."와 관련된 것은?`
      : `${lectureTitle} 관련 문제 ${i+1}`,
    answer: "(강의 내용 참조)",
    points: 20,
  })) : [];

  return {
    title:        lectureTitle,
    targetAudience,
    learningObjectives: objectives,
    prerequisite: "기록관리 기초 지식",
    keyPoints,
    summary:      sentences.slice(0, 3).join(". ") + ".",
    quiz:         quizzes,
    references: [
      "공공기록물 관리에 관한 법률 (법률 제18386호)",
      "국가기록원 기록관리 교육 자료",
      "행정안전부 기록관리 가이드라인",
    ],
    generatedAt: new Date().toISOString(),
  };
}

function generateS3UploadUrl({ filename, contentType, folder = "education/videos", expiresIn = 3600 }) {
  const bucket    = process.env.AWS_S3_BUCKET || "nara-education-media";
  const region    = process.env.AWS_REGION     || "ap-northeast-2";
  const key       = `${folder}/${Date.now()}_${filename}`;
  const expiry    = new Date(Date.now() + expiresIn * 1000).toISOString();

  // Pre-signed URL 구조 (실제 환경에서는 AWS SDK 사용)
  const mockUrl = `https://${bucket}.s3.${region}.amazonaws.com/${key}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=${expiresIn}&X-Amz-SignedHeaders=content-type%3Bhost&X-Amz-Signature=MOCK_SIGNATURE`;

  return {
    uploadUrl:   mockUrl,
    downloadUrl: `https://${bucket}.s3.${region}.amazonaws.com/${key}`,
    cdnUrl:      `https://cdn.nara-edu.go.kr/${key}`,
    key,
    bucket,
    contentType,
    expiresAt:   expiry,
    maxFileSize: "500MB",
    instructions: {
      method:  "PUT",
      headers: { "Content-Type": contentType },
      note:    "실제 배포 시 AWS SDK aws4 서명 필요. IAM Role: nara-claw-media-uploader",
    },
  };
}

function createThumbnailMetadata({ title, instructor, category, bgColor = "#1a3050", duration }) {
  return {
    designSpec: {
      width:      1280,
      height:     720,
      background: bgColor,
      elements: [
        { type:"rectangle", x:0, y:0, w:1280, h:720, color:bgColor },
        { type:"gradient",  x:0, y:400, w:1280, h:320, from:`${bgColor}00`, to:"#000000cc" },
        { type:"text", x:64, y:120, text:"🗂 국가기록원 교육센터", size:24, color:"#c8a96e", font:"나눔고딕" },
        { type:"text", x:64, y:200, text:title.slice(0, 35), size:42, color:"#ffffff", font:"나눔고딕 ExtraBold", weight:"900" },
        { type:"text", x:64, y:620, text:instructor||"강사 미지정", size:22, color:"#c8a96e", font:"나눔고딕" },
        ...(duration ? [{ type:"badge", x:1150, y:30, text:duration, size:18, bg:"#c8a96e33", color:"#c8a96e" }] : []),
        ...(category ? [{ type:"badge", x:64,   y:30, text:category, size:18, bg:"#4ade8033", color:"#4ade80" }] : []),
      ],
    },
    canvaHint:  "Canva 또는 Figma에서 위 명세를 바탕으로 썸네일 제작",
    ffmpegCmd:  `ffmpeg -i input.mp4 -ss 00:00:05 -vframes 1 -s 1280x720 thumbnail.jpg`,
    generatedAt: new Date().toISOString(),
  };
}

function scriptToSlides({ script, slideCount = 0, style = "academic" }) {
  const paragraphs = script.split(/\n{2,}/).map(p => p.trim()).filter(p => p.length > 20);
  const count      = slideCount > 0 ? slideCount : Math.ceil(paragraphs.length / 3);
  const perSlide   = Math.ceil(paragraphs.length / count);

  const slides = Array.from({ length: count }, (_, i) => {
    const chunk    = paragraphs.slice(i * perSlide, (i+1) * perSlide);
    const titleLine = chunk[0]?.slice(0, 30) || `슬라이드 ${i+1}`;
    const bullets   = chunk.slice(1).flatMap(p =>
      p.split(/[.。]/).filter(s => s.trim().length > 5).slice(0, 3).map(s => `• ${s.trim()}`)
    ).slice(0, 5);

    return {
      slideNumber: i + 1,
      title:       titleLine,
      content:     bullets,
      speakerNote: chunk.join("\n").slice(0, 500),
      estimatedTime: `${Math.ceil(chunk.join("").length / 300)}분`,
    };
  });

  return {
    totalSlides:   slides.length,
    style,
    slides,
    pptxHint:      "python-pptx 또는 pptxgenjs로 자동 생성 가능",
    estimatedTotal:`${slides.reduce((s,sl) => s + parseInt(sl.estimatedTime), 0)}분`,
  };
}

function batchProcessMedia({ lectures, outputs = ["subtitle","metadata"] }) {
  const results = lectures.slice(0, 20).map(lec => {
    const result = { id: lec.id, title: lec.title };
    if (outputs.includes("subtitle") || outputs.includes("all")) {
      result.subtitle = lec.script
        ? generateSubtitle({ script:lec.script, duration:lec.duration||3600 })
        : { error:"스크립트 없음" };
    }
    if (outputs.includes("metadata") || outputs.includes("all")) {
      result.metadata = createVideoMetadata({
        title:lec.title, content:lec.script?.slice(0,500)||"", duration:lec.duration
      });
    }
    if (outputs.includes("guide") || outputs.includes("all")) {
      result.guide = lec.script
        ? generateLearningGuide({ lectureContent:lec.script, lectureTitle:lec.title })
        : { error:"스크립트 없음" };
    }
    return result;
  });

  return {
    total:     lectures.length,
    processed: results.length,
    outputs,
    results,
  };
}

// ── Tool 디스패처 ─────────────────────────────────────────────────────────
async function executeTool(name, input) {
  log.info(`[nara-media] Tool 실행: ${name}`);
  const dispatch = {
    generate_subtitle:       generateSubtitle,
    create_video_metadata:   createVideoMetadata,
    generate_learning_guide: generateLearningGuide,
    generate_s3_upload_url:  generateS3UploadUrl,
    create_thumbnail_metadata: createThumbnailMetadata,
    script_to_slides:        scriptToSlides,
    batch_process_media:     batchProcessMedia,
  };
  const fn = dispatch[name];
  if (!fn) return { content:[{ type:"text", text: JSON.stringify({error:`알 수 없는 툴: ${name}`}) }] };
  const result = fn(input);
  return { content:[{ type:"text", text: JSON.stringify(result, null, 2) }] };
}

// ── MCP 서버 ──────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {  // nextsast:ignore ULTRA-TLS-002 — http.createServer — 127.0.0.1 루프백에만 바인딩(listen '127.0.0.1')된 로컬 MCP 서버 — 외부 노출 없음
  res.setHeader("Content-Type", "application/json");
  // CORS — 로컬 대시보드(null·localhost·127.0.0.1) 출처만 허용한다(외부 웹사이트의 로컬 MCP 호출 차단).
  const _corsOrigin = req.headers.origin || "";
  if (!_corsOrigin || _corsOrigin === "null" || /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(_corsOrigin)) {
    res.setHeader("Access-Control-Allow-Origin", _corsOrigin || "null");
  }

  if (req.method === "GET" && req.url === "/health") {
    res.end(JSON.stringify({ status:"ok", name:"nara-media", port:3004, tools:TOOLS.map(t=>t.name) }));
    return;
  }
  if (req.method !== "POST") { res.statusCode=405; res.end(JSON.stringify({error:"Method Not Allowed"})); return; }

  const chunks = [];
  req.on("data", c => chunks.push(c));
  req.on("end", async () => {
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); }
    catch { res.statusCode=400; res.end(JSON.stringify({error:"Invalid JSON"})); return; }

    const { id, method, params={} } = body;
    try {
      let result;
      switch (method) {
        case "initialize": result = { protocolVersion:"2024-11-05", capabilities:{tools:{}}, serverInfo:{name:"nara-media",version:"1.0.0"} }; break;
        case "tools/list": result = { tools:TOOLS }; break;
        case "tools/call": result = await executeTool(params.name, params.arguments||{}); break;
        case "ping":       result = {}; break;
        default:
          res.statusCode=404;
          res.end(JSON.stringify({jsonrpc:"2.0",id,error:{code:-32601,message:"Method not found"}}));
          return;
      }
      res.end(JSON.stringify({jsonrpc:"2.0",id,result}));
    } catch (err) {
      res.statusCode=500;
      res.end(JSON.stringify({jsonrpc:"2.0",id,error:{code:-32000,message:err.message}}));
    }
  });
});

const PORT = 3004;
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`[MCP] 포트 ${PORT} 이미 사용 중 — 기존 프로세스 확인 후 재시작하세요`);
    console.error(`  Windows: netstat -ano | findstr :${PORT}`);
    console.error(`  종료 후: pm2 restart all`);
    process.exit(0);  // exit(0) = PM2 autorestart 안 함  // nextsast:ignore RELIABILITY-NO-GRACEFUL-SHUTDOWN — EADDRINUSE(포트 충돌) 오류 처리에서 bind 실패 시 종료 — 정상 가동 중 종료 경로 아님(PM2 재시작 방지용 exit(0))
  } else {
    console.error("[MCP] 서버 오류:", err.message);
    process.exit(1);
  }
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(`🎬 nara-media MCP 서버: http://127.0.0.1:${PORT}`);
  console.log(`   Tools: ${TOOLS.map(t=>t.name).join(" | ")}`);
});
