#!/usr/bin/env python3
"""Validate the JSON-UI component library by compiling the playground document."""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
LIBRARY = ROOT / "tools" / "jsonui_library"


def load_components() -> list[dict]:
    index = json.loads((LIBRARY / "index.json").read_text(encoding="utf-8"))
    assets = []
    for name, meta in index["components"].items():
        path = LIBRARY / meta["path"]
        component = json.loads(path.read_text(encoding="utf-8"))
        component["id"] = name.replace("-", "_")
        assets.append(component)
    return assets


def build_playground(out: Path, env: str) -> int:
    assets = load_components()
    for screen in sorted((LIBRARY / "screens").glob("*.json")):
        if screen.name == "library-playground.json":
            continue
        assets.extend(json.loads(screen.read_text(encoding="utf-8"))["assets"])
    for flow in sorted((LIBRARY / "flows").glob("*.json")):
        assets.append(json.loads(flow.read_text(encoding="utf-8")))
    combined = {"version": "0.1.1", "assets": assets}
    doc = out / "library-playground.json"
    doc.parent.mkdir(parents=True, exist_ok=True)
    doc.write_text(json.dumps(combined, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    command = [
        sys.executable,
        "-m",
        "jsonui_codegen",
        "build",
        "--doc",
        str(doc),
        "--out",
        str(out / "generated"),
        "--name",
        "library_playground",
        "--env",
        env,
    ]
    return subprocess.run(command, env={"PYTHONPATH": str(ROOT / "tools" / "jsonui_codegen")}, check=False).returncode


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=Path("/tmp/jsonui-library-validate"), type=Path)
    parser.add_argument(
        "--env",
        default="width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default",
    )
    args = parser.parse_args()
    return build_playground(args.out, args.env)


if __name__ == "__main__":
    raise SystemExit(main())
