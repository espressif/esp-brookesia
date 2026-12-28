"""Command line entry point for the JSON UI AOT code generator."""

from __future__ import annotations

import argparse
import copy
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from .annotations import (
    apply_annotations,
    apply_document_annotations,
    apply_document_i18n,
    load_aot_annotations,
    load_document_i18n,
    load_document_preload,
)
from .emit_images import validate_image_confinement
from .emitter import Emitter
from .errors import CodegenError
from .ir import load_ir, validate_ir
from .document_schema import build_document_schema
from .export_project import export_project
from .inspector_schema import build_inspector_fields, render_inspector_fields_js
from .rules import default_rules, load_rules
from .schema import build_schema

DEFAULT_ENV = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default"


def repo_root() -> Path:
    return Path(__file__).resolve().parents[3]


def default_ir_dump() -> str | None:
    root = repo_root()
    candidates = [
        root / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump",
        root / "tools" / "jsonui_codegen" / "host" / "build" / "jsonui_ir_dump",
    ]
    for candidate in candidates:
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return shutil.which("jsonui_ir_dump")


def default_rules_path() -> Path:
    return Path(__file__).resolve().parent.parent / "rules" / "rules.json"


def _root_pairs(args: argparse.Namespace) -> list[tuple[Path, Path]]:
    raw_reads = getattr(args, "read_root", None)
    raw_sources = getattr(args, "source_root", None)
    if not raw_reads or not raw_sources:
        return []
    reads = [raw_reads] if isinstance(raw_reads, (str, Path)) else list(raw_reads)
    sources = [raw_sources] if isinstance(raw_sources, (str, Path)) else list(raw_sources)
    return [(Path(read), Path(source)) for read, source in zip(reads, sources)]


def _resource_root_pairs(args: argparse.Namespace) -> list[tuple[Path, Path]]:
    raw_reads = getattr(args, "resource_read_root", None)
    raw_targets = getattr(args, "resource_target_root", None)
    if not raw_reads or not raw_targets:
        return []
    reads = [raw_reads] if isinstance(raw_reads, (str, Path)) else list(raw_reads)
    targets = [raw_targets] if isinstance(raw_targets, (str, Path)) else list(raw_targets)
    return [(Path(read), Path(target)) for read, target in zip(reads, targets)]


def _ir_dump_command(args: argparse.Namespace, output: str) -> None:
    ir_dump = args.ir_dump or os.environ.get("JSONUI_IR_DUMP") or default_ir_dump()
    if not ir_dump:
        raise CodegenError(
            "E100",
            "jsonui_ir_dump not found; build tools/jsonui_codegen/host or pass --ir-dump",
        )
    command = [ir_dump, "--doc", args.doc, "--out", output, "--env", args.env]
    if args.theme:
        command += ["--theme", args.theme]
    if args.font_set:
        command += ["--font-set", args.font_set]
    if args.image_set:
        command += ["--image-set", args.image_set]
    pairs = _root_pairs(args)
    if pairs:
        read_root, source_root = pairs[0]
        command += ["--read-root", str(read_root), "--source-root", str(source_root)]
    subprocess.run(command, check=True)


def _load_rules(path: str | None) -> dict:
    if path:
        return load_rules(path)
    default_path = default_rules_path()
    if default_path.is_file():
        return load_rules(default_path)
    return default_rules()


def _doc_name(args: argparse.Namespace) -> str:
    if args.name:
        return args.name
    source = getattr(args, "doc", None) or getattr(args, "ir", None)
    return Path(source).resolve().parent.name


def cmd_ir(args: argparse.Namespace) -> int:
    _ir_dump_command(args, args.out)
    print(f"IR written: {args.out}")
    return 0


def _parse_target(spec: str) -> tuple[str, str]:
    name, separator, env = spec.partition("=")
    name = name.strip()
    env = env.strip()
    if not separator or not name or not env:
        raise CodegenError(
            "E101",
            f"invalid --target {spec!r}; expected NAME=key=value,key=value",
        )
    if not all(character.isalnum() or character in "._-" for character in name):
        raise CodegenError("E101", f"invalid target name {name!r}")
    return name, env


_RESOURCE_PATH_KEYS = {"src", "primary_src", "doc"}
_ASSET_RESOURCE_KEYS = {"src", "primary_src"}


def _logical_resource_path(value: str, read_root: Path, source_root: Path) -> str:
    """Map a staged absolute path back onto the stable export root."""
    path = Path(value)
    if not path.is_absolute():
        return value
    try:
        relative = path.resolve().relative_to(read_root.resolve())
    except (OSError, ValueError):
        return value
    if not relative.parts or relative.parts[0] == "..":
        return value
    mapped = os.path.normpath(str(source_root / relative))
    if not source_root.is_absolute():
        return mapped.replace("\\", "/")
    return mapped


def _rewrite_saved_resource_paths(
    value,
    read_root: Path,
    source_root: Path,
    *,
    keys: set[str] | frozenset[str] = _RESOURCE_PATH_KEYS,
    list_keys: tuple[str, ...] = ("fallback_srcs", "dependencies"),
):
    """Rewrite IR resource paths after the emitter has read the real files."""
    if isinstance(value, dict):
        rewritten = {}
        for key, item in value.items():
            if key in keys and isinstance(item, str):
                rewritten[key] = _logical_resource_path(item, read_root, source_root)
            elif key in list_keys and isinstance(item, list):
                rewritten[key] = [
                    _logical_resource_path(entry, read_root, source_root)
                    if isinstance(entry, str) else entry
                    for entry in item
                ]
            else:
                rewritten[key] = _rewrite_saved_resource_paths(
                    item, read_root, source_root, keys=keys, list_keys=list_keys
                )
        return rewritten
    if isinstance(value, list):
        return [
            _rewrite_saved_resource_paths(
                item, read_root, source_root, keys=keys, list_keys=list_keys
            )
            for item in value
        ]
    return value


def _store_ir(ir: dict, ir_path: Path, args: argparse.Namespace) -> None:
    resource_pairs = _resource_root_pairs(args)
    pairs = _root_pairs(args)
    stored = ir
    if resource_pairs or pairs:
        stored = copy.deepcopy(ir)
        for read_root, target_root in resource_pairs:
            stored = _rewrite_saved_resource_paths(
                stored,
                read_root,
                target_root,
                keys=_ASSET_RESOURCE_KEYS,
                list_keys=("fallback_srcs",),
            )
        for read_root, source_root in pairs:
            stored = _rewrite_saved_resource_paths(stored, read_root, source_root)
    ir_path.write_text(
        json.dumps(stored, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def _confinement_roots(args: argparse.Namespace) -> list[Path] | None:
    raw = getattr(args, "confinement_root", None)
    if not raw:
        return None
    items = [raw] if isinstance(raw, (str, Path)) else list(raw)
    return [Path(item).resolve() for item in items]


def _validate_ir_confinement(
    ir: dict,
    doc_path: str | Path | None,
    allowed_roots: list[Path] | None,
) -> None:
    """Enforce directory confinement on parsed IR assets before codegen reads files."""
    if not allowed_roots:
        return
    validate_image_confinement(ir, doc_path, allowed_roots)
    system_fonts = (repo_root() / "system" / "brookesia_system_super" / "resource" / "fonts").resolve()
    font_roots = list(allowed_roots) + [system_fonts]
    doc_dir = Path(doc_path).resolve().parent if doc_path is not None else None
    for font in ir.get("fonts", []):
        if not isinstance(font, dict):
            continue
        candidates: list[str] = []
        primary = font.get("primary_src")
        if isinstance(primary, str) and primary:
            candidates.append(primary)
        for fb in font.get("fallback_srcs") or []:
            if isinstance(fb, str) and fb:
                candidates.append(fb)
        for src in candidates:
            path = Path(src)
            if not path.is_absolute():
                if doc_dir is None:
                    continue
                path = doc_dir / path
            resolved = path.resolve()
            if resolved.is_file() and not any(
                resolved.is_relative_to(root) for root in font_roots
            ):
                raise CodegenError(
                    "E304",
                    f"parsed font asset escapes allowed runtime root: {src!r} ({resolved})",
                )


def _load_ir(args: argparse.Namespace, ir_path: Path) -> dict:
    ir = load_ir(ir_path)
    annotations = load_aot_annotations(
        args.doc, [str(screen.get("id")) for screen in ir.get("screens", [])]
    )
    apply_annotations(ir, annotations)
    apply_document_annotations(ir, load_document_preload(args.doc))
    apply_document_i18n(ir, load_document_i18n(args.doc))
    return ir


def cmd_build(args: argparse.Namespace) -> int:
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    rules = _load_rules(args.rules)
    targets = getattr(args, "target", None) or []
    allowed_roots = _confinement_roots(args)
    if targets:
        if args.ir:
            raise CodegenError("E101", "--target cannot be combined with --ir")
        seen: set[str] = set()
        for spec in targets:
            name, env = _parse_target(spec)
            if name in seen:
                raise CodegenError("E101", f"duplicate target name {name!r}")
            seen.add(name)
            target_args = argparse.Namespace(**vars(args))
            target_args.env = env
            target_dir = out_dir / name
            target_dir.mkdir(parents=True, exist_ok=True)
            target_ir = target_dir / "ir.json"
            _ir_dump_command(target_args, str(target_ir))
            ir = _load_ir(args, target_ir)
            _validate_ir_confinement(ir, args.doc, allowed_roots)
            emitter = Emitter(
                _doc_name(args), ir, rules, target_dir, force=args.force,
                doc_path=args.doc, allowed_asset_roots=allowed_roots,
                split_pages=bool(getattr(args, "split_pages", False)),
            )
            for path in emitter.write():
                print(f"generated: {path}")
            _store_ir(ir, target_ir, target_args)
        return 0

    if args.ir:
        ir_path = Path(args.ir)
        asset_base: str | Path | None = ir_path
    else:
        ir_path = out_dir / "ir.json"
        _ir_dump_command(args, str(ir_path))
        asset_base = args.doc
    ir = _load_ir(args, ir_path)
    _validate_ir_confinement(ir, asset_base, allowed_roots)
    emitter = Emitter(
        _doc_name(args), ir, rules, out_dir, force=args.force,
        doc_path=asset_base, allowed_asset_roots=allowed_roots,
        split_pages=bool(getattr(args, "split_pages", False)),
    )
    written = emitter.write()
    if args.ir is None:
        _store_ir(ir, ir_path, args)
    for path in written:
        print(f"generated: {path}")
    return 0


def cmd_emit(args: argparse.Namespace) -> int:
    ir = load_ir(args.ir)
    emitter = Emitter(
        _doc_name(args),
        ir,
        _load_rules(args.rules),
        args.out,
        force=args.force,
        doc_path=args.ir,
        split_pages=bool(getattr(args, "split_pages", False)),
    )
    for path in emitter.write():
        print(f"generated: {path}")
    return 0


def cmd_verify(args: argparse.Namespace) -> int:
    ir = load_ir(args.ir)
    validate_ir(ir)
    screens = ir.get("screens", [])
    node_count = 0

    def walk(node: dict) -> None:
        nonlocal node_count
        node_count += 1
        for child in node.get("children", []):
            walk(child)

    for screen in screens:
        walk(screen["root"])
    print(f"schema={ir.get('schema')} screens={len(screens)} nodes={node_count} flows={len(ir.get('flows', []))}")
    return 0


def cmd_schema(args: argparse.Namespace) -> int:
    schema = build_schema(_load_rules(args.rules))
    text = json.dumps(schema, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"schema written: {args.out}")
    else:
        sys.stdout.write(text)
    return 0


def cmd_doc_schema(args: argparse.Namespace) -> int:
    schema = build_document_schema(_load_rules(args.rules))
    text = json.dumps(schema, indent=2, ensure_ascii=False) + "\n"
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"document schema written: {args.out}")
    else:
        sys.stdout.write(text)
    return 0


def cmd_inspector_fields(args: argparse.Namespace) -> int:
    data = build_inspector_fields(_load_rules(args.rules))
    text = render_inspector_fields_js(data)
    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print(f"inspector fields written: {args.out}")
    else:
        sys.stdout.write(text)
    return 0


def cmd_export(args: argparse.Namespace) -> int:
    output = export_project(
        Path(args.doc),
        Path(args.out),
        name=args.name,
        board=args.board,
        repo=Path(args.repo_root) if args.repo_root else None,
        env=args.env,
        force=args.force,
        font_set=Path(args.font_set) if args.font_set else None,
        theme=Path(args.theme) if args.theme else None,
        image_set=Path(args.image_set) if args.image_set else None,
        hooks_template=Path(args.hooks_template) if args.hooks_template else None,
        skip_littlefs_json=bool(args.skip_littlefs_json),
    )
    print(f"exported project: {output}")
    return 0


def cmd_import_runtime(args: argparse.Namespace) -> int:
    from .importer import import_runtime

    result = import_runtime(
        Path(args.archive),
        Path(args.out),
        name=args.name,
        export=not args.no_export,
        board=args.board,
        env=args.env,
        force=args.force,
        repo=Path(args.repo_root) if args.repo_root else None,
        export_out=Path(args.export_out) if args.export_out else None,
        font_set=Path(args.font_set) if args.font_set else None,
        theme=Path(args.theme) if args.theme else None,
        image_set=Path(args.image_set) if args.image_set else None,
        max_file_size=args.max_file_size,
        max_total_size=args.max_total_size,
        replace_out=args.replace_out,
    )
    print(f"imported runtime: {result.runtime_root}")
    print(f"manifest written: {Path(args.out) / 'import-manifest.json'}")
    if not args.no_export:
        print(f"exported project: {result.manifest.get('exported_project')}")
    return 0


def cmd_import_figma(args: argparse.Namespace) -> int:
    from .figma_convert import convert_document
    from .figma_fetch import FigmaClient, FigmaImageError, fill_to_png, parse_file_url

    ref = parse_file_url(args.url)
    client = FigmaClient(token=args.token or os.environ.get("FIGMA_TOKEN", ""))
    file_json = (
        client.get_file_nodes(ref.file_key, [args.node])
        if args.node
        else client.get_file(ref.file_key)
    )
    if args.node and args.node in file_json.get("nodes", {}):
        file_json = {
            "document": file_json["nodes"][args.node]["document"],
            "name": file_json.get("name", "figma"),
        }
    result = convert_document(
        file_json,
        node_id=args.node,
        density=args.density,
        screen_name=args.screen,
    )
    out = Path(args.out)
    (out / "root.json").write_text(
        json.dumps(result.document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (out / "import-report.json").write_text(
        json.dumps(result.report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    image_refs = [image["image_ref"] for image in result.images]
    urls = client.get_image_fills(ref.file_key) if image_refs else {}
    missing = []
    for image in result.images:
        url = urls.get(image["image_ref"])
        if not url:
            missing.append(image["id"])
            continue
        try:
            png = fill_to_png(image["id"], client.download_binary(url))
        except FigmaImageError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        (out / f"{image['id']}.png").write_bytes(png)
    if missing:
        print(
            "error: Figma image fill has no download URL for " + ", ".join(missing),
            file=sys.stderr,
        )
        return 1

    issues = [item for item in result.report["issues"] if item["level"] == "error"]
    print(
        f"imported '{result.report['screen']}' from Figma: "
        f"{result.report['converted_nodes']} nodes converted, "
        f"{len(result.images)} images, {len(result.report['issues'])} notes"
    )
    if issues:
        for item in issues:
            print(f"  [error] {item['node']}: {item['message']}", file=sys.stderr)
        return 1
    print(f"document written: {out / 'root.json'}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="jsonui_codegen", description="JSON UI AOT code generator")
    sub = parser.add_subparsers(dest="command", required=True)

    ir_parser = sub.add_parser("ir", help="run the host IR dumper")
    ir_parser.add_argument("--doc", required=True)
    ir_parser.add_argument("--out", required=True)
    ir_parser.add_argument("--env", default=DEFAULT_ENV)
    ir_parser.add_argument("--ir-dump")
    ir_parser.add_argument("--theme")
    ir_parser.add_argument("--font-set")
    ir_parser.add_argument("--image-set")
    ir_parser.add_argument("--read-root")
    ir_parser.add_argument("--source-root")
    ir_parser.set_defaults(func=cmd_ir)

    build_parser = sub.add_parser("build", help="dump IR and emit C")
    build_parser.add_argument("--doc", required=True)
    build_parser.add_argument("--out", required=True, help="output directory")
    build_parser.add_argument("--ir", help="reuse an existing ir.json")
    build_parser.add_argument("--env", default=DEFAULT_ENV)
    build_parser.add_argument(
        "--target",
        action="append",
        metavar="NAME=ENV",
        help="emit one output set per target under <out>/<name>, e.g. "
             "phone=width=320,height=480,density=2.0,language=en,theme=default",
    )
    build_parser.add_argument("--ir-dump")
    build_parser.add_argument("--rules")
    build_parser.add_argument("--name", help="document name used for symbols/files")
    build_parser.add_argument("--force", action="store_true", help="overwrite ui_handlers.c/h")
    build_parser.add_argument(
        "--split-pages",
        action="store_true",
        help="emit one C translation unit per screen plus shared pages_common.{h,c}",
    )
    build_parser.add_argument("--theme")
    build_parser.add_argument("--font-set")
    build_parser.add_argument("--image-set")
    build_parser.add_argument("--read-root", action="append")
    build_parser.add_argument("--source-root", action="append")
    build_parser.add_argument("--resource-read-root", action="append")
    build_parser.add_argument("--resource-target-root", action="append")
    build_parser.add_argument("--confinement-root", action="append")
    build_parser.set_defaults(func=cmd_build)

    emit_parser = sub.add_parser("emit", help="emit C from an existing ir.json")
    emit_parser.add_argument("--ir", required=True)
    emit_parser.add_argument("--out", required=True)
    emit_parser.add_argument("--rules")
    emit_parser.add_argument("--name")
    emit_parser.add_argument("--force", action="store_true")
    emit_parser.add_argument(
        "--split-pages",
        action="store_true",
        help="emit one C translation unit per screen plus shared pages_common.{h,c}",
    )
    emit_parser.set_defaults(func=cmd_emit)

    verify_parser = sub.add_parser("verify", help="validate ir.json")
    verify_parser.add_argument("--ir", required=True)
    verify_parser.set_defaults(func=cmd_verify)

    schema_parser = sub.add_parser("schema", help="emit the JSON Schema for the AOT IR")
    schema_parser.add_argument("--out", help="output path (default: stdout)")
    schema_parser.add_argument("--rules")
    schema_parser.set_defaults(func=cmd_schema)

    doc_schema_parser = sub.add_parser(
        "doc-schema", help="emit the JSON Schema for editor document JSON"
    )
    doc_schema_parser.add_argument("--out", help="output path (default: stdout)")
    doc_schema_parser.add_argument("--rules")
    doc_schema_parser.set_defaults(func=cmd_doc_schema)

    inspector_parser = sub.add_parser(
        "inspector-fields", help="emit the browser Inspector field table from rules.json"
    )
    inspector_parser.add_argument("--out", help="output path (default: stdout)")
    inspector_parser.add_argument("--rules")
    inspector_parser.set_defaults(func=cmd_inspector_fields)

    figma_parser = sub.add_parser(
        "import-figma", help="import a Figma design (REST) into a JSON UI document (E5-a)"
    )
    figma_parser.add_argument("--url", required=True, help="Figma file/design URL")
    figma_parser.add_argument("--node", help="node-id to import (default: first top-level frame)")
    figma_parser.add_argument("--token", help="Figma access token (default: $FIGMA_TOKEN)")
    figma_parser.add_argument("--out", required=True, help="output document directory")
    figma_parser.add_argument("--screen", help="viewScreen id (default: frame name)")
    figma_parser.add_argument("--density", type=float, default=1.0)
    figma_parser.set_defaults(func=cmd_import_figma)

    import_parser = sub.add_parser(
        "import-runtime",
        help="safely unpack + validate a ui-studio runtime/full ZIP, emit manifest, then export",
    )
    import_parser.add_argument("--archive", required=True, help="path to runtime/full project .zip")
    import_parser.add_argument("--out", required=True, help="workdir for extracted runtime + manifest")
    import_parser.add_argument("--name", help="app name passed to export")
    import_parser.add_argument("--no-export", action="store_true",
                               help="only unpack + validate + manifest; skip export")
    import_parser.add_argument("--export-out", help="exported project output directory")
    import_parser.add_argument("--board", default="esp32_p4x_function_ev")
    import_parser.add_argument("--repo-root", help="ESP-Brookesia checkout root")
    import_parser.add_argument("--env", default=DEFAULT_ENV)
    import_parser.add_argument("--font-set")
    import_parser.add_argument("--theme")
    import_parser.add_argument("--image-set")
    import_parser.add_argument(
        "--force", action="store_true", help="regenerate output while preserving user/"
    )
    import_parser.add_argument(
        "--replace-out", action="store_true",
        help="explicitly authorize replacing a non-empty --out directory",
    )
    import_parser.add_argument("--max-file-size", type=int, default=256 * 1024 * 1024,
                               help="per-file uncompressed size limit (bytes, default 256 MiB)")
    import_parser.add_argument("--max-total-size", type=int, default=256 * 1024 * 1024,
                               help="total uncompressed size limit (bytes, default 256 MiB)")
    import_parser.set_defaults(func=cmd_import_runtime)

    export_parser = sub.add_parser(
        "export", help="export a complete native host + ESP-IDF project"
    )
    export_parser.add_argument("--doc", required=True)
    export_parser.add_argument("--out", required=True, help="project output directory")
    export_parser.add_argument("--name", help="document/app name")
    export_parser.add_argument("--board", default="esp32_p4x_function_ev")
    export_parser.add_argument("--repo-root", help="ESP-Brookesia checkout root")
    export_parser.add_argument("--env", default=DEFAULT_ENV)
    export_parser.add_argument("--font-set")
    export_parser.add_argument("--theme")
    export_parser.add_argument("--image-set")
    export_parser.add_argument(
        "--hooks-template",
        help="seed user/app_hooks.cpp from a custom C++ hooks template file on initial export",
    )
    export_parser.add_argument(
        "--skip-littlefs-json",
        action="store_true",
        help="skip copying design-time JSON files into idf/littlefs for pure AOT Native C builds",
    )
    export_parser.add_argument(
        "--force", action="store_true", help="regenerate output while preserving user/"
    )
    export_parser.set_defaults(func=cmd_export)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except CodegenError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    except subprocess.CalledProcessError as error:
        print(f"error: IR dumper failed with exit code {error.returncode}", file=sys.stderr)
        return error.returncode or 2
