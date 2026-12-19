#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""verify_doc_sync.py — 문서·코드 수치 동기화 게이트 (Doc–Code Drift Check)

왜 필요한가
  같은 수치를 README·랜딩·콘솔·발표자료가 반복해 인용한다. 한 곳에서 수치가 오르면 나머지는
  조용히 옛말이 되고, 다음에는 그 옛 수치를 사람(과 AI)이 다시 읽어 문서에 옮긴다. 2026-12-17
  올리브영 테크 컨퍼런스 `O-9` 가 말한 "지켜지게 만드는" 환경의 한 조각이 이 검사다 —
  문서가 코드와 어긋나면 배포 전에 멈춘다.

무엇을 재나
  사실 표(facts JSON)에 사실(fact)마다 **지금 값**(value)과 **지난 값**(stale)을 적어 둔다.
  스캔 대상 문서에서 지난 값이 아직 **현재 주장**으로 남아 있으면 fail 이다.
  다음은 fail 로 세지 않고 이유를 남긴다.
    · 기록(history) — 같은 문맥에 날짜나 커밋 해시가 있어 "그때 그 값"으로 읽히는 줄
    · 봐줌(keep)     — `<!-- doc-sync:keep 이유 -->` 표시가 붙은 문맥
    · 출간본(exempt) — 출간본 면처럼 인쇄된 값을 그대로 둬야 하는 파일
  `probe` 가 붙은 사실은 저장소 실물을 다시 재서 문서 값과 대조한다(문서 ↔ 코드).
  `measure` 는 느린 실측(테스트 전체 실행 등)이라 `--measure` 를 줄 때만 돌린다.

쓰는 법
  python3 scripts/verify_doc_sync.py                 # 사람이 읽는 보고
  python3 scripts/verify_doc_sync.py --gate          # 어긋남이 있으면 exit 1
  python3 scripts/verify_doc_sync.py --measure       # 느린 실측까지(테스트 수 등)
  python3 scripts/verify_doc_sync.py --json out.json
  python3 scripts/verify_doc_sync.py --no-probe      # 실물 대조 생략(문서 안 검사만)
  python3 scripts/verify_doc_sync.py --selftest      # 이 게이트 자체를 시험(임시 폴더)

probe 종류 (사실 표의 "probe" 필드)
  {"kind": "json_len",    "path": "tests/golden.json", "field": "cases"}
  {"kind": "json_value",  "path": "data/meta.json",    "field": "rules.total"}
  {"kind": "regex_count", "path": "app/route.js",      "pattern": "server\\\\.tool\\\\("}
  {"kind": "file_count",  "path": "rules/*.py"}
  {"kind": "command",     "command": "{py} scripts/measure_facts.py", "field": "rules_total"}
  {"kind": "command",     "command": "node scripts/report.mjs",          "pattern": "(\\\\d+)개 도구"}

수치를 올릴 때
  사실 표의 value·as_of·source 를 먼저 고치고(실물 확인), 그다음 문서 문구를 고친다.
  반대 순서로 하면 이 게이트가 옛 값과 새 값 사이에서 계속 실패한다.

종료코드: fail·실물 불일치가 있으면 1 (warn 만 있으면 0, --strict 면 1).
"""
from __future__ import annotations

import sys as _gates_sys  # Windows CP949 콘솔에서도 한글이 깨지지 않게 (kofiu-harness test_windows_compat 규칙)
for _gates_stream in (_gates_sys.stdout, _gates_sys.stderr):
    try:  # pragma: no cover — 콘솔이 없는 환경(임베디드)에서는 조용히 넘어간다
        _gates_stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
FACTS_DEFAULT = pathlib.Path(__file__).resolve().with_name("doc_sync_facts.json")
TAG = re.compile(r"<[^>]+>")
ENTITIES = {"&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'"}


def strip_tags(line: str) -> str:
    out = TAG.sub(" ", line)
    for k, v in ENTITIES.items():
        out = out.replace(k, v)
    return out


def norm_number(text: str) -> str:
    return re.sub(r"[^0-9]", "", str(text))


def token_regex(token: str) -> re.Pattern:
    """'417/417' → 417\\s*/\\s*417 · '1,034' → 1,034 (태그가 사이를 갈라도 잡는다)."""
    parts = [re.sub(r"\s*/\s*", r"\\s*/\\s*", re.escape(p)) for p in re.split(r"\s+", token.strip())]
    return re.compile(r"\s*".join(parts))


def load_facts(path: pathlib.Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def collect_files(root: pathlib.Path, patterns: list[str]) -> list[pathlib.Path]:
    seen: dict[pathlib.Path, None] = {}
    for pat in patterns:
        for p in root.glob(pat):
            posix = p.as_posix()
            if p.is_file() and "/node_modules/" not in posix and "/.git/" not in posix:
                seen[p] = None
    return sorted(seen)


def _dig(node, field: str):
    """a.b.c 경로를 따라간다. 중간에 없으면 None — 예외로 게이트를 죽이지 않는다."""
    for key in field.split("."):
        node = node.get(key) if isinstance(node, dict) else None
        if node is None:
            return None
    return node


def _expand(cmd: str) -> str:
    """`{py}` 는 지금 돌고 있는 파이썬 실행 파일 — Windows(python)·Linux(python3)에서 같은 사실 표를 쓴다."""
    return cmd.replace("{py}", f'"{sys.executable}"')


def _argv(cmd: str) -> list:
    """명령 문자열 → 인자 목록. 셸을 거치지 않는다(KISA-1-05 · CWE-78).

    사실 표의 명령도 결국 문자열이지만, 스캐너 자신이 `shell=True` 로 명령을 돌리는
    모습을 남기지 않는다. `{py}` 치환은 그대로 쓰고 여기서만 인자로 나눈다.
    """
    import shlex
    return shlex.split(cmd, posix=(os.name != "nt"))


def probe_fact(fact: dict, root: pathlib.Path, measure: bool) -> tuple[str, str] | None:
    """저장소 실물을 다시 재서 (실측값, 근거) 를 돌려준다. 잴 수 없으면 None."""
    slow = fact.get("measure")
    if slow and measure:
        cmd = _expand(slow["command"])
        try:
            r = subprocess.run(_argv(cmd), cwd=str(root), capture_output=True, text=True,
                               encoding="utf-8", timeout=int(slow.get("timeout", 600)),
                               errors="replace")
        except subprocess.TimeoutExpired:
            return ("?", f"실측 시간 초과 — {cmd}")
        out = (r.stdout or "") + (r.stderr or "")
        if slow.get("field"):
            try:
                value = _dig(json.loads(r.stdout or "{}"), slow["field"])
            except ValueError:
                return ("?", f"{cmd} — JSON 이 아니다")
            return (str(value), f"{slow['command']} · {slow['field']}")
        m = re.search(slow.get("pattern", r"(\d[\d,]*)"), out)
        return ((m.group(1) if m else "?"), slow["command"])

    probe = fact.get("probe")
    if not probe:
        return None
    kind = probe.get("kind", "json_len")

    if kind == "file_count":
        files = [p for p in root.glob(probe["path"]) if p.is_file()]
        return (f"{len(files):,}", f"{probe['path']} 파일 수")

    if kind == "command":
        try:
            r = subprocess.run(_argv(_expand(probe["command"])), cwd=str(root), capture_output=True,
                               text=True, encoding="utf-8", timeout=int(probe.get("timeout", 120)),
                               errors="replace")
        except subprocess.TimeoutExpired:
            return ("?", f"시간 초과 — {probe['command']}")
        out = (r.stdout or "") + (r.stderr or "")
        if r.returncode != 0:
            return ("?", f"{_expand(probe['command'])} → 종료코드 {r.returncode}")
        if probe.get("field"):
            try:
                data = json.loads(r.stdout or "{}")
            except ValueError:
                return ("?", f"{_expand(probe['command'])} — JSON 이 아니다")
            value = _dig(data, probe["field"])
            if value is None:
                return ("?", f"{_expand(probe['command'])} — {probe['field']} 없음")
            return (str(value), _expand(probe["command"]))
        m = re.search(probe.get("pattern", r"(\d[\d,]*)"), out)
        return ((m.group(1) if m else "?"), _expand(probe["command"]))

    path = (root / probe["path"]).resolve()
    if not path.exists():
        return ("?", f"{probe['path']} 없음")

    if kind == "regex_count":
        text = path.read_text(encoding="utf-8", errors="replace")
        return (f"{len(re.findall(probe['pattern'], text)):,}", f"{probe['path']} {probe['pattern']}")

    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return ("?", f"{probe['path']} 읽기 실패: {exc}")

    node = _dig(data, probe["field"]) if probe.get("field") else data
    if node is None:
        return ("?", f"{probe['path']} 에 {probe.get('field')} 없음")
    if kind == "json_len":
        try:
            return (f"{len(node):,}", f"{probe['path']} {probe.get('field', '')} 실물 계수")
        except TypeError:
            return ("?", f"{probe['path']} 에서 길이를 셀 수 없음")
    if kind == "json_value":
        return (f"{node:,}" if isinstance(node, int) else str(node), f"{probe['path']} {probe.get('field')}")
    return ("?", f"모르는 probe kind: {kind}")


def scan(facts: dict, root: pathlib.Path, do_probe: bool, measure: bool) -> dict:
    window = int(facts.get("history_window_lines", 6))
    history_res = [re.compile(m) for m in facts.get("history_markers", [])]
    keep_marker = facts.get("keep_marker", "doc-sync:keep")
    exempt_files = facts.get("exempt_files", {})
    history_files = facts.get("history_files", {})
    files = collect_files(root, facts.get("scan", ["README.md"]))
    cache: dict[str, list[str]] = {}

    hits: list[dict] = []
    for fact in facts.get("facts", []):
        stale = fact.get("stale", [])
        if not stale:
            continue
        regexes = [(t, token_regex(t)) for t in stale]
        for path in files:
            rel = path.relative_to(root).as_posix()
            if rel not in cache:
                try:
                    cache[rel] = path.read_text(encoding="utf-8", errors="replace").splitlines()
                except OSError:
                    cache[rel] = []
            lines = cache[rel]
            hist_file = next((why for pat, why in history_files.items() if pathlib.Path(rel).match(pat)), None)
            for idx, raw in enumerate(lines):
                text = strip_tags(raw)
                for token, rx in regexes:
                    if not rx.search(text):
                        continue
                    lo, hi = max(0, idx - window), min(len(lines), idx + window + 1)
                    context = "\n".join(strip_tags(l) for l in lines[lo:hi])
                    if keep_marker in "\n".join(lines[lo:hi]):
                        status, reason = "keep", f"표시 있음 — {_keep_reason(lines[idx])}"
                    elif rel in exempt_files:
                        status, reason = "exempt", exempt_files[rel]
                    elif hist_file:
                        status, reason = "history", hist_file
                    elif any(r.search(context) for r in history_res):
                        status, reason = "history", "같은 문맥에 날짜·커밋이 있어 기록으로 읽힌다"
                    else:
                        status = "fail" if fact.get("severity", "fail") == "fail" else "warn"
                        reason = fact.get("why", "")
                    hits.append({
                        "fact": fact["id"], "project": fact.get("project", ""), "label": fact.get("label", ""),
                        "file": rel, "line": idx + 1, "found": token, "current": fact["value"],
                        "status": status, "reason": reason, "excerpt": text.strip()[:180],
                    })

    probes = []
    if do_probe:
        for fact in facts.get("facts", []):
            got = probe_fact(fact, root, measure)
            if not got:
                continue
            value, evidence = got
            measured = value not in ("?", "", "None")
            ok = measured and norm_number(value) == norm_number(fact["value"])
            probes.append({
                "fact": fact["id"], "project": fact.get("project", ""), "doc_value": fact["value"],
                "code_value": value, "evidence": evidence, "ok": ok, "measured": measured,
                "as_of": fact.get("as_of", ""), "slow": bool(fact.get("measure")),
            })
    return {"hits": hits, "probes": probes,
            "scanned": [p.relative_to(root).as_posix() for p in files], "facts": facts}


def _keep_reason(line: str) -> str:
    m = re.search(r"doc-sync:keep\s*(.*?)\s*-->", line)
    return (m.group(1) if m else "").strip() or "(이유 없음)"


def report(result: dict, facts_path: pathlib.Path) -> str:
    facts = result["facts"]
    hits, probes = result["hits"], result["probes"]
    fails = [h for h in hits if h["status"] == "fail"]
    warns = [h for h in hits if h["status"] == "warn"]
    quiet = [h for h in hits if h["status"] in ("history", "exempt", "keep")]

    lines = [f"문서–코드 수치 동기화 게이트 — 사실 {len(facts.get('facts', []))}개 · "
             f"스캔 {len(result['scanned'])}면 · {facts_path.name}", ""]
    lines.append("  지금 값 (as of)          사실")
    for f in facts.get("facts", []):
        lines.append(f"  {str(f['value']):>9}  ({f.get('as_of', '')})  {f['id']} — {f.get('project', '')} {f.get('label', '')}")
    lines.append("")

    if fails:
        lines.append(f"■ 어긋남 {len(fails)}건 — 지난 값이 현재 주장으로 남아 있다")
        for h in fails:
            lines.append(f"  {h['file']}:{h['line']}  '{h['found']}' → 지금 {h['current']}  [{h['fact']}]")
            lines.append(f"      {h['excerpt']}")
        lines.append("")
    if warns:
        lines.append(f"▲ 확인 필요 {len(warns)}건")
        for h in warns:
            lines.append(f"  {h['file']}:{h['line']}  '{h['found']}' → 지금 {h['current']}  [{h['fact']}]")
            if h["reason"]:
                lines.append(f"      왜: {h['reason']}")
        lines.append("")
    if quiet:
        by: dict = {}
        for h in quiet:
            by.setdefault((h["status"], h["fact"]), []).append(h)
        lines.append(f"· 봐준 항목 {len(quiet)}건 (기록·표시·출간본)")
        for (status, fact_id), group in sorted(by.items()):
            files = sorted({g["file"] for g in group})
            lines.append(f"  {status:<6} {fact_id}  {len(group)}건  {', '.join(files[:4])}{' …' if len(files) > 4 else ''}")
        lines.append("")

    if probes:
        measured = [p for p in probes if p["measured"]]
        bad = [p for p in measured if not p["ok"]]
        skipped = [p for p in probes if p["slow"] and not p["measured"]]
        lines.append(f"◐ 문서 ↔ 코드 실물 대조 {len(measured) - len(bad)}/{len(measured)} 일치"
                     f" (대조 불가 {len(probes) - len(measured)})")
        for p in probes:
            mark = "✓" if p["ok"] else ("✗" if p["measured"] else "?")
            lines.append(f"  {mark} {p['fact']}: 문서 {p['doc_value']} · 실물 {p['code_value']}  ({p['evidence']})")
        if skipped:
            lines.append(f"  · 느린 실측 {len(skipped)}건은 --measure 로 확인한다: {', '.join(p['fact'] for p in skipped)}")
        lines.append("")

    verdict = "실패" if fails else ("통과 (확인 필요 있음)" if warns else "통과")
    lines.append(f"판정: {verdict} — 어긋남 {len(fails)} · 확인 {len(warns)} · 봐줌 {len(quiet)}")
    return "\n".join(lines)


SELFTEST_FACTS = {
    "version": 1, "scan": ["*.md"], "history_window_lines": 3,
    "history_markers": [r"\b20\d{2}-\d{2}-\d{2}\b"], "keep_marker": "doc-sync:keep",
    "exempt_files": {}, "history_files": {},
    "facts": [{"id": "t", "project": "p", "label": "l", "value": "526",
               "stale": ["417/417"], "severity": "fail"}],
}


def selftest() -> int:
    """이 게이트가 결함을 잡는지, 봐줄 것을 봐주는지 스스로 시험한다."""
    cases = []
    with tempfile.TemporaryDirectory(prefix="doc-sync-selftest-") as td:
        tmp = pathlib.Path(td)
        doc = tmp / "a.md"

        doc.write_text("<p>하네스 검사 <b>417/417</b> 통과</p>\n", encoding="utf-8")
        res = scan(SELFTEST_FACTS, tmp, do_probe=False, measure=False)
        cases.append(("옛 수치를 현재 주장으로 쓰면 잡는다",
                      [h["status"] for h in res["hits"]] == ["fail"], [h["status"] for h in res["hits"]]))

        doc.write_text("<p>하네스 검사 <b>526/526</b> 통과</p>\n", encoding="utf-8")
        res = scan(SELFTEST_FACTS, tmp, do_probe=False, measure=False)
        cases.append(("맞는 수치는 조용하다", not res["hits"], [h["found"] for h in res["hits"]]))

        doc.write_text("<p>2026-12-05 기준 하네스 검사 <b>417/417</b></p>\n", encoding="utf-8")
        res = scan(SELFTEST_FACTS, tmp, do_probe=False, measure=False)
        cases.append(("날짜가 붙은 기록은 봐준다",
                      [h["status"] for h in res["hits"]] == ["history"], [h["status"] for h in res["hits"]]))

        doc.write_text("<!-- doc-sync:keep 출간본 -->\n<p>검사 <b>417/417</b></p>\n", encoding="utf-8")
        res = scan(SELFTEST_FACTS, tmp, do_probe=False, measure=False)
        cases.append(("keep 표시를 따른다",
                      [h["status"] for h in res["hits"]] == ["keep"], [h["status"] for h in res["hits"]]))

        # probe — 실물과 문서 값이 다르면 잡는다
        doc.write_text("<p>526</p>\n", encoding="utf-8")
        (tmp / "data.json").write_text(json.dumps({"cases": [1, 2, 3]}), encoding="utf-8")
        facts = json.loads(json.dumps(SELFTEST_FACTS))
        facts["facts"][0]["probe"] = {"kind": "json_len", "path": "data.json", "field": "cases"}
        res = scan(facts, tmp, do_probe=True, measure=False)
        p = res["probes"][0]
        cases.append(("실물 계수와 문서 값이 다르면 잡는다", p["measured"] and not p["ok"],
                      [f"{p['doc_value']} vs {p['code_value']}"]))

        facts["facts"][0]["value"] = "3"
        res = scan(facts, tmp, do_probe=True, measure=False)
        p = res["probes"][0]
        cases.append(("실물과 같은 값은 통과한다", p["ok"], [f"{p['doc_value']} vs {p['code_value']}"]))

        # 파일 밖(위험한 경로)을 가리키는 probe 는 '못 잼'으로 남는다
        facts["facts"][0]["probe"] = {"kind": "json_value", "path": "none.json", "field": "x"}
        res = scan(facts, tmp, do_probe=True, measure=False)
        p = res["probes"][0]
        cases.append(("잴 수 없으면 통과로 위장하지 않는다", not p["measured"], [p["evidence"]]))

    failed = [c for c in cases if not c[1]]
    for name, ok, detail in cases:
        print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + ("" if ok else f" — {detail}"))
    print(f"\n게이트 자기시험: 통과 {len(cases) - len(failed)} · 실패 {len(failed)}")
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="문서·코드 수치 동기화 게이트")
    ap.add_argument("--facts", default=str(FACTS_DEFAULT), help="사실 표 JSON")
    ap.add_argument("--root", default=str(ROOT), help="스캔 기준 폴더")
    ap.add_argument("--json", default=None, help="결과 JSON 저장 경로")
    ap.add_argument("--gate", action="store_true", help="어긋남이 있으면 exit 1")
    ap.add_argument("--strict", action="store_true", help="확인 필요(warn)도 실패로 본다")
    ap.add_argument("--no-probe", action="store_true", help="저장소 실물 대조 생략")
    ap.add_argument("--measure", action="store_true", help="느린 실측(테스트 전체 등)까지 실행")
    ap.add_argument("--selftest", action="store_true", help="게이트 자체 시험")
    args = ap.parse_args(argv)

    if args.selftest:
        return selftest()

    facts_path = pathlib.Path(args.facts).resolve()
    root = pathlib.Path(args.root).resolve()
    if not facts_path.exists():
        print(f"사실 표가 없다: {facts_path}")
        return 2
    facts = load_facts(facts_path)
    result = scan(facts, root, do_probe=not args.no_probe, measure=args.measure)
    print(report(result, facts_path))

    if args.json:
        out = pathlib.Path(args.json)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"보고서: {out}")

    fails = [h for h in result["hits"] if h["status"] == "fail"]
    warns = [h for h in result["hits"] if h["status"] == "warn"]
    probe_bad = [p for p in result["probes"] if p["measured"] and not p["ok"]]
    bad = bool(fails or probe_bad or (args.strict and warns))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
