#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gate_selftest.py — 게이트가 실제로 멈추는지 결함을 넣어 확인한다 (Negative / Mutation Self-Test)

왜 필요한가
  2026-12-17 올리브영 테크 컨퍼런스 `O-9`(AI 시대의 아키텍처)의 문장은 "만들어 두는 게 아니라
  지켜지게 만드는" 이었다. 검사기가 늘 초록이면 검사기가 아니라 장식이다. 규칙을 지웠거나
  정규식이 어긋나 아무것도 잡지 못해도 초록불은 그대로다. 이 하네스는 게이트마다 **일부러 결함을
  넣은 뒤** 게이트를 돌려, 실제로 0이 아닌 종료코드(또는 실패 문구)로 멈추는지 확인한다.
  결함을 잡지 못하면 그 게이트는 실패다.

무엇을 하나
  스펙(JSON)에 케이스마다
    · mutations — 어떤 파일을 어떻게 망가뜨릴지 (find/replace·write·delete·append)
    · gate      — 그 상태에서 돌릴 명령
    · expect    — 기대(exit zero/nonzero, 있어야 할 문구·없어야 할 문구·정규식·제한 시간)
  를 적어 두면, 케이스마다 파일을 백업하고 → 망가뜨리고 → 명령을 돌리고 → 기대와 대조하고 →
  finally 에서 **원래 바이트로 되돌리고 해시로 확인**한다. 저장소가 git 이면 작업 전후의
  `git status --porcelain` 까지 비교해, 시험이 저장소를 더럽힌 채 끝나지 않았는지 본다.

  결함 없는 케이스(mutations: [])도 함께 두는 것이 규칙이다(깨끗한 입력에서 초록인지 확인 —
  늘 빨간 게이트를 "잘 잡는다"고 착각하지 않기 위해서).

쓰는 법
  python3 scripts/gate_selftest.py                        # 스펙 옆 gate_selftest.json 을 읽는다
  python3 scripts/gate_selftest.py --spec scripts/gate_selftest.json
  python3 scripts/gate_selftest.py --only tools-count     # 한 케이스만
  python3 scripts/gate_selftest.py --list                 # 케이스 목록
  python3 scripts/gate_selftest.py --json reports/selftest.json
  python3 scripts/gate_selftest.py --keep                 # 실패한 케이스의 변이를 남긴다(디버깅)
  python3 scripts/gate_selftest.py --selftest             # 하네스 자체를 시험(임시 폴더)

종료코드: 케이스 하나라도 기대와 다르거나 원복이 실패하면 1.

스펙 예 (저장소에 맞게 고쳐 쓴다)
  {
    "version": 1,
    "root": "..",
    "timeout": 300,
    "cases": [
      {"id": "rules-broken", "why": "룰 파일이 깨지면 회귀 시험이 멈추는가",
       "mutations": [{"file": "data/detection_rules.json", "find": "\"R1\"", "replace": "\"RX\""}],
       "gate": "{py} tests/test_rules.py",
       "expect": {"exit": "nonzero"}},
      {"id": "clean", "why": "망가뜨리지 않은 상태에서는 초록인가",
       "mutations": [], "gate": "python3 tests/test_rules.py", "expect": {"exit": "zero"}}
    ]
  }
"""
from __future__ import annotations

import sys as _gates_sys  # Windows CP949 콘솔에서도 한글이 깨지지 않게 (kofiu-harness test_windows_compat 규칙)
for _gates_stream in (_gates_sys.stdout, _gates_sys.stderr):
    try:  # pragma: no cover — 콘솔이 없는 환경(임베디드)에서는 조용히 넘어간다
        _gates_stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

import argparse
import hashlib
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time

DEFAULT_SPEC_NAME = "gate_selftest.json"


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def load_spec(path: pathlib.Path) -> dict:
    spec = json.loads(path.read_text(encoding="utf-8"))
    if "cases" not in spec or not isinstance(spec["cases"], list):
        raise SystemExit(f"스펙에 cases 가 없다: {path}")
    return spec


def resolve_root(spec: dict, spec_path: pathlib.Path) -> pathlib.Path:
    root = spec.get("root", ".")
    return (spec_path.parent / root).resolve()


def apply_mutation(root: pathlib.Path, mut: dict, backups: dict) -> str:
    """파일 하나를 망가뜨린다. 되돌릴 수 있게 원본을 backups 에 남긴다."""
    rel = mut["file"]
    path = (root / rel).resolve()
    if root not in path.parents and path != root:
        raise SystemExit(f"스펙의 file 이 root 밖을 가리킨다: {rel}")
    if rel not in backups:
        backups[rel] = path.read_bytes() if path.exists() else None

    if mut.get("delete"):
        if not path.exists():
            return f"{rel}: 이미 없음(삭제 변이 건너뜀)"
        path.unlink()
        return f"{rel}: 삭제"

    if "write" in mut:
        path.parent.mkdir(parents=True, exist_ok=True)
        text = mut["write"]
        path.write_text(text, encoding="utf-8")
        return f"{rel}: 새로 씀({len(text)}자)"

    if "append" in mut:
        with path.open("a", encoding="utf-8") as fh:
            fh.write(mut["append"])
        return f"{rel}: 덧붙임({len(mut['append'])}자)"

    if "find" in mut:
        text = path.read_text(encoding="utf-8")
        find = mut["find"]
        if find not in text:
            raise SystemExit(f"{rel}: 변이 대상 문자열을 찾지 못했다 — {find[:60]!r}")
        count = int(mut.get("count", 0)) or text.count(find)
        replaced = text.replace(find, mut.get("replace", ""), count)
        path.write_text(replaced, encoding="utf-8")
        return f"{rel}: {count}곳 치환"

    raise SystemExit(f"{rel}: find/write/append/delete 중 하나가 필요하다")


def restore(root: pathlib.Path, backups: dict) -> list[str]:
    bad = []
    for rel, original in backups.items():
        path = (root / rel).resolve()
        try:
            if original is None:
                if path.exists():
                    path.unlink()
            else:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_bytes(original)
                if sha(path.read_bytes()) != sha(original):
                    bad.append(f"{rel}: 원복 뒤 해시가 다르다")
        except OSError as exc:  # pragma: no cover — 디스크 오류
            bad.append(f"{rel}: 원복 실패 — {exc}")
    return bad


def git_status(root: pathlib.Path) -> str | None:
    if not (root / ".git").exists():
        return None
    try:
        r = subprocess.run(["git", "status", "--porcelain"], cwd=str(root),
                           capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=60)
    except (OSError, subprocess.SubprocessError):  # pragma: no cover
        return None
    if r.returncode != 0:
        return None
    return r.stdout


def _expand(cmd: str) -> str:
    """`{py}` 는 지금 돌고 있는 파이썬 실행 파일 — Windows(python)·Linux(python3)에서 같은 스펙을 쓴다."""
    return cmd.replace("{py}", f'"{sys.executable}"')


def _argv(cmd: str) -> list:
    """명령 문자열 → 인자 목록. 셸을 거치지 않는다(KISA-1-05 · CWE-78)."""
    import shlex
    return shlex.split(cmd, posix=(os.name != "nt"))


def run_gate(root: pathlib.Path, cmd: str, timeout: int) -> tuple[int, str, float]:
    cmd = _expand(cmd)
    t0 = time.perf_counter()
    try:
        r = subprocess.run(_argv(cmd), cwd=str(root), capture_output=True,
                           text=True, encoding="utf-8", timeout=timeout, errors="replace")
        out = (r.stdout or "") + (r.stderr or "")
        return r.returncode, out, time.perf_counter() - t0
    except subprocess.TimeoutExpired as exc:
        out = ""
        for part in (exc.stdout, exc.stderr):
            if part:
                out += part if isinstance(part, str) else part.decode("utf-8", "replace")
        return 124, out + f"\n[시간 초과 {timeout}초]", time.perf_counter() - t0


def judge(expect: dict, rc: int, out: str, seconds: float) -> list[str]:
    """기대와 어긋난 점을 돌려준다(비어 있으면 통과)."""
    problems = []
    want = str(expect.get("exit", "nonzero"))
    if want == "zero" and rc != 0:
        problems.append(f"종료코드 {rc} — 0을 기대")
    elif want == "nonzero" and rc == 0:
        problems.append("종료코드 0 — 실패(0 아님)를 기대")
    elif want not in ("zero", "nonzero") and rc != int(want):
        problems.append(f"종료코드 {rc} — {want} 기대")
    for needle in expect.get("output_has", []):
        if needle not in out:
            problems.append(f"출력에 {needle!r} 없음")
    for needle in expect.get("output_not_has", []):
        if needle in out:
            problems.append(f"출력에 {needle!r} 가 남음")
    if expect.get("pattern"):
        if not re.search(expect["pattern"], out):
            problems.append(f"정규식 {expect['pattern']!r} 과 일치하는 줄 없음")
    if expect.get("max_seconds") and seconds > float(expect["max_seconds"]):
        problems.append(f"{seconds:.1f}초 — {expect['max_seconds']}초 안에 끝나야 함")
    return problems


def requirement_missing(req: str, root: pathlib.Path) -> str | None:
    """요구가 충족되지 않으면 이유 한 줄, 충족되면 None. 판정할 수 없는 케이스를 실패로 만들지 않는다."""
    if req.startswith("command:"):
        prog = req.split(":", 1)[1]
        return None if shutil.which(prog) else f"`{prog}` 없음"
    if req.startswith("module:"):
        name = req.split(":", 1)[1]
        try:
            import importlib.util
            return None if importlib.util.find_spec(name) else f"파이썬 모듈 `{name}` 없음"
        except (ImportError, ValueError):
            return f"파이썬 모듈 `{name}` 확인 불가"
    if req.startswith("file:"):
        rel = req.split(":", 1)[1]
        return None if (root / rel).exists() else f"`{rel}` 없음"
    if req.startswith("env:"):
        name = req.split(":", 1)[1]
        return None if os.environ.get(name) else f"환경변수 `{name}` 없음"
    if req == "network":
        try:
            import urllib.request
            urllib.request.urlopen("https://example.com", timeout=8).read(64)
            return None
        except Exception as exc:  # pragma: no cover
            return f"네트워크 없음({exc})"
    return f"모르는 요구 `{req}`"


def case_missing(case: dict, root: pathlib.Path) -> list[str]:
    out = []
    for req in case.get("requires") or []:
        why = requirement_missing(req, root)
        if why:
            out.append(why)
    return out


def run_cases(spec: dict, root: pathlib.Path, only: str | None, keep: bool,
              default_timeout: int) -> list[dict]:
    results = []
    before = git_status(root)
    for case in spec["cases"]:
        cid = case.get("id") or case["gate"]
        if only and only != cid:
            continue
        missing = case_missing(case, root)
        if missing:
            results.append({"case": cid, "why": case.get("why", ""), "ok": False,
                            "state": "skip", "gate": case["gate"], "rc": None, "seconds": 0.0,
                            "mutations": [], "problems": missing, "tail": []})
            continue
        backups: dict = {}
        mutations = case.get("mutations") or []
        applied = []
        problems: list[str] = []
        rc, out, seconds = 1, "", 0.0
        try:
            for mut in mutations:
                applied.append(apply_mutation(root, mut, backups))
            rc, out, seconds = run_gate(root, case["gate"], int(case.get("timeout", default_timeout)))
        except SystemExit as exc:
            problems.append(f"변이 적용 실패: {exc}")
        finally:
            if keep:
                restore_problems = []  # 디버깅용 — 변이를 남긴다
            else:
                restore_problems = restore(root, backups)
        problems += judge(case.get("expect", {"exit": "nonzero"}), rc, out, seconds)
        problems += [f"원복: {p}" for p in restore_problems]
        results.append({
            "case": cid, "why": case.get("why", ""), "ok": not problems,
            "state": "pass" if not problems else "fail",
            "gate": case["gate"], "rc": rc, "seconds": round(seconds, 1),
            "mutations": applied, "problems": problems,
            "tail": [l for l in out.strip().splitlines() if l.strip()][-3:],
        })
    after = git_status(root)
    dirty = None
    if before is not None and after is not None and before != after:
        dirty = f"시험 전후 git status 가 달라졌다\n--- 전\n{before}\n--- 후\n{after}"
    return results, dirty


def print_case(r: dict) -> None:
    mark = {"pass": "PASS", "fail": "FAIL", "skip": "SKIP"}[r.get("state", "pass" if r["ok"] else "fail")]
    print(f"  [{mark}] {r['case']}  ({r['rc']}, {r['seconds']}s)")
    if r["why"]:
        print(f"         왜: {r['why']}")
    for m in r["mutations"]:
        print(f"         변이: {m}")
    for p in r["problems"]:
        print(f"         ✗ {p}")
    if not r["ok"] and r.get("state") != "skip":
        for line in r["tail"]:
            print(f"         | {line[:160]}")


# ── 하네스 자체 시험 ─────────────────────────────────────────────────────
HONEST_GATE = """import sys, pathlib
p = pathlib.Path(__file__).with_name('subject.txt')
text = p.read_text(encoding='utf-8')
if 'DEFECT' in text:
    print('고장 감지 — DEFECT 가 있다'); sys.exit(1)
print('정상'); sys.exit(0)
"""

LYING_GATE = """import sys
print('늘 초록'); sys.exit(0)
"""


def selftest() -> int:
    """임시 폴더에서 '정직한 게이트'와 '늘 초록인 게이트'를 만들어 하네스 판정을 시험한다."""
    cases = []
    with tempfile.TemporaryDirectory(prefix="gate-selftest-") as td:
        tmp = pathlib.Path(td)
        (tmp / "subject.txt").write_text("정상 내용\n", encoding="utf-8")
        (tmp / "honest_gate.py").write_text(HONEST_GATE, encoding="utf-8")
        (tmp / "lying_gate.py").write_text(LYING_GATE, encoding="utf-8")

        spec = {
            "version": 1, "root": ".", "timeout": 60,
            "cases": [
                {"id": "honest-catches", "mutations": [{"file": "subject.txt", "append": "DEFECT\n"}],
                 "gate": f"{sys.executable} honest_gate.py", "expect": {"exit": "nonzero", "output_has": ["고장 감지"]}},
                {"id": "honest-clean", "mutations": [],
                 "gate": f"{sys.executable} honest_gate.py", "expect": {"exit": "zero"}},
                {"id": "lying-gate", "mutations": [{"file": "subject.txt", "append": "DEFECT\n"}],
                 "gate": f"{sys.executable} lying_gate.py", "expect": {"exit": "nonzero"}},
            ],
        }
        spec_path = tmp / "spec.json"
        spec_path.write_text(json.dumps(spec, ensure_ascii=False), encoding="utf-8")
        results, dirty = run_cases(load_spec(spec_path), tmp, None, False, 60)

        by = {r["case"]: r for r in results}
        cases.append(("정직한 게이트의 결함 감지를 통과로 본다", by["honest-catches"]["ok"] is True,
                      by["honest-catches"]["problems"]))
        cases.append(("깨끗한 입력의 초록을 통과로 본다", by["honest-clean"]["ok"] is True,
                      by["honest-clean"]["problems"]))
        cases.append(("늘 초록인 게이트를 실패로 본다", by["lying-gate"]["ok"] is False,
                      by["lying-gate"]["problems"]))
        cases.append(("원복이 정확하다", (tmp / "subject.txt").read_text(encoding="utf-8") == "정상 내용\n",
                      ["subject.txt 가 원래대로 돌아오지 않았다"] if
                      (tmp / "subject.txt").read_text(encoding="utf-8") != "정상 내용\n" else []))
        cases.append(("저장소를 더럽히지 않는다", dirty is None, [dirty] if dirty else []))

    failed = [c for c in cases if not c[1]]
    for name, ok, problems in cases:
        print(f"  [{'PASS' if ok else 'FAIL'}] {name}" + ("" if ok else f" — {problems}"))
    print(f"\n하네스 자기시험: 통과 {len(cases) - len(failed)} · 실패 {len(failed)}")
    return 1 if failed else 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="게이트 결함 주입 자기시험(negative/mutation)")
    ap.add_argument("--spec", default=None, help="스펙 JSON (기본: 이 스크립트 옆 gate_selftest.json)")
    ap.add_argument("--only", default=None, help="케이스 id 하나만")
    ap.add_argument("--list", action="store_true", help="케이스 목록만")
    ap.add_argument("--json", default=None, help="결과 JSON 저장")
    ap.add_argument("--keep", action="store_true", help="실패해도 변이를 남긴다(디버깅)")
    ap.add_argument("--strict", action="store_true", help="건너뜀이 하나라도 있으면 실패로 처리")
    ap.add_argument("--selftest", action="store_true", help="하네스 자체 시험")
    args = ap.parse_args(argv)

    if args.selftest:
        return selftest()

    spec_path = pathlib.Path(args.spec).resolve() if args.spec else \
        pathlib.Path(__file__).resolve().with_name(DEFAULT_SPEC_NAME)
    if not spec_path.exists():
        print(f"스펙이 없다: {spec_path}\n  --spec 로 지정하거나 같은 폴더에 {DEFAULT_SPEC_NAME} 을 둔다.")
        return 2
    spec = load_spec(spec_path)
    root = resolve_root(spec, spec_path)

    if args.list:
        for c in spec["cases"]:
            print(f"{c.get('id', c['gate'])}\t{c.get('why', '')}")
        return 0

    print(f"게이트 결함 주입 자기시험 — {root}")
    print(f"  스펙: {spec_path.name} · 케이스 {len(spec['cases'])}개\n")
    results, dirty = run_cases(spec, root, args.only, args.keep, int(spec.get("timeout", 300)))
    for r in results:
        print_case(r)

    failed = [r for r in results if r.get("state", "pass" if r["ok"] else "fail") == "fail"]
    skipped = [r for r in results if r.get("state") == "skip"]
    passed = [r for r in results if r.get("state", "pass" if r["ok"] else "fail") == "pass"]
    print(f"\n결과: 통과 {len(passed)} · 실패 {len(failed)} · 건너뜀 {len(skipped)}")
    if dirty:
        print(f"\n⚠ {dirty}")
    for r in failed:
        print(f"  실패 — {r['case']}: {', '.join(r['problems'])}")
    for r in skipped:
        print(f"  건너뜀 — {r['case']}: {', '.join(r['problems'])} (통과로 세지 않았다)")

    if args.json:
        out = pathlib.Path(args.json)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps({"root": str(root), "spec": spec_path.name, "results": results,
                                   "passed": len(passed), "failed": len(failed),
                                   "skipped": len(skipped), "dirty": dirty},
                                  ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"보고서: {out}")
    if skipped and args.strict:
        print("\n--strict: 건너뜀이 있어 실패로 처리한다.")
        return 1
    return 1 if (failed or dirty) else 0


if __name__ == "__main__":
    sys.exit(main())
