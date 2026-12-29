# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""One-command import of third-party GUI designer exports into ESP-Brookesia.

Unified flow (SquareLine Studio / NXP GUI Guider / plugin backends, any board
or custom display profile): point at a designer source project or an
exported UI tree, and the shared pipeline exports when possible, imports the
LVGL C sources, generates the ESP-IDF host project, audits widget/font use,
and with --build / --flash drives idf.py per board with auto-detection and a
mandatory chip check.

Examples:
    brookesia-gui-import --init ~/my_squareline_launcher --tool squareline --project project.spj --apply-kconfig --build
    brookesia-gui-import --tool squareline --example-dir ~/squareline_work path/to/ui --build
    brookesia-gui-import --init ~/my_guider_launcher --tool guider --project path/to/guider_export
    brookesia-gui-import --tool guider --example-dir ~/guider_work --project path/to/guider_project --build --flash
    brookesia-gui-import --tool guider --example-dir ~/guider_work path/to/exported --build
    brookesia-gui-import --tool lvglpro --project path/to/lvgl_pro_project --build
    brookesia-gui-import --tool lvglpro path/to/exported_lvgl_c_dir --home-screen main --build
    python3 -m brookesia_gui_import --tool squareline --example-dir ~/squareline_work \
        --project project.spj --board-profile my_panel.json
    python3 -m brookesia_gui_import --tool guider --example-dir ~/guider_work \
        --project p --plugin ./my_plugin.py
"""

import argparse
import contextlib
import os
import shutil
import sys
from pathlib import Path

from brookesia_gui_import import (
    bindings, boards, compat, pipeline, project_config, scaffold, skeleton,
)
from brookesia_gui_import.audit import (
    WIDGET_MAP, apply_sdkconfig_enables, audit, estimate_ui_flash_bytes, format_size,
)

BACKENDS = pipeline.BACKENDS
DEFAULT_EXAMPLE_DIRS = pipeline.DEFAULT_EXAMPLE_DIRS


def _detect_tool_in_dir(path):
    path = Path(path)
    if any(path.glob("*.spj")) or (path / "ui.c").is_file():
        return "squareline"
    if (any(path.glob("*.guiguider"))
            or (path / "generated" / "gui_guider.h").is_file()
            or (path / "gui_guider.h").is_file()):
        return "guider"
    if ((path / "project.xml").is_file()
            or (path / "file_list_gen.cmake").is_file()
            or any(path.glob("*_gen.h"))):
        return "lvglpro"
    return None


def _option_present(argv, name):
    return any(
        token == name or token.startswith(f"{name}=") for token in argv)


def _require_known_tool(parser, tool):
    if tool != "auto" and tool not in BACKENDS:
        parser.error(f"unknown --tool {tool!r}; available: "
                     + ", ".join(sorted(BACKENDS)))


def detect_tool_from_paths(value):
    """Infer designer backend from a project/export path or current example."""
    if value:
        path = Path(value).expanduser()
        if path.is_file():
            if path.suffix.lower() == ".spj":
                return "squareline"
            if path.suffix.lower() == ".guiguider":
                return "guider"
            if path.name == "project.xml":
                return "lvglpro"
        elif path.is_dir():
            detected = _detect_tool_in_dir(path)
            if detected:
                return detected
    cwd = Path.cwd().resolve()
    detected = _detect_tool_in_dir(cwd)
    if detected:
        return detected
    marker = skeleton.read_workspace_marker(cwd)
    if marker and marker.get("tool"):
        return str(marker["tool"])
    for tool, markers in skeleton.WORKSPACE_WRAPPERS.items():
        if any((cwd / name).exists() for name in markers):
            return tool
    return "squareline"


def resolve_example_dir(tool, explicit):
    if explicit:
        return Path(explicit).resolve()
    cwd = Path.cwd().resolve()
    markers = skeleton.WORKSPACE_WRAPPERS.get(tool, ())
    if any((cwd / name).exists() for name in markers):
        return cwd
    marker = skeleton.read_workspace_marker(cwd)
    if marker and marker.get("tool") in (None, tool):
        return cwd
    repo_root = skeleton.find_repo_root(cwd)
    example = DEFAULT_EXAMPLE_DIRS.get(tool)
    if not example:
        raise SystemExit(
            f"error: no default example directory for --tool {tool}; "
            "pass --example-dir DIR, or create a standalone workspace with "
            "--init DIR --project <project-or-export>")
    return repo_root / "examples" / "gui" / example


def _remove_path(path):
    path = Path(path)
    if path.is_symlink() or path.is_file():
        path.unlink()
    elif path.is_dir():
        shutil.rmtree(path)


def clean_example(example_dir, spec):
    example_dir = Path(example_dir)
    skeleton.validate_clean_target(example_dir, spec)
    marker = skeleton.read_workspace_marker(example_dir) or {}
    preserved = set(marker.get("preserved") or [])
    for rel in skeleton.generated_relpaths(spec):
        if rel not in preserved:
            _remove_path(example_dir / rel)
    for path in sorted(example_dir.glob("sdkconfig*")):
        if path.name not in preserved:
            _remove_path(path)
    for build_dir in sorted(example_dir.glob("build-*")):
        if build_dir.name not in preserved:
            _remove_path(build_dir)
    components_dir = example_dir / "components"
    if ("components" not in preserved and components_dir.is_dir()
            and not any(components_dir.iterdir())):
        components_dir.rmdir()
    print(f"cleaned generated files in {example_dir}")


def _report_app_size(example_dir, build_dir):
    """Report actual linked app binary size against the factory partition."""
    build_path = Path(example_dir) / build_dir
    candidates = [
        path for path in sorted(build_path.glob("*.bin"))
        if not path.name.startswith(("bootloader", "partition", "littlefs"))
        and not path.name.endswith("_flashed.bin")
    ]
    sizes = boards.read_partition_sizes_kb(Path(example_dir) / "partitions_16m.csv")
    factory_kb = sizes.get("factory")
    if not candidates or not factory_kb:
        return
    app = candidates[0]
    app_kb = (app.stat().st_size + 1023) // 1024
    margin_kb = factory_kb - app_kb
    print(f"  app size: {app_kb} KB / factory {factory_kb} KB "
          f"(margin {margin_kb} KB)")
    if margin_kb < 0:
        raise SystemExit(
            f"error: app binary {app_kb} KB exceeds factory partition "
            f"{factory_kb} KB; trim images/fonts or use a board profile "
            "with larger partitions")


def _tool_build_dir(example_dir, board_name):
    """Pick the generated build directory, avoiding preserved user dirs."""
    base = f"build-{board_name}"
    marker = skeleton.read_workspace_marker(example_dir) or {}
    preserved = set(marker.get("preserved") or [])
    if base not in preserved:
        return base
    candidate = f"{base}-import"
    suffix = 2
    while candidate in preserved:
        candidate = f"{base}-import-{suffix}"
        suffix += 1
    return candidate


def build_and_flash(example_dir, args, board_spec, target):
    build_dir = _tool_build_dir(example_dir, args.board)
    if build_dir != f"build-{args.board}":
        print(f"  build: using {build_dir} "
              f"(preserved build-{args.board} is left untouched)")
    # gen-bmgr-config writes into the source tree, so always regenerate
    # for the selected board before building (cheap; switching boards
    # without regenerating silently builds the wrong board config).
    print(f"  generating board config for {args.board} (target {target}) ...")
    boards.run_idf(example_dir, boards.board_gen_config_args(board_spec), target,
                   min_idf=board_spec.min_idf)
    if not (example_dir / build_dir / "sdkconfig").is_file():
        defaults = "sdkconfig.defaults"
        per_target = example_dir / f"sdkconfig.defaults.{target}"
        if per_target.is_file():
            defaults += f";sdkconfig.defaults.{target}"
        boards.run_idf(example_dir, ["-B", build_dir, "-D", f"IDF_TARGET={target}", "-D",
                                     f"SDKCONFIG_DEFAULTS={defaults}", "build"], target,
                       min_idf=board_spec.min_idf)
    else:
        boards.run_idf(example_dir, ["-B", build_dir, "build"], target,
                       min_idf=board_spec.min_idf)
    print("  build: OK")
    _report_app_size(example_dir, build_dir)
    if args.flash:
        print(f"  flashing to {args.flash} ... (close any serial monitor first)")
        boards.check_chip_before_flash(args.flash, board_spec, target)
        boards.run_idf(example_dir, ["-B", build_dir, "-p", args.flash, "flash"], target,
                       min_idf=board_spec.min_idf)
        print("  flash: OK — reset the board and check the screen/log")


def _select_board(args):
    if args.board_profile:
        return boards.load_board_profile(args.board_profile)
    if args.board:
        return boards.resolve_board(args.board)
    return None


def _load_cli_config(argv):
    pre = argparse.ArgumentParser(add_help=False)
    pre.add_argument("--config", default=None)
    pre.add_argument("--init", default=None)
    pre_args, _ = pre.parse_known_args(argv)
    config_path = pre_args.config
    if not config_path and not pre_args.init:
        config_path = project_config.find_cwd_config()
    if config_path:
        return config_path, project_config.load_config(config_path)
    return None, {}


def _config_flash_default(value):
    if isinstance(value, bool):
        return "__auto__" if value else None
    if isinstance(value, str) and value:
        return value
    return None


def main():
    config_path, cfg = _load_cli_config(sys.argv[1:])
    inline_bindings = cfg.get("bindings") if isinstance(cfg.get("bindings"), dict) else None
    config_bindings_path = cfg.get("bindings") if isinstance(cfg.get("bindings"), str) else None
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default=config_path,
                        help="unified JSON/YAML project config (gui_import.json): "
                             "project/board/policy/bindings/flags")
    parser.add_argument("--init", metavar="DIR", default=None,
                        help="scaffold a generic launcher example in DIR from --project "
                             "(config + bindings + launcher.sh + optional hooks)")
    parser.add_argument("--tool", default=cfg.get("tool", "auto"),
                        help="designer backend (default: auto-detect from project/export "
                             "path or cwd; built-in: "
                             + ", ".join(sorted(BACKENDS)) + "; plugins can add more)")
    parser.add_argument("export_dir", nargs="?", default=None,
                        help="designer project (auto-export) or exported UI directory")
    parser.add_argument("--project", default=cfg.get("project"),
                        help="designer source project (.spj file/project dir, "
                             ".guiguider file/project dir, or project.xml); "
                             "auto-exported via the backend")
    parser.add_argument("--spj", default=None,
                        help="backward-compatible SquareLine alias for --project")
    parser.add_argument("--plugin", action="append",
                        default=list(cfg.get("plugins") or []),
                        help="Python file/module extending backends or boards/display "
                             "profiles (repeatable)")
    parser.add_argument("--board-profile",
                        default=cfg.get("board_profile"),
                        help="JSON board/display profile or ESP Board Manager board "
                             "directory (extends to other screen drivers)")
    parser.add_argument("--example-dir",
                        default=cfg.get("example_dir"),
                        help="example or workspace root (default: cwd if it looks "
                             "like a bundled example, else examples/gui/<tool>_launcher; "
                             "GUI Guider has no bundled example, so pass --example-dir "
                             "or use --init)")
    parser.add_argument("--home-screen", default=cfg.get("home_screen"),
                        help="home screen override (backend-specific name)")
    parser.add_argument("--expect-lvgl", default=cfg.get("expect_lvgl", "9.5"),
                        help="expected LVGL major.minor (default: 9.5)")
    parser.add_argument("--allow-version-mismatch",
                        action="store_true",
                        default=bool(cfg.get("allow_version_mismatch", False)),
                        help="import even when the designer tool or LVGL version does "
                             "not match the supported compatibility matrix")
    parser.add_argument("--resolution-policy",
                        default=cfg.get("resolution_policy", "auto"),
                        choices=("auto", "fill", "center", "error"),
                        help="designer canvas vs target display resolution: auto "
                             "(scale near-aspect, else keep centred), fill, center, "
                             "or error (default: auto)")
    parser.add_argument("--apply-kconfig", action="store_true",
                        default=bool(cfg.get("apply_kconfig", False)),
                        help="append missing LV_USE_*/LV_FONT_* enables to sdkconfig.defaults")
    parser.add_argument("--build", action="store_true",
                        default=bool(cfg.get("build", False)),
                        help="build the example after import")
    parser.add_argument("--bindings", default=config_bindings_path,
                        help="declarative bindings JSON/YAML file (events + data); "
                             "auto-detected from gui_bindings.json in the example")
    parser.add_argument("--clean", action="store_true",
                        help="delete generated files (skeleton, UI sources, build dirs) and exit")
    parser.add_argument("--check", action="store_true",
                        help="preflight only: validate tool/project/board/resolution and exit "
                             "without writing or building")
    parser.add_argument("--no-cache", action="store_true",
                        default=bool(cfg.get("no_cache", False)),
                        help="disable the ~/.cache/brookesia-gui-import export/runtime cache")
    parser.add_argument("--list-boards", action="store_true",
                        help="list built-in and registered custom board/display profiles and exit")
    parser.add_argument("--list-plugins", action="store_true",
                        help="list loaded backends and board/display profiles and exit")
    parser.add_argument("--list-versions", action="store_true",
                        help="print supported designer-tool / LVGL compatibility matrix and exit")
    parser.add_argument("--flash", nargs="?", const="__auto__",
                        default=_config_flash_default(cfg.get("flash")),
                        help="flash after build (bare --flash auto-detects the port)")
    parser.add_argument("--board", default=cfg.get("board"),
                        help="board name, board directory, or board profile JSON "
                             "(default: auto-detect from flash port, else "
                             "esp32_p4x_function_ev)")
    parser.add_argument("--idf-target", default=cfg.get("idf_target"),
                        help="IDF target (default: derived from the board profile)")
    args = parser.parse_args()
    # Positional path overrides the config's default project (so
    # `--config gui_import.json other_project` works), while explicit
    # --project/--project= on the command line still conflicts with it.
    project_flag = _option_present(sys.argv[1:], "--project")
    spj_flag = _option_present(sys.argv[1:], "--spj")
    if (args.export_dir and cfg.get("project")
            and not project_flag and not spj_flag):
        args.project = None

    if args.no_cache:
        os.environ["BROOKESIA_GUI_IMPORT_NO_CACHE"] = "1"
    pipeline.load_plugins(args.plugin)
    if args.list_versions:
        for line in compat.matrix_rows():
            print(line)
        return 0
    if args.list_boards:
        for line in boards.describe_boards():
            print(line)
        return 0
    if args.list_plugins:
        print("backends: " + ", ".join(sorted(BACKENDS)))
        print("plugins: " + (", ".join(args.plugin) if args.plugin else "(none)"))
        for line in boards.describe_boards():
            if "source=custom" in line:
                print("custom board: " + line)
        return 0
    _require_known_tool(parser, args.tool)
    if args.project and args.spj:
        parser.error("use either --project or --spj, not both")
    if args.board and args.board_profile:
        parser.error("use either --board or --board-profile, not both")
    if args.init:
        if not (args.project or args.spj):
            parser.error("--init requires --project <designer project>")
        if args.export_dir:
            parser.error("--init does not take a positional path")
        result = scaffold.create_scaffold(
            args.init, args.project or args.spj, tool=args.tool,
            board=args.board_profile or args.board,
            bindings_path=args.bindings,
            resolution_policy=args.resolution_policy,
            idf_target=args.idf_target)
        print(f"scaffolded launcher example in {result['example_dir']}")
        print(f"  tool: {result['tool']}, project: {result['project']}")
        print(f"  config: {result['config']}")
        print(f"  bindings: {result['bindings']}")
        print(f"  launcher: {result['launcher']}")
        return 0
    if args.tool == "auto":
        args.tool = detect_tool_from_paths(args.project or args.spj or args.export_dir)
        print(f"  auto-selected tool: {args.tool}")
    _require_known_tool(parser, args.tool)
    if (args.project or args.spj) and args.export_dir:
        parser.error("pass either --project/--spj or a positional path, not both")

    spec = BACKENDS[args.tool]()
    if args.example_dir is None and args.config:
        args.example_dir = str(Path(args.config).resolve().parent)
    example_dir = resolve_example_dir(args.tool, args.example_dir)
    if args.clean:
        clean_example(example_dir, spec)
        return 0
    bindings_payload, bindings_source = bindings.binding_config_for(
        example_dir, explicit_path=args.bindings,
        config_value=inline_bindings)
    if bindings_payload:
        bindings_payload = bindings.validate_config(bindings_payload)
    if args.flash and not args.build:
        parser.error("--flash requires --build")

    board_spec = _select_board(args)
    if args.flash:
        if args.flash == "__auto__":
            args.flash = None
        if board_spec is not None:
            if args.flash is None:
                args.flash = boards.find_port_for_chip(board_spec.chip)
                print(f"  auto-detected port for {board_spec.name}: {args.flash}")
        else:
            board_name, args.flash = boards.detect_board_and_port(args.flash)
            board_spec = boards.resolve_board(board_name)
            print(f"  auto-detected: board={board_name} port={args.flash}")
    elif board_spec is None:
        board_spec = boards.resolve_board(
            args.board or "esp32_p4x_function_ev")
    args.board = board_spec.name
    target = boards.board_target(board_spec, args.idf_target)
    display = board_spec.display_resolution
    if display:
        print(f"  board: {board_spec.name} (target {target}, display "
              f"{display[0]}x{display[1]})")

    dest_dir = example_dir / spec.ui_dir_name
    project_arg = args.project or args.spj
    origin_label = project_arg or args.export_dir or str(dest_dir)
    if project_arg and spec.export_project is None:
        parser.error(f"--tool {args.tool} cannot export a project headlessly; "
                     "export it in the maker tool and pass the exported directory")

    # Preflight validation runs before any writes in both --check and normal
    # runs (tool availability, LVGL/color depth, resolution/exports).
    preflight_input = None
    if project_arg:
        preflight_input = Path(project_arg).resolve()
    elif args.export_dir:
        preflight_input = Path(args.export_dir).resolve()
    elif dest_dir.exists():
        preflight_input = dest_dir
    if preflight_input is None:
        raise SystemExit(
            "error: no designer project/export path given and no existing "
            f"imported UI at {dest_dir}; pass --project or a positional path")
    if not preflight_input.exists():
        raise SystemExit(
            f"error: project/export path not found: {preflight_input}")
    if spec.preflight is not None:
        result = spec.preflight(
            preflight_input, target_resolution=display,
            resolution_policy=args.resolution_policy,
            expect_lvgl=args.expect_lvgl,
            allow_version_mismatch=args.allow_version_mismatch)
        for note in (result or {}).get("notes", []):
            print(f"  preflight: {note}")
    if args.check:
        display_text = f"{display[0]}x{display[1]}" if display else "unknown"
        print(f"  preflight: OK — tool={args.tool}, board={board_spec.name}, "
              f"target={target}, display={display_text}, "
              f"resolution-policy={args.resolution_policy}")
        return 0

    with contextlib.ExitStack() as stack:
        if project_arg:
            project_path = Path(project_arg).resolve()
            is_design_project = (spec.is_project is None
                                 or spec.is_project(project_path))
            if is_design_project:
                export_dir = stack.enter_context(spec.export_project(
                    project_path, target_resolution=display,
                    resolution_policy=args.resolution_policy))
            else:
                # --project/config also accepts an already-exported LVGL C
                # directory for backends whose source projects are optional.
                export_dir = project_path
                origin_label = str(project_path)
        elif args.export_dir:
            input_path = Path(args.export_dir).resolve()
            if spec.is_project is not None and spec.is_project(input_path):
                if spec.export_project is None:
                    parser.error(f"--tool {args.tool} cannot export a project "
                                 "headlessly; pass an exported directory")
                export_dir = stack.enter_context(spec.export_project(
                    input_path, target_resolution=display,
                    resolution_policy=args.resolution_policy))
                origin_label = str(input_path)
            else:
                export_dir = input_path
        else:
            export_dir = dest_dir

        merged_partitions = dict(spec.partitions_overrides)
        for name, size in board_spec.partition_overrides:
            merged_partitions[name] = size
        skeleton.ensure_skeleton(example_dir, spec, board=board_spec,
                                 partition_overrides=tuple(merged_partitions.items()))
        info = spec.import_export(
            export_dir, dest_dir, example_dir / "main" / spec.home_header_name,
            home_override=args.home_screen, expect_lvgl=args.expect_lvgl,
            allow_version_mismatch=args.allow_version_mismatch,
            target_resolution=display,
            resolution_policy=args.resolution_policy)

    fonts, widgets, custom_fonts = audit(dest_dir)
    estimate = estimate_ui_flash_bytes(dest_dir)
    print(f"  resource estimate: images {format_size(estimate['images'])}, "
          f"fonts {format_size(estimate['fonts'])}, "
          f"UI total {format_size(estimate['total'])}")
    if estimate.get("top"):
        top_text = ", ".join(
            f"{name} ~{format_size(size)}" for name, size in estimate["top"])
        print(f"  largest assets: {top_text}")
    planned_partitions, partition_note = boards.plan_partition_overrides(
        board_spec, merged_partitions, estimate["total"],
        protected=dict(board_spec.partition_overrides))
    print(f"  {partition_note}")
    if planned_partitions != tuple(merged_partitions.items()):
        skeleton.apply_partitions(example_dir, spec, planned_partitions)
        print("  partitions_16m.csv updated from resource estimate")
    binding_result = bindings.generate_bindings(
        example_dir / "main", dest_dir, spec.tool_name,
        bindings_payload or {})
    if bindings_source and binding_result["empty"]:
        print(f"  bindings: {bindings_source} has no events/data (stub generated)")
    elif not binding_result["empty"]:
        print(f"  bindings: {binding_result['events']} event(s), "
              f"{binding_result['data']} data binding(s) -> "
              f"{binding_result['source']}")
    print(f"imported {spec.tool_name} export (LVGL {info['export_version']}) from {origin_label}")
    if info.get("converted"):
        print(f"  converted {info['converted']} indexed image(s) I1/I8 -> RGB565A8")
    print(f"  sources: {dest_dir}")
    print(f"  home screen: {info['home_obj']} ({info['home_init']})")
    for note in info.get("notes", []):
        print(note)
    if fonts:
        print("  builtin fonts used -> ensure sdkconfig enables:")
        for name in fonts:
            print(f"    select LV_FONT_{name.upper()}")
    if custom_fonts:
        print(f"  custom fonts (compiled from fonts/): {', '.join(custom_fonts)}")
    if widgets:
        print("  widgets used -> ensure sdkconfig enables:")
        for name in widgets:
            print(f"    select {WIDGET_MAP[name]}")
    if args.apply_kconfig:
        apply_sdkconfig_enables(example_dir, fonts, widgets)

    if args.build:
        build_and_flash(example_dir, args, board_spec, target)
    else:
        build_dir = _tool_build_dir(example_dir, args.board)
        print("  next: build the example, e.g.")
        print(f'    idf.py -B {build_dir} -D IDF_TARGET={target} '
              ' -D SDKCONFIG_DEFAULTS=sdkconfig.defaults build')
    return 0


if __name__ == "__main__":
    sys.exit(main())
