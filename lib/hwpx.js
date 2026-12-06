/**
 * NARA-CLAW HWPX Parser & Generator v1.0
 * 
 * HWPX(한글과컴퓨터 XML 포맷)를 읽고 생성합니다.
 * HWPX = ZIP 컨테이너 + XML 내부 구조
 *
 * 기능:
 *  parse(buffer)        - HWPX 버퍼 → 텍스트/메타데이터 추출
 *  generate(data)       - 데이터 → HWPX 버퍼 생성
 *  extractText(buffer)  - 텍스트만 빠르게 추출
 *  toMarkdown(buffer)   - HWPX → Markdown 변환
 *  createDocument(opts) - 공문서·이관대장 등 표준 서식 생성
 *
 * 의존성: 없음 (Node.js 내장 zlib 사용)
 *
 * 참고:
 *  - HWPX spec: https://github.com/hancom-io/hwpx-owpml-model
 *  - OOXML과 유사한 ZIP 기반 XML 포맷
 */

"use strict";

const zlib   = require("zlib");
const path   = require("path");
const crypto = require("crypto");

// ── ZIP 파서 (외부 의존성 없이 구현) ────────────────────────────────────
/**
 * ZIP 파일에서 파일 목록과 내용을 추출합니다.
 * @param {Buffer} buffer
 * @returns {Map<string, Buffer>}  filename → content
 */
function parseZip(buffer) {
  const files = new Map();
  let   pos   = 0;
  const view  = buffer;

  while (pos < buffer.length - 4) {
    // Local File Header signature: PK\x03\x04
    if (view[pos]!==0x50 || view[pos+1]!==0x4B || view[pos+2]!==0x03 || view[pos+3]!==0x04) {
      pos++;
      continue;
    }

    const compression = view.readUInt16LE(pos + 8);
    const compSize    = view.readUInt32LE(pos + 18);
    const uncompSize  = view.readUInt32LE(pos + 22);
    const nameLen     = view.readUInt16LE(pos + 26);
    const extraLen    = view.readUInt16LE(pos + 28);

    const nameStart   = pos + 30;
    const nameEnd     = nameStart + nameLen;
    const filename    = buffer.slice(nameStart, nameEnd).toString("utf8");
    const dataStart   = nameEnd + extraLen;
    const dataEnd     = dataStart + compSize;

    if (dataEnd > buffer.length) break;

    const compData = buffer.slice(dataStart, dataEnd);
    try {
      let content;
      if (compression === 0) {
        // Stored (no compression)
        content = compData;
      } else if (compression === 8) {
        // Deflate
        content = zlib.inflateRawSync(compData);
      } else {
        content = compData; // Unknown — return as-is
      }
      files.set(filename, content);
    } catch(e) {
      // ZIP 항목 디코드 실패 — raw 데이터로 저장
      if (process.env.LOG_LEVEL === "debug") process.stderr.write(`[${new Date().toISOString()}] [hwpx] ZIP 항목 디코드 실패 (${filename}): ${e.message}\n`);
      files.set(filename, compData);
    }

    pos = dataEnd;
  }

  return files;
}

/**
 * ZIP 파일 생성
 * @param {Map<string, Buffer|string>} files  filename → content
 * @returns {Buffer}
 */
function createZip(files) {
  const localHeaders  = [];
  const centralDirs   = [];
  let   offset        = 0;

  for (const [name, rawContent] of files) {
    const content  = Buffer.isBuffer(rawContent) ? rawContent : Buffer.from(rawContent, "utf8");
    const nameBytes = Buffer.from(name, "utf8");
    const crc32    = computeCRC32(content);
    const compData = zlib.deflateRawSync(content);
    const useDeflate = compData.length < content.length;
    const finalData  = useDeflate ? compData : content;

    // Local file header
    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034B50, 0);   // Signature
    localHeader.writeUInt16LE(20,    4);          // Version needed
    localHeader.writeUInt16LE(0,     6);          // Flags
    localHeader.writeUInt16LE(useDeflate ? 8 : 0, 8); // Compression
    localHeader.writeUInt16LE(0,    10);          // Mod time
    localHeader.writeUInt16LE(0,    12);          // Mod date
    localHeader.writeUInt32LE(crc32,  14);        // CRC-32
    localHeader.writeUInt32LE(finalData.length, 18); // Compressed size
    localHeader.writeUInt32LE(content.length,   22); // Uncompressed size
    localHeader.writeUInt16LE(nameBytes.length, 26); // Filename length
    localHeader.writeUInt16LE(0,    28);          // Extra field length
    nameBytes.copy(localHeader, 30);

    localHeaders.push(localHeader, finalData);

    // Central directory entry
    const centralDir = Buffer.alloc(46 + nameBytes.length);
    centralDir.writeUInt32LE(0x02014B50, 0);     // Signature
    centralDir.writeUInt16LE(20,   4);            // Version made by
    centralDir.writeUInt16LE(20,   6);            // Version needed
    centralDir.writeUInt16LE(0,    8);            // Flags
    centralDir.writeUInt16LE(useDeflate ? 8 : 0, 10);
    centralDir.writeUInt16LE(0,   12);            // Mod time
    centralDir.writeUInt16LE(0,   14);            // Mod date
    centralDir.writeUInt32LE(crc32, 16);
    centralDir.writeUInt32LE(finalData.length, 20);
    centralDir.writeUInt32LE(content.length,   24);
    centralDir.writeUInt16LE(nameBytes.length, 28);
    centralDir.writeUInt16LE(0,   30);            // Extra length
    centralDir.writeUInt16LE(0,   32);            // Comment length
    centralDir.writeUInt16LE(0,   34);            // Disk start
    centralDir.writeUInt16LE(0,   36);            // Int file attrs
    centralDir.writeUInt32LE(0,   38);            // Ext file attrs
    centralDir.writeUInt32LE(offset, 42);          // Local header offset
    nameBytes.copy(centralDir, 46);

    centralDirs.push(centralDir);
    offset += localHeader.length + finalData.length;
  }

  const centralDirData   = Buffer.concat(centralDirs);
  const endRecord        = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054B50, 0);  // EOCD signature
  endRecord.writeUInt16LE(0,          4);  // Disk number
  endRecord.writeUInt16LE(0,          6);  // Start disk
  endRecord.writeUInt16LE(centralDirs.length, 8);
  endRecord.writeUInt16LE(centralDirs.length, 10);
  endRecord.writeUInt32LE(centralDirData.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);          // Comment length

  return Buffer.concat([...localHeaders, centralDirData, endRecord]);
}

// CRC-32 구현
function computeCRC32(buf) {
  const table = makeCRC32Table();
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xFF];
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

let _crc32Table = null;
function makeCRC32Table() {
  if (_crc32Table) return _crc32Table;
  _crc32Table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    _crc32Table[i] = c;
  }
  return _crc32Table;
}

// ── XML 파서 (경량 구현) ────────────────────────────────────────────────
function parseXMLText(xml) {
  // 태그 제거 후 텍스트 추출
  return xml
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g,  "&").replace(/&lt;/g,   "<")
    .replace(/&gt;/g,   ">").replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n)))
    .replace(/\s+/g, " ")
    .trim();
}

function extractXMLAttr(xml, tag, attr) {
  const re  = new RegExp(`<${tag}[^>]*${attr}="([^"]*)"`, "i");
  const m   = xml.match(re);
  return m ? m[1] : "";
}

function extractXMLTag(xml, tag) {
  const re  = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi");
  const all = [];
  let   m;
  while ((m = re.exec(xml)) !== null) all.push(m[1]);
  return all;
}

// ── HWPX 구조 상수 ───────────────────────────────────────────────────────
const HWPX_MIME  = "application/hwp+zip";
const HWPX_FILES = {
  MIMETYPE:   "mimetype",
  CONTAINER:  "META-INF/container.xml",
  CONTENT:    "Contents/section0.xml",  // 본문
  HEADER:     "Contents/header.xml",    // 헤더
  SETTINGS:   "settings.xml",
  VERSION:    "version.xml",
};

// ── 파서 ─────────────────────────────────────────────────────────────────

/**
 * HWPX 버퍼를 파싱하여 텍스트와 메타데이터를 추출합니다.
 * @param {Buffer} buffer
 * @returns {{
 *   text: string,
 *   paragraphs: string[],
 *   metadata: object,
 *   sections: number,
 *   tables: object[],
 *   hash: string,
 *   fileSize: number
 * }}
 */
function parse(buffer) {
  const files = parseZip(buffer);

  // 모든 XML 파일 텍스트 추출
  let   allText    = "";
  const paragraphs = [];
  const tables     = [];
  let   sections   = 0;
  const metadata   = {};

  for (const [name, content] of files) {
    if (!name.endsWith(".xml")) continue;
    const xml = content.toString("utf8");

    // 헤더 메타데이터
    if (name.includes("header") || name === HWPX_FILES.HEADER) {
      metadata.author   = parseXMLText(extractXMLTag(xml, "ht:author")[0]    || "");
      metadata.lastSaved= parseXMLText(extractXMLTag(xml, "ht:lastSaved")[0]  || "");
      metadata.title    = parseXMLText(extractXMLTag(xml, "ht:title")[0]      || "");
      metadata.subject  = parseXMLText(extractXMLTag(xml, "ht:subject")[0]    || "");
      metadata.keywords = parseXMLText(extractXMLTag(xml, "ht:keyword")[0]    || "");
      metadata.company  = parseXMLText(extractXMLTag(xml, "ht:company")[0]    || "");
      continue;
    }

    // 본문 섹션
    if (name.startsWith("Contents/section")) {
      sections++;

      // 문단(paragraph) 추출
      const parasXML = extractXMLTag(xml, "hp:p");
      for (const paraXML of parasXML) {
        const text = parseXMLText(paraXML).trim();
        if (text.length > 0) {
          paragraphs.push(text);
          allText += text + "\n";
        }
      }

      // 표(table) 추출
      const tablesXML = extractXMLTag(xml, "hp:tbl");
      for (const tblXML of tablesXML) {
        const rows = extractXMLTag(tblXML, "hp:tr");
        const tableData = rows.map(row => {
          const cells = extractXMLTag(row, "hp:tc");
          return cells.map(cell => parseXMLText(cell).trim());
        });
        if (tableData.length > 0) tables.push({ rows: tableData.length, data: tableData });
      }
    }

    // version.xml
    if (name === HWPX_FILES.VERSION || name.includes("version")) {
      metadata.version = parseXMLText(xml).slice(0, 20);
    }
  }

  // 공문서 특수 필드 추출 (패턴 매칭)
  const docPatterns = {
    recipient:   /수\s*신[：:]\s*(.+)/,
    reference:   /참\s*조[：:]\s*(.+)/,
    subject:     /제\s*목[：:]\s*(.+)/,
    sender:      /발\s*신[：:]\s*(.+)/,
    date:        /\d{4}년\s*\d{1,2}월\s*\d{1,2}일/,
    documentNo:  /문서번호[：:]\s*(.+)/,
  };
  for (const [field, re] of Object.entries(docPatterns)) {
    const m = allText.match(re);
    if (m) metadata[field] = (m[1] || m[0]).trim().slice(0, 100);
  }

  return {
    text:      allText.trim(),
    paragraphs,
    tables,
    sections,
    metadata:  { ...metadata, extractedAt: new Date().toISOString() },
    hash:      crypto.createHash("sha256").update(buffer).digest("hex"),
    fileSize:  buffer.length,
    fileCount: files.size,
  };
}

/**
 * HWPX 버퍼에서 텍스트만 빠르게 추출합니다.
 * @param {Buffer} buffer
 * @returns {string}
 */
function extractText(buffer) {
  return parse(buffer).text;
}

/**
 * HWPX를 Markdown으로 변환합니다.
 * @param {Buffer} buffer
 * @returns {string}
 */
function toMarkdown(buffer) {
  const { paragraphs, tables, metadata } = parse(buffer);
  const lines = [];

  if (metadata.title) {
    lines.push(`# ${metadata.title}`, "");
  }
  if (metadata.author || metadata.lastSaved) {
    lines.push(`> 작성자: ${metadata.author || "미상"} | ${metadata.lastSaved || "날짜 미상"}`, "");
  }

  for (const para of paragraphs) {
    if (para.length === 0) continue;
    // 제목 패턴 감지 (짧고 마침표 없음)
    if (para.length < 40 && !para.endsWith(".") && !para.endsWith("。")) {
      lines.push(`## ${para}`);
    } else {
      lines.push(para);
    }
    lines.push("");
  }

  for (const table of tables) {
    if (table.data.length === 0) continue;
    const header = table.data[0];
    lines.push("| " + header.join(" | ") + " |");
    lines.push("| " + header.map(() => "---").join(" | ") + " |");
    for (const row of table.data.slice(1)) {
      lines.push("| " + row.join(" | ") + " |");
    }
    lines.push("");
  }

  return lines.join("\n");
}

// ── 생성기 ────────────────────────────────────────────────────────────────

/**
 * XML을 이스케이프합니다.
 */
function xmlEscape(str) {
  return String(str || "")
    .replace(/&/g,  "&amp;")
    .replace(/</g,  "&lt;")
    .replace(/>/g,  "&gt;")
    .replace(/"/g,  "&quot;")
    .replace(/'/g,  "&apos;");
}

/**
 * 문단 XML 생성
 */
function makeParagraphXML(text, style = "Normal") {
  return `<hp:p>
    <hp:pPr><hp:pStyle hp:val="${xmlEscape(style)}"/></hp:pPr>
    <hp:r><hp:rPr/><hp:t>${xmlEscape(text)}</hp:t></hp:r>
  </hp:p>`;
}

/**
 * 표 XML 생성
 */
function makeTableXML(rows) {
  const rowsXML = rows.map(row => {
    const cells = row.map(cell =>
      `<hp:tc><hp:tcPr/><hp:p><hp:r><hp:t>${xmlEscape(cell)}</hp:t></hp:r></hp:p></hp:tc>`
    ).join("\n        ");
    return `<hp:tr>${cells}</hp:tr>`;
  }).join("\n      ");
  return `<hp:tbl>\n      ${rowsXML}\n    </hp:tbl>`;
}

/**
 * HWPX 파일을 생성합니다.
 * @param {object} data
 * @param {string}   data.title         문서 제목
 * @param {string}   data.author        작성자
 * @param {string}   data.subject       주제
 * @param {string[]} data.paragraphs    문단 배열
 * @param {Array[]}  [data.tables]      표 데이터 (rows of cells)
 * @param {string}   [data.template]    서식 타입: official|transfer|certificate
 * @returns {Buffer}  HWPX 파일 버퍼
 */
function generate(data) {
  const { title="문서", author="작성자", subject="", paragraphs=[], tables=[] } = data;
  const now = new Date().toISOString().slice(0, 10);

  // mimetype (압축 없이 저장해야 함)
  const mimetype = HWPX_MIME;

  // META-INF/container.xml
  const containerXML = `<?xml version="1.0" encoding="UTF-8"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="Contents/header.xml" media-type="application/hwp+xml"/>
  </rootfiles>
</container>`;

  // version.xml
  const versionXML = `<?xml version="1.0" encoding="UTF-8"?>
<hpf:HWPFVersion xmlns:hpf="urn:hwpml:2012:hwp" major="5" minor="1" micro="0" buildNumber="0"/>`;

  // header.xml (메타데이터)
  const headerXML = `<?xml version="1.0" encoding="UTF-8"?>
<hh:head xmlns:hh="urn:hwpml:2012:head">
  <hh:docInfo>
    <hh:title>${xmlEscape(title)}</hh:title>
    <hh:subject>${xmlEscape(subject)}</hh:subject>
    <hh:author>${xmlEscape(author)}</hh:author>
    <hh:date>${now}</hh:date>
    <hh:lastSaved>${new Date().toISOString()}</hh:lastSaved>
    <hh:company>국가기록원 기록관리교육센터</hh:company>
    <hh:keywords>기록관리,국가기록원,NARA-CLAW</hh:keywords>
  </hh:docInfo>
</hh:head>`;

  // 본문 섹션 XML
  const bodyParagraphs = paragraphs
    .map(p => makeParagraphXML(p))
    .join("\n    ");
  const bodyTables = tables
    .map(t => makeTableXML(t))
    .join("\n    ");

  const sectionXML = `<?xml version="1.0" encoding="UTF-8"?>
<hs:sec xmlns:hs="urn:hwpml:2012:section" xmlns:hp="urn:hwpml:2012:paragraph">
  <hp:body>
    ${bodyParagraphs}
    ${bodyTables}
  </hp:body>
</hs:sec>`;

  // ZIP 빌드
  const files = new Map([
    [HWPX_FILES.MIMETYPE,   Buffer.from(mimetype, "ascii")],
    [HWPX_FILES.CONTAINER,  Buffer.from(containerXML, "utf8")],
    [HWPX_FILES.VERSION,    Buffer.from(versionXML,   "utf8")],
    [HWPX_FILES.HEADER,     Buffer.from(headerXML,    "utf8")],
    [HWPX_FILES.CONTENT,    Buffer.from(sectionXML,   "utf8")],
  ]);

  return createZip(files);
}

// ── 표준 서식 생성기 ─────────────────────────────────────────────────────

/**
 * 표준 공문서를 생성합니다.
 * @param {object} opts
 * @param {string} opts.recipient     수신자
 * @param {string} opts.sender        발신자
 * @param {string} opts.subject       제목
 * @param {string} opts.body          본문
 * @param {string} [opts.reference]   참조
 * @param {string} [opts.attachments] 붙임
 * @returns {Buffer}
 */
function createOfficialDocument(opts) {
  const {
    recipient = "", sender = "국가기록원 기록관리교육센터",
    subject = "", body = "", reference = "", attachments = "",
  } = opts;
  const date = new Date().toLocaleDateString("ko-KR", {
    year:"numeric", month:"long", day:"numeric"
  });

  const paragraphs = [
    `수신: ${recipient}`,
    reference ? `참조: ${reference}` : "",
    `제목: ${subject}`,
    "",
    body,
    "",
    attachments ? `붙임: ${attachments}` : "",
    "",
    `${date}`,
    "",
    sender,
  ].filter(p => p !== undefined && p !== null);

  return generate({ title: subject, author: sender, subject, paragraphs });
}

/**
 * 기록물 이관 대장을 생성합니다.
 * @param {object[]} records  기록물 배열
 * @param {object}   opts
 * @returns {Buffer}
 */
function createTransferLedger(records, opts = {}) {
  const { title = "기록물 이관 대장", author = "기록관리교육센터" } = opts;
  const date = new Date().toLocaleDateString("ko-KR");

  const headerRow  = ["번호", "기록물명", "생산년도", "보존기간", "유형", "공개여부", "관리번호"];
  const tableRows  = records.map((r, i) => [
    String(i + 1),
    r.title       || "",
    r.year        || "",
    r.retention   || "",
    r.type        || "",
    r.disclosure  || "공개",
    r.recordNo    || "",
  ]);

  return generate({
    title,
    author,
    paragraphs: [
      title,
      `이관일: ${date}`,
      `이관 기관: ${opts.fromOrg || "처리과"}  →  ${opts.toOrg || "기록관"}`,
      `총 건수: ${records.length}건`,
    ],
    tables: [[headerRow, ...tableRows]],
  });
}

/**
 * 교육 수료증을 생성합니다.
 * @param {object} student
 * @returns {Buffer}
 */
function createCertificate(student) {
  const {
    name = "", org = "", course = "", period = "",
    hours = "", certNo = `NARA-${Date.now().toString(36).toUpperCase()}`,
  } = student;
  const issueDate = new Date().toLocaleDateString("ko-KR");

  return generate({
    title:  "교육 수료증",
    author: "국가기록원 기록관리교육센터장",
    paragraphs: [
      "수 료 증",
      "",
      `수료증 번호: ${certNo}`,
      `성      명: ${name}`,
      `소      속: ${org}`,
      `과 정 명: ${course}`,
      `교육기간: ${period}`,
      `이수시간: ${hours}`,
      "",
      "위와 같이 교육을 이수하였음을 증명합니다.",
      "",
      issueDate,
      "",
      "국가기록원 기록관리교육센터장",
    ],
  });
}

/**
 * 보존기간 만료 통보서를 생성합니다.
 * @param {object[]} records
 * @param {object}   opts
 * @returns {Buffer}
 */
function createRetentionNotice(records, opts = {}) {
  const date = new Date().toLocaleDateString("ko-KR");
  const headerRow = ["기록물명", "관리번호", "보존기간", "만료일", "처리방법"];
  const tableRows = records.map(r => [
    r.title || "", r.recordNo || "", r.retention || "",
    r.expiryDate || "", r.action || "폐기심의",
  ]);

  return generate({
    title:  "보존기간 만료 기록물 처리 통보",
    author: opts.author || "기록관리교육센터",
    paragraphs: [
      "보존기간 만료 기록물 처리 통보",
      "",
      `통보일: ${date}`,
      `대상 기록물: ${records.length}건`,
      "",
      "붙임: 만료 기록물 목록 1부. 끝.",
    ],
    tables: [[headerRow, ...tableRows]],
  });
}

// ── SHA-256 무결성 검증 ───────────────────────────────────────────────────

/**
 * HWPX 파일의 SHA-256 해시를 계산합니다.
 * @param {Buffer} buffer
 * @returns {string}
 */
function computeHash(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * HWPX 파일 무결성을 검증합니다.
 * @param {Buffer} buffer
 * @param {string} expectedHash
 * @returns {{ valid: boolean, hash: string }}
 */
function verifyIntegrity(buffer, expectedHash) {
  const hash  = computeHash(buffer);
  return { valid: hash === expectedHash, hash };
}

// ── 공개 API ─────────────────────────────────────────────────────────────
module.exports = {
  // 파싱
  parse,
  extractText,
  toMarkdown,

  // 생성
  generate,
  createOfficialDocument,
  createTransferLedger,
  createCertificate,
  createRetentionNotice,

  // 유틸
  computeHash,
  verifyIntegrity,

  // 내부 유틸 (테스트용)
  _parseZip:  parseZip,
  _createZip: createZip,
  _parseXMLText: parseXMLText,
};

// ── 직접 실행 시 테스트 ──────────────────────────────────────────────────
if (require.main === module) {
  console.log("🦞 NARA-CLAW HWPX Library — 기능 테스트\n");

  // 1. 공문서 생성 테스트
  console.log("1. 공문서 생성...");
  const doc = createOfficialDocument({
    recipient:   "행정안전부장관",
    sender:      "국가기록원 기록관리교육센터장",
    subject:     "2026년 기록관리 교육과정 운영 계획 보고",
    body:        "2026년 기록관리 교육과정 운영 계획을 다음과 같이 보고합니다.\n1. 기록관리 기초과정 2회 운영 예정\n2. 수강 인원: 총 200명\n3. 교육 기간: 2026년 3월 ~ 11월",
    attachments: "교육과정 운영 계획서 1부",
  });
  console.log(`   생성됨: ${doc.length.toLocaleString()} bytes`);

  // 2. 파싱 테스트
  console.log("2. 파싱 테스트...");
  const parsed = parse(doc);
  console.log(`   추출 텍스트: ${parsed.text.length}자`);
  console.log(`   단락 수: ${parsed.paragraphs.length}개`);
  console.log(`   해시: ${parsed.hash.slice(0, 16)}...`);

  // 3. 이관 대장 생성
  console.log("3. 이관 대장 생성...");
  const ledger = createTransferLedger([
    { title:"교육과정 기획서_2026", year:"2026", retention:"5년",  type:"공문서", disclosure:"공개",    recordNo:"교육-2026-001" },
    { title:"행정박물_001",         year:"2025", retention:"영구",  type:"행정박물",disclosure:"부분공개",recordNo:"박물-2025-001" },
    { title:"강사 채용 서류",       year:"2026", retention:"10년", type:"인사기록",disclosure:"비공개", recordNo:"인사-2026-001" },
  ]);
  console.log(`   생성됨: ${ledger.length.toLocaleString()} bytes`);

  // 4. 수료증 생성
  console.log("4. 수료증 생성...");
  const cert = createCertificate({
    name: "홍길동", org: "행정안전부", course: "기록관리 기초과정",
    period: "2026.03.10 ~ 2026.03.11", hours: "16시간",
  });
  console.log(`   생성됨: ${cert.length.toLocaleString()} bytes`);

  // 5. Markdown 변환
  console.log("5. Markdown 변환...");
  const md = toMarkdown(doc);
  console.log(`   변환됨: ${md.length}자`);
  console.log(`   미리보기: ${md.slice(0, 80).replace(/\n/g,"↵")}...`);

  // 6. 무결성 검증
  console.log("6. 무결성 검증...");
  const hash    = computeHash(doc);
  const result  = verifyIntegrity(doc, hash);
  console.log(`   해시: ${hash.slice(0, 32)}...`);
  console.log(`   검증: ${result.valid ? "✓ 유효" : "✗ 실패"}`);

  console.log("\n✓ 모든 테스트 완료 — Soli Deo Gloria 🙏");
}
