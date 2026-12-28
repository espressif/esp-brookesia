"""Orchestrate the JSON UI AOT emitter."""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from .common import c_string, sanitize_identifier
from .emit_flow import render_flow_functions
from .emit_images import render_images
from .errors import fail
from .emit_init import (
    render_component_list,
    render_facade,
    render_file_list,
    render_header,
    render_init,
    render_test_adapter,
)
from .emit_views import (
    emit_image_sizing_only,
    emit_node,
    emit_position_only,
    emit_transform_only,
)
from .ir import collect_binding_types, validate_ir
from .rules import (
    animation_easings,
    animation_properties,
    effect_fields,
    effect_types,
    event_codes,
    style_tables,
    validate_rules,
)


def _keyboard_target_path(target: str, screen_id: str) -> str:
    """Resolve keyboardProps.targetTextInput to the screen absolute path."""
    if target.startswith("/"):
        return target
    target = target[2:] if target.startswith("./") else target
    return f"/{screen_id}/{target}"


HANDLER_HEADER = """/* Generated once by jsonui_codegen. Edit freely; it will not be overwritten. */
#pragma once

#include "brookesia/jsonui_aot/jsonui_aot.h"

#ifdef __cplusplus
extern "C" {
#endif

void jsonui_app_on_action(const char *action, lv_obj_t *target);

#ifdef __cplusplus
}
#endif
"""

HANDLER_SOURCE = """/* Generated once by jsonui_codegen. Edit freely; it will not be overwritten. */
#include "ui_handlers.h"

void jsonui_app_on_action(const char *action, lv_obj_t *target)
{
    (void)action;
    (void)target;
}
"""


class Emitter:
    def __init__(
        self,
        doc_name: str,
        ir: dict[str, Any],
        rules: dict[str, Any],
        out_dir: str | Path,
        force: bool = False,
        doc_path: str | Path | None = None,
        allowed_asset_roots: list[Path] | tuple[Path, ...] | None = None,
        split_pages: bool = False,
    ) -> None:
        self.doc_name = sanitize_identifier(doc_name)
        self.ir = ir
        self.rules = rules
        validate_rules(rules)
        self.style_tables = style_tables(rules)
        self.event_codes = event_codes(rules)
        self.anim_properties = animation_properties(rules)
        self.anim_easings = animation_easings(rules)
        self.effect_types = effect_types(rules)
        self.effect_fields = effect_fields(rules)
        self.enums = rules["enums"]
        sidecar = ir.get("sidecar") if isinstance(ir.get("sidecar"), dict) else {}
        i18n = sidecar.get("i18n") if isinstance(sidecar.get("i18n"), dict) else {}
        texts = i18n.get("texts") if isinstance(i18n.get("texts"), dict) else {}
        self.i18n_keys = {str(key) for key in texts}
        self.out_dir = Path(out_dir)
        self.force = force
        self.split_pages = bool(split_pages)
        self.doc_path = Path(doc_path) if doc_path is not None else None
        self.allowed_asset_roots = (
            [Path(root) for root in allowed_asset_roots]
            if allowed_asset_roots is not None
            else None
        )

        self.lines: list[str] = []
        self.file_scope: list[str] = []
        self._screen_chunks: list[tuple[str, list[str], list[str]]] = []
        self._uses_bar_drag: bool = False
        self.used_names: set[str] = set()
        self.var_by_path: dict[str, str] = {}

        self.subject_types: dict[str, str] = {}
        self.placement_refresh: list[tuple[str, dict[str, Any]]] = []
        self.image_refresh: list[tuple[str, dict[str, Any]]] = []
        self.textinput_refresh: list[tuple[str, dict[str, Any]]] = []
        self.transform_refresh: list[tuple[str, dict[str, Any]]] = []
        self.keyboard_refresh: list[tuple[str, dict[str, Any]]] = []
        self.frame_refresh: list[tuple[str, str, str, str]] = []
        self.custom_keyboards: set[str] = set()

        self.current_screen_id = ""
        self.registry_var = "reg"
        self.page_delete_cb = self.unique(f"{self.doc_name}_page_delete_cb")

    # ------------------------------------------------------------------ utils
    def emit(self, line: str) -> None:
        self.lines.append(line)

    def unique(self, base: str) -> str:
        name = sanitize_identifier(base)
        candidate = name
        index = 1
        while candidate in self.used_names:
            candidate = f"{name}_{index}"
            index += 1
        self.used_names.add(candidate)
        return candidate

    def node_var(self, path: str) -> str:
        existing = self.var_by_path.get(path)
        if existing is not None:
            return existing
        var = self.unique("n_" + sanitize_identifier(path))
        self.var_by_path[path] = var
        return var

    # --------------------------------------------------------------- screens
    @staticmethod
    def _needs_position_refresh(node: dict[str, Any]) -> bool:
        placement = node.get("placement") or {}
        if placement.get("relative_to"):
            return True
        if placement.get("aspect_ratio") is not None:
            return True
        for axis in ("x", "y"):
            if (placement.get(axis) or {}).get("mode") == "Percent":
                return True
        return False

    def emit_screen(self, screen: dict[str, Any]) -> None:
        screen_id = str(screen["id"])
        base = sanitize_identifier(screen_id)
        function = f"{base}_page_create"
        self.current_screen_id = screen_id
        self.placement_refresh = []
        self.image_refresh = []
        self.textinput_refresh = []
        self.transform_refresh = []
        self.keyboard_refresh = []
        self.frame_refresh = []

        root_node = screen["root"]
        children = root_node.get("children") or []

        self.emit(f"typedef struct {base}_create_state {{")
        self.emit("    jsonui_view_registry_t *reg;")
        self.emit("    lv_obj_t *root;")
        self.emit("    uint32_t perf_start;")
        self.emit("    size_t step;")
        self.emit("    bool done;")
        self.emit("    bool failed;")
        self.emit(f"}} {base}_create_state_t;")
        self.emit("")
        self.emit(f"static lv_obj_t *{base}_stage_root(jsonui_view_registry_t *reg, lv_obj_t *parent, bool *bind_ok);")
        for index in range(len(children)):
            self.emit(
                f"static void {base}_stage_child_{index}(jsonui_view_registry_t *reg, lv_obj_t *parent, bool *bind_ok);"
            )
        self.emit(f"static void {base}_stage_finish_layout(jsonui_view_registry_t *reg, lv_obj_t *root);")
        self.emit(f"void *{function}_begin(lv_obj_t *parent, bool hidden);")
        self.emit(f"bool {function}_step(void *state, int32_t budget_us);")
        self.emit(f"lv_obj_t *{function}_finish(void *state);")
        self.emit("")

        self.emit(f"static lv_obj_t *{base}_stage_root(jsonui_view_registry_t *reg, lv_obj_t *parent, bool *bind_ok)")
        self.emit("{")
        self.emit("    (void)bind_ok;")
        root = emit_node(self, root_node, "parent", True, emit_children=False)
        self.emit(f"    return {root};")
        self.emit("}")
        self.emit("")

        for index, child in enumerate(children):
            self.emit(
                f"static void {base}_stage_child_{index}(jsonui_view_registry_t *reg, lv_obj_t *parent, bool *bind_ok)"
            )
            self.emit("{")
            self.emit("    (void)bind_ok;")
            emit_node(self, child, "parent", False)
            self.emit("}")
            self.emit("")

        self._emit_finish_layout(base)
        self.emit("")

        self.emit(f"void *{function}_begin(lv_obj_t *parent, bool hidden)")
        self.emit("{")
        self.emit(
            f"    {base}_create_state_t *state = ({base}_create_state_t *)lv_malloc(sizeof(*state));"
        )
        self.emit("    if (state == NULL) {")
        self.emit("        return NULL;")
        self.emit("    }")
        self.emit("    state->reg = jsonui_registry_create();")
        self.emit("    state->root = NULL;")
        self.emit("    state->perf_start = 0;")
        self.emit("    state->step = 0;")
        self.emit("    state->done = false;")
        self.emit("    state->failed = false;")
        self.emit("    if (state->reg == NULL) {")
        self.emit("        lv_free(state);")
        self.emit("        return NULL;")
        self.emit("    }")
        self.emit("    jsonui_perf_begin(&state->perf_start);")
        self.emit("    bool bind_ok = true;")
        self.emit(f"    state->root = {base}_stage_root(state->reg, parent, &bind_ok);")
        self.emit("    if (!bind_ok || state->root == NULL) {")
        self.emit("        if (state->root != NULL) {")
        self.emit("            lv_obj_delete(state->root);")
        self.emit("        } else {")
        self.emit("            jsonui_registry_destroy(state->reg);")
        self.emit("        }")
        self.emit("        lv_free(state);")
        self.emit("        return NULL;")
        self.emit("    }")
        self.emit("    if (hidden) {")
        self.emit("        lv_obj_add_flag(state->root, LV_OBJ_FLAG_HIDDEN);")
        self.emit("    }")
        self.emit("    return state;")
        self.emit("}")
        self.emit("")

        self.emit(f"bool {function}_step(void *state_ptr, int32_t budget_us)")
        self.emit("{")
        self.emit("    (void)budget_us;")
        self.emit(f"    {base}_create_state_t *state = ({base}_create_state_t *)state_ptr;")
        self.emit("    if (state == NULL || state->failed) {")
        self.emit("        return true;")
        self.emit("    }")
        if children:
            self.emit("    bool bind_ok = true;")
            self.emit("    switch (state->step) {")
            for index in range(len(children)):
                self.emit(f"    case {index}:")
                self.emit(f"        {base}_stage_child_{index}(state->reg, state->root, &bind_ok);")
                self.emit("        if (!bind_ok) {")
                self.emit("            state->failed = true;")
                self.emit("            state->done = true;")
                self.emit("            return true;")
                self.emit("        }")
                self.emit(f"        state->step = {index + 1};")
                self.emit("        return false;")
            self.emit("    default:")
            self.emit("        state->done = true;")
            self.emit("        return true;")
            self.emit("    }")
        else:
            self.emit("    state->done = true;")
            self.emit("    return true;")
        self.emit("}")
        self.emit("")

        self.emit(f"lv_obj_t *{function}_finish(void *state_ptr)")
        self.emit("{")
        self.emit(f"    {base}_create_state_t *state = ({base}_create_state_t *)state_ptr;")
        self.emit("    if (state == NULL) {")
        self.emit("        return NULL;")
        self.emit("    }")
        self.emit("    if (state->failed) {")
        self.emit("        if (state->root != NULL) {")
        self.emit("            lv_obj_delete(state->root);")
        self.emit("        } else {")
        self.emit("            jsonui_registry_destroy(state->reg);")
        self.emit("        }")
        self.emit("        lv_free(state);")
        self.emit("        return NULL;")
        self.emit("    }")
        self.emit(f"    {base}_stage_finish_layout(state->reg, state->root);")
        self.emit(f"    jsonui_perf_end(&state->perf_start, &s_{self.doc_name}_perf.create_cost_ms);")
        self.emit("    lv_obj_t *root = state->root;")
        self.emit("    lv_free(state);")
        self.emit("    return root;")
        self.emit("}")
        self.emit("")

        self.emit(f"lv_obj_t *{function}(lv_obj_t *parent)")
        self.emit("{")
        self.emit(f"    void *state = {function}_begin(parent, false);")
        self.emit("    if (state == NULL) {")
        self.emit("        return NULL;")
        self.emit("    }")
        self.emit(f"    while (!{function}_step(state, INT32_MAX)) {{")
        self.emit("    }")
        self.emit(f"    return {function}_finish(state);")
        self.emit("}")
        self.emit("")

    def _emit_finish_layout(self, base: str) -> None:
        self.emit(f"static void {base}_stage_finish_layout(jsonui_view_registry_t *reg, lv_obj_t *root)")
        self.emit("{")
        needs_pre_layout = bool(self.textinput_refresh) or any(
            self._needs_position_refresh(node) for _, node in self.placement_refresh
        )
        if needs_pre_layout:
            self.emit("    uint64_t layout_start;")
            self.emit("    jsonui_profile_begin_layout(&layout_start);")
            self.emit("    lv_obj_update_layout(root);")
            self.emit("    jsonui_profile_end_layout(&layout_start);")
            for var, node in self.placement_refresh:
                if self._needs_position_refresh(node):
                    self.emit(
                        f"    {{ lv_obj_t *v = jsonui_registry_find(reg, {c_string(node.get('path', ''))}); "
                        "if (v != NULL) {"
                    )
                    emit_position_only(self, "v", node)
                    self.emit("    } }")
            for var, node in self.textinput_refresh:
                self.emit(
                    f"    {{ lv_obj_t *v = jsonui_registry_find(reg, {c_string(node.get('path', ''))}); "
                    "if (v != NULL) { jsonui_textinput_inner_layout(v); } }"
                )
        for var, node in self.image_refresh:
            self.emit(
                f"    {{ lv_obj_t *v = jsonui_registry_find(reg, {c_string(node.get('path', ''))}); "
                "if (v != NULL) {"
            )
            emit_image_sizing_only(self, "v", node)
            self.emit("    } }")
        for var, node in self.transform_refresh:
            self.emit(
                f"    {{ lv_obj_t *v = jsonui_registry_find(reg, {c_string(node.get('path', ''))}); "
                "if (v != NULL) {"
            )
            emit_transform_only(self, "v", node)
            self.emit("    } }")
        for var, node in self.keyboard_refresh:
            props = node.get("props") or {}
            target = _keyboard_target_path(
                str(props.get("target_text_input") or ""), self.current_screen_id
            )
            if target not in self.var_by_path:
                fail(
                    "E013",
                    f"keyboard targetTextInput not found: {target}",
                    node.get("path", ""),
                )
            call = (
                "jsonui_keyboard_set_target"
                if var in self.custom_keyboards
                else "lv_keyboard_set_textarea"
            )
            self.emit(
                f"    {{ lv_obj_t *v = jsonui_registry_find(reg, {c_string(node.get('path', ''))}); "
                f"lv_obj_t *ta = jsonui_registry_find(reg, {c_string(target)}); "
                f"if (v != NULL && ta != NULL) {{ {call}(v, ta); "
                "lv_obj_remove_state(ta, LV_STATE_FOCUSED); } }"
            )
        for var, path, output_name, format_name in self.frame_refresh:
            self.emit(
                f"    {{ lv_obj_t *v = jsonui_registry_find(reg, {c_string(path)}); "
                f"if (v != NULL) {{ jsonui_frame_view_apply(v, {c_string(output_name)}, true, "
                f"{format_name}); }} }}"
            )
        self.emit("}")

    # ------------------------------------------------------------- artefacts
    def render_pages(self) -> str:
        header = [
            "/* Generated by jsonui_codegen. Do not edit. */",
            f'#include "jsonui_{self.doc_name}.h"',
            '#include "brookesia/jsonui_aot/jsonui_aot.h"',
            '#include "brookesia/jsonui_aot/jsonui_style.h"',
            "",
            f"static jsonui_perf_t s_{self.doc_name}_perf;",
            "",
            f"static void {self.page_delete_cb}(lv_event_t *event)",
            "{",
            "    jsonui_registry_destroy((jsonui_view_registry_t *)lv_event_get_user_data(event));",
            "}",
            "",
        ]
        body = self.file_scope + self.lines
        footer = [
            f"const jsonui_perf_t *{self.doc_name}_perf(void)",
            "{",
            f"    return &s_{self.doc_name}_perf;",
            "}",
            "",
        ]
        return "\n".join(header + body + footer)

    def render_pages_common(self) -> tuple[str, str]:
        header = [
            "/* Generated by jsonui_codegen. Do not edit. */",
            "#pragma once",
            f'#include "jsonui_{self.doc_name}.h"',
            '#include "brookesia/jsonui_aot/jsonui_aot.h"',
            '#include "brookesia/jsonui_aot/jsonui_style.h"',
            "",
            f"extern jsonui_perf_t s_{self.doc_name}_perf;",
            f"void {self.page_delete_cb}(lv_event_t *event);",
        ]
        if self._uses_bar_drag:
            header.append(f"void jsonui_{self.doc_name}_bar_drag_event_cb(lv_event_t *e);")
        header.append("")

        source = [
            "/* Generated by jsonui_codegen. Do not edit. */",
            f'#include "jsonui_{self.doc_name}_pages_common.h"',
            "",
            f"jsonui_perf_t s_{self.doc_name}_perf;",
            "",
            f"void {self.page_delete_cb}(lv_event_t *event)",
            "{",
            "    jsonui_registry_destroy((jsonui_view_registry_t *)lv_event_get_user_data(event));",
            "}",
            "",
            f"const jsonui_perf_t *{self.doc_name}_perf(void)",
            "{",
            f"    return &s_{self.doc_name}_perf;",
            "}",
            "",
        ]
        if self._uses_bar_drag:
            source.extend([
                f"void jsonui_{self.doc_name}_bar_drag_event_cb(lv_event_t *e)",
                "{",
                "    lv_obj_t *bar = lv_event_get_target_obj(e);",
                "    lv_indev_t *indev = lv_indev_active();",
                "    if (!bar || !indev) {",
                "        return;",
                "    }",
                "    lv_point_t pt;",
                "    lv_indev_get_point(indev, &pt);",
                "    lv_area_t coords;",
                "    lv_obj_get_coords(bar, &coords);",
                "    int32_t w = lv_area_get_width(&coords);",
                "    if (w <= 0) {",
                "        return;",
                "    }",
                "    int32_t rel = pt.x - coords.x1;",
                "    if (rel < 0) {",
                "        rel = 0;",
                "    }",
                "    if (rel > w) {",
                "        rel = w;",
                "    }",
                "    int32_t mn = lv_bar_get_min_value(bar);",
                "    int32_t mx = lv_bar_get_max_value(bar);",
                "    int32_t val = mn + (int32_t)(((int64_t)rel * (mx - mn) + w / 2) / w);",
                "    if (val != lv_bar_get_value(bar)) {",
                "        lv_bar_set_value(bar, val, LV_ANIM_OFF);",
                "        lv_obj_send_event(bar, LV_EVENT_VALUE_CHANGED, NULL);",
                "    }",
                "}",
                "",
            ])
        return "\n".join(header), "\n".join(source)

    def render_split_page(self, file_scope: list[str], lines: list[str]) -> str:
        header = [
            "/* Generated by jsonui_codegen. Do not edit. */",
            f'#include "jsonui_{self.doc_name}_pages_common.h"',
            "",
        ]
        return "\n".join(header + file_scope + lines)

    def render_paths_header(self) -> str:
        guard = f"JSONUI_{sanitize_identifier(self.doc_name).upper()}_PATHS_H"
        lines = [
            f"#ifndef {guard}",
            f"#define {guard}",
            "",
            "/* Auto-generated compile-time widget path constants. */",
            "",
        ]
        seen_paths: set[str] = set()
        used_macros: set[str] = set()

        def walk(node: dict) -> None:
            path = node.get("path", "")
            if path and path not in seen_paths:
                seen_paths.add(path)
                base_macro = "JSONUI_PATH_" + sanitize_identifier(path.lstrip("/").replace("/", "_")).upper()
                macro = base_macro
                if macro in used_macros:
                    suffix = hashlib.sha1(path.encode("utf-8")).hexdigest()[:6].upper()
                    macro = f"{base_macro}_{suffix}"
                    idx = 2
                    while macro in used_macros:
                        macro = f"{base_macro}_{suffix}_{idx}"
                        idx += 1
                used_macros.add(macro)
                lines.append(f"#define {macro} {c_string(path)}")
            for child in node.get("children") or []:
                walk(child)

        for screen in self.ir.get("screens", []):
            root = screen.get("root") or screen
            walk(root)
        lines.extend(["", f"#endif /* {guard} */", ""])
        return "\n".join(lines)

    def write(self) -> list[Path]:
        validate_ir(self.ir)
        self.subject_types = collect_binding_types(self.ir, self.rules)

        self._screen_chunks = []
        for screen in self.ir.get("screens", []):
            if self.split_pages:
                self.file_scope = []
                self.lines = []
                self.emit_screen(screen)
                self._screen_chunks.append(
                    (sanitize_identifier(str(screen["id"])), list(self.file_scope), list(self.lines))
                )
            else:
                self.emit_screen(screen)

        self.out_dir.mkdir(parents=True, exist_ok=True)
        written: list[Path] = []

        def write_text(name: str, content: str, overwrite: bool = True) -> None:
            path = self.out_dir / name
            if not overwrite and path.exists():
                return
            path.write_text(content if content.endswith("\n") else content + "\n", encoding="utf-8")
            written.append(path)

        write_text(f"jsonui_{self.doc_name}.h", render_header(self.doc_name, self.ir))
        write_text(f"jsonui_{self.doc_name}_paths.h", self.render_paths_header())
        if self.split_pages:
            stale_mono = self.out_dir / f"jsonui_{self.doc_name}_pages.c"
            if stale_mono.is_file():
                stale_mono.unlink()
            for stale_page in self.out_dir.glob(f"jsonui_{self.doc_name}_page_*.c"):
                stale_page.unlink()
            common_hdr, common_src = self.render_pages_common()
            write_text(f"jsonui_{self.doc_name}_pages_common.h", common_hdr)
            write_text(f"jsonui_{self.doc_name}_pages_common.c", common_src)
            for base, scope_lines, body_lines in self._screen_chunks:
                write_text(
                    f"jsonui_{self.doc_name}_page_{base}.c",
                    self.render_split_page(scope_lines, body_lines),
                )
        else:
            for stale_name in (
                f"jsonui_{self.doc_name}_pages_common.h",
                f"jsonui_{self.doc_name}_pages_common.c",
            ):
                stale_common = self.out_dir / stale_name
                if stale_common.is_file():
                    stale_common.unlink()
            for stale_page in self.out_dir.glob(f"jsonui_{self.doc_name}_page_*.c"):
                stale_page.unlink()
            write_text(f"jsonui_{self.doc_name}_pages.c", self.render_pages())
        write_text(
            f"jsonui_{self.doc_name}_test_adapter.c",
            render_test_adapter(self.doc_name, self.ir),
        )
        write_text(
            f"jsonui_{self.doc_name}_init.c",
            render_init(self.doc_name, self.ir, self.subject_types),
        )
        facade_header, facade_source = render_facade(self.doc_name, self.ir)
        write_text("jsonui_app_facade.h", facade_header)
        write_text("jsonui_app_facade.c", facade_source)
        if self.ir.get("images"):
            write_text(
                f"jsonui_{self.doc_name}_images.c",
                render_images(
                    self.doc_name,
                    self.ir,
                    self.doc_path,
                    allowed_roots=self.allowed_asset_roots,
                ),
            )
        if self.ir.get("flows"):
            write_text(
                f"jsonui_{self.doc_name}_flows.c",
                render_flow_functions(self.doc_name, self.ir),
            )
        write_text("ui_handlers.h", HANDLER_HEADER, overwrite=self.force)
        write_text("ui_handlers.c", HANDLER_SOURCE, overwrite=self.force)
        write_text(
            "file_list_gen.cmake",
            render_file_list(self.doc_name, self.ir, self.out_dir, split_pages=self.split_pages),
        )
        write_text("component_lib_list_gen.cmake", render_component_list())
        return written
