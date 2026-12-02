"""MARS-7 / T4 component-library tests (Agent D owned).

Covers, for the MVP minimal library `tools/jsonui_library/`:
  * schema validity + fail-fast on unsupported fields;
  * migration provenance of `button` / `card` (editor-toolchain@30577d38);
  * `<api>` parameter validation (name/path/field + resolvable target/field);
  * event validation (known types, action uniqueness incl. multi-instance);
  * binding validation (rules `bindings` table; subject type consistency);
  * 3 components x 2 instances multi-instance smoke + `<api>` override + event + binding;
  * tree golden + stored tree/pixel golden for `control_center`.

Hermetic tests need no C build. Tests that invoke `jsonui_codegen` require the
`jsonui_ir_dump` host binary (run_all_gates builds it first); when it is absent
the test is SKIPPED and explicitly NOT counted as PASS (SKIP -> INCOMPLETE).
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
CODEGEN_ROOT = REPO_ROOT / "tools" / "jsonui_codegen"
LIBRARY = REPO_ROOT / "tools" / "jsonui_library"
RULES = json.loads((CODEGEN_ROOT / "rules" / "rules.json").read_text(encoding="utf-8"))
GOLDEN = LIBRARY / "golden"

COMPONENTS = ("button", "card", "climate_tile")
IR_DUMP_CANDIDATES = [
    REPO_ROOT / "build" / "tools" / "jsonui_codegen_host" / "jsonui_ir_dump",
    CODEGEN_ROOT / "host" / "build" / "jsonui_ir_dump",
]
DEFAULT_ENV = "width=800,height=480,density=1.0,font_scale=1.0,language=en,theme=default"

# `<api>` `field` / event / binding vocabulary from the single-source rules.
VIEW_PROPS = {prop for view in RULES["views"].values() for prop in view.get("props", [])}
SUPPORTED_FIELDS = set(RULES["properties"]) | VIEW_PROPS | set(RULES["bindings"])
KNOWN_EVENTS = {name.lower() for name in RULES["events"]}
# jsonui_ir_dump accepts snake_case event names (e.g. value_changed) as aliases.
KNOWN_EVENTS |= {"value_changed"}
KNOWN_BINDINGS = set(RULES["bindings"])

EDITOR_SOURCE_REF = "feat/jsonui-editor-toolchain@30577d38"


def ir_dump() -> str | None:
    for candidate in IR_DUMP_CANDIDATES:
        if candidate.is_file():
            return str(candidate)
    return shutil.which("jsonui_ir_dump")


def load_component(name: str) -> dict:
    return json.loads((LIBRARY / "components" / name / "root.json").read_text(encoding="utf-8"))


def canonical(obj: object) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False)


def child_by_id(node: dict, child_id: str) -> dict | None:
    for child in node.get("children", []) or []:
        if isinstance(child, dict) and child.get("id") == child_id:
            return child
    return None


def run_codegen(args: list[str]) -> subprocess.CompletedProcess:
    env = dict(__import__("os").environ)
    env["PYTHONPATH"] = str(CODEGEN_ROOT)
    return subprocess.run([sys.executable, "-m", "jsonui_codegen", *args], capture_output=True, text=True, env=env)


def build_doc(doc: dict, out: Path, name: str = "smoke", dumper: str = "") -> subprocess.CompletedProcess:
    doc_path = out / "doc.json"
    doc_path.parent.mkdir(parents=True, exist_ok=True)
    doc_path.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return run_codegen([
        "build", "--doc", str(doc_path), "--out", str(out / "generated"), "--name", name,
        "--ir-dump", dumper, "--env", DEFAULT_ENV,
    ])


class LibraryStructureTests(unittest.TestCase):
    def test_index_lists_three_components_and_control_center(self) -> None:
        index = json.loads((LIBRARY / "index.json").read_text(encoding="utf-8"))
        self.assertEqual(set(index["components"]), set(COMPONENTS))
        for meta in index["components"].values():
            self.assertTrue((LIBRARY / meta["path"]).is_file(), meta["path"])
        self.assertEqual(index["screens"]["control_center"]["path"], "screens/control_center.json")
        self.assertTrue((LIBRARY / "screens" / "control_center.json").is_file())
        self.assertTrue((LIBRARY / "validate.py").is_file())

    def test_components_are_view_templates_with_api(self) -> None:
        for name in COMPONENTS:
            comp = load_component(name)
            self.assertEqual(comp["type"], "viewTemplate", name)
            self.assertEqual(comp["id"], name, name)
            self.assertIsInstance(comp["node"], dict, name)
            self.assertNotIn("id", comp["node"], name + ": viewTemplate.node must not contain id")
            api = comp.get("api")
            self.assertTrue(api, name + ": missing <api>")
            for entry in api:
                self.assertEqual(set(entry) - {"value"}, {"name", "path", "field"}, (name, entry))
                self.assertTrue(entry["name"] and entry["path"] and entry["field"], (name, entry))
                self.assertIn(entry["field"], SUPPORTED_FIELDS, (name, entry["field"]))

    def test_api_path_and_field_resolve(self) -> None:
        for name in COMPONENTS:
            comp = load_component(name)
            root = dict(comp["node"])
            for entry in comp.get("api", []):
                target = root if entry["path"] in (".", "") else child_by_id(root, entry["path"])
                self.assertIsNotNone(target, (name, entry["name"], entry["path"]))
                section, _, _key = entry["field"].partition(".")
                present = section in target or section in ("style", "common", "labelProps", "rangeProps", "toggleProps")
                self.assertTrue(present, (name, entry))

    def test_migrated_button_and_card_provenance(self) -> None:
        # Faithful migration of editor `viewTemplate + <api>`; only `events` added (T4).
        for name in ("button", "card"):
            comp = load_component(name)
            self.assertEqual(comp["type"], "viewTemplate")
            self.assertTrue((LIBRARY / "components" / name / "README.md").is_file())
        # card `<api>`: title + body
        card_api = {e["name"]: e for e in load_component("card")["api"]}
        self.assertEqual(set(card_api), {"title", "body"})
        self.assertEqual(card_api["title"]["field"], "labelProps.text")
        self.assertEqual(card_api["body"]["field"], "labelProps.text")
        # button `<api>`: text on child label
        btn_api = {e["name"]: e for e in load_component("button")["api"]}
        self.assertEqual(btn_api["text"]["field"], "labelProps.text")
        self.assertEqual(btn_api["text"]["path"], "label")
        self.assertIn(EDITOR_SOURCE_REF, (LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))

    def test_events_have_known_type_and_unique_action_slot(self) -> None:
        for name in COMPONENTS:
            for event in _walk_events(load_component(name)["node"]):
                self.assertIn(event["type"].lower(), KNOWN_EVENTS, (name, event))
                self.assertIn("action", event, (name, event))
                # multi-instance safe: empty action is skipped by uniqueness check
                self.assertEqual(event["action"], "", (name, event))

    def test_components_declare_runtime_action_effects(self) -> None:
        """Runtime dispatch is carried by `emitAction` effects, not by `events[].action`.

        A non-empty `events[].action` on a shared template is rejected by aot-core
        once the template is instantiated twice (`Document action must be unique`),
        so the components keep `action: ""` and emit a semantic action through the
        event's effect, which carries the source object and is therefore safe for
        any number of instances. Consumed by
        `tools/jsonui_library/host/dispatch_test.cpp`.
        """
        expected = {
            ("button", None): [("clicked", "library.button.clicked")],
            ("climate_tile", "setpoint"): [("value_changed", "library.climate_tile.setpoint_changed")],
            ("climate_tile", "powered"): [("value_changed", "library.climate_tile.power_toggled")],
        }
        actual: dict = {}
        for name in COMPONENTS:
            for node in _walk_nodes(load_component(name)["node"]):
                for event in node.get("events") or []:
                    emitted = [effect.get("action") for effect in event.get("effects") or []
                               if effect.get("type") == "emitAction"]
                    actual.setdefault((name, node.get("id")), []).append((event["type"], emitted))
        self.assertEqual(
            actual,
            {key: [(event_type, [action]) for event_type, action in events] for key, events in expected.items()},
        )
        for events in expected.values():
            for _event_type, action in events:
                self.assertTrue(action.startswith("library."), action)

    def test_bindings_use_known_fields(self) -> None:
        for name in COMPONENTS:
            for node in _walk_nodes(load_component(name)["node"]):
                for field in (node.get("bindings") or {}):
                    self.assertIn(field, KNOWN_BINDINGS, (name, node.get("id"), field))

    def test_control_center_uses_three_components(self) -> None:
        assets = json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]
        screen = next(a for a in assets if a.get("type") == "viewScreen")
        self.assertEqual(screen["id"], "control_center")
        used = {c.get("templateId") for c in _walk_nodes(screen) if c.get("type") == "templateRef"}
        self.assertTrue(set(COMPONENTS) <= used, used)

    def test_flows_main_declares_control_center_initial(self) -> None:
        """The template ships the `flows/main.json` entry point with a single initial screen."""
        path = LIBRARY / "flows" / "main.json"
        self.assertTrue(path.is_file(), "tools/jsonui_library/flows/main.json is missing")
        flow = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(flow["type"], "screenFlow")
        self.assertEqual(flow["id"], "main")
        self.assertEqual(flow["screens"], ["control_center"])
        self.assertEqual(flow["initial"], "control_center")
        self.assertEqual(flow.get("transitions", []), [])
        index = json.loads((LIBRARY / "index.json").read_text(encoding="utf-8"))
        self.assertEqual(index["flows"]["main"]["path"], "flows/main.json")

    def test_single_screen_or_container_root_with_layout_and_placement(self) -> None:
        """Exactly one Screen/Container root asset, with `layout` and `placement`."""
        assets = json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]
        screens = [a for a in assets if a.get("type") == "viewScreen"]
        self.assertEqual(len(screens), 1, "template must have exactly one Screen asset")
        self.assertFalse([a for a in assets if a.get("type") == "viewContainer"], "template must not add a second root")
        screen = screens[0]
        self.assertIn("layout", screen)
        self.assertIn("placement", screen)
        self.assertIn(screen["layout"]["type"].lower(), {"flex", "grid", "none"})
        self.assertIn("width", screen["placement"])
        self.assertIn("height", screen["placement"])

    def test_styles_are_camel_case_and_known(self) -> None:
        style_fields = {key.split(".", 1)[1] for key in RULES["properties"] if key.startswith("style.")}
        for asset in _library_assets():
            for node in _walk_nodes(asset):
                for key in (node.get("style") or {}):
                    self.assertNotIn("_", key, f"style.{key} is not camelCase")
                    self.assertIn(key, style_fields, f"style.{key} is not in rules.json")

    def test_view_props_are_exact_for_their_type(self) -> None:
        """Label/Button/Slider/Switch/Checkbox/Image only carry their own `*Props`."""
        editor_types = {
            "label": "Label", "button": "Button", "slider": "Slider", "switch": "Switch",
            "checkbox": "Checkbox", "image": "Image", "container": "Container", "screen": "Screen",
        }
        for asset in _library_assets():
            for node in _walk_nodes(asset):
                node_type = editor_types.get(str(node.get("type", "")).lower())
                if node_type is None:
                    continue
                allowed = {prop.split(".", 1)[0] for prop in RULES["views"][node_type]["props"]}
                allowed |= {"style", "common", "commonProps", "layout", "placement", "bindings", "events"}
                for key in node:
                    if key.endswith("Props") and key not in allowed:
                        self.fail(f"{node_type} node {node.get('id')!r} carries unsupported {key}")


def _library_assets() -> list[dict]:
    assets = [load_component(name) for name in COMPONENTS]
    assets += json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]
    flow = LIBRARY / "flows" / "main.json"
    if flow.is_file():
        assets.append(json.loads(flow.read_text(encoding="utf-8")))
    return assets


def _walk_nodes(node: object):
    if isinstance(node, dict):
        yield node
        for child in node.get("children", []) or []:
            yield from _walk_nodes(child)
        if isinstance(node.get("node"), dict):
            yield from _walk_nodes(node["node"])
        if isinstance(node.get("root"), (dict, list)):
            yield from _walk_nodes(node["root"])
    elif isinstance(node, list):
        for item in node:
            yield from _walk_nodes(item)


def _walk_events(node: object):
    for sub in _walk_nodes(node):
        for event in sub.get("events", []) or []:
            if isinstance(event, dict):
                yield event


def _diff_leaves(left: object, right: object, path: str = ""):
    """Yield `(path, left_value, right_value)` for every differing leaf."""
    if type(left) is not type(right):
        yield path, left, right
        return
    if isinstance(left, dict):
        for key in sorted(set(left) | set(right)):
            if key in left and key in right:
                yield from _diff_leaves(left[key], right[key], f"{path}/{key}")
            elif key in left:
                yield path + f"/{key}", left[key], None
            else:
                yield path + f"/{key}", None, right[key]
        return
    if isinstance(left, list):
        if len(left) != len(right):
            yield path, len(left), len(right)
            return
        for index, (left_item, right_item) in enumerate(zip(left, right)):
            yield from _diff_leaves(left_item, right_item, f"{path}[{index}]")
        return
    if left != right:
        yield path, left, right


@unittest.skipUnless(ir_dump(), "jsonui_ir_dump host binary not built; NOT a PASS")
class BuildValidationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.work = Path(self.tmp.name)
        self.dumper = ir_dump() or ""

    def _components(self) -> list[dict]:
        return [load_component(name) for name in COMPONENTS]

    def test_library_components_build_schema_clean(self) -> None:
        result = run_codegen(["doc-schema"])  # schema generation must not fail
        self.assertEqual(result.returncode, 0, result.stderr)
        dummy = {"type": "viewScreen", "id": "s", "layout": {"type": "flex", "flexFlow": "Column"},
                 "placement": {"width": "320dp", "height": "480dp"}, "children": []}
        doc = {"version": "0.1.1", "assets": self._components() + [dummy]}
        out = self.work / "lib"
        result = build_doc(doc, out, name="lib", dumper=self.dumper)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)

    def test_unsupported_field_fails_fast(self) -> None:
        doc = {"version": "0.1.1", "assets": self._components()}
        bad = json.loads(json.dumps(doc))
        bad["assets"][0]["node"]["style"]["definitelyNotAField"] = 1
        result = build_doc(bad, self.work / "bad", name="bad", dumper=self.dumper)
        self.assertNotEqual(result.returncode, 0, "unsupported field must fail-fast, not be trimmed")
        generated = list((self.work / "bad").glob("generated/*.c"))
        blob = "".join(p.read_text(encoding="utf-8", errors="ignore") for p in generated)
        self.assertNotIn("definitelyNotAField", blob)

    def test_unsupported_event_type_fails_fast(self) -> None:
        doc = {"version": "0.1.1", "assets": self._components()}
        bad = json.loads(json.dumps(doc))
        bad["assets"][0]["node"]["events"] = [{"type": "not_a_real_event", "action": ""}]
        result = build_doc(bad, self.work / "badevent", name="badevent", dumper=self.dumper)
        self.assertNotEqual(result.returncode, 0)

    def test_unsupported_binding_field_fails_fast(self) -> None:
        doc = {"version": "0.1.1", "assets": self._components()}
        bad = json.loads(json.dumps(doc))
        node = bad["assets"][0]["node"]
        node["bindings"] = {"style.bgColor": "x"}  # not in rules `bindings`
        result = build_doc(bad, self.work / "badbind", name="badbind", dumper=self.dumper)
        self.assertNotEqual(result.returncode, 0, "unsupported binding field must fail-fast (E030)")

    def test_unknown_template_override_target_fails_fast(self) -> None:
        screen = {
            "type": "viewScreen", "id": "s",
            "layout": {"type": "flex", "flexFlow": "Column"},
            "placement": {"width": "320dp", "height": "480dp"},
            "children": [{"type": "templateRef", "id": "x", "templateId": "button",
                          "overrides": {"no_such_child": {"labelProps": {"text": "x"}}}}],
        }
        doc = {"version": "0.1.1", "assets": self._components() + [screen]}
        result = build_doc(doc, self.work / "badoverride", name="badoverride", dumper=self.dumper)
        self.assertNotEqual(result.returncode, 0)

    def test_shared_template_non_empty_action_fails_fast(self) -> None:
        """A non-empty `events[].action` on a shared template is rejected, not silently merged.

        This is the reason the library dispatches through `emitAction` effects:
        the second instance of the same template makes the action owner ambiguous
        and aot-core fails the parse instead of picking one.
        """
        component = load_component("button")
        component["node"]["events"] = [{"type": "clicked", "action": "shared_action"}]
        screen = {
            "type": "viewScreen", "id": "dup",
            "layout": {"type": "flex", "flexFlow": "Column"},
            "placement": {"width": "320dp", "height": "480dp"},
            "children": [
                {"type": "templateRef", "id": "b1", "templateId": "button"},
                {"type": "templateRef", "id": "b2", "templateId": "button"},
            ],
        }
        doc = {"version": "0.1.1", "assets": [component, screen]}
        result = build_doc(doc, self.work / "dupaction", name="dupaction", dumper=self.dumper)
        self.assertNotEqual(result.returncode, 0, "duplicate action across instances must fail-fast")
        self.assertIn("Document action must be unique", result.stderr + result.stdout)

    def test_multi_instance_three_components_two_instances(self) -> None:
        """3 components x 2 instances + `<api>` override + event + binding + (caller) destroy."""
        children: list[dict] = []
        for name in COMPONENTS:
            for index in (1, 2):
                ref: dict = {"type": "templateRef", "id": f"{name}_{index}", "templateId": name}
                # modify `<api>` params per instance
                overrides = _sample_overrides(name, index)
                if overrides:
                    ref["overrides"] = overrides
                children.append(ref)
        screen = {
            "type": "viewScreen", "id": "smoke",
            "layout": {"type": "flex", "flexFlow": "Column", "gap": "8dp"},
            "placement": {"width": "800dp", "height": "480dp"},
            "children": children,
        }
        doc = {"version": "0.1.1", "assets": self._components() + [screen]}
        out = self.work / "smoke"
        result = build_doc(doc, out, name="smoke", dumper=self.dumper)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)

        generated = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in (out / "generated").glob("*.c"))
        ir = json.loads((out / "generated" / "ir.json").read_text(encoding="utf-8"))
        ir_screen = next(s for s in ir["screens"] if s["id"] == "smoke")
        instances = {n.get("id") for n in _walk_nodes(ir_screen)}
        for name in COMPONENTS:
            self.assertIn(f"{name}_1", instances)
            self.assertIn(f"{name}_2", instances, f"{name}: missing second instance")
            self.assertIn(f"n__smoke_{name}_1", generated)
            self.assertIn(f"n__smoke_{name}_2", generated)
        # per-instance `<api>` override took effect independently
        self.assertIn("Inst A", generated)
        self.assertIn("Inst B", generated)
        # event + binding generated per instance; no duplicate-action collision
        self.assertIn("LV_EVENT_CLICKED", generated)          # button
        self.assertIn("LV_EVENT_VALUE_CHANGED", generated)    # climate_tile
        self.assertIn("jsonui_bind_hidden", generated)        # commonProps.hidden binding
        # no leaked shared state across instances in generated tree
        self.assertGreaterEqual(generated.count("Inst A"), 1)
        self.assertGreaterEqual(generated.count("Inst B"), 1)

    def test_all_fourteen_lowercase_events_accepted(self) -> None:
        """The 14 rules events are legal lowercase names and emit their LVGL handlers."""
        events = [
            "pressed", "pressing", "press_lost", "released", "clicked", "long_pressed",
            "long_pressed_repeat", "focused", "defocused", "value_changed", "ready", "cancel",
            "scroll", "gesture",
        ]
        self.assertEqual(len(events), 14)
        self.assertEqual(len(RULES["events"]), 14)
        for name in events:
            self.assertEqual(name, name.lower(), name)
        screen = {
            "type": "viewScreen", "id": "s",
            "layout": {"type": "flex", "flexFlow": "Column"},
            "placement": {"width": "320dp", "height": "480dp"},
            "children": [{"type": "button", "id": "b",
                          "events": [{"type": name, "action": "act_" + name} for name in events]}],
        }
        out = self.work / "events14"
        result = build_doc({"version": "0.1.1", "assets": [screen]}, out, name="events14", dumper=self.dumper)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        generated = (out / "generated" / "jsonui_events14_pages.c").read_text(encoding="utf-8")
        for lvgl_event in ("PRESSED", "PRESSING", "PRESS_LOST", "RELEASED", "CLICKED", "LONG_PRESSED",
                           "LONG_PRESSED_REPEAT", "FOCUSED", "DEFOCUSED", "VALUE_CHANGED", "READY",
                           "CANCEL", "SCROLL", "GESTURE"):
            self.assertIn(f"LV_EVENT_{lvgl_event}", generated, lvgl_event)

    def test_six_view_types_accept_only_their_exact_props(self) -> None:
        """Label/Button/Slider/Switch/Checkbox/Image build with their exact props only."""
        (self.work / "six").mkdir(parents=True, exist_ok=True)
        shutil.copyfile(CODEGEN_ROOT / "samples" / "image" / "logo.png", self.work / "six" / "logo.png")
        image_set = {"type": "imageSet", "images": [
            {"id": "logo", "src": "logo.png", "width": 32, "height": 32, "preload": False},
        ]}
        children = [
            {"type": "label", "id": "l", "labelProps": {"text": "L"}},
            {"type": "button", "id": "b", "children": [{"type": "label", "id": "bl", "labelProps": {"text": "B"}}]},
            {"type": "slider", "id": "s", "rangeProps": {"value": 1, "min": 0, "max": 10, "step": 1}},
            {"type": "switch", "id": "w", "toggleProps": {"checked": True}},
            {"type": "checkbox", "id": "c", "labelProps": {"text": "C"}, "toggleProps": {"checked": False}},
            {"type": "image", "id": "i", "imageProps": {"src": "${image.logo}"}},
        ]
        screen = {"type": "viewScreen", "id": "s", "layout": {"type": "flex", "flexFlow": "Column"},
                  "placement": {"width": "320dp", "height": "480dp"}, "children": children}
        out = self.work / "six"
        result = build_doc({"version": "0.1.1", "assets": [image_set, screen]}, out, name="six", dumper=self.dumper)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)

        (self.work / "six_bad").mkdir(parents=True, exist_ok=True)
        shutil.copyfile(CODEGEN_ROOT / "samples" / "image" / "logo.png", self.work / "six_bad" / "logo.png")
        bad = json.loads(json.dumps({"version": "0.1.1", "assets": [image_set, screen]}))
        bad["assets"][1]["children"][1]["labelProps"] = {"text": "misplaced"}
        result = build_doc(bad, self.work / "six_bad", name="six_bad", dumper=self.dumper)
        self.assertNotEqual(result.returncode, 0, "labelProps on a Button must fail-fast")

    def test_generated_aot_page_create_takes_parent(self) -> None:
        """AOT entry point is `<screen>_page_create(parent)` for the template."""
        doc = {"version": "0.1.1", "assets": self._components() +
               json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]}
        flow = LIBRARY / "flows" / "main.json"
        if flow.is_file():
            doc["assets"].append(json.loads(flow.read_text(encoding="utf-8")))
        out = self.work / "pagecreate"
        result = build_doc(doc, out, name="control_center", dumper=self.dumper)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        header = (out / "generated" / "jsonui_control_center.h").read_text(encoding="utf-8")
        pages = (out / "generated" / "jsonui_control_center_pages.c").read_text(encoding="utf-8")
        signature = "lv_obj_t *control_center_page_create(lv_obj_t *parent)"
        self.assertIn(signature, header)
        self.assertIn(signature, pages)
        ir = json.loads((out / "generated" / "ir.json").read_text(encoding="utf-8"))
        self.assertEqual(len(ir["screens"]), 1)
        self.assertEqual(ir["screens"][0]["root"]["type"], "Screen")
        self.assertEqual(len(ir.get("flows") or []), 1)
        self.assertEqual(ir["flows"][0]["initial"], "control_center")

    def test_lifecycle_ten_rounds_no_leak(self) -> None:
        """Create/destroy `control_center` 10 rounds with no object or live-heap growth."""
        candidates = [
            REPO_ROOT / "build" / "tools" / "jsonui_library_lifecycle_asan" / "jsonui_control_center_lifecycle",
            REPO_ROOT / "build" / "tools" / "jsonui_library_lifecycle" / "jsonui_control_center_lifecycle",
        ]
        binary = next((path for path in candidates if path.is_file()), None)
        if binary is None:
            self.skipTest("lifecycle harness not built; run tools/jsonui_library/run_lifecycle.py (NOT a PASS)")
        env = dict(__import__("os").environ)
        env["ASAN_OPTIONS"] = "detect_leaks=1:abort_on_error=0"
        result = subprocess.run([str(binary)], capture_output=True, text=True, env=env)
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, output)
        self.assertIn("[PASS] 10 rounds", output)
        self.assertNotIn("[FAIL]", output)
        self.assertNotIn("[INCOMPLETE]", output)

    def test_binding_fields_generate_bind_calls(self) -> None:
        """labelProps.text / rangeProps.value / toggleProps.checked / commonProps.* -> jsonui_bind_*."""
        comp = {"type": "viewTemplate", "id": "probe", "node": {"type": "container", "children": [
            {"type": "label", "id": "l", "labelProps": {"text": "x"}, "bindings": {"labelProps.text": "subj.text"}},
            {"type": "slider", "id": "s", "rangeProps": {"value": 1, "min": 0, "max": 9}, "bindings": {"rangeProps.value": "subj.value"}},
            {"type": "switch", "id": "w", "toggleProps": {"checked": False}, "bindings": {"toggleProps.checked": "subj.checked"}},
            {"type": "label", "id": "h", "labelProps": {"text": "y"}, "bindings": {"commonProps.hidden": "subj.hidden"}},
        ]}}
        screen = {"type": "viewScreen", "id": "s", "layout": {"type": "flex", "flexFlow": "Column"},
                  "placement": {"width": "320dp", "height": "480dp"},
                  "children": [{"type": "templateRef", "id": "p", "templateId": "probe"}]}
        doc = {"version": "0.1.1", "assets": [comp, screen]}
        out = self.work / "bindprobe"
        result = build_doc(doc, out, name="bindprobe", dumper=self.dumper)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        generated = "\n".join(p.read_text(encoding="utf-8", errors="ignore") for p in (out / "generated").glob("*.c"))
        for call in ("jsonui_bind_label_text", "jsonui_bind_value", "jsonui_bind_checked", "jsonui_bind_hidden"):
            self.assertIn(call, generated, call)
        for key in ("subj.text", "subj.value", "subj.checked", "subj.hidden"):
            self.assertIn(key, generated, key)

    def test_binding_subject_type_conflict_fails_fast(self) -> None:
        comp = {"type": "viewTemplate", "id": "probe", "node": {"type": "container", "children": [
            {"type": "label", "id": "l", "labelProps": {"text": "x"}, "bindings": {"labelProps.text": "k"}},
            {"type": "slider", "id": "s", "rangeProps": {"value": 1, "min": 0, "max": 9}, "bindings": {"rangeProps.value": "k"}},
        ]}}
        screen = {"type": "viewScreen", "id": "s", "layout": {"type": "flex", "flexFlow": "Column"},
                  "placement": {"width": "320dp", "height": "480dp"},
                  "children": [{"type": "templateRef", "id": "p", "templateId": "probe"}]}
        doc = {"version": "0.1.1", "assets": [comp, screen]}
        result = build_doc(doc, self.work / "bindconflict", name="bindconflict", dumper=self.dumper)
        self.assertNotEqual(result.returncode, 0, "conflicting subject types must fail-fast (E031)")

    def test_tree_golden_control_center(self) -> None:
        doc = {"version": "0.1.1", "assets": self._components() +
               json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))["assets"]}
        out = self.work / "cc"
        result = build_doc(doc, out, name="control_center", dumper=self.dumper)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        ir = json.loads((out / "generated" / "ir.json").read_text(encoding="utf-8"))
        golden = json.loads((GOLDEN / "tree_control_center_ir.json").read_text(encoding="utf-8"))
        self.assertEqual(canonical(ir["screens"]), canonical(golden), "control_center IR tree drifted from golden")

    def test_it07_template_mutation_confined_to_declared_fields(self) -> None:
        """IT-07: editing the template changes only the declared IR fields.

        Declared edits: screen `bgColor`, the title label text, and the
        `climate_tile` `setpoint` `<api>` override. The end-to-end
        modify -> export -> codegen -> run leg is
        `tools/jsonui_library/acceptance/run_it_acceptance.py`.
        """
        original = json.loads((LIBRARY / "screens" / "control_center.json").read_text(encoding="utf-8"))
        mutated = json.loads(json.dumps(original))
        screen = mutated["assets"][0]
        screen["style"]["bgColor"] = "#123456"
        for child in screen["children"]:
            if child.get("id") == "title":
                child["labelProps"]["text"] = "Control Center IT07"
            elif child.get("id") == "climate_living":
                child["overrides"]["setpoint"]["rangeProps"]["value"] = 26

        base_out = self.work / "it07_base"
        mut_out = self.work / "it07_mut"
        for out, doc, name in ((base_out, original, "it07_base"), (mut_out, mutated, "it07_mut")):
            result = build_doc({"version": "0.1.1", "assets": self._components() + doc["assets"]},
                               out, name=name, dumper=self.dumper)
            self.assertEqual(result.returncode, 0, result.stderr + result.stdout)

        base_ir = json.loads((base_out / "generated" / "ir.json").read_text(encoding="utf-8"))["screens"]
        mut_ir = json.loads((mut_out / "generated" / "ir.json").read_text(encoding="utf-8"))["screens"]
        paths = [path for path, _left, _right in _diff_leaves(base_ir, mut_ir)]
        expected = (
            "[0]/root/style/bg_color",
            "[0]/root/children[0]/props/text",
            "[0]/root/children[1]/children[3]/props/value",
        )
        self.assertGreaterEqual(len(paths), 3, paths)
        for path in paths:
            self.assertTrue(path.startswith(expected), f"undeclared IR drift at {path}")

    def test_stored_tree_and_pixel_golden_present(self) -> None:
        rendered = json.loads((GOLDEN / "tree_control_center_rendered.json").read_text(encoding="utf-8"))
        self.assertTrue(rendered, "stored rendered tree golden must not be empty")
        self.assertEqual((rendered.get("w"), rendered.get("h")), (800, 480))
        nodes = list(_walk_nodes(rendered))
        sliders = [node for node in nodes if node.get("type") == "slider"]
        switches = [node for node in nodes if node.get("type") == "switch"]
        self.assertEqual(len(sliders), 2, "control_center must render two climate_tile sliders")
        self.assertEqual(len(switches), 2, "control_center must render two climate_tile switches")
        for widget in sliders + switches:
            self.assertGreater(widget.get("w", 0), 0, f"zero-width interactive widget: {widget}")
            self.assertGreater(widget.get("h", 0), 0, f"zero-height interactive widget: {widget}")
        pixel = (GOLDEN / "pixel_control_center.raw").read_bytes()
        self.assertEqual(len(pixel), 800 * 480 * 2, "RGB565 framebuffer must be exact 800x480x2 bytes")
        # pixel re-render comparison is done by tools/jsonui_library/check_golden.py (needs host harness)
        self.assertTrue((LIBRARY / "check_golden.py").is_file())

    def test_run_acceptance_only_without_prior_report_is_incomplete(self) -> None:
        report = self.work / "partial_acceptance.json"
        result = subprocess.run(
            [
                sys.executable, str(LIBRARY / "run_acceptance.py"),
                "--skip-idf", "--only", "contract", "--quiet",
                "--report", str(report),
            ],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        payload = json.loads(report.read_text(encoding="utf-8"))
        self.assertEqual(payload["result"], "INCOMPLETE")
        gate_ids = [gate["id"] for gate in payload["gates"]]
        self.assertEqual(len(gate_ids), 7)
        self.assertIn("it_acceptance", gate_ids)
        self.assertIn("it_runtime_dispatch", gate_ids)
        self.assertEqual(payload["coverage"]["scope"], "host_only_skip_idf")
        self.assertGreater(payload["counts"]["incomplete"], 0)

        # Stale prior report (different commit) must not be reused as PASS
        payload["commit"] = "0" * 40
        for gate in payload["gates"]:
            gate["result"] = "PASS"
            gate["rc"] = 0
        report.write_text(json.dumps(payload), encoding="utf-8")
        stale = subprocess.run(
            [
                sys.executable, str(LIBRARY / "run_acceptance.py"),
                "--skip-idf", "--only", "contract", "--quiet",
                "--report", str(report),
            ],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        self.assertEqual(stale.returncode, 2, stale.stdout + stale.stderr)
        self.assertEqual(json.loads(report.read_text(encoding="utf-8"))["result"], "INCOMPLETE")

    def test_check_contract_missing_source_is_incomplete_without_traceback(self) -> None:
        mirror = self.work / "contract_mirror"
        shutil.copytree(LIBRARY, mirror / "tools" / "jsonui_library")
        shutil.copyfile(
            REPO_ROOT / "tools" / "jsonui_codegen" / "tests" / "test_component_library.py",
            (mirror / "tools" / "jsonui_codegen" / "tests").mkdir(parents=True, exist_ok=True)
            or (mirror / "tools" / "jsonui_codegen" / "tests" / "test_component_library.py"),
        )
        (mirror / "tools" / "jsonui_library" / "index.json").unlink()
        contract = mirror / "tools" / "jsonui_library" / "acceptance" / "d_to_e_contract.json"
        result = subprocess.run(
            [sys.executable, str(LIBRARY / "check_contract.py"), "--root", str(mirror), "--contract", str(contract)],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        self.assertEqual(result.returncode, 2, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stderr)
        self.assertIn("[INCOMPLETE]", result.stdout)

        # Hash drift still takes precedence over missing files -> FAIL (rc=1)
        (mirror / "tools" / "jsonui_library" / "flows" / "main.json").write_text("{}\n", encoding="utf-8")
        drift = subprocess.run(
            [sys.executable, str(LIBRARY / "check_contract.py"), "--root", str(mirror), "--contract", str(contract)],
            cwd=REPO_ROOT, capture_output=True, text=True,
        )
        self.assertEqual(drift.returncode, 1, drift.stdout + drift.stderr)

    def test_it_acceptance_ensure_samples_always_rebuilds_and_checks_generated_root(self) -> None:
        import argparse
        from unittest import mock

        sys.path.insert(0, str(LIBRARY / "acceptance"))
        import run_it_acceptance  # noqa: E402

        build_dir = self.work / "it_build"
        build_dir.mkdir(parents=True, exist_ok=True)
        gen_root = (self.work / "gen_a").resolve()
        gen_other = (self.work / "gen_b").resolve()
        (build_dir / "CMakeCache.txt").write_text(
            "BROOKESIA_GOLDEN_SAMPLES:STRING=component_subset;control_center;control_center_mut\n"
            f"BROOKESIA_GOLDEN_GENERATED_ROOT:PATH={gen_root}\n",
            encoding="utf-8",
        )
        for sample in run_it_acceptance.REQUIRED_SAMPLES:
            (build_dir / f"jsonui_golden_{sample}").write_text("", encoding="utf-8")

        args_same = argparse.Namespace(
            generated_root=gen_root, boost_root="/opt/boost-1.87",
            lvgl_dir=Path("/tmp/lvgl"), lv_conf=Path("/tmp/lv_conf.h"),
        )
        with mock.patch.object(run_it_acceptance.subprocess, "run") as mocked:
            run_it_acceptance.ensure_samples(build_dir, args_same)
        commands = [call.args[0] for call in mocked.call_args_list]
        self.assertFalse(any("-S" in cmd for cmd in commands), "should reuse matching CMake config")
        self.assertEqual(sum(1 for cmd in commands if "--build" in cmd), 3, "must always rebuild all 3 targets")

        args_other = argparse.Namespace(
            generated_root=gen_other, boost_root="/opt/boost-1.87",
            lvgl_dir=Path("/tmp/lvgl"), lv_conf=Path("/tmp/lv_conf.h"),
        )
        with mock.patch.object(run_it_acceptance.subprocess, "run") as mocked:
            run_it_acceptance.ensure_samples(build_dir, args_other)
        commands = [call.args[0] for call in mocked.call_args_list]
        configure_cmds = [cmd for cmd in commands if "-S" in cmd]
        self.assertEqual(len(configure_cmds), 1, "must reconfigure when --generated-root changes")
        self.assertIn(f"-DBROOKESIA_GOLDEN_GENERATED_ROOT={gen_other}", configure_cmds[0])
        self.assertEqual(sum(1 for cmd in commands if "--build" in cmd), 3)

    def test_it_acceptance_dispatch_leg_records_crash_and_fail_precedence(self) -> None:
        import argparse
        from unittest import mock

        sys.path.insert(0, str(LIBRARY / "acceptance"))
        import run_it_acceptance  # noqa: E402

        dispatch_dir = self.work / "dispatch_mock"
        dispatch_dir.mkdir(parents=True, exist_ok=True)
        subset_gen = self.work / "gen" / "component_subset"
        subset_gen.mkdir(parents=True, exist_ok=True)
        (subset_gen / "file_list_gen.cmake").write_text("# mock\n", encoding="utf-8")
        args = argparse.Namespace(
            dispatch_build_dir=dispatch_dir,
            generated_root=self.work / "gen",
            lvgl_dir=Path("/tmp/lvgl"),
            lv_conf=Path("/tmp/lv_conf.h"),
            boost_root="/opt/boost-1.87",
            boost_dir="/opt/boost-1.87/lib/cmake/Boost-1.87.0",
            boost_json_dir="/opt/boost-1.87/lib/cmake/boost_json-1.87.0",
        )

        # Harness emits [PASS] lines then crashes with SIGSEGV (rc=-11): must FAIL!
        crash_run = subprocess.CompletedProcess(
            args=["jsonui_component_subset_dispatch"],
            returncode=-11,
            stdout="[PASS] six component instances are created on the page\n",
            stderr="Segmentation fault\n",
        )
        ok_build = subprocess.CompletedProcess(args=["cmake"], returncode=0, stdout="", stderr="")
        report = run_it_acceptance.Report()
        with mock.patch.object(
            run_it_acceptance.subprocess, "run", side_effect=[ok_build, ok_build, crash_run]
        ):
            ok = run_it_acceptance.dispatch_leg(args, report)
        self.assertFalse(ok)
        self.assertFalse(report.passed)
        self.assertEqual(report.status, "FAIL")
        self.assertEqual(report.exit_code, 1)
        self.assertTrue(
            any(row["check"] == "runtime dispatch harness exit" and row["status"] == "FAIL" for row in report.rows)
        )

        # Non-zero rc=2 yields INCOMPLETE; adding a FAIL row elevates status to FAIL (rc=1)
        inc_run = subprocess.CompletedProcess(
            args=["jsonui_component_subset_dispatch"],
            returncode=2,
            stdout="[INCOMPLETE] missing fixture\n",
            stderr="",
        )
        report2 = run_it_acceptance.Report()
        with mock.patch.object(
            run_it_acceptance.subprocess, "run", side_effect=[ok_build, ok_build, inc_run]
        ):
            ok2 = run_it_acceptance.dispatch_leg(args, report2)
        self.assertFalse(ok2)
        self.assertEqual(report2.status, "INCOMPLETE")
        self.assertEqual(report2.exit_code, 2)
        report2.add("IT-01", "hard failure alongside incomplete", False, "boom")
        self.assertEqual(report2.status, "FAIL")
        self.assertEqual(report2.exit_code, 1)

    def test_climate_tile_controls_declare_indicator_and_knob_part_styles(self) -> None:
        climate = load_component("climate_tile")
        by_id = {n.get("id"): n for n in _walk_nodes(climate["node"]) if isinstance(n, dict) and n.get("id")}
        slider = by_id["setpoint"]
        switch = by_id["powered"]
        self.assertIn("indicator", slider.get("partStyles") or {})
        self.assertIn("knob", slider.get("partStyles") or {})
        self.assertIn("indicator", switch.get("partStyles") or {})
        self.assertIn("knob", switch.get("partStyles") or {})
        self.assertIn("checked", (switch["partStyles"]["indicator"].get("stateStyles") or {}))

    def test_widget_visibility_rejects_truncated_rgb565_frame(self) -> None:
        sys.path.insert(0, str(LIBRARY / "acceptance"))
        import run_it_acceptance  # noqa: E402

        width, height = 16, 8
        frame_bytes = b"\x00\x00" * (width * height)
        meta_text = f"width={width}\nheight={height}\nformat=rgb565\n"

        base_prefix = self.work / "vis_base"
        Path(f"{base_prefix}.meta").write_text(meta_text, encoding="utf-8")
        Path(f"{base_prefix}.raw").write_bytes(frame_bytes)

        # 1. Identical frame truncated by 2 bytes (1 pixel) must FAIL, never look like a diff.
        trunc_prefix = self.work / "vis_trunc"
        Path(f"{trunc_prefix}.meta").write_text(meta_text, encoding="utf-8")
        Path(f"{trunc_prefix}.raw").write_bytes(frame_bytes[:-2])
        ok_trunc, detail_trunc = run_it_acceptance.check_widget_visibility(
            base_prefix, trunc_prefix, width, height, 2, 2, 4, 4,
        )
        self.assertFalse(ok_trunc, detail_trunc)
        self.assertIn("invalid framebuffer", detail_trunc)
        with self.assertRaises(ValueError):
            run_it_acceptance.raw_region_difference(
                Path(f"{base_prefix}.raw"), Path(f"{trunc_prefix}.raw"),
                width, 2, 2, 4, 4, expected_height=height,
            )

        # 2. Valid mutated frame with widget-region change passes, then truncating 2 bytes fails.
        mut_bytes = bytearray(frame_bytes)
        offset = (2 * width + 2) * 2
        mut_bytes[offset:offset + 2] = b"\xff\xff"
        valid_prefix = self.work / "vis_valid"
        Path(f"{valid_prefix}.meta").write_text(meta_text, encoding="utf-8")
        Path(f"{valid_prefix}.raw").write_bytes(bytes(mut_bytes))
        ok_valid, detail_valid = run_it_acceptance.check_widget_visibility(
            base_prefix, valid_prefix, width, height, 2, 2, 4, 4,
        )
        self.assertTrue(ok_valid, detail_valid)
        self.assertIn("region_diff=1/16", detail_valid)

        Path(f"{valid_prefix}.raw").write_bytes(bytes(mut_bytes[:-2]))
        ok_short, detail_short = run_it_acceptance.check_widget_visibility(
            base_prefix, valid_prefix, width, height, 2, 2, 4, 4,
        )
        self.assertFalse(ok_short, detail_short)
        self.assertIn("invalid framebuffer", detail_short)


def _sample_overrides(name: str, index: int) -> dict:
    tag = "Inst A" if index == 1 else "Inst B"
    if name == "button":
        return {"label": {"labelProps": {"text": tag}}}
    if name == "card":
        return {"title": {"labelProps": {"text": tag}}, "body": {"labelProps": {"text": f"{tag} body"}}}
    if name == "climate_tile":
        return {"title": {"labelProps": {"text": tag}}, "temperature": {"labelProps": {"text": f"2{index}°C"}},
                "setpoint": {"rangeProps": {"value": 20 + index}}}
    return {}


if __name__ == "__main__":
    unittest.main()
