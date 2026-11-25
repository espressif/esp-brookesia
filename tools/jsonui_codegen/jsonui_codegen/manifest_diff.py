# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""E7-b: compare two export-manifest.json files (export project versioning).

Both manifests carry per-file SHA-256 digests (see export_project.py), so a
diff is authoritative without reading the project trees themselves:

    python3 tools/jsonui_codegen/manifest_diff.py old/export-manifest.json new/export-manifest.json

Exit code 0 = identical (or only metadata allowed by --ignore), 1 = changed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def load_manifest(path: str) -> dict:
    manifest = json.loads(Path(path).read_text(encoding="utf-8"))
    if manifest.get("schema") != "export-manifest/1":
        raise ValueError(f"{path}: unsupported manifest schema {manifest.get('schema')!r}")
    return manifest


def diff_manifests(old: dict, new: dict) -> dict:
    old_files = old.get("files", {})
    new_files = new.get("files", {})
    added = sorted(set(new_files) - set(old_files))
    removed = sorted(set(old_files) - set(new_files))
    changed = sorted(
        name for name in set(old_files) & set(new_files) if old_files[name] != new_files[name]
    )
    metadata_changed = any(
        old.get(key) != new.get(key)
        for key in ("board", "target", "document", "document_sha256", "environment")
    )
    return {
        "schema": "manifest-diff/1",
        "added": added,
        "removed": removed,
        "changed": changed,
        "identical": not (added or removed or changed or metadata_changed),
        "metadata_changed": metadata_changed,
    }


def render(diff: dict) -> str:
    lines = []
    if diff["identical"]:
        lines.append("manifests identical")
        return "\n".join(lines)
    lines.append("manifests differ")
    for section in ("added", "removed", "changed"):
        items = diff[section]
        if items:
            lines.append(f"  {section}: {len(items)}")
            for item in items[:20]:
                lines.append(f"    {item}")
            if len(items) > 20:
                lines.append(f"    … {len(items) - 20} more")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", help="path to the baseline export-manifest.json")
    parser.add_argument("new", help="path to the new export-manifest.json")
    parser.add_argument("--json", dest="json_out", help="also write the diff as JSON")
    args = parser.parse_args(argv)

    try:
        old = load_manifest(args.old)
        new = load_manifest(args.new)
    except (OSError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2

    diff = diff_manifests(old, new)
    print(render(diff))
    if args.json_out:
        Path(args.json_out).write_text(json.dumps(diff, indent=2) + "\n", encoding="utf-8")
    return 0 if diff["identical"] else 1


if __name__ == "__main__":
    sys.exit(main())
