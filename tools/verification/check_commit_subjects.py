#!/usr/bin/env python3
"""Reject model-only task codes in commit subjects.

The MR branches must keep human-readable subjects that describe the change.
This gate scans BASE..BRANCH for task-code tokens such as ``E7-a``, ``C5``,
``wave-5``, ``P0-1``, ``B2/M3/M4`` or ``模块 2``.

Known historical subjects can be registered in ``known_subject_violations.txt``
so the gate blocks only *new* violations (anti-regression), without rewriting
an existing branch history.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_REPO = SCRIPT_DIR.parents[1]
DEFAULT_ALLOW = SCRIPT_DIR / "known_subject_violations.txt"

TOKEN_PATTERNS = (
    re.compile(r"(?<![A-Za-z0-9])E\d+-[a-z](?![A-Za-z0-9])"),
    re.compile(r"(?<![A-Za-z0-9])P\d+-\d+(?![A-Za-z0-9])"),
    re.compile(r"(?<![A-Za-z0-9])wave-\d+(?![A-Za-z0-9])"),
    re.compile(r"(?<![A-Za-z0-9])[ABCM]\d+(?![A-Za-z0-9])"),
    re.compile(r"模块\s*\d+"),
)

SELF_TEST_CASES = (
    ("feat(wasm): add the E7-a read-only project viewer", True),
    ("docs(jsonui): wave-5 handoff refresh - A4, P4X probe, stats", True),
    ("feat(jsonui): add B2/M3/M4 device examples and native ports", True),
    ("docs(jsonui): close C5/C7/C8 in the handoff and publish checks", True),
    ("feat(jsonui): add the E5-c Figma plugin and the E7-d user guide", True),
    ("fix(jsonui): drop P4X LVGL refresh period to 2ms", False),
    ("feat(jsonui): add the E030 and E055 fail-fast checks", False),
    ("test(golden): add the host golden harness and AOT-only symbol checks", False),
    ("perf(jsonui): add the P5 three-way benchmark", False),
    ("docs(jsonui): record the 13-layer C++ parity for S31 and A/B/N", False),
    ("feat(app): add the A+B hybrid demo and rename the native hybrid example", False),
    ("fix(bench): collect split phases without holding the LVGL lock", False),
)


def tokens(subject: str) -> list[str]:
    found: list[str] = []
    for pattern in TOKEN_PATTERNS:
        found.extend(match.group(0) for match in pattern.finditer(subject))
    return found


def load_allow(path: Path) -> set[str]:
    if not path.exists():
        return set()
    return {
        line.strip()
        for line in path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.lstrip().startswith("#")
    }


class HistoryUnavailable(Exception):
    """The requested commit range cannot be walked (shallow/missing baseline)."""


def git_subjects(
    repo: Path, base: str, branch: str, *, require_range: bool = False,
) -> list[str]:
    if require_range:
        # `git log` and `git rev-list --count` share the same shallow boundary,
        # so comparing their counts cannot detect missing commits.  A shallow
        # repository must be rejected outright, even when the baseline object
        # was fetched separately and therefore resolves successfully.
        shallow = subprocess.run(
            ["git", "rev-parse", "--is-shallow-repository"],
            cwd=repo, capture_output=True, text=True,
        )
        if shallow.returncode == 0 and shallow.stdout.strip() == "true":
            raise HistoryUnavailable(
                "repository is a shallow clone; the requested commit range "
                "cannot be walked (fetch the full history before gating)"
            )
    valid_base = subprocess.run(
        ["git", "rev-parse", "--verify", "-q", f"{base}^{{commit}}"],
        cwd=repo, capture_output=True,
    ).returncode == 0
    if not valid_base and require_range:
        raise HistoryUnavailable(
            f"commit-subject baseline {base!r} is not present in this checkout "
            "(shallow history or missing fetch)"
        )
    if require_range and valid_base:
        # Only verify that the two refs share a reachable history; do NOT use a
        # single merge base as the lower bound.  With criss-cross merges
        # `git merge-base` returns just one of several best ancestors, and
        # `mb..branch` would pull in commits already contained in the target
        # branch.  The actual `base..branch` difference is the correct range.
        merge_base = subprocess.run(
            ["git", "merge-base", base, branch],
            cwd=repo, capture_output=True, text=True,
        )
        if merge_base.returncode != 0 or not merge_base.stdout.strip():
            raise HistoryUnavailable(
                f"no common merge base between {base!r} and {branch!r}; "
                "the commit range cannot be verified"
            )
    revision = f"{base}..{branch}" if valid_base else f"-n 200 {branch}"
    result = subprocess.run(
        ["git", "log", "--format=%s"] + revision.split(),
        cwd=repo, check=False, capture_output=True, text=True,
    )
    if result.returncode != 0:
        if require_range:
            raise HistoryUnavailable(
                "git log could not walk the requested commit range "
                f"({result.stderr.strip() or result.returncode})"
            )
        raise RuntimeError(result.stderr.strip() or "git log failed")
    subjects = result.stdout.splitlines()
    if require_range and valid_base:
        # A shallow checkout can silently truncate base..HEAD.  The gate must
        # stay INCOMPLETE rather than pass after inspecting only a subset.
        count = subprocess.run(
            ["git", "rev-list", "--count", f"{base}..{branch}"],
            cwd=repo, check=False, capture_output=True, text=True,
        )
        if count.returncode != 0 or count.stdout.strip() != str(len(subjects)):
            raise HistoryUnavailable(
                "available commit history is truncated; not every subject "
                "in the requested range could be verified"
            )
    return subjects


def write_allow(path: Path, subjects: list[str]) -> None:
    lines = [
        "# Historical commit subjects containing model-only task codes.",
        "# Registered as a baseline: the gate blocks only NEW violations.",
        "# Remove entries after the mainline history is cleaned up.",
        "# Generated by: check_commit_subjects.py --write-allow",
        "",
    ]
    lines.extend(sorted(set(subjects)))
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=DEFAULT_REPO)
    parser.add_argument("--base", default="master")
    parser.add_argument("--branches", default="HEAD")
    parser.add_argument("--allow-file", type=Path, default=DEFAULT_ALLOW)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--write-allow", action="store_true",
                        help="register every currently matched subject as historical")
    parser.add_argument("--self-test", action="store_true")
    parser.add_argument(
        "--require-range", action="store_true",
        help="return INCOMPLETE (2) when the baseline or full commit range is unavailable",
    )
    args = parser.parse_args(argv)

    if args.self_test:
        failures = [
            (subject, expected)
            for subject, expected in SELF_TEST_CASES
            if bool(tokens(subject)) != expected
        ]
        for subject, expected in failures:
            print(f"FAIL expected_blocked={expected}: {subject}")
        print(f"self-test: {len(SELF_TEST_CASES) - len(failures)}/{len(SELF_TEST_CASES)} PASS")
        return 1 if failures else 0

    allow = load_allow(args.allow_file)
    report: dict = {"base": args.base, "branches": {}, "status": "PASS"}
    all_matched: list[str] = []

    for branch in (item.strip() for item in args.branches.split(",")):
        if not branch:
            continue
        try:
            scanned = git_subjects(
                args.repo, args.base, branch, require_range=args.require_range,
            )
        except HistoryUnavailable as error:
            print(f"INCOMPLETE: {error}")
            return 2
        new_hits: list[dict] = []
        known_hits: list[dict] = []
        for subject in scanned:
            found = tokens(subject)
            if not found:
                continue
            all_matched.append(subject.strip())
            entry = {"subject": subject, "tokens": found}
            (known_hits if subject.strip() in allow else new_hits).append(entry)
        report["branches"][branch] = {
            "commits_scanned": len(scanned),
            "new_violations": new_hits,
            "registered_historical": known_hits,
        }
        if new_hits:
            report["status"] = "FAIL"
        print(f"{branch}: scanned={len(scanned)} new_violations={len(new_hits)} "
              f"registered_historical={len(known_hits)}")

    if args.write_allow:
        write_allow(args.allow_file, all_matched)
        print(f"allow-list written: {args.allow_file} ({len(set(all_matched))} subjects)")
        return 0

    print(f"status={report['status']}")
    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        args.json.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n",
                             encoding="utf-8")
        print(f"report: {args.json}")
    return 1 if report["status"] == "FAIL" else 0


if __name__ == "__main__":
    sys.exit(main())
