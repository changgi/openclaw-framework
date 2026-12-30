/**
 * NARA-CLAW Database Engine v1.0
 *
 * 외부 DB 의존성 ZERO — 순수 Node.js JSON 기반
 * WAL (Write-Ahead Log) 패턴으로 데이터 무결성 보장
 *
 * 스키마:
 *   - courses        교육과정
 *   - enrollments    수강 신청
 *   - completions    이수 완료
 *   - records        기록물
 *   - transfers      이관 현황
 *   - certificates   수료증 발급 대장
 *   - timeline_events 시계열 이벤트
 *
 * 실제 배포 시 PostgreSQL/SQLite 교체 가능 (동일 인터페이스)
 */

"use strict";

const fs   = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = path.join(__dirname, "..", "data");
const WAL_DIR  = path.join(DATA_DIR, "wal");

// ── 초기화 ─────────────────────────────────────────────────────
function ensureDirs() {
  [DATA_DIR, WAL_DIR].forEach(d => fs.mkdirSync(d, { recursive: true }));
}

// ── JSON 스토어 ────────────────────────────────────────────────
class JSONStore {
  constructor(name) {
    ensureDirs();
    this.name    = name;
    this.path    = path.join(DATA_DIR, `${name}.json`);
    this.walPath = path.join(WAL_DIR,  `${name}.wal`);
    this._data   = null;
  }

  _load() {
    if (this._data) return this._data;
    try {
      this._data = JSON.parse(fs.readFileSync(this.path, "utf8"));
    } catch (e) {
      this._data = { rows: [], meta: { created: new Date().toISOString(), count: 0 } };
      if (e.code !== "ENOENT") {
        process.stderr.write(`[${new Date().toISOString()}] [db:${this.name}] 파일 로드 실패: ${e.message} (${e.code || "?"})
`);
      }
      this._save();
    }
    return this._data;
  }

  _save() {
    const tmp = this.path + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this._data, null, 2), "utf8");
    fs.renameSync(tmp, this.path);
    return this;
  }

  _walAppend(op, row) {
    const entry = JSON.stringify({ ts: Date.now(), op, row }) + "\n";
    fs.appendFileSync(this.walPath, entry, "utf8");
  }

  // ── CRUD ──
  insert(row) {
    const d = this._load();
    const newRow = {
      ...row,
      _id:        row._id || crypto.randomBytes(8).toString("hex"),
      _createdAt: new Date().toISOString(),
      _updatedAt: new Date().toISOString(),
    };
    d.rows.push(newRow);
    d.meta.count = d.rows.length;
    this._walAppend("INSERT", newRow);
    this._save();
    return newRow;
  }

  find(predicate = () => true) {
    return this._load().rows.filter(predicate);
  }

  findOne(predicate) {
    return this._load().rows.find(predicate) || null;
  }

  findById(id) {
    return this.findOne(r => r._id === id);
  }

  update(predicate, patch) {
    const d    = this._load();
    let   count = 0;
    d.rows = d.rows.map(r => {
      if (!predicate(r)) return r;
      const updated = { ...r, ...patch, _id: r._id, _createdAt: r._createdAt, _updatedAt: new Date().toISOString() };
      this._walAppend("UPDATE", updated);
      count++;
      return updated;
    });
    if (count > 0) this._save();
    return count;
  }

  delete(predicate) {
    const d    = this._load();
    const before = d.rows.length;
    d.rows = d.rows.filter(r => {
      if (predicate(r)) { this._walAppend("DELETE", r); return false; }
      return true;
    });
    const deleted = before - d.rows.length;
    d.meta.count  = d.rows.length;
    if (deleted > 0) this._save();
    return deleted;
  }

  count(predicate = () => true) {
    return this.find(predicate).length;
  }

  // ── 집계 ──
  aggregate(field, predicate = () => true) {
    const rows  = this.find(predicate);
    const vals  = rows.map(r => parseFloat(r[field])).filter(v => !isNaN(v));
    if (vals.length === 0) return { count: 0, sum: 0, avg: 0, min: 0, max: 0 };
    return {
      count: vals.length,
      sum:   vals.reduce((s, v) => s + v, 0),
      avg:   vals.reduce((s, v) => s + v, 0) / vals.length,
      min:   Math.min(...vals),
      max:   Math.max(...vals),
    };
  }

  groupBy(field, predicate = () => true) {
    const rows   = this.find(predicate);
    const groups = {};
    for (const r of rows) {
      const key = r[field] || "unknown";
      (groups[key] = groups[key] || []).push(r);
    }
    return groups;
  }

  // 전체 데이터
  all() { return [...this._load().rows]; }
  clear() { this._data = { rows: [], meta: { created: new Date().toISOString(), count: 0 } }; this._save(); }
}

// ── 교육센터 DB 클래스 ─────────────────────────────────────────
class EducationDB {
  constructor() {
    this.courses     = new JSONStore("courses");
    this.enrollments = new JSONStore("enrollments");
    this.completions = new JSONStore("completions");
    this.records     = new JSONStore("records");
    this.transfers   = new JSONStore("transfers");
    this.certificates= new JSONStore("certificates");
    this.events      = new JSONStore("timeline_events");
    this._seeded     = false;
    this._seed();
  }

  // ── 시드 데이터 ─────────────────────────────────────────────
  _seed() {
    if (this.courses.count() > 0) return;  // 이미 시드됨

    const courses = [
      { courseId:"C2026-01", title:"기록관리 기초과정", category:"기초",    hours:16, capacity:30, enrolled:28, status:"active",   instructor:"김기록",  period:"2026.04.07-08", year:2026 },
      { courseId:"C2026-02", title:"기록관리 심화과정", category:"심화",    hours:24, capacity:25, enrolled:22, status:"active",   instructor:"이보존",  period:"2026.05.12-14", year:2026 },
      { courseId:"C2026-03", title:"전자기록 실무",     category:"실무",    hours:8,  capacity:40, enrolled:38, status:"completed",instructor:"박이관",  period:"2026.03.10",    year:2026 },
      { courseId:"C2026-04", title:"해외기록 발굴",     category:"전문",    hours:16, capacity:20, enrolled:15, status:"planned",  instructor:"최발굴",  period:"2026.06.09-10", year:2026 },
      { courseId:"C2026-05", title:"기록관리법 이해",   category:"법령",    hours:4,  capacity:50, enrolled:45, status:"completed",instructor:"홍법령",  period:"2026.03.25",    year:2026 },
      { courseId:"C2025-01", title:"기록관리 기초과정", category:"기초",    hours:16, capacity:30, enrolled:30, status:"completed",instructor:"김기록",  period:"2025.04.08-09", year:2025 },
      { courseId:"C2025-02", title:"AI 기록관리 입문",  category:"신규",    hours:8,  capacity:35, enrolled:33, status:"completed",instructor:"AI강사",  period:"2025.09.15",    year:2025 },
    ];
    courses.forEach(c => this.courses.insert(c));

    const names = ["홍길동","김철수","이영희","박민준","최수진","정동현","강미래","윤서진","임하늘","오태양"];
    const orgs  = ["행정안전부","문화재청","교육부","국방부","법무부","외교부","환경부","복지부","과기부","농림부"];
    courses.filter(c => c.status !== "planned").forEach(course => {
      for (let i = 0; i < Math.min(course.enrolled, names.length); i++) {
        const completed = course.status === "completed";
        const enroll = this.enrollments.insert({
          courseId:   course.courseId,
          name:       names[i],
          org:        orgs[i % orgs.length],
          email:      `${names[i].charAt(0)}user${i+1}@${orgs[i%orgs.length].slice(0,2)}.go.kr`,
          attended:   completed ? course.hours : (Math.random() > 0.2 ? course.hours : Math.floor(course.hours * 0.7)),  // nextsast:ignore KR-GOV-KISA-2-09-RAND-001, ULTRA-CRYPTO-006 — 교육 통계 데모 시드의 무작위 이수율 — 실제 데이터 아님
          status:     completed ? (Math.random() > 0.1 ? "completed" : "incomplete") : "enrolled",  // nextsast:ignore KR-GOV-KISA-2-09-RAND-001, ULTRA-CRYPTO-006 — 교육 통계 데모 시드의 무작위 이수 상태 — 실제 데이터 아님
        });
        if (completed && Math.random() > 0.1) {  // nextsast:ignore KR-GOV-KISA-2-09-RAND-001, ULTRA-CRYPTO-006 — 교육 통계 데모 시드의 무작위 이수 판정 — 실제 데이터 아님
          const cert = this.completions.insert({
            enrollmentId: enroll._id,
            courseId:     course.courseId,
            courseTitle:  course.title,
            name:         enroll.name,
            org:          enroll.org,
            certNo:       `NARA-${course.year}-${String(this.completions.count()+1).padStart(4,"0")}`,
            issuedAt:     new Date(Date.now() - Math.random()*30*86400000).toISOString(),  // nextsast:ignore KR-GOV-KISA-2-09-RAND-001, ULTRA-CRYPTO-006 — 교육 통계 데모 시드의 무작위 수료일 — 실제 데이터 아님
            hours:        course.hours + "시간",
          });
          this.certificates.insert({ certNo: cert.certNo, name: cert.name, org: cert.org, courseTitle: cert.courseTitle, issuedAt: cert.issuedAt });
        }
      }
    });

    const records = [
      { title:"2026년 교육과정 운영 계획서",  type:"계획서",  year:2026, retention:"5년",  status:"active",   recordNo:"교육-2026-001", archive:"KNA" },
      { title:"2025년 교육성과 분석 보고서",  type:"보고서",  year:2025, retention:"10년", status:"active",   recordNo:"교육-2025-045", archive:"KNA" },
      { title:"기록관리위원회 회의록 2026-1", type:"회의록",  year:2026, retention:"10년", status:"active",   recordNo:"위원-2026-001", archive:"KNA" },
      { title:"수강생 명단 2026 상반기",       type:"대장",    year:2026, retention:"10년", status:"active",   recordNo:"교육-2026-002", archive:"KNA" },
      { title:"강사 채용 서류 2026",           type:"인사",    year:2026, retention:"30년", status:"active",   recordNo:"인사-2026-001", archive:"KNA" },
      { title:"2022년 업무일지",               type:"일지",    year:2022, retention:"3년",  status:"expiring", recordNo:"일지-2022-001", archive:"KNA", expiryDate:"2026-04-30" },
      { title:"2021년 예산집행내역",           type:"예산",    year:2021, retention:"5년",  status:"expiring", recordNo:"예산-2021-001", archive:"KNA", expiryDate:"2026-06-30" },
    ];
    records.forEach(r => this.records.insert(r));

    const events = [
      { title:"SCAP 설치",         date:"1945", archive:"NARA", importance:2.0 },
      { title:"한국전쟁 발발",      date:"1950", archive:"NARA", importance:3.0 },
      { title:"인천상륙작전",       date:"1950", archive:"NARA", importance:2.5 },
      { title:"정전 협정",          date:"1953", archive:"TNA",  importance:3.0 },
      { title:"국가재건최고회의",   date:"1961", archive:"KNA",  importance:1.5 },
      { title:"공공기록물관리법",   date:"1999", archive:"KNA",  importance:2.0 },
      { title:"JACAR 기록 공개",    date:"2005", archive:"JACAR",importance:1.0 },
      { title:"NARA 비밀해제",      date:"2010", archive:"NARA", importance:1.2 },
    ];
    events.forEach(e => this.events.insert(e));
  }

  // ── 교육 통계 ───────────────────────────────────────────────
  getEducationStats(year) {
    const yearFilter = year ? r => r.year === parseInt(year) : () => true;
    const courses    = this.courses.find(yearFilter);
    const activeC    = courses.filter(c => c.status === "active");
    const allEnroll  = this.enrollments.find(e => courses.some(c => c.courseId === e.courseId));
    const allCompl   = this.completions.find(c => courses.some(co => co.courseId === c.courseId));

    const byCategory = {};
    for (const c of courses) {
      if (!byCategory[c.category]) byCategory[c.category] = { count:0, enrolled:0, completed:0 };
      byCategory[c.category].count++;
      byCategory[c.category].enrolled += c.enrolled;
      byCategory[c.category].completed += this.completions.count(co => co.courseId === c.courseId);
    }

    return {
      year:          year || "전체",
      totalCourses:  courses.length,
      activeCourses: activeC.length,
      totalEnrolled: allEnroll.length,
      totalComplete: allCompl.length,
      avgCompletion: allEnroll.length > 0
        ? (allCompl.length / allEnroll.length * 100).toFixed(1) + "%"
        : "0%",
      byCategory,
      courses:       courses.map(c => ({
        ...c,
        completedCount: this.completions.count(co => co.courseId === c.courseId),
        completionRate: c.enrolled > 0
          ? (this.completions.count(co => co.courseId === c.courseId) / c.enrolled * 100).toFixed(0) + "%"
          : "0%",
      })),
      recentCerts: this.certificates.find().sort((a,b) => new Date(b.issuedAt) - new Date(a.issuedAt)).slice(0,5),
    };
  }

  // ── 기록물 통계 ─────────────────────────────────────────────
  getRecordsStats() {
    const all       = this.records.all();
    const expiring  = all.filter(r => r.status === "expiring");
    const byType    = this.records.groupBy("type");
    const byYear    = this.records.groupBy("year");

    return {
      total:      all.length,
      active:     all.filter(r => r.status === "active").length,
      expiring:   expiring.length,
      byType:     Object.fromEntries(Object.entries(byType).map(([k,v]) => [k, v.length])),
      byYear:     Object.fromEntries(Object.entries(byYear).map(([k,v]) => [k, v.length])),
      expiringList: expiring.map(r => ({ ...r, daysLeft: r.expiryDate ? Math.ceil((new Date(r.expiryDate) - new Date()) / 86400000) : null })),
    };
  }

  // ── 수료증 발급 ─────────────────────────────────────────────
  issueCertificate({ courseId, enrollmentId, name, org, hours }) {
    const course  = this.courses.findOne(c => c.courseId === courseId);
    if (!course)  throw new Error(`과정 ${courseId} 없음`);

    const certNo  = `NARA-${new Date().getFullYear()}-${String(this.certificates.count()+1).padStart(4,"0")}`;
    const cert    = this.certificates.insert({
      certNo, courseId, courseTitle: course.title,
      name, org, hours: hours || course.hours + "시간",
      issuedAt: new Date().toISOString(),
    });

    if (enrollmentId) {
      this.enrollments.update(e => e._id === enrollmentId, { status: "certified", certNo });
    }

    this.completions.insert({ certNo, courseId, courseTitle: course.title, name, org, issuedAt: cert.issuedAt });
    return cert;
  }

  // ── 기록물 등록 ─────────────────────────────────────────────
  registerRecord({ title, type, year, retention, recordNo, archive = "KNA", description }) {
    const existing = this.records.findOne(r => r.recordNo === recordNo);
    if (existing) throw new Error(`관리번호 중복: ${recordNo}`);

    const retYears = { "영구": Infinity, "준영구": 60, "30년": 30, "10년": 10, "5년": 5, "3년": 3, "1년": 1 };
    const ret      = retYears[retention] || 5;
    const expiryDate = ret === Infinity ? null
      : new Date(new Date().setFullYear(parseInt(year || new Date().getFullYear()) + ret)).toISOString().slice(0,10);

    return this.records.insert({
      title, type, year: parseInt(year || new Date().getFullYear()),
      retention, recordNo, archive, description, expiryDate,
      status: "active",
      hash:   crypto.createHash("sha256").update(title + recordNo).digest("hex").slice(0,16),
    });
  }

  // ── 타임라인 이벤트 조회 ─────────────────────────────────────
  getTimelineEvents(archive) {
    const events = archive
      ? this.events.find(e => e.archive === archive)
      : this.events.all();
    return events.sort((a,b) => parseInt(a.date) - parseInt(b.date));
  }
}

// ── 싱글턴 ──────────────────────────────────────────────────────
let _instance = null;
function getDB() {
  if (!_instance) _instance = new EducationDB();
  return _instance;
}

// ── 직접 실행 테스트 ─────────────────────────────────────────────
if (require.main === module) {
  console.log("🗄  NARA-CLAW DB Engine — 테스트\n");
  const db = getDB();

  const stats = db.getEducationStats(2026);
  console.log(`교육 현황 (2026):`);
  console.log(`  과정: ${stats.totalCourses}개 | 수강생: ${stats.totalEnrolled}명 | 이수: ${stats.totalComplete}명`);
  console.log(`  이수율: ${stats.avgCompletion}`);

  const recStats = db.getRecordsStats();
  console.log(`\n기록물 현황:`);
  console.log(`  총 ${recStats.total}건 | 만료 예정: ${recStats.expiring}건`);
  recStats.expiringList.forEach(r => console.log(`  ⚠️  ${r.title} → ${r.daysLeft}일 남음`));

  const cert = db.issueCertificate({ courseId:"C2026-01", name:"테스트사용자", org:"테스트기관", hours:"16시간" });
  console.log(`\n수료증 발급: ${cert.certNo}`);

  const events = db.getTimelineEvents();
  console.log(`\n타임라인 이벤트: ${events.length}건`);

  console.log("\n✓ DB 엔진 전체 동작 — Soli Deo Gloria 🙏");
}

// ── WAL 복구 유틸리티 ─────────────────────────────────────────────
/**
 * WAL 파일에서 DB를 재구성합니다.
 * 비정상 종료 후 데이터 복구에 사용합니다.
 * @param {string} storeName  복구할 스토어 이름
 * @returns {{ recovered: number, errors: number }}
 */
function recoverFromWAL(storeName) {
  const walPath  = path.join(WAL_DIR, `${storeName}.wal`);
  const dataPath = path.join(DATA_DIR, `${storeName}.json`);

  if (!fs.existsSync(walPath)) return { recovered: 0, errors: 0, total: 0 };

  const lines    = fs.readFileSync(walPath, "utf8").split("\n").filter(Boolean);
  let   recovered = 0, errors = 0;

  // 기존 데이터 로드 또는 빈 스토어 생성
  let data;
  try {
    data = JSON.parse(fs.readFileSync(dataPath, "utf8"));
  } catch {
    data = { rows: [], meta: { created: new Date().toISOString(), count: 0 } };
  }

  const ids = new Set(data.rows.map(r => r._id));

  for (const line of lines) {
    try {
      const { op, row } = JSON.parse(line);
      if (op === "INSERT" && !ids.has(row._id)) {
        data.rows.push(row);
        ids.add(row._id);
        recovered++;
      } else if (op === "UPDATE") {
        const idx = data.rows.findIndex(r => r._id === row._id);
        if (idx >= 0) { data.rows[idx] = row; recovered++; }
      } else if (op === "DELETE") {
        const before = data.rows.length;
        data.rows = data.rows.filter(r => r._id !== row._id);
        if (data.rows.length < before) recovered++;
      }
    } catch(e) { errors++; process.stderr.write(`[${new Date().toISOString()}] [db:wal] WAL 항목 파싱 실패: ${e.message}\n`); }
  }

  data.meta.count = data.rows.length;
  fs.writeFileSync(dataPath, JSON.stringify(data, null, 2), "utf8");
  return { recovered, errors, total: lines.length };
}

module.exports = { getDB, EducationDB, JSONStore, recoverFromWAL };
