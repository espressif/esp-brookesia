#!/usr/bin/env python3
"""Assert that AOT-generated objects do not reference the JSON runtime/parser."""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]

FORBIDDEN = re.compile(
    r"esp_brookesia::gui::("
    r"Runtime|parse_document|parse_font|parse_image|parse_theme|validate_document|"
    r"Document|Parser|Validator|Sparse"
    r")"
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Check AOT objects for JSON runtime symbols")
    parser.add_argument("--build-dir", default=str(REPO_ROOT / "build" / "golden" / "host2"))
    parser.add_argument("--archive", action="append", default=None)
    parser.add_argument(
        "--elf", action="append", default=None,
        help="also check a linked ELF/binary (nm output, not only undefined symbols)",
    )
    args = parser.parse_args(argv)

    targets: list[tuple[Path, bool]] = []
    if args.archive:
        targets.extend((Path(item), False) for item in args.archive)
    elif not args.elf:
        targets.extend(
            (path, False)
            for path in sorted((Path(args.build_dir) / "aot_only").glob("libjsonui_aot_only_*.a"))
        )
    if args.elf:
        targets.extend((Path(item), True) for item in args.elf)

    if not targets:
        print("no AOT-only archives or ELF files found; build the jsonui_aot_only_* targets first", file=sys.stderr)
        return 2

    failed = False
    for target, is_elf in targets:
        if not target.is_file():
            print(f"missing target: {target}", file=sys.stderr)
            failed = True
            continue
        command = ["nm", "-C", str(target)] if is_elf else ["nm", "-C", "--undefined-only", str(target)]
        result = subprocess.run(command, check=False, capture_output=True, text=True)
        label = target.name
        if result.returncode != 0:
            failed = True
            print(f"[FAIL] {label}: nm exited {result.returncode}", file=sys.stderr)
            if result.stderr.strip():
                print(result.stderr.strip(), file=sys.stderr)
            continue
        matches = [line for line in result.stdout.splitlines() if FORBIDDEN.search(line)]
        if matches:
            failed = True
            print(f"[FAIL] {label}: {len(matches)} forbidden symbol(s)")
            for line in matches[:10]:
                print(f"    {line}")
        else:
            print(f"[PASS] {label}: no JSON runtime symbols")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
