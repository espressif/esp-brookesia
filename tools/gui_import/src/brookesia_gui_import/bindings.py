# SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
# SPDX-License-Identifier: Apache-2.0
"""Declarative UI event/data bindings -> generated C glue.

A ``gui_bindings.json`` (or YAML when PyYAML is available) next to an example
or passed via ``--bindings``/``gui_import.json`` declares:

``events``::
    {"widget": "btn_Home", "event": "clicked",
     "actions": [{"action": "screen_load", "screen": "Clock"},
                 {"action": "set_visible", "widget": "panel", "visible": false},
                 {"action": "hook", "name": "backlight", "value": 50}]}

``data``::
    {"widget": "label_Clock", "source": "time", "format": "%H:%M",
     "interval_ms": 1000}

The importer resolves designer widget/screen names against the exported LVGL
C symbols and writes ``main/gui_bindings.c/.h``. The shared host main calls
``gui_bindings_init()`` under the LVGL lock after ``GUI_UI_INIT()``. Optional
project service hooks (``brookesia_gui_binding_action`` /
``brookesia_gui_binding_value``) have weak defaults; place strong definitions
in an optional example-root ``gui_bindings_user.c`` (compiled when present).
"""

import json
import re
from pathlib import Path

from brookesia_gui_import.audit import read_text

EVENT_CODES = {
    "clicked": "LV_EVENT_CLICKED",
    "short_clicked": "LV_EVENT_SHORT_CLICKED",
    "pressed": "LV_EVENT_PRESSED",
    "pressing": "LV_EVENT_PRESSING",
    "press_lost": "LV_EVENT_PRESS_LOST",
    "released": "LV_EVENT_RELEASED",
    "long_pressed": "LV_EVENT_LONG_PRESSED",
    "long_pressed_repeat": "LV_EVENT_LONG_PRESSED_REPEAT",
    "value_changed": "LV_EVENT_VALUE_CHANGED",
    "focused": "LV_EVENT_FOCUSED",
    "defocused": "LV_EVENT_DEFOCUSED",
    "ready": "LV_EVENT_READY",
    "cancel": "LV_EVENT_CANCEL",
    "screen_loaded": "LV_EVENT_SCREEN_LOADED",
    "screen_load_start": "LV_EVENT_SCREEN_LOAD_START",
    "gesture": "LV_EVENT_GESTURE",
    "scroll": "LV_EVENT_SCROLL",
}

ACTION_NAMES = {"screen_load", "set_text", "set_visible", "set_checked",
                "set_value", "call", "hook"}
DATA_SOURCES = {"time", "date", "hook"}
CALLBACK_ANIMATIONS = {
    "NONE": None,
    "FADE_ON": "LV_SCREEN_LOAD_ANIM_FADE_ON",
    "FADE_IN": "LV_SCREEN_LOAD_ANIM_FADE_IN",
    "FADE_OUT": "LV_SCREEN_LOAD_ANIM_FADE_OUT",
    "MOVE_LEFT": "LV_SCREEN_LOAD_ANIM_MOVE_LEFT",
    "MOVE_RIGHT": "LV_SCREEN_LOAD_ANIM_MOVE_RIGHT",
    "MOVE_TOP": "LV_SCREEN_LOAD_ANIM_MOVE_TOP",
    "MOVE_BOTTOM": "LV_SCREEN_LOAD_ANIM_MOVE_BOTTOM",
    "OVER_LEFT": "LV_SCREEN_LOAD_ANIM_OVER_LEFT",
    "OVER_RIGHT": "LV_SCREEN_LOAD_ANIM_OVER_RIGHT",
    "OVER_TOP": "LV_SCREEN_LOAD_ANIM_OVER_TOP",
    "OVER_BOTTOM": "LV_SCREEN_LOAD_ANIM_OVER_BOTTOM",
}
_IDENT_RE = re.compile(r"^[A-Za-z_]\w*$")
_FORMAT_RE = re.compile(r"%(?:[-+ #0]*\d*(?:d|i|u|x|X)|%)")


def load_document(path):
    """Load a JSON or YAML (if PyYAML installed) document."""
    path = Path(path).expanduser().resolve()
    if not path.is_file():
        raise SystemExit(f"error: bindings/config file not found: {path}")
    text = read_text(path)
    if path.suffix.lower() in (".yaml", ".yml"):
        try:
            import yaml
        except ImportError:
            raise SystemExit(
                f"error: reading {path.name} requires PyYAML (pip install PyYAML); "
                "use .json or install PyYAML")
        try:
            data = yaml.safe_load(text)
        except Exception as exc:
            raise SystemExit(f"error: invalid YAML in {path}: {exc}")
    else:
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise SystemExit(f"error: invalid JSON in {path}: {exc}")
    return data if data is not None else {}


def _event_actions(entry, where):
    """Return normalized action dicts for one event binding entry."""
    actions = entry.get("actions")
    if actions is None:
        if "action" not in entry:
            raise SystemExit(
                f"error: {where} needs 'actions' list or 'action'")
        actions = [{key: entry[key] for key in entry
                    if key not in ("widget", "event")}]
    if isinstance(actions, dict):
        actions = [actions]
    if not isinstance(actions, list) or not actions:
        raise SystemExit(
            f"error: {where}.actions must be a non-empty list")
    return actions


def validate_config(data):
    """Validate binding config structure without resolving UI symbols."""
    if data is None:
        return {"events": [], "data": []}
    if not isinstance(data, dict):
        raise SystemExit("error: bindings config must be a JSON object")
    events = data.get("events") or []
    data_bindings = data.get("data") or []
    if not isinstance(events, list):
        raise SystemExit("error: bindings 'events' must be a list")
    if not isinstance(data_bindings, list):
        raise SystemExit("error: bindings 'data' must be a list")
    for index, entry in enumerate(events):
        if not isinstance(entry, dict):
            raise SystemExit(f"error: bindings.events[{index}] must be an object")
        if not entry.get("widget"):
            raise SystemExit(f"error: bindings.events[{index}] needs 'widget'")
        if not entry.get("event"):
            raise SystemExit(f"error: bindings.events[{index}] needs 'event'")
        event = str(entry["event"])
        if not event.startswith("LV_EVENT_") and event.lower() not in EVENT_CODES:
            raise SystemExit(
                f"error: bindings.events[{index}] unknown event {event!r}; "
                f"use one of {', '.join(sorted(EVENT_CODES))} or LV_EVENT_*")
        actions = _event_actions(entry, f"bindings.events[{index}]")
        for action_index, action in enumerate(actions):
            where = f"bindings.events[{index}].actions[{action_index}]"
            if not isinstance(action, dict):
                raise SystemExit(f"error: {where} must be an object")
            name = action.get("action")
            if not isinstance(name, str) or name not in ACTION_NAMES:
                raise SystemExit(
                    f"error: {where} unknown action {name!r}; "
                    f"use one of {', '.join(sorted(ACTION_NAMES))}")
            if name == "screen_load" and not (action.get("screen") or action.get("target")):
                raise SystemExit(f"error: {where} screen_load needs 'screen'")
            if name == "set_text" and "text" not in action:
                raise SystemExit(f"error: {where} set_text needs 'text'")
            if name == "set_visible" and "visible" not in action:
                raise SystemExit(f"error: {where} set_visible needs 'visible'")
            if name == "set_checked" and "checked" not in action:
                raise SystemExit(f"error: {where} set_checked needs 'checked'")
            if name == "set_value" and "value" not in action:
                raise SystemExit(f"error: {where} set_value needs 'value'")
            if name == "call":
                fn = str(action.get("function") or "")
                if not _IDENT_RE.match(fn):
                    raise SystemExit(
                        f"error: {where} call needs valid 'function' identifier")
            if name == "hook" and not action.get("name"):
                raise SystemExit(f"error: {where} hook needs 'name'")
            if name == "set_value":
                widget_type = action.get("widget_type")
                if widget_type is not None and widget_type not in (
                        "slider", "bar", "arc"):
                    raise SystemExit(
                        f"error: {where} widget_type must be slider/bar/arc")
    for index, entry in enumerate(data_bindings):
        if not isinstance(entry, dict):
            raise SystemExit(f"error: bindings.data[{index}] must be an object")
        if not entry.get("widget"):
            raise SystemExit(f"error: bindings.data[{index}] needs 'widget'")
        source = entry.get("source")
        if not isinstance(source, str) or source not in DATA_SOURCES:
            raise SystemExit(
                f"error: bindings.data[{index}] unknown source {source!r}; "
                f"use one of {', '.join(sorted(DATA_SOURCES))}")
        if source == "hook" and not entry.get("name"):
            raise SystemExit(f"error: bindings.data[{index}] hook needs 'name'")
        prop = entry.get("property")
        if prop is not None and prop != "text":
            raise SystemExit(
                f"error: bindings.data[{index}] property {prop!r} unsupported; "
                "currently only 'text' is supported")
        if source == "hook":
            fmt = str(entry.get("format") or "%d")
            stripped = _FORMAT_RE.sub("", fmt)
            if "%" in stripped:
                raise SystemExit(
                    f"error: bindings.data[{index}] hook format {fmt!r} must use "
                    "integer/%% conversions only")
        try:
            interval = int(entry.get("interval_ms") or 0)
        except (TypeError, ValueError):
            raise SystemExit(f"error: bindings.data[{index}] invalid interval_ms")
        if interval < 0:
            raise SystemExit(f"error: bindings.data[{index}] negative interval_ms")
    return {"events": events, "data": data_bindings}


def _c_string(value):
    return json.dumps(str(value), ensure_ascii=False)


class UiSymbols:
    """Resolve designer widget/screen names to exported LVGL C expressions."""

    def __init__(self, tool, ui_dir):
        self.tool = tool
        self.ui_dir = Path(ui_dir)
        self.widgets = {}
        self.kinds = {}
        self.screens = {}
        self.screen_fields = {}
        if tool == "guider":
            self._parse_guider()
        elif tool == "squareline":
            self._parse_squareline()
        else:
            raise SystemExit(
                f"error: declarative bindings currently support squareline/guider "
                f"backends (got {tool!r}); LVGL Pro projects use native XML "
                "subjects/events and user C callbacks in the project source")

    # ---- SquareLine ----
    def _parse_squareline(self):
        widgets = set()
        kinds = {}
        screens = {}
        for source in sorted(self.ui_dir.rglob("*")):
            if source.suffix not in (".c", ".h"):
                continue
            text = read_text(source)
            for name in re.findall(
                    r"\blv_obj_t\s*\*\s*([A-Za-z_]\w*)\s*(?:=|;)", text):
                widgets.add(name)
            for name, kind in re.findall(
                    r"\b([A-Za-z_]\w*)\s*=\s*lv_(\w+)_create\s*\(", text):
                kinds[name] = kind
            for name in re.findall(r"\bvoid\s+(ui_\w+)_screen_init\s*\(", text):
                screens[name] = {"expr": name, "animated": False}
        for name in widgets:
            self.widgets[name] = name
            if name.startswith("ui_"):
                self.widgets.setdefault(name[3:], name)
            if name.startswith("cui_"):
                self.widgets.setdefault(name[4:], name)
        self.kinds = kinds
        for name, info in screens.items():
            self.screens[name] = info
            short = name[3:]
            self.screens.setdefault(short, info)
            self.screens.setdefault(f"{short}.screen", info)

    # ---- GUI Guider ----
    def _parse_guider(self):
        generated = self.ui_dir
        header = generated / "gui_guider.h"
        if not header.is_file():
            header = generated / "generated" / "gui_guider.h"
        if not header.is_file():
            raise SystemExit(f"error: gui_guider.h not found under {self.ui_dir}")
        text = read_text(header)
        structs = {}
        for match in re.finditer(
                r"typedef\s+struct\s*\{(.*?)\}\s*(gg_\w+_t)\s*;", text, re.S):
            fields = []
            for field in re.findall(r"lv_obj_t\s*\*\s*([A-Za-z_]\w*)\s*;",
                                    match.group(1)):
                fields.append(field)
            structs[match.group(2)] = fields
        top_match = re.search(r"typedef\s+struct\s*\{(.*?)\}\s*gg_ui_t\s*;", text, re.S)
        screen_structs = []
        if top_match:
            for ftype, fname in re.findall(
                    r"(gg_\w+_t)\s+([A-Za-z_]\w*)\s*;", top_match.group(1)):
                fields = structs.get(ftype, [])
                if "screen" in fields:
                    screen_structs.append((fname, ftype, fields))
        field_alias = {}
        for screen, ftype, fields in screen_structs:
            self.screen_fields[screen] = list(fields)
            for field in fields:
                expr = f"guider_ui.{screen}.{field}"
                self.widgets.setdefault(expr, expr)
                self.widgets.setdefault(f"{screen}.{field}", expr)
                field_alias.setdefault(field, []).append(expr)
            setup = f"setup_{screen}"
            info = {"expr": f"guider_ui.{screen}.screen", "setup": setup,
                    "animated": True, "field": screen}
            self.screens[screen] = info
            self.screens.setdefault(screen + ".screen", info)
        for field, exprs in field_alias.items():
            if len(exprs) == 1:
                self.widgets.setdefault(field, exprs[0])
        for source in sorted(generated.rglob("*.c")):
            body = read_text(source)
            for screen, field, kind in re.findall(
                    r"ui->([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*=\s*lv_(\w+)_create\s*\(",
                    body):
                self.kinds[f"guider_ui.{screen}.{field}"] = kind
            for name, kind in re.findall(
                    r"\b([A-Za-z_]\w*)\s*=\s*lv_(\w+)_create\s*\(", body):
                self.kinds.setdefault(name, kind)
            for name in re.findall(r"^void\s+setup_(\w+)\s*\(\s*gg_ui_t", body, re.M):
                self.screens.setdefault(name, {
                    "expr": f"guider_ui.{name}.screen",
                    "setup": f"setup_{name}", "animated": True, "field": name})

    def widget(self, name):
        name = str(name)
        if name in self.widgets:
            return self.widgets[name]
        for prefix in ("ui_", "cui_"):
            if name.startswith(prefix) and name in self.widgets:
                return self.widgets[name]
            candidate = prefix + name
            if candidate in self.widgets:
                return self.widgets[candidate]
        raise SystemExit(
            f"error: unknown widget {name!r} in bindings; exported symbols "
            f"include: {', '.join(sorted(self.widgets)[:20])}")

    def kind(self, expr):
        return self.kinds.get(expr)

    def screen_of_widget(self, expr):
        if self.tool != "guider":
            return None
        parts = str(expr).split(".")
        if len(parts) >= 3 and parts[0] == "guider_ui":
            return parts[1]
        return None

    def screen(self, name):
        name = str(name)
        if name in self.screens:
            return self.screens[name]
        cleaned = name
        if cleaned.startswith("guider_ui."):
            cleaned = cleaned[len("guider_ui."):]
        if cleaned.endswith(".screen"):
            cleaned = cleaned[:-len(".screen")]
        if cleaned in self.screens:
            return self.screens[cleaned]
        for key, info in self.screens.items():
            if key.lower() == cleaned.lower():
                return info
            if key.lower() == (cleaned.lower() + "scr"):
                return info
        raise SystemExit(
            f"error: unknown screen {name!r} in bindings; exported screens: "
            f"{', '.join(sorted({k for k in self.screens if '.' not in k}))}")


def _event_code(name):
    event = str(name)
    if event.startswith("LV_EVENT_"):
        if not _IDENT_RE.match(event):
            raise SystemExit(f"error: invalid LVGL event {event!r}")
        return event
    return EVENT_CODES[event.lower()]


def _kind_override(action, source_widget, symbols):
    return action.get("widget_type") or symbols.kind(symbols.widget(source_widget))


def _require_widget(action, key, entry_widget, symbols):
    widget = action.get(key) or entry_widget
    return symbols.widget(widget)


def _action_statements(action, entry_widget, symbols, tool, action_index):
    name = action["action"]
    lines = []
    if name == "screen_load":
        screen = symbols.screen(action.get("screen") or action.get("target"))
        anim_name = str(action.get("animation") or "NONE").upper()
        if anim_name not in CALLBACK_ANIMATIONS:
            raise SystemExit(
                f"error: bindings action screen_load animation {anim_name!r} "
                f"unsupported; use {', '.join(sorted(CALLBACK_ANIMATIONS))}")
        anim = CALLBACK_ANIMATIONS[anim_name]
        if tool == "squareline":
            if anim is None:
                lines.append(f"    lv_screen_load({screen['expr']});")
            else:
                lines.append(
                    f"    lv_screen_load_anim({screen['expr']}, {anim}, 200, 0, false);")
        else:
            if anim is None:
                # Direct load works for already-created screens; setup is
                # guaranteed via gg_load_screen_animation for lazy screens.
                anim_type, time_ms, auto_del = (
                    "LV_SCREEN_LOAD_ANIM_NONE", 0, "false")
            else:
                anim_type, time_ms, auto_del = (anim, 200, "true")
            lines.append(
                f"    gg_screen_load_cfg_t cfg_{action_index} = {{\n"
                f"        .scr = &{screen['expr']},\n"
                f"        .setup_fn = {screen['setup']},\n"
                f"        .anim_type = {anim_type},\n"
                f"        .time = {time_ms}, .delay = 0, .auto_del = {auto_del},\n"
                f"    }};\n"
                f"    gg_load_screen_animation(&guider_ui, &cfg_{action_index});")
        return lines
    if name == "set_text":
        expr = _require_widget(action, "widget", entry_widget, symbols)
        text = _c_string(action["text"])
        lines.append(f"    lv_label_set_text({expr}, {text});")
        return lines
    if name == "set_visible":
        expr = _require_widget(action, "widget", entry_widget, symbols)
        visible = bool(action["visible"])
        if visible:
            lines.append(f"    lv_obj_remove_flag({expr}, LV_OBJ_FLAG_HIDDEN);")
        else:
            lines.append(f"    lv_obj_add_flag({expr}, LV_OBJ_FLAG_HIDDEN);")
        return lines
    if name == "set_checked":
        expr = _require_widget(action, "widget", entry_widget, symbols)
        checked = bool(action["checked"])
        if checked:
            lines.append(f"    lv_obj_add_state({expr}, LV_STATE_CHECKED);")
        else:
            lines.append(f"    lv_obj_remove_state({expr}, LV_STATE_CHECKED);")
        return lines
    if name == "set_value":
        expr = _require_widget(action, "widget", entry_widget, symbols)
        kind = _kind_override(action, action.get("widget") or entry_widget, symbols)
        try:
            value = int(action["value"])
        except (TypeError, ValueError):
            raise SystemExit(f"error: bindings set_value value must be an integer: {action}")
        if kind == "slider":
            lines.append(
                f"    lv_slider_set_value({expr}, {value}, LV_ANIM_OFF);")
        elif kind == "bar":
            lines.append(f"    lv_bar_set_value({expr}, {value}, LV_ANIM_OFF);")
        elif kind == "arc":
            lines.append(f"    lv_arc_set_value({expr}, {value});")
        else:
            raise SystemExit(
                f"error: bindings set_value target kind {kind!r} unsupported; "
                "supported widget types: slider/bar/arc (or set 'widget_type')")
        return lines
    if name == "call":
        fn = str(action["function"])
        lines.append(f"    {fn}();")
        return lines
    if name == "hook":
        hook_name = _c_string(action["name"])
        value_from = action.get("value_from")
        if value_from == "target_value":
            kind = symbols.kind(symbols.widget(entry_widget))
            target = "lv_event_get_target(e)"
            getter = {
                "slider": f"lv_slider_get_value({target})",
                "bar": f"lv_bar_get_value({target})",
                "arc": f"lv_arc_get_value({target})",
                "switch": f"(lv_obj_has_state({target}, LV_STATE_CHECKED) ? 1 : 0)",
                "checkbox": f"(lv_obj_has_state({target}, LV_STATE_CHECKED) ? 1 : 0)",
            }.get(kind)
            if getter is None:
                raise SystemExit(
                    f"error: hook action value_from='target_value' requires a "
                    f"slider/bar/arc/switch/checkbox source widget (got {kind!r})")
            value_expr = getter
        else:
            try:
                value_expr = str(int(action.get("value") or 0))
            except (TypeError, ValueError):
                raise SystemExit("error: hook action 'value' must be an integer")
        text = _c_string(action.get("text") or "")
        lines.append(
            f"    brookesia_gui_binding_action({hook_name}, {value_expr}, {text});")
        return lines
    raise SystemExit(f"error: unsupported action {name!r}")


def _generate_events(events, symbols, tool):
    code = []
    registrations = []
    event_binds = []
    calls = set()
    for index, entry in enumerate(events):
        widget = symbols.widget(entry["widget"])
        event = _event_code(entry["event"])
        actions = _event_actions(entry, f"bindings.events[{index}]")
        body = []
        for action_index, action in enumerate(actions):
            if action.get("action") == "call":
                calls.add(str(action["function"]))
            body += _action_statements(
                action, entry["widget"], symbols, tool,
                f"{index}_{action_index}")
        code.append(
            f"static void gui_binding_event_{index}(lv_event_t *e)\n"
            "{\n"
            "    (void)e;\n"
            + "\n".join(body) + "\n"
            "}\n")
        if tool == "guider":
            screen = symbols.screen_of_widget(widget)
            if screen is None:
                raise SystemExit(
                    f"error: bindings widget {widget!r} is not in a GUI Guider "
                    "screen struct; cannot attach lazy-screen binding")
            event_binds.append({
                "index": index, "widget": widget, "event": event,
                "screen": screen,
            })
        else:
            registrations.append(
                f"    lv_obj_add_event_cb({widget}, gui_binding_event_{index}, "
                f"{event}, NULL);")
    return code, registrations, event_binds, sorted(calls)


def _generate_data(data_bindings, symbols, tool):
    code = []
    init_lines = []
    data_binds = []
    for index, entry in enumerate(data_bindings):
        widget = symbols.widget(entry["widget"])
        source = entry["source"]
        guard = f"    if ({widget} == NULL) return;\n" if tool == "guider" else ""
        if source in ("time", "date"):
            fmt = entry.get("format")
            if not fmt:
                fmt = "%H:%M" if source == "time" else "%d %b %Y"
            interval = int(entry.get("interval_ms") or
                           (1000 if source == "time" else 60000))
            code.append(
                f"static void gui_binding_data_update_{index}(void)\n"
                "{\n"
                + guard +
                "    time_t now = time(NULL);\n"
                "    struct tm tm_now;\n"
                "    localtime_r(&now, &tm_now);\n"
                "    char buf[96];\n"
                f"    strftime(buf, sizeof(buf), {_c_string(fmt)}, &tm_now);\n"
                f"    lv_label_set_text({widget}, buf);\n"
                "}\n")
        else:
            fmt = str(entry.get("format") or "%d")
            interval = int(entry.get("interval_ms") or 1000)
            name = _c_string(entry["name"])
            code.append(
                f"static void gui_binding_data_update_{index}(void)\n"
                "{\n"
                + guard +
                "    char buf[96];\n"
                f"    int value = brookesia_gui_binding_value({name});\n"
                f"    snprintf(buf, sizeof(buf), {_c_string(fmt)}, value);\n"
                f"    lv_label_set_text({widget}, buf);\n"
                "}\n")
        interval = max(1, interval)
        code.append(
            f"static void gui_binding_timer_{index}(lv_timer_t *timer)\n"
            "{\n"
            "    (void)timer;\n"
            f"    gui_binding_data_update_{index}();\n"
            "}\n")
        init_lines.append(f"    lv_timer_create(gui_binding_timer_{index}, {interval}, NULL);")
        if tool == "guider":
            screen = symbols.screen_of_widget(widget)
            if screen is None:
                raise SystemExit(
                    f"error: bindings widget {widget!r} is not in a GUI Guider "
                    "screen struct; cannot attach lazy-screen binding")
            data_binds.append({
                "index": index, "widget": widget, "screen": screen,
            })
        else:
            init_lines.insert(-1, f"    gui_binding_data_update_{index}();")
    return code, init_lines, data_binds


def _generate_guider_lazy_runtime(symbols, event_binds, data_binds):
    """Generate screen lifecycle hooks for GUI Guider lazy-created screens."""
    screen_names = set(symbols.screen_fields)
    screen_names.update(bind["screen"] for bind in event_binds + data_binds)
    events_by_screen = {}
    for bind in event_binds:
        events_by_screen.setdefault(bind["screen"], []).append(bind)
    data_by_screen = {}
    for bind in data_binds:
        data_by_screen.setdefault(bind["screen"], []).append(bind)

    pieces = [
        "static void gui_binding_screen_loaded(lv_obj_t *screen);\n",
        "static void gui_binding_bind_all_screens(void);\n",
    ]
    for bind in event_binds:
        index = bind["index"]
        pieces.append(
            f"static lv_obj_t *gui_binding_event_{index}_widget = NULL;\n"
            f"static void gui_binding_event_{index}_bind(void)\n"
            "{\n"
            f"    if ({bind['widget']} != NULL &&\n"
            f"        gui_binding_event_{index}_widget != {bind['widget']}) {{\n"
            f"        lv_obj_add_event_cb({bind['widget']}, gui_binding_event_{index}, "
            f"{bind['event']}, NULL);\n"
            f"        gui_binding_event_{index}_widget = {bind['widget']};\n"
            "    }\n"
            "}\n")
    screen_funcs = []
    for screen in sorted(screen_names):
        fields = symbols.screen_fields.get(screen, [])
        events = events_by_screen.get(screen, [])
        data = data_by_screen.get(screen, [])
        lines = [
            f"static lv_obj_t *gui_binding_screen_{screen}_watched = NULL;",
            f"static void gui_binding_screen_{screen}_deleted(lv_event_t *e)",
            "{",
            "    (void)e;",
            f"    gui_binding_screen_{screen}_watched = NULL;",
        ]
        for bind in events:
            lines.append(
                f"    gui_binding_event_{bind['index']}_widget = NULL;")
        for field in fields:
            lines.append(f"    guider_ui.{screen}.{field} = NULL;")
        lines += [
            "}",
            f"static void gui_binding_screen_{screen}_activated(lv_event_t *e)",
            "{",
            "    (void)e;",
            f"    gui_binding_screen_loaded(guider_ui.{screen}.screen);",
            "}",
            f"static void gui_binding_screen_{screen}_unload_start(lv_event_t *e)",
            "{",
            "    (void)e;",
            "    gui_binding_bind_all_screens();",
            "}",
            f"static void gui_binding_screen_{screen}_unloaded(lv_event_t *e)",
            "{",
            "    (void)e;",
            "    gui_binding_screen_loaded(lv_screen_active());",
            "}",
            f"static void gui_binding_screen_{screen}_watch(void)",
            "{",
            f"    lv_obj_t *screen = guider_ui.{screen}.screen;",
            "    if (screen == NULL) return;",
            f"    if (gui_binding_screen_{screen}_watched != screen) {{",
            f"        lv_obj_add_event_cb(screen, "
            f"gui_binding_screen_{screen}_deleted, LV_EVENT_DELETE, NULL);",
            f"        lv_obj_add_event_cb(screen, "
            f"gui_binding_screen_{screen}_unload_start, "
            "LV_EVENT_SCREEN_UNLOAD_START, NULL);",
            f"        lv_obj_add_event_cb(screen, "
            f"gui_binding_screen_{screen}_unloaded, "
            "LV_EVENT_SCREEN_UNLOADED, NULL);",
            f"        lv_obj_add_event_cb(screen, "
            f"gui_binding_screen_{screen}_activated, "
            "LV_EVENT_SCREEN_LOADED, NULL);",
            f"        gui_binding_screen_{screen}_watched = screen;",
            "    }",
        ]
        for bind in events:
            lines.append(f"    gui_binding_event_{bind['index']}_bind();")
        lines.append("}")
        lines += [
            f"static void gui_binding_screen_{screen}_loaded(lv_obj_t *screen)",
            "{",
            f"    if (screen == NULL || screen != guider_ui.{screen}.screen) return;",
            f"    gui_binding_screen_{screen}_watch();",
        ]
        for bind in data:
            lines.append(f"    gui_binding_data_update_{bind['index']}();")
        lines.append("}")
        screen_funcs.append((screen, "\n".join(lines)))

    for _screen, block in screen_funcs:
        pieces.append(block + "\n")
    pieces.append(
        "static void gui_binding_bind_all_screens(void)\n{\n"
        + "".join(
            f"    gui_binding_screen_{screen}_watch();\n"
            for screen, _block in screen_funcs)
        + "}\n")
    pieces.append(
        "static void gui_binding_screen_loaded(lv_obj_t *screen)\n{\n"
        + "".join(
            f"    gui_binding_screen_{screen}_loaded(screen);\n"
            for screen, _block in screen_funcs)
        + "}\n")
    pieces.append(
        "static void gui_binding_display_event(lv_event_t *e)\n"
        "{\n"
        "    if (lv_event_get_code(e) == LV_EVENT_SCREEN_LOADED) {\n"
        "        gui_binding_screen_loaded((lv_obj_t *)lv_event_get_param(e));\n"
        "    }\n"
        "}\n")
    pieces.append(
        "void gui_bindings_screen_created(void)\n"
        "{\n"
        "    gui_binding_bind_all_screens();\n"
        "}\n")
    return pieces


def _c_function_close(text, open_brace):
    """Return the closing-brace index for a C function starting at open_brace."""
    depth = 0
    i = open_brace
    state = None
    length = len(text)
    while i < length:
        ch = text[i]
        nxt = text[i + 1] if i + 1 < length else ""
        if state == "line":
            if ch == "\n":
                state = None
            i += 1
            continue
        if state == "block":
            if ch == "*" and nxt == "/":
                state = None
                i += 2
                continue
            i += 1
            continue
        if state in ("str", "char"):
            quote = '"' if state == "str" else "'"
            if ch == "\\":
                i += 2
                continue
            if ch == quote:
                state = None
            i += 1
            continue
        if ch == "/" and nxt == "/":
            state = "line"
            i += 2
            continue
        if ch == "/" and nxt == "*":
            state = "block"
            i += 2
            continue
        if ch == '"':
            state = "str"
            i += 1
            continue
        if ch == "'":
            state = "char"
            i += 1
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return None


def _insert_extern_decl(text, decl):
    includes = list(re.finditer(
        r"(?m)^[ \t]*#[ \t]*include[^\n]*\n", text))
    pos = includes[-1].end() if includes else 0
    return text[:pos] + decl + text[pos:]


def _patch_guider_screen_hook(ui_dir):
    """Bind lazily created screens as soon as their setup function finishes."""
    ui_dir = Path(ui_dir)
    decl = "extern void gui_bindings_screen_created(void);\n\n"
    # Central Gui Guider lazy loader: call after cfg->setup_fn(ui) returns.
    for path in (ui_dir / "generated" / "gg_utils.c", ui_dir / "gg_utils.c"):
        if not path.is_file():
            continue
        text = read_text(path)
        if "gui_bindings_screen_created" in text:
            break
        patched, count = re.subn(
            r"(\bcfg->setup_fn\s*\(\s*ui\s*\)\s*;)",
            r"\1\n        gui_bindings_screen_created();", text)
        if not count:
            continue
        match = re.search(
            r"(?m)^[ \t]*void\s+gg_load_screen_animation\s*\(", patched)
        if match:
            patched = patched[:match.start()] + decl + patched[match.start():]
        else:
            patched = _insert_extern_decl(patched, decl)
        path.write_text(patched, encoding="utf-8")
        break

    # Also hook individual setup_<Screen>() functions (except screens created
    # eagerly by setup_ui) so direct setup calls bind before any transition.
    setup_func_re = re.compile(
        r"(?m)^[ \t]*(?:static\s+)?void\s+(setup_\w+)\s*"
        r"\([^;{}]*\)\s*\{")
    home_setups = set()
    roots = [ui_dir / "generated", ui_dir / "screens"]
    c_files = sorted({
        path for path in ui_dir.glob("*.c")
    } | {
        path for root in roots if root.is_dir()
        for path in root.rglob("*.c")
    })
    for path in c_files:
        text = read_text(path)
        for match in setup_func_re.finditer(text):
            if match.group(1) != "setup_ui":
                continue
            close = _c_function_close(text, match.end() - 1)
            if close is None:
                continue
            body = text[match.end():close]
            home_setups.update(re.findall(r"\b(setup_\w+)\s*\(", body))
    for path in c_files:
        text = read_text(path)
        if "gui_bindings_screen_created" in text:
            continue
        insertions = []
        for match in setup_func_re.finditer(text):
            name = match.group(1)
            if name == "setup_ui" or name in home_setups:
                continue
            close = _c_function_close(text, match.end() - 1)
            if close is not None:
                insertions.append(
                    (close, "    gui_bindings_screen_created();\n"))
        if not insertions:
            continue
        for close, line in sorted(insertions, reverse=True):
            text = text[:close] + line + text[close:]
        text = _insert_extern_decl(text, decl)
        path.write_text(text, encoding="utf-8")


def generate_bindings(main_dir, ui_dir, tool, config=None):
    """Generate ``main/gui_bindings.h/.c``; returns summary dict."""
    main_dir = Path(main_dir)
    main_dir.mkdir(parents=True, exist_ok=True)
    header_path = main_dir / "gui_bindings.h"
    source_path = main_dir / "gui_bindings.c"
    header_path.write_text(
        "/* Generated by brookesia-gui-import (declarative bindings). */\n"
        "#pragma once\n"
        "#ifdef __cplusplus\n"
        "extern \"C\" {\n"
        "#endif\n"
        "void gui_bindings_init(void);\n"
        "void gui_bindings_screen_created(void);\n"
        "#ifdef __cplusplus\n"
        "}\n"
        "#endif\n",
        encoding="utf-8")
    config = validate_config(config or {})
    if not config["events"] and not config["data"]:
        source_path.write_text(
            "/* Generated by brookesia-gui-import (declarative bindings). */\n"
            "#include \"gui_bindings.h\"\n\n"
            "void gui_bindings_init(void)\n"
            "{\n"
            "}\n\n"
            "void gui_bindings_screen_created(void)\n"
            "{\n"
            "}\n",
            encoding="utf-8")
        return {"events": 0, "data": 0, "header": str(header_path),
                "source": str(source_path), "empty": True}
    symbols = UiSymbols(tool, ui_dir)
    events_code, registrations, event_binds, calls = _generate_events(
        config["events"], symbols, tool)
    data_code, data_init, data_binds = _generate_data(
        config["data"], symbols, tool)
    lazy_pieces = []
    display_registration = []
    if tool == "guider":
        lazy_pieces = _generate_guider_lazy_runtime(
            symbols, event_binds, data_binds)
        display_registration = [
            "    lv_display_t *display = lv_display_get_default();",
            "    if (display != NULL) {",
            "        lv_display_add_event_cb(display, "
            "gui_binding_display_event, LV_EVENT_SCREEN_LOADED, NULL);",
            "    }",
            "    gui_binding_bind_all_screens();",
            "    gui_binding_screen_loaded(lv_screen_active());",
        ]
    else:
        lazy_pieces = [
            "void gui_bindings_screen_created(void)\n"
            "{\n"
            "}\n",
        ]
    pieces = [
        "/* Generated by brookesia-gui-import (declarative bindings) — do not edit by hand.\n"
        " * Project hooks can be implemented in an optional example-root\n"
        " * gui_bindings_user.c (compiled when present). */\n"
        "#include \"gui_bindings.h\"\n"
        "#include \"gui_home.h\"\n"
        "#include \"lvgl.h\"\n"
        "#include <stdio.h>\n"
        "#include <string.h>\n"
        "#include <time.h>\n\n"
        "#if defined(__GNUC__)\n"
        "#define BROOKESIA_BINDING_WEAK __attribute__((weak))\n"
        "#else\n"
        "#define BROOKESIA_BINDING_WEAK\n"
        "#endif\n\n"
        "BROOKESIA_BINDING_WEAK void brookesia_gui_binding_action(\n"
        "    const char *name, int value, const char *text)\n"
        "{\n"
        "    (void)name;\n    (void)value;\n    (void)text;\n"
        "}\n\n"
        "BROOKESIA_BINDING_WEAK int brookesia_gui_binding_value(const char *name)\n"
        "{\n"
        "    (void)name;\n    return 0;\n"
        "}\n\n",
    ]
    for fn in calls:
        pieces.append(
            f"BROOKESIA_BINDING_WEAK void {fn}(void)\n{{\n}}\n\n")
    pieces += [block + "\n" for block in events_code]
    pieces += [block + "\n" for block in data_code]
    pieces += [block + "\n" for block in lazy_pieces]
    pieces.append("void gui_bindings_init(void)\n{\n")
    if display_registration:
        pieces.extend(line + "\n" for line in display_registration)
    if registrations:
        pieces.extend(line + "\n" for line in registrations)
    if data_init:
        pieces.extend(line + "\n" for line in data_init)
    if not registrations and not data_init and not display_registration:
        pieces.append("    /* no event/data bindings configured */\n")
    pieces.append("}\n")
    source_path.write_text("".join(pieces), encoding="utf-8")
    if tool == "guider":
        _patch_guider_screen_hook(ui_dir)
    return {
        "events": len(config["events"]),
        "data": len(config["data"]),
        "header": str(header_path),
        "source": str(source_path),
        "empty": False,
    }


def binding_config_for(example_dir, explicit_path=None, config_value=None):
    """Resolve bindings config from CLI path/config path/inline/example file."""
    if explicit_path:
        return load_document(explicit_path), str(Path(explicit_path).resolve())
    if isinstance(config_value, dict):
        return config_value, "<gui_import config>"
    if isinstance(config_value, str) and config_value:
        path = Path(config_value).expanduser()
        if not path.is_absolute() and example_dir:
            candidate = Path(example_dir) / path
            if candidate.is_file():
                path = candidate
        return load_document(path), str(path.resolve())
    if example_dir:
        for name in ("gui_bindings.json", "gui_bindings.yaml", "gui_bindings.yml"):
            candidate = Path(example_dir) / name
            if candidate.is_file():
                return load_document(candidate), str(candidate)
    return {}, None
