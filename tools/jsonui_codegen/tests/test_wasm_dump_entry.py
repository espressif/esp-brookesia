"""Contract tests for the minimal headless WASM dump entry (T2 / Agent B)."""

from __future__ import annotations

import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
WASM = ROOT / "tools" / "wasm"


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


if __name__ == "__main__":
    unittest.main()
