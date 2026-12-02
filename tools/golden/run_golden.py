#!/usr/bin/env python3
"""Compare the upstream JSON runtime render against the AOT-generated C render.

For each sample this script:
  1. runs `jsonui_golden_<sample> --mode runtime`
  2. runs `jsonui_golden_<sample> --mode aot`
  3. compares the object trees (type/text/structure, +/-1 px tolerance)
  4. compares the RGB565 framebuffers (configurable byte-difference ratio)
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]


def load_ir(generated_root: Path, sample: str) -> dict:
    with open(generated_root / sample / "ir.json", "r", encoding="utf-8") as handle:
        return json.load(handle)


def compare_trees(runtime: object, aot: object, path: str = "", tolerance: int = 1) -> list[str]:
    diffs: list[str] = []
    if type(runtime) is not type(aot):
        return [f"{path}: type {type(runtime).__name__} != {type(aot).__name__}"]
    if isinstance(runtime, dict):
        for key in sorted(set(runtime) | set(aot)):
            if key not in runtime:
                diffs.append(f"{path}/{key}: missing in runtime")
            elif key not in aot:
                diffs.append(f"{path}/{key}: missing in aot")
            else:
                diffs.extend(compare_trees(runtime[key], aot[key], f"{path}/{key}", tolerance))
    elif isinstance(runtime, list):
        if len(runtime) != len(aot):
            diffs.append(f"{path}: length {len(runtime)} != {len(aot)}")
        for index, (left, right) in enumerate(zip(runtime, aot)):
            diffs.extend(compare_trees(left, right, f"{path}[{index}]", tolerance))
    elif runtime != aot:
        if isinstance(runtime, (int, float)) and isinstance(aot, (int, float)):
            if abs(runtime - aot) <= tolerance:
                return diffs
        diffs.append(f"{path}: {runtime!r} != {aot!r}")
    return diffs


def raw_difference(left: Path, right: Path) -> tuple[int, int]:
    left_bytes = left.read_bytes()
    right_bytes = right.read_bytes()
    length = min(len(left_bytes), len(right_bytes))
    differences = sum(1 for index in range(length) if left_bytes[index] != right_bytes[index])
    return differences + abs(len(left_bytes) - len(right_bytes)), max(len(left_bytes), len(right_bytes))


def prepare_littlefs_root(build_dir: Path, samples_root: Path, sample: str) -> Path:
    """Stage the sample's assets under the POSIX storage root the Storage
    service mounts (<exe-dir>/.brookesia/fs/littlefs), returning that directory.

    File-backed resources (PNG imageSet, TTF fontSet) can only be read by the
    Storage service for paths inside its mounted file systems, and its default
    mount on the host is .brookesia/fs/littlefs next to the executable.
    """
    root = build_dir / ".brookesia" / "fs" / "littlefs" / "golden" / sample
    root.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(samples_root / sample, root, dirs_exist_ok=True)
    return root


def run_sample(build_dir: Path, samples_root: Path, generated_root: Path, out_dir: Path, sample: str) -> bool:
    ir = load_ir(generated_root, sample)
    screen = ir["screens"][0]["id"]
    executable = build_dir / f"jsonui_golden_{sample}"
    asset_dir = prepare_littlefs_root(build_dir, samples_root, sample)
    doc = asset_dir / "root.json"
    runtime_prefix = out_dir / f"{sample}_runtime"
    aot_prefix = out_dir / f"{sample}_aot"

    subprocess.run(
        [str(executable), "--mode", "runtime", "--doc", str(doc), "--screen", screen,
         "--out", str(runtime_prefix)],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    subprocess.run(
        [str(executable), "--mode", "aot", "--screen", screen, "--out", str(aot_prefix),
         "--asset-path", str(asset_dir)],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )

    runtime_tree = json.loads(Path(str(runtime_prefix) + ".json").read_text(encoding="utf-8"))
    aot_tree = json.loads(Path(str(aot_prefix) + ".json").read_text(encoding="utf-8"))
    diffs = compare_trees(runtime_tree, aot_tree)

    differences, total = raw_difference(
        Path(str(runtime_prefix) + ".raw"), Path(str(aot_prefix) + ".raw")
    )
    ratio = differences / total if total else 0.0
    ok = not diffs and ratio <= 0.001
    print(
        f"[{'PASS' if ok else 'FAIL'}] {sample} screen={screen} "
        f"tree_diffs={len(diffs)} pixel_diff={differences}/{total} ({ratio:.6%})"
    )
    for diff in diffs[:8]:
        print(f"    {diff}")
    return ok


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="JSON UI AOT golden comparison")
    parser.add_argument("--build-dir", default=str(REPO_ROOT / "build" / "golden" / "host2"))
    parser.add_argument("--samples-root", default=str(REPO_ROOT / "tools" / "jsonui_codegen" / "samples"))
    parser.add_argument("--generated-root", default=str(REPO_ROOT / "build" / "generated"))
    parser.add_argument("--out", default=str(REPO_ROOT / "build" / "golden" / "out"))
    # image/font/keyboard_layout render file- or native-backed resources; the
    # host Storage service decodes them, so they are part of the comparison.
    parser.add_argument("--samples", default="hello,free_layout,form,list,widgets,mixed,image,font,keyboard_layout")

    args = parser.parse_args(argv)

    build_dir = Path(args.build_dir)
    samples_root = Path(args.samples_root)
    generated_root = Path(args.generated_root)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    samples = [item.strip() for item in args.samples.split(",") if item.strip()]
    results = [
        run_sample(build_dir, samples_root, generated_root, out_dir, sample)
        for sample in samples
    ]
    return 0 if all(results) else 1


if __name__ == "__main__":
    sys.exit(main())
