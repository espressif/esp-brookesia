"""Render the per-document init entry point and build-list files."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from .common import c_string, sanitize_identifier
from .emit_flow import action_bindings
from .emit_i18n import i18n_plan
from .emit_resources import resource_plan


def _lazy_image_lines(doc_name: str, plan: dict[str, Any]) -> list[str]:
    lines = [f"static bool {doc_name}_lazy_image(const char *id)", "{"]
    lines.append("    if (id == NULL) {")
    lines.append("        return false;")
    lines.append("    }")
    for image_id, symbol in plan["lazy_images"]:
        lines.append(f"    if (strcmp(id, {c_string(image_id)}) == 0) {{")
        lines.append(f"        jsonui_image_register({c_string(image_id)}, &{symbol});")
        lines.append("        return true;")
        lines.append("    }")
    lines.append("    return false;")
    lines.append("}")
    return lines


def _lazy_font_lines(doc_name: str, plan: dict[str, Any]) -> list[str]:
    lines = [f"static bool {doc_name}_lazy_font(const char *id, int32_t size)", "{"]
    lines.append("    char path[512];")
    lines.append(f"    if (id == NULL || s_{doc_name}_asset_path == NULL) {{")
    lines.append("        return false;")
    lines.append("    }")
    for font_id, source, sizes in plan["lazy_fonts"]:
        for size in sizes:
            lines.append(
                f"    if (strcmp(id, {c_string(font_id)}) == 0 && size == {int(size)}) {{"
            )
            lines.append(
                f'        snprintf(path, sizeof(path), "%s/%s", s_{doc_name}_asset_path, '
                f"{c_string(source)});"
            )
            lines.append(
                f"        return jsonui_font_register_file({c_string(font_id)}, path, {int(size)});"
            )
            lines.append("    }")
    lines.append("    return false;")
    lines.append("}")
    return lines


def _ondemand_lines(doc_name: str, plan: dict[str, Any]) -> list[str]:
    lines = [f"bool {doc_name}_resource_load(const char *id)", "{"]
    lines.append("    if (id == NULL) {")
    lines.append("        return false;")
    lines.append("    }")
    for image_id, symbol in plan["ondemand_images"]:
        lines.append(f"    if (strcmp(id, {c_string(image_id)}) == 0) {{")
        lines.append(f"        jsonui_image_register({c_string(image_id)}, &{symbol});")
        lines.append("        return true;")
        lines.append("    }")
    for font_id, source, sizes in plan["ondemand_fonts"]:
        lines.append(f"    if (strcmp(id, {c_string(font_id)}) == 0) {{")
        lines.append("        char path[512];")
        lines.append(f"        if (s_{doc_name}_asset_path == NULL) {{ return false; }}")
        lines.append("        bool loaded = false;")
        for size in sizes:
            lines.append(
                f'        snprintf(path, sizeof(path), "%s/%s", s_{doc_name}_asset_path, '
                f"{c_string(source)});"
            )
            lines.append(
                f"        loaded = jsonui_font_register_file({c_string(font_id)}, path, "
                f"{int(size)}) || loaded;"
            )
        lines.append("        return loaded;")
        lines.append("    }")
    lines.append("    return false;")
    lines.append("}")
    return lines


def _i18n_lines(doc_name: str, plan: dict[str, Any]) -> list[str]:
    lines: list[str] = []
    languages = plan["languages"]
    lines.append(
        f"static const char *const {doc_name}_i18n_languages[] = {{"
        + ", ".join(c_string(language) for language in languages)
        + "};"
    )
    for index, (_, values) in enumerate(plan["entries"]):
        lines.append(
            f"static const char *const {doc_name}_i18n_text_{index}[] = {{"
            + ", ".join(c_string(value) for value in values)
            + "};"
        )
    lines.append(
        f"typedef struct {{ const char *id; const char *const *values; }} {doc_name}_i18n_entry_t;"
    )
    lines.append(f"static const {doc_name}_i18n_entry_t {doc_name}_i18n_texts[] = {{")
    for index, (key, _) in enumerate(plan["entries"]):
        lines.append(f"    {{{c_string(key)}, {doc_name}_i18n_text_{index}}},")
    lines.append("};")
    lines.append(f"static size_t s_{doc_name}_i18n_language = {plan['default_index']};")
    lines.append(f"static const char *{doc_name}_i18n_resolve(const char *id)")
    lines.append("{")
    lines.append("    if (id == NULL) {")
    lines.append("        return NULL;")
    lines.append("    }")
    lines.append(
        f"    for (size_t i = 0; i < sizeof({doc_name}_i18n_texts) / "
        f"sizeof({doc_name}_i18n_texts[0]); ++i) {{"
    )
    lines.append(f"        if (strcmp({doc_name}_i18n_texts[i].id, id) == 0) {{")
    lines.append(f"            return {doc_name}_i18n_texts[i].values[s_{doc_name}_i18n_language];")
    lines.append("        }")
    lines.append("    }")
    lines.append("    return id;")
    lines.append("}")
    lines.append(f"void {doc_name}_set_language(const char *language)")
    lines.append("{")
    lines.append("    if (language == NULL) {")
    lines.append("        return;")
    lines.append("    }")
    lines.append(
        f"    for (size_t i = 0; i < sizeof({doc_name}_i18n_languages) / "
        f"sizeof({doc_name}_i18n_languages[0]); ++i) {{"
    )
    lines.append(f"        if (strcmp({doc_name}_i18n_languages[i], language) == 0) {{")
    lines.append(f"            s_{doc_name}_i18n_language = i;")
    lines.append("            jsonui_i18n_refresh();")
    lines.append("            return;")
    lines.append("        }")
    lines.append("    }")
    lines.append("}")
    return lines


def render_init(doc_name: str, ir: dict[str, Any], subject_types: dict[str, str]) -> str:
    plan = resource_plan(ir)
    i18n = i18n_plan(ir)
    lines: list[str] = [
        "/* Generated JSON UI AOT initialization. */",
        '#include <stdio.h>',
        '#include <string.h>',
        f'#include "jsonui_{doc_name}.h"',
        '#include "brookesia/jsonui_aot/jsonui_aot.h"',
        "",
    ]
    if plan["externs"]:
        lines.extend(plan["externs"])
        lines.append("")
    lines.append(f"static const char *s_{doc_name}_asset_path;")
    lines.append("")
    if plan["lazy_images"]:
        lines.extend(_lazy_image_lines(doc_name, plan))
        lines.append("")
    if plan["lazy_fonts"]:
        lines.extend(_lazy_font_lines(doc_name, plan))
        lines.append("")
    lines.extend(_ondemand_lines(doc_name, plan))
    lines.append("")
    if i18n:
        lines.extend(_i18n_lines(doc_name, i18n))
        lines.append("")

    lines.append(f"bool {doc_name}_init(const char *asset_path)")
    lines.append("{")
    lines.append(f"    s_{doc_name}_asset_path = asset_path;")
    if plan["eager_lines"]:
        lines.extend(plan["eager_lines"])
    if plan["lazy_images"]:
        lines.append(f"    jsonui_image_set_lazy_loader({doc_name}_lazy_image);")
    if plan["lazy_fonts"]:
        lines.append(f"    jsonui_font_set_lazy_loader({doc_name}_lazy_font);")
    if i18n:
        lines.append(f"    jsonui_i18n_set_resolver({doc_name}_i18n_resolve);")
    if subject_types:
        lines.append("    /* Data subjects */")
        for key in sorted(subject_types):
            if subject_types[key] == "string":
                lines.append(f"    if (!jsonui_subject_register_string({c_string(key)}, \"\")) {{ return false; }}")
            else:
                lines.append(f"    if (!jsonui_subject_register_int({c_string(key)}, 0)) {{ return false; }}")

    lines.append("    /* Screen descriptors */")
    lines.append("    static const jsonui_screen_desc_t screens[] = {")
    sidecar = ir.get("sidecar")
    annotations = sidecar.get("screens") if isinstance(sidecar, dict) else {}
    if not isinstance(annotations, dict):
        annotations = {}
    for screen in ir.get("screens", []):
        screen_id = screen.get("id")
        function = f"{sanitize_identifier(str(screen_id))}_page_create"
        dynamic = "true" if screen.get("mount_mode") == "Dynamic" else "false"
        extension = annotations.get(str(screen_id))
        prewarm = "true" if isinstance(extension, dict) and extension.get("prewarm") else "false"
        stage = extension.get("stage") if isinstance(extension, dict) else None
        staged = "true" if stage else "false"
        if isinstance(stage, dict):
            budget = int(stage.get("budget_us", 2000) or 2000)
            interval = int(stage.get("interval_ms", 16) or 16)
        else:
            budget = 2000
            interval = 16
        base = sanitize_identifier(str(screen_id))
        lines.append(
            f"        {{{c_string(screen_id)}, {c_string('/' + str(screen_id))}, {function}, {dynamic}, "
            f"{prewarm}, {staged}, {budget}, {interval}, {base}_page_create_begin, "
            f"{base}_page_create_step, {base}_page_create_finish}},"
        )
    lines.append("    };")
    lines.append("    jsonui_screens_register(screens, sizeof(screens) / sizeof(screens[0]));")

    bindings = action_bindings(ir)
    if bindings:
        lines.append("    /* Screen flow actions */")
        for source, action, target in bindings:
            if source:
                lines.append(
                    "    jsonui_screen_bind_transition("
                    f"{c_string(source)}, {c_string(action)}, {c_string(target)});"
                )
            else:
                lines.append(f"    jsonui_screen_bind_action({c_string(action)}, {c_string(target)});")
    lines.append("    return true;")
    lines.append("}")
    return "\n".join(lines) + "\n"


def render_header(doc_name: str, ir: dict[str, Any]) -> str:
    lines: list[str] = [
        "/* Generated by jsonui_codegen. Do not edit. */",
        "#pragma once",
        "",
        '#include "brookesia/jsonui_aot/jsonui_aot.h"',
        "",
        "#ifdef __cplusplus",
        'extern "C" {',
        "#endif",
        "",
        f"bool {doc_name}_init(const char *asset_path);",
        f"bool {doc_name}_resource_load(const char *id);",
        f"void {doc_name}_set_language(const char *language);",
        "",
    ]
    for screen in ir.get("screens", []):
        function = f"{sanitize_identifier(str(screen.get('id')))}_page_create"
        lines.append(f"lv_obj_t *{function}(lv_obj_t *parent);")
        lines.append(f"void *{function}_begin(lv_obj_t *parent, bool hidden);")
        lines.append(f"bool {function}_step(void *state, int32_t budget_us);")
        lines.append(f"lv_obj_t *{function}_finish(void *state);")
    emitted_flows = False
    for flow in ir.get("flows", []):
        flow_id = sanitize_identifier(str(flow.get("id", "flow")))
        for transition in flow.get("transitions", []):
            action = transition.get("action")
            if not action:
                continue
            function = f"{doc_name}_flow_{flow_id}_{sanitize_identifier(action)}"
            lines.append(f"bool {function}(void);")
            emitted_flows = True
    if emitted_flows:
        lines.append("")
    lines.extend(
        [
            "/* Performance marks (create/show/hide/flow) */",
            f"const jsonui_perf_t *{doc_name}_perf(void);",
            "",
            "#ifdef __cplusplus",
            "}",
            "#endif",
            "",
        ]
    )
    return "\n".join(lines)


def render_test_adapter(doc_name: str, ir: dict[str, Any]) -> str:
    lines = [
        "/* Test-only dispatcher used by tools/golden. Not required by firmware. */",
        "#include <string.h>",
        f'#include "jsonui_{doc_name}.h"',
        "",
        f"void jsonui_golden_test_init(const char *asset_path) {{ (void){doc_name}_init(asset_path); }}",
        "",
        "lv_obj_t *jsonui_golden_test_create(const char *screen, lv_obj_t *parent)",
        "{",
    ]
    for screen in ir.get("screens", []):
        function = f"{sanitize_identifier(str(screen.get('id')))}_page_create"
        lines.append(
            f"    if (strcmp(screen, {c_string(str(screen.get('id')))}) == 0) {{ return {function}(parent); }}"
        )
    lines.append("    (void)parent;")
    lines.append("    return NULL;")
    lines.append("}")
    return "\n".join(lines) + "\n"


def render_facade(doc_name: str, ir: dict[str, Any]) -> tuple[str, str]:
    """Stable entry points so examples/tests can select any document at build time.

    The real symbols carry the document name so several generated documents can
    coexist in one firmware; the generic names stay available as a per-header
    macro alias for the existing single-document consumers.
    """
    screens = ir.get("screens") or [{}]
    first_screen = str(screens[0].get("id", "screen"))
    flows = ir.get("flows") or []
    if len(flows) == 1 and flows[0].get("initial"):
        first_screen = str(flows[0]["initial"])
    init_symbol = f"{doc_name}_app_facade_init"
    screen_symbol = f"{doc_name}_app_facade_screen"
    header = "\n".join(
        [
            "/* Generated app facade: stable entry points for examples and tests. */",
            "#pragma once",
            '#include "lvgl.h"',
            "",
            "#ifdef __cplusplus",
            'extern "C" {',
            "#endif",
            "",
            f"bool {init_symbol}(const char *asset_path);",
            f"const char *{screen_symbol}(void);",
            "",
            "#ifndef JSONUI_APP_FACADE_NO_ALIAS",
            f"#define jsonui_app_facade_init {init_symbol}",
            f"#define jsonui_app_facade_screen {screen_symbol}",
            "#endif",
            "",
            "#ifdef __cplusplus",
            "}",
            "#endif",
            "",
        ]
    )
    source = "\n".join(
        [
            "/* Generated app facade: stable entry points for examples and tests. */",
            '#include "jsonui_app_facade.h"',
            f'#include "jsonui_{doc_name}.h"',
            "",
            f"bool {init_symbol}(const char *asset_path) {{ return {doc_name}_init(asset_path); }}",
            f"const char *{screen_symbol}(void) {{ return {c_string(first_screen)}; }}",
            "",
        ]
    )
    return header, source


def source_files(doc_name: str, ir: dict[str, Any], split_pages: bool = False) -> list[str]:
    if split_pages:
        files = [f"jsonui_{doc_name}_pages_common.c"]
        for screen in ir.get("screens", []):
            base = sanitize_identifier(str(screen.get("id", "screen")))
            files.append(f"jsonui_{doc_name}_page_{base}.c")
    else:
        files = [f"jsonui_{doc_name}_pages.c"]
    files.extend([
        f"jsonui_{doc_name}_init.c",
        "jsonui_app_facade.c",
    ])
    if ir.get("flows"):
        files.append(f"jsonui_{doc_name}_flows.c")
    if ir.get("images"):
        files.append(f"jsonui_{doc_name}_images.c")
    files.append("ui_handlers.c")
    return files


def render_file_list(
    doc_name: str, ir: dict[str, Any], directory: Path, split_pages: bool = False
) -> str:
    lines = ["# Generated by jsonui_codegen. Included by the consuming CMakeLists."]
    lines.append("set(JSONUI_GENERATED_SOURCES")
    for name in source_files(doc_name, ir, split_pages=split_pages):
        lines.append(f'    "${{CMAKE_CURRENT_LIST_DIR}}/{name}"')
    lines.append(")")
    lines.append("")
    return "\n".join(lines)


def render_component_list() -> str:
    return (
        "# Generated by jsonui_codegen.\n"
        "set(JSONUI_GENERATED_COMPONENT_LIBS brookesia::jsonui_aot)\n"
    )
