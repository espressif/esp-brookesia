"""Contract tests for the minimal headless WASM dump entry (T2 / Agent B)."""

from __future__ import annotations

import json
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
WASM = ROOT / "tools" / "wasm"
LIST_SAMPLE = ROOT / "tools" / "jsonui_codegen" / "samples" / "list" / "root.json"


class DumpEntryContractTests(unittest.TestCase):
    def test_minimal_kernel_sources_migrated(self) -> None:
        for rel in (
            "CMakeLists.txt", "main.cpp", "jsonui_wasm_api.h", "ABI.md",
            "build.sh", "serve.py", "check_three_way.py",
        ):
            self.assertTrue((WASM / rel).is_file(), rel)

    def test_dump_page_declares_ready_status_and_abi_adapter(self) -> None:
        html = (WASM / "web" / "dump.html").read_text(encoding="utf-8")
        js = (WASM / "web" / "dump.js").read_text(encoding="utf-8")
        self.assertIn('id="status"', html)
        self.assertIn('src="jsonui_wasm.js"', html)
        self.assertIn('src="dump.js"', html)
        self.assertIn('window.JsonUiKernel', js)
        self.assertIn('setStatus("ready")', js)
        for symbol in (
            "jsonui_wasm_abi_version", "jsonui_wasm_runtime_load",
            "jsonui_wasm_runtime_dump", "jsonui_wasm_frame",
            "jsonui_wasm_buffer", "jsonui_wasm_width", "jsonui_wasm_height",
        ):
            self.assertIn(symbol, js)

    def test_build_script_stages_fresh_kernel_after_static_site(self) -> None:
        script = (WASM / "build.sh").read_text(encoding="utf-8")
        static_fn = script.split("stage_static_site()", 1)[1].split(
            "stage_prebuilt_kernel()", 1
        )[0]
        # Static staging must not copy the pinned prebuilt WASM binaries,
        # otherwise a fresh kernel build would be overwritten by them.
        self.assertIn("dump.html dump.js", static_fn)
        self.assertNotIn("jsonui_wasm.js", static_fn)
        self.assertLess(
            script.rindex("stage_static_site\n"),
            script.rindex("stage_fresh_kernel\n"),
        )
        # Prebuilt-only staging is explicitly marked INCOMPLETE with provenance.
        self.assertIn("build-provenance.json", script)
        self.assertIn('"status": "INCOMPLETE"', script)

    def test_three_way_gate_uses_explicit_dump_entry(self) -> None:
        gate = (WASM / "check_three_way.py").read_text(encoding="utf-8")
        self.assertIn('dump.html?sample=', gate)
        self.assertIn('"dump.js").is_file()', gate)
        self.assertNotIn('"index.html").is_file()', gate)

    def test_cmake_gates_runtime_exports_behind_option(self) -> None:
        cmake = (WASM / "CMakeLists.txt").read_text(encoding="utf-8")
        self.assertIn("set(BROOKESIA_WASM_EXPORTED_FUNCTIONS", cmake)
        before_if, after_if = cmake.split("if(BROOKESIA_WASM_RUNTIME)\n    list(APPEND BROOKESIA_WASM_EXPORTED_FUNCTIONS", 1)
        self.assertNotIn("_jsonui_wasm_runtime_load", before_if)
        self.assertIn("_jsonui_wasm_runtime_load", after_if)

    def test_wasm_load_json_uses_parsed_screen_flows(self) -> None:
        source = (WASM / "main.cpp").read_text(encoding="utf-8")
        self.assertNotIn("flow_ids_from_json", source)
        self.assertIn("esp_brookesia::gui::parse_document(", source)
        self.assertIn("mount_parsed_document(", source)

    def test_wasm_parse_environment_is_exception_free(self) -> None:
        source = (WASM / "main.cpp").read_text(encoding="utf-8")
        self.assertNotIn("std::stoi(", source)
        self.assertNotIn("std::stof(", source)
        self.assertIn("parse_strict_int(", source)
        self.assertIn("parse_strict_float(", source)

    def test_wasm_display_ensure_validates_capacity_and_allocations(self) -> None:
        source = (WASM / "main.cpp").read_text(encoding="utf-8")
        self.assertIn("wasm_validate_display_size(", source)
        self.assertIn("static bool wasm_display_ensure(", source)
        self.assertIn("new_frame == nullptr || new_lvgl_buffer == nullptr", source)

    def test_wasm_i18n_tracks_mounted_screens_and_deletions(self) -> None:
        source = (WASM / "main.cpp").read_text(encoding="utf-8")
        self.assertIn("i18n_flush_pending(", source)
        self.assertIn("g_i18n_pending_roots", source)
        self.assertIn("std::unordered_map<lv_obj_t *, I18nObjectBindings>", source)
        self.assertIn("LV_EVENT_CHILD_CREATED", source)
        self.assertIn("LV_EVENT_DELETE", source)
        self.assertIn("i18n_attach_layer_hooks(", source)
        self.assertIn("i18n_reset(", source)
        # Ensure per-frame sync does not fall back to O(B*N) lv_obj_is_valid scans.
        self.assertNotIn("i18n_prune_bindings", source)

    def test_wasm_i18n_screen_flow_round_trip(self) -> None:
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not installed")
        wasm_js = WASM / "build" / "jsonui_wasm.js"
        if not wasm_js.is_file():
            wasm_js = WASM / "web" / "jsonui_wasm.js"
        self.assertTrue(wasm_js.is_file(), str(wasm_js))
        self.assertTrue(LIST_SAMPLE.is_file(), str(LIST_SAMPLE))

        script = r"""
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const jsPath = process.argv[1];
  const samplePath = process.argv[2];
  const code = fs.readFileSync(jsPath, "utf8");
  const wasmBinary = fs.readFileSync(jsPath.replace(/\.js$/, ".wasm"));
  let resolved;
  const ready = new Promise((res) => { resolved = res; });
  const sandbox = {
    console, process, Buffer, Uint8Array, Int32Array, Uint16Array, Float32Array,
    Float64Array, DataView, ArrayBuffer, WebAssembly, URL, TextDecoder, TextEncoder,
    performance, setTimeout, clearTimeout, setInterval, clearInterval,
    require, __dirname: path.dirname(jsPath), __filename: jsPath,
    Module: {
      wasmBinary,
      locateFile: (p) => path.join(path.dirname(jsPath), p),
      onRuntimeInitialized() { resolved(sandbox.Module); },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(code, sandbox, { filename: jsPath });
  const M = await ready;

  const init = M.cwrap("jsonui_wasm_init", "number", []);
  const frame = M.cwrap("jsonui_wasm_frame", "number", []);
  const pointer = M.cwrap("jsonui_wasm_input_pointer", null, ["number", "number", "number"]);
  const loadJson = M.cwrap("jsonui_wasm_runtime_load_json", "number", ["string", "string", "string", "string"]);
  const dumpPtr = M.cwrap("jsonui_wasm_runtime_dump", "number", []);
  const activePtr = M.cwrap("jsonui_wasm_runtime_active_screen", "number", []);
  const regI18n = M.cwrap("jsonui_wasm_runtime_register_i18n", "number", ["string"]);
  const setLang = M.cwrap("jsonui_wasm_runtime_set_language", "number", ["string"]);
  const statePtr = M.cwrap("jsonui_wasm_runtime_i18n_state", "number", []);

  const readStr = (fn) => {
    const p = fn();
    if (!p) return null;
    const s = M.UTF8ToString(p);
    M._free(p);
    return s;
  };
  const collectTexts = (node, out = []) => {
    if (!node) return out;
    if (node.text) out.push(node.text);
    for (const c of (node.children || [])) collectTexts(c, out);
    return out;
  };
  const findCenter = (node, targetId, ox = 0, oy = 0) => {
    if (!node) return null;
    const ax = ox + (node.x || 0);
    const ay = oy + (node.y || 0);
    if (node.id === targetId) {
      return [Math.round(ax + node.w / 2), Math.round(ay + node.h / 2)];
    }
    const pad = node.pad_left || 0;
    for (const c of (node.children || [])) {
      const hit = findCenter(c, targetId, ax + pad, ay + pad);
      if (hit) return hit;
    }
    return null;
  };
  const click = async (x, y) => {
    pointer(x, y, 1);
    await sleep(40);
    frame();
    pointer(x, y, 0);
    await sleep(40);
    frame();
    await sleep(40);
    frame();
  };

  init();
  const rootJson = fs.readFileSync(samplePath, "utf8");
  const i18n = JSON.stringify({
    i18n: {
      default: "en",
      languages: ["en", "es"],
      texts: {
        Items: { en: "Items", es: "Articulos" },
        "Row 1": { en: "Row 1", es: "Fila 1" },
        "Row 2": { en: "Row 2", es: "Fila 2" },
        Detail: { en: "Detail", es: "Detalle" },
        Back: { en: "Back", es: "Atras" },
      },
    },
  });

  const ok = loadJson(rootJson, "list_home", "/samples/list", "width=320,height=480");
  regI18n(i18n);
  setLang("es");
  const homeEs = JSON.parse(readStr(dumpPtr));
  const row1Pos = findCenter(homeEs, "/list_home/rows/row1");

  await click(row1Pos[0], row1Pos[1]);
  const screenAfterOpen = readStr(activePtr);
  const detailEs = JSON.parse(readStr(dumpPtr));
  const stateAfterOpen = JSON.parse(readStr(statePtr));

  setLang("en");
  const detailEn = JSON.parse(readStr(dumpPtr));
  const backPos = findCenter(detailEn, "/list_detail/back");

  await click(backPos[0], backPos[1]);
  const screenAfterBack = readStr(activePtr);
  const homeEn = JSON.parse(readStr(dumpPtr));

  setLang("es");
  const homeEsAgain = JSON.parse(readStr(dumpPtr));
  await click(row1Pos[0], row1Pos[1]);
  const screenAfterReopen = readStr(activePtr);
  const detailEsAgain = JSON.parse(readStr(dumpPtr));

  // Verify hot-reload cleanly resets bindings without leaking previous screens.
  const reloadOk = loadJson(rootJson, "list_home", "/samples/list", "width=320,height=480");
  regI18n(i18n);
  const stateAfterReload = JSON.parse(readStr(statePtr));

  process.stdout.write("\nRESULT_JSON:" + JSON.stringify({
    ok,
    reloadOk,
    homeEs: collectTexts(homeEs),
    screenAfterOpen,
    detailEs: collectTexts(detailEs),
    stateAfterOpen,
    detailEn: collectTexts(detailEn),
    screenAfterBack,
    homeEn: collectTexts(homeEn),
    homeEsAgain: collectTexts(homeEsAgain),
    screenAfterReopen,
    detailEsAgain: collectTexts(detailEsAgain),
    stateAfterReload,
  }) + "\n");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""
        proc = subprocess.run(
            [node, "-e", script, str(wasm_js), str(LIST_SAMPLE)],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"node failed:\nstdout={proc.stdout}\nstderr={proc.stderr}")
        result_lines = [
            line.split("RESULT_JSON:", 1)[1]
            for line in proc.stdout.splitlines()
            if line.startswith("RESULT_JSON:")
        ]
        self.assertEqual(len(result_lines), 1, f"missing RESULT_JSON marker:\n{proc.stdout}")
        result = json.loads(result_lines[0])
        self.assertEqual(result["ok"], 1)
        self.assertEqual(result["reloadOk"], 1)
        self.assertEqual(result["homeEs"], ["Articulos", "Fila 1", "Fila 2"])
        self.assertEqual(result["screenAfterOpen"], "list_detail")
        self.assertEqual(result["detailEs"], ["Detalle", "Atras"])
        self.assertEqual(result["stateAfterOpen"]["bindings"], 5)
        self.assertEqual(result["detailEn"], ["Detail", "Back"])
        self.assertEqual(result["screenAfterBack"], "list_home")
        self.assertEqual(result["homeEn"], ["Items", "Row 1", "Row 2"])
        self.assertEqual(result["homeEsAgain"], ["Articulos", "Fila 1", "Fila 2"])
        self.assertEqual(result["screenAfterReopen"], "list_detail")
        self.assertEqual(result["detailEsAgain"], ["Detalle", "Atras"])
        self.assertEqual(result["stateAfterReload"]["bindings"], 3)

    def test_wasm_i18n_static_page_skips_per_frame_rescan(self) -> None:
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not installed")
        wasm_js = WASM / "build" / "jsonui_wasm.js"
        if not wasm_js.is_file():
            wasm_js = WASM / "web" / "jsonui_wasm.js"
        self.assertTrue(wasm_js.is_file(), str(wasm_js))

        script = r"""
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const jsPath = process.argv[1];
  const code = fs.readFileSync(jsPath, "utf8");
  const wasmBinary = fs.readFileSync(jsPath.replace(/\.js$/, ".wasm"));
  let resolved;
  const ready = new Promise((res) => { resolved = res; });
  const sandbox = {
    console, process, Buffer, Uint8Array, Int32Array, Uint16Array, Float32Array,
    Float64Array, DataView, ArrayBuffer, WebAssembly, URL, TextDecoder, TextEncoder,
    performance, setTimeout, clearTimeout, setInterval, clearInterval,
    require, __dirname: path.dirname(jsPath), __filename: jsPath,
    Module: {
      wasmBinary,
      locateFile: (p) => path.join(path.dirname(jsPath), p),
      onRuntimeInitialized() { resolved(sandbox.Module); },
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.runInNewContext(code, sandbox, { filename: jsPath });
  const M = await ready;

  const init = M.cwrap("jsonui_wasm_init", "number", []);
  const frame = M.cwrap("jsonui_wasm_frame", "number", []);
  const pointer = M.cwrap("jsonui_wasm_input_pointer", null, ["number", "number", "number"]);
  const loadJson = M.cwrap("jsonui_wasm_runtime_load_json", "number", ["string", "string", "string", "string"]);
  const dumpPtr = M.cwrap("jsonui_wasm_runtime_dump", "number", []);
  const regI18n = M.cwrap("jsonui_wasm_runtime_register_i18n", "number", ["string"]);
  const setLang = M.cwrap("jsonui_wasm_runtime_set_language", "number", ["string"]);
  const statePtr = M.cwrap("jsonui_wasm_runtime_i18n_state", "number", []);
  const readStr = (fn) => {
    const p = fn();
    if (!p) return null;
    const s = M.UTF8ToString(p);
    M._free(p);
    return s;
  };

  init();
  const n = 400;
  const children = [];
  const texts = {};
  for (let i = 0; i < n; i++) {
    const key = `Item ${i}`;
    children.push({
      type: "label",
      id: `lbl_${i}`,
      labelProps: { text: key },
      placement: { x: "0dp", y: "0dp" },
    });
    texts[key] = { en: key, es: `Elemento ${i}` };
  }
  children.push({
    type: "button",
    id: "go_next",
    placement: { x: "10dp", y: "10dp", width: "100dp", height: "40dp" },
    events: [{ type: "clicked", action: "open_next" }],
    children: [],
  });
  texts["Next Screen"] = { en: "Next Screen", es: "Siguiente Pantalla" };

  const doc = {
    version: "0.1.1",
    assets: [
      { type: "viewScreen", id: "big_home", children },
      {
        type: "viewScreen",
        id: "big_next",
        children: [{ type: "label", id: "next_lbl", labelProps: { text: "Next Screen" } }],
      },
      {
        type: "screenFlow",
        id: "big.nav",
        screens: ["big_home", "big_next"],
        initial: "big_home",
        transitions: [{ from: [], action: "open_next", to: "big_next" }],
      },
    ],
  };

  const ok = loadJson(JSON.stringify(doc), "big_home", "/virtual", "width=320,height=240");
  regI18n(JSON.stringify({ i18n: { default: "en", languages: ["en", "es"], texts } }));
  setLang("es");
  const stateBefore = JSON.parse(readStr(statePtr));
  for (let i = 0; i < 5; i++) frame();
  const samples = [];
  for (let i = 0; i < 50; i++) {
    const t0 = performance.now();
    frame();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  const medianMs = samples[Math.floor(samples.length / 2)];

  // Trigger screen switch to verify newly mounted objects still translate immediately.
  pointer(60, 30, 1);
  await sleep(40);
  frame();
  pointer(60, 30, 0);
  await sleep(40);
  frame();
  const nextDump = JSON.parse(readStr(dumpPtr));
  const stateAfter = JSON.parse(readStr(statePtr));

  process.stdout.write("\nRESULT_JSON:" + JSON.stringify({
    ok,
    bindingsBefore: stateBefore.bindings,
    bindingsAfter: stateAfter.bindings,
    medianMs,
    nextText: nextDump.children?.[0]?.text || "",
  }) + "\n");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""
        proc = subprocess.run(
            [node, "-e", script, str(wasm_js)],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, f"node failed:\nstdout={proc.stdout}\nstderr={proc.stderr}")
        result_lines = [
            line.split("RESULT_JSON:", 1)[1]
            for line in proc.stdout.splitlines()
            if line.startswith("RESULT_JSON:")
        ]
        self.assertEqual(len(result_lines), 1, f"missing RESULT_JSON marker:\n{proc.stdout}")
        result = json.loads(result_lines[0])
        self.assertEqual(result["ok"], 1)
        self.assertEqual(result["bindingsBefore"], 400)
        self.assertEqual(result["bindingsAfter"], 401)
        self.assertEqual(result["nextText"], "Siguiente Pantalla")
        # O(1) static frame path stays sub-0.2ms even with 400 bound widgets.
        self.assertLess(result["medianMs"], 0.2)


if __name__ == "__main__":
    unittest.main()
