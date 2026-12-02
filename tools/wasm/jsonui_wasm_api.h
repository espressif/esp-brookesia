/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Stable C ABI of the P3 WebAssembly preview kernel.
 *
 * The JS shell loads this module and calls only the functions below. Bump
 * JSONUI_WASM_ABI_VERSION for any signature, ownership, or semantic break.
 * See ABI.md for the full contract.
 */
#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define JSONUI_WASM_ABI_VERSION 1u

/* Returns JSONUI_WASM_ABI_VERSION. Checked by web/main.js after loading. */
uint32_t jsonui_wasm_abi_version(void);

/* Framebuffer lifecycle. init() creates/returns the display; frame() runs one
 * LVGL timer cycle and returns 1 when the sampled framebuffer CRC changed. */
uint32_t jsonui_wasm_init(void);
uint32_t jsonui_wasm_frame(void);
const uint8_t *jsonui_wasm_buffer(void);
uint32_t jsonui_wasm_width(void);
uint32_t jsonui_wasm_height(void);

/* Pointer/key/scroll input queues. pointer: pressed=1 while down. key uses
 * LVGL LV_KEY_* or a Unicode code point. */
void jsonui_wasm_input_pointer(uint32_t x, uint32_t y, uint32_t pressed);
void jsonui_wasm_input_key(uint32_t key, uint32_t pressed);
void jsonui_wasm_input_scroll(int32_t dx, int32_t dy);
void jsonui_wasm_input_reset(void);

/* File-backed document load from MEMFS, plus optional global fontSet paths.
 * register_font() queues a fontSet for the next load; returns 1.
 * runtime_load() returns 1 on success. On failure use last_error(). */
uint32_t jsonui_wasm_runtime_register_font(const char *font_set_path);
uint32_t jsonui_wasm_runtime_register_theme(const char *theme_path, const char *theme_id);
uint32_t jsonui_wasm_runtime_load(const char *doc_path, const char *screen_id, const char *env_spec);
uint32_t jsonui_wasm_runtime_load_json(
    const char *json_text, const char *screen_id, const char *base_dir, const char *env_spec
);

/* Returns a malloc'd JSON tree string, or NULL. The caller owns/free()s it. */
char *jsonui_wasm_runtime_dump(void);

/* Currently active screen of the first running screen flow declared by the
 * document (e.g. "list_detail"). "" when the document declares no flow, NULL
 * when nothing is mounted. Read-only view of the kernel's flow state. */
char *jsonui_wasm_runtime_active_screen(void);

/* Live data-binding preview (additive to ABI v1).
 * binding_subjects() returns a malloc'd jsonui-binding-subjects/1 object with
 * every subject key declared by the mounted document, its absolute view paths
 * and bound fields; NULL when no document is mounted. The caller free()s it.
 * set_binding() applies a value to every view bound to `key` and returns the
 * number of updated views; 0 means unknown key or no mounted document. */
char *jsonui_wasm_runtime_binding_subjects(void);
uint32_t jsonui_wasm_runtime_set_binding(const char *key, const char *value);

/* Runtime i18n, equivalent to the generated AOT jsonui_i18n_bind/refresh pair.
 * register_i18n() accepts the document's i18n sidecar JSON (root.aot.json) and
 * binds the mounted views whose text is a table key. set_language() changes the
 * resolver language and refreshes those views in place (no document reload);
 * returns the refreshed view count, or 0 for an unknown language / no table.
 * i18n_state() returns a malloc'd jsonui-i18n-state/1 object (caller free()s). */
uint32_t jsonui_wasm_runtime_register_i18n(const char *i18n_json);
uint32_t jsonui_wasm_runtime_set_language(const char *language);
char *jsonui_wasm_runtime_i18n_state(void);

/* Run the runtime-caliber bench (load + mount + pump per iteration) on the
 * given document text and return a malloc'd jsonui-bench/1 report, or NULL.
 * The caller owns/free()s the report. The last iteration stays mounted. */
char *jsonui_wasm_bench(
    const char *base_dir, const char *json_text, const char *screen_id, int32_t iterations
);

/* Last runtime/parse/font error, or NULL when the last load succeeded. The
 * pointer is owned by the kernel and valid until the next load. */
const char *jsonui_wasm_last_error(void);

#ifdef __cplusplus
}
#endif
