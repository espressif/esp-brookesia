# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""E7-c: three-way semantic merge for JSON UI documents.

Merges two branches (``ours``, ``theirs``) that both diverged from ``base``,
matching views by ``(screen id, view id)`` so edits stay attachable even when
their JSON array positions move. Views changed on both sides with different
content are reported as conflicts (the merge keeps ours and records the
conflict for manual resolution).

    python3 tools/jsonui_codegen/json_merge.py base.json ours.json theirs.json --out merged.json

Only view assets (viewScreen/viewTemplate) and their nested views participate;
non-view assets (styleSet/imageSet/...) are taken from ``theirs`` when changed,
from ``ours`` otherwise, conflicts listed.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

SCHEMA = "json-merge-report/1"


def load(path: str) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def view_key(node: dict) -> tuple[str, str] | None:
    node_type = node.get("type")
    if node_type in ("viewScreen", "viewTemplate"):
        return (node_type, node.get("id", ""))
    return None


def walk_views(node: dict, out: dict, path: str = "") -> None:
    key = view_key(node)
    if key:
        out[key] = node
    for child in node.get("children") or []:
        walk_views(child, out, path)


def flatten(assets: list) -> tuple[dict, list]:
    """Split assets into {(type, id): node} and the non-matched remainder.

    String entries are file references (``templates/base.json``) and stay in
    the remainder so they can be matched by path.
    """
    matched: dict = {}
    remainder: list = []
    for asset in assets:
        if not isinstance(asset, dict):
            remainder.append(asset)
            continue
        key = view_key(asset)
        if key:
            matched[key] = asset
        else:
            remainder.append(asset)
    return matched, remainder


def deep_equal(left, right) -> bool:
    return json.dumps(left, sort_keys=True) == json.dumps(right, sort_keys=True)


def deep_merge(base, ours, theirs, _path="") -> tuple[Any, bool]:
    """Recursive merge: one-sided changes win; two-sided identical collapse;
    two-sided different changes conflict (ours kept)."""
    if deep_equal(ours, theirs):
        return ours, False
    if deep_equal(base, ours):
        return theirs, False
    if deep_equal(base, theirs):
        return ours, False
    if isinstance(ours, dict) and isinstance(theirs, dict) and isinstance(base, dict):
        merged = dict(ours)
        conflict = False
        for key in set(base) | set(ours) | set(theirs):
            b, o, t = base.get(key), ours.get(key), theirs.get(key)
            if deep_equal(o, t):
                merged[key] = o
            elif deep_equal(b, o):
                merged[key] = t
            elif deep_equal(b, t):
                merged[key] = o
            elif isinstance(o, dict) and isinstance(t, dict) and isinstance(b, dict):
                merged[key], key_conflict = deep_merge(b, o, t, _path + "." + key)
                conflict = conflict or key_conflict
            elif isinstance(o, list) and isinstance(t, list) and isinstance(b, list):
                merged[key], key_conflict = deep_merge(b, o, t, _path + "." + key)
                conflict = conflict or key_conflict
            else:
                merged[key] = o
                conflict = True  # scalar two-sided change
                print(f"[CONFLICT] at {_path or '<root>'}: "
                      f"base={json.dumps(b, ensure_ascii=False)[:60]} "
                      f"ours={json.dumps(o, ensure_ascii=False)[:60]} "
                      f"theirs={json.dumps(t, ensure_ascii=False)[:60]}", file=sys.stderr)
        return merged, conflict
    if isinstance(ours, list) and isinstance(theirs, list) and isinstance(base, list):
        # Align list items by their id (JSON UI views carry stable ids); index
        # fallback for id-less entries. Merged order follows ours, new items
        # from theirs are appended.
        def index(items: list) -> dict:
            indexed = {}
            for position, item in enumerate(items):
                key = item.get("id") if isinstance(item, dict) and "id" in item else f"#{position}"
                if key not in indexed:
                    indexed[key] = item
            return indexed

        base_index, our_index, their_index = index(base), index(ours), index(theirs)
        merged_list: list = []
        conflict = False
        for item in ours:
            key = item.get("id") if isinstance(item, dict) and "id" in item else f"#{len(merged_list)}"
            b = base_index.get(key)
            t = their_index.get(key)
            if t is None:
                merged_list.append(item)  # only ours has it (new or kept)
                if b is not None and not deep_equal(b, item):
                    conflict = True  # changed here, deleted there
                continue
            if isinstance(item, dict) and isinstance(t, dict) and isinstance(b, dict):
                merged_item, item_conflict = deep_merge(b, item, t, _path + "[" + str(key) + "]")
                merged_list.append(merged_item)
                conflict = conflict or item_conflict
            else:
                merged_list.append(item)
        for key, t in their_index.items():
            if key not in our_index:
                merged_list.append(t)  # added on theirs
        return merged_list, conflict
    return ours, True


def merge_documents(base: dict, ours: dict, theirs: dict) -> tuple[dict, dict]:
    base_views, base_rest = flatten(base.get("assets", []))
    our_views, our_rest = flatten(ours.get("assets", []))
    their_views, their_rest = flatten(theirs.get("assets", []))

    conflicts: list[dict] = []
    merged_assets: list = []
    seen: set = set()

    all_keys = list(base_views) + [k for k in our_views if k not in base_views] + \
        [k for k in their_views if k not in base_views and k not in our_views]
    for key in all_keys:
        if key in seen:
            continue
        seen.add(key)
        b = base_views.get(key)
        o = our_views.get(key)
        t = their_views.get(key)
        if b is None:
            node = o if o is not None else t  # added on one side
        elif o is None and t is None:
            continue  # deleted on both sides
        elif o is None:
            if deep_equal(b, t):
                continue  # deleted on ours, untouched on theirs
            conflicts.append({"view": key, "kind": "delete-vs-change"})
            node = t
        elif t is None:
            if deep_equal(b, o):
                continue  # deleted on theirs, untouched on ours
            conflicts.append({"view": key, "kind": "delete-vs-change"})
            node = o
        else:
            node, conflicted = deep_merge(b, o, t, key[1])
            if conflicted:
                conflicts.append({"view": key, "kind": "two-sided-change"})
        merged_assets.append(node)

    # Non-view assets: take theirs when changed from base, ours otherwise.
    def index_rest(items: list) -> dict:
        indexed = {}
        for index, asset in enumerate(items):
            if isinstance(asset, str):
                name = asset
            elif isinstance(asset, dict):
                name = asset.get("id") or f"#{index}"
            else:
                name = f"#{index}"
            indexed[name] = asset
        return indexed

    our_rest_index = index_rest(our_rest)
    their_rest_index = index_rest(their_rest)
    base_rest_index = index_rest(base_rest)
    for name in {**base_rest_index, **our_rest_index, **their_rest_index}:
        # .get returns None when the side does not have the asset. That is
        # absence, not a JSON null to write back into the document.
        b = base_rest_index.get(name)
        o = our_rest_index.get(name)
        t = their_rest_index.get(name)
        if o is None and t is None:
            continue
        if o is None:
            if b is None or not deep_equal(b, t):
                if b is not None:
                    conflicts.append({"view": f"asset:{name}", "kind": "delete-vs-change"})
                merged_assets.append(t)
            continue
        if t is None:
            if b is None or not deep_equal(b, o):
                if b is not None:
                    conflicts.append({"view": f"asset:{name}", "kind": "delete-vs-change"})
                merged_assets.append(o)
            continue
        if deep_equal(o, t) or (b is not None and deep_equal(b, t)):
            merged_assets.append(o)
        elif b is not None and deep_equal(b, o):
            merged_assets.append(t)
        else:
            merged_assets.append(o)
            conflicts.append({"view": f"asset:{name}", "kind": "two-sided-change"})

    merged = {"version": ours.get("version", theirs.get("version", "0.1.1")),
              "assets": merged_assets}
    report = {
        "schema": SCHEMA,
        "conflicts": conflicts,
        "clean": not conflicts,
        "merged_views": len(seen),
    }
    return merged, report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("ours")
    parser.add_argument("theirs")
    parser.add_argument("--out", required=True, help="merged document path")
    parser.add_argument("--report", help="merge report path (JSON)")
    args = parser.parse_args(argv)

    merged, report = merge_documents(load(args.base), load(args.ours), load(args.theirs))
    Path(args.out).write_text(
        json.dumps(merged, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    if args.report:
        Path(args.report).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(
        f"merged: {report['merged_views']} views, "
        f"{len(report['conflicts'])} conflicts -> {args.out}"
    )
    return 0 if report["clean"] else 1


if __name__ == "__main__":
    sys.exit(main())
