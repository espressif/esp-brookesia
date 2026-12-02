#!/usr/bin/env python3
"""MARS-7 / T4 machine-readable D -> E acceptance contract.

`tools/jsonui_library/acceptance/d_to_e_contract.json` freezes the D-side
artifacts (path + sha256), the structural facts E can rely on, the reproducible
gates with their criteria, and the boundaries that stay INCOMPLETE. This script
is the drift detector for that contract: it re-hashes every declared artifact
and re-derives the structural facts from the source JSON.

  python3 tools/jsonui_library/check_contract.py           # verify (default)
  python3 tools/jsonui_library/check_contract.py --write   # refresh hashes/facts

Exit codes: 0 = PASS, 1 = drift, 2 = INCOMPLETE (contract or artifact missing).
A missing artifact is INCOMPLETE, never a PASS.

The contract is consumed by Agent E (`fixtures.yaml` / `fixture_manifest` /
`run_poc.py` for IT-01 / IT-07); this script does not modify any E-owned file.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONTRACT = ROOT / "tools" / "jsonui_library" / "acceptance" / "d_to_e_contract.json"


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _walk(node: object):
    if isinstance(node, dict):
        yield node
        for child in node.get("children") or []:
            yield from _walk(child)
    elif isinstance(node, list):
        for item in node:
            yield from _walk(item)


def derive_structure(root: Path) -> dict:
    """Structural facts that can be read straight from the library sources."""
    library = root / "tools" / "jsonui_library"
    index = json.loads((library / "index.json").read_text(encoding="utf-8"))
    assets = json.loads((library / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]
    screens = [asset for asset in assets if asset.get("type") == "viewScreen"]
    if len(screens) != 1:
        raise ValueError(f"control_center must have exactly one viewScreen root, found {len(screens)}")
    refs: dict[str, int] = {}
    for node in _walk(screens[0]):
        if node.get("type") == "templateRef":
            refs[node["templateId"]] = refs.get(node["templateId"], 0) + 1
    flow = json.loads((library / "flows" / "main.json").read_text(encoding="utf-8"))
    runtime_actions: list[str] = []
    for meta in index["components"].values():
        component = json.loads((library / meta["path"]).read_text(encoding="utf-8"))
        for node in _walk(component.get("node") or {}):
            for event in node.get("events") or []:
                for effect in event.get("effects") or []:
                    if effect.get("type") == "emitAction" and effect.get("action"):
                        runtime_actions.append(effect["action"])
    return {
        "index": {
            "components": sorted(index["components"]),
            "screens": sorted(index["screens"]),
            "flows": sorted(index["flows"]),
        },
        "control_center": {
            "root_type": screens[0]["type"],
            "template_refs": dict(sorted(refs.items())),
            "template_refs_total": sum(refs.values()),
        },
        "flow_main": {
            "id": flow["id"],
            "initial": flow["initial"],
            "screens": flow["screens"],
            "transitions": len(flow.get("transitions") or []),
        },
        "runtime_actions": sorted(runtime_actions),
    }


def normalize_structure(structure: dict) -> dict:
    """Drop keys the checker cannot derive (`aot_entry` is gate-verified only)."""
    return {
        "index": {
            "components": sorted(structure["index"]["components"]),
            "screens": sorted(structure["index"]["screens"]),
            "flows": sorted(structure["index"]["flows"]),
        },
        "control_center": {
            "root_type": structure["control_center"]["root_type"],
            "template_refs": dict(sorted(structure["control_center"]["template_refs"].items())),
            "template_refs_total": structure["control_center"]["template_refs_total"],
        },
        "flow_main": {
            "id": structure["flow_main"]["id"],
            "initial": structure["flow_main"]["initial"],
            "screens": structure["flow_main"]["screens"],
            "transitions": structure["flow_main"]["transitions"],
        },
        "runtime_actions": sorted(structure.get("runtime_actions") or []),
    }


def verify(root: Path, contract_path: Path) -> int:
    if not contract_path.is_file():
        print(f"INCOMPLETE: contract missing: {contract_path}")
        return 2
    contract = json.loads(contract_path.read_text(encoding="utf-8"))

    failures = 0
    incomplete = 0
    for artifact in contract["artifacts"]:
        path = root / artifact["path"]
        if not path.is_file():
            print(f"[INCOMPLETE] {artifact['id']}: missing {artifact['path']}")
            incomplete += 1
            continue
        actual = sha256(path)
        if actual != artifact["sha256"]:
            print(f"[FAIL] {artifact['id']}: sha256 {actual} != frozen {artifact['sha256']}")
            failures += 1
        else:
            print(f"[PASS] {artifact['id']}: {artifact['path']}")

    expected = normalize_structure(contract["structure"])
    try:
        actual_structure = normalize_structure(derive_structure(root))
    except (FileNotFoundError, OSError) as error:
        print(f"[INCOMPLETE] structure: missing source file ({error})")
        incomplete += 1
    except (KeyError, ValueError) as error:
        print(f"[FAIL] structure: cannot derive ({error})")
        failures += 1
    else:
        if actual_structure != expected:
            print("[FAIL] structure: library sources drifted from the frozen contract")
            for key in expected:
                if actual_structure.get(key) != expected[key]:
                    print(f"    {key}: frozen={expected[key]} actual={actual_structure.get(key)}")
            failures += 1
        else:
            print("[PASS] structure: index + control_center + flows/main match the frozen contract")

    print(
        f"artifacts={len(contract['artifacts'])} failures={failures} incomplete={incomplete} "
        f"gates={len(contract['gates'])}"
    )
    if failures:
        return 1
    if incomplete:
        return 2
    return 0


def write(root: Path, contract_path: Path) -> int:
    if not contract_path.is_file():
        print(f"INCOMPLETE: contract missing: {contract_path}")
        return 2
    contract = json.loads(contract_path.read_text(encoding="utf-8"))
    missing = 0
    for artifact in contract["artifacts"]:
        path = root / artifact["path"]
        if not path.is_file():
            print(f"[INCOMPLETE] {artifact['id']}: missing {artifact['path']}")
            missing += 1
            continue
        artifact["sha256"] = sha256(path)
    if missing:
        print("refusing to write a contract with missing artifacts")
        return 2
    derived = derive_structure(root)
    contract["structure"].update(derived)
    contract_path.write_text(json.dumps(contract, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {contract_path.relative_to(root)}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="MARS-7 D->E contract verifier")
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--contract", type=Path, default=CONTRACT)
    parser.add_argument("--write", action="store_true", help="refresh sha256 values and structural facts")
    args = parser.parse_args(argv)
    if args.write:
        return write(args.root, args.contract)
    return verify(args.root, args.contract)


if __name__ == "__main__":
    sys.exit(main())
