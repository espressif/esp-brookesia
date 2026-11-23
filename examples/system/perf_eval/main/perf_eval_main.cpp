/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <string>

#include "esp_app_desc.h"
#include "perf_eval_build_info.h"
#include "esp_idf_version.h"
#include "esp_log.h"
#include "perf_bench.hpp"
#include "perf_common.hpp"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "brookesia/system_core/macro_configs.h"
#include "perf_sample_priority.hpp"

// LVGL-only metadata sources: the GSP build drops brookesia_gui_lvgl, so these
// headers must not even be included there. The first configure pass runs
// before any sdkconfig exists and neither backend is known, so it takes the
// pending branch too.
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
#include "esp_gsp.h"
#include "perf_eval_settings_gsp.h"
#include "perf_eval_gspb_stamp.h"

// gspc 0.5.0 with esp-gsp 1.4.0 (plan tech stack); the tools package carries
// no version macro, so it is a literal like kLvglAdapterVersion.
constexpr const char *kGspcVersion = "0.5.0";
// The bundle's scene count is stamped by the build from the CMake scene list
// (PERF_EVAL_GSP_SCENE_COUNT in perf_eval_build_info.h) — the list is the
// single source of truth, so no hand-copied literal can drift from it.
#elif CONFIG_BROOKESIA_GUI_BACKEND_LVGL
#include "lvgl.h"
#include "lv_version.h"
#include "perf_eval_res.hpp"
#endif

using brookesia::perf_eval::bench::Emitter;
using brookesia::perf_eval::bench::MetricSet;

namespace {

// The 23-field contract names this key "esp_lv_adapter_version", but the
// component is actually espressif/esp_lvgl_adapter. The key name is kept
// because brookesia_gui_perf.report.REQUIRED_METADATA_FIELDS requires it; the
// value is the component's own version field.
//
// 0.6.4, read from managed_components/espressif__esp_lvgl_adapter/
// idf_component.yml. The constraint brookesia_gui_lvgl declares is 0.6.*, so
// this only needs revisiting when that constraint moves off 0.6. The component
// ships no version macro, so it is a literal rather than a CONFIG_ lookup.
#if CONFIG_BROOKESIA_GUI_BACKEND_LVGL
constexpr const char *kLvglAdapterVersion = "0.6.4";
constexpr const char *kAppId = "com.brookesia.perf_eval";
#endif

constexpr const char *kFixtureVersion = "p3";
// v1.8 section 2.3 item 5 puts in-repo corpus last in the carrier priority, and
// this corpus is the in-repo system document set, so it is labelled with the
// spec vocabulary rather than with the staging path it happens to sit at.
constexpr const char *kFixtureProvenance = "in_repo_super";

constexpr int32_t sram_budget_kb = 512;
constexpr int32_t psram_budget_kb = 32768;

// v1.8 section 1.4 benchmark-validity block. draw_buf_ratio / opa_scene /
// heap_trace_overflow describe this carrier's scene and tracing setup.
// log_level, asserts and optimization come from the Kconfig actually built,
// including the default INFO firmware. sdkconfig.defaults.bench_validity is
// the explicit WARN benchmark fragment; it is not implied by a default build.
// source=kconfig marks a measured block. The archived P4X baseline has no
// source and keeps the declaration it was stored with.
const char *benchmark_log_level()
{
#if CONFIG_LOG_DEFAULT_LEVEL_NONE
    return "NONE";
#elif CONFIG_LOG_DEFAULT_LEVEL_ERROR
    return "ERROR";
#elif CONFIG_LOG_DEFAULT_LEVEL_WARN
    return "WARN";
#elif CONFIG_LOG_DEFAULT_LEVEL_INFO
    return "INFO";
#elif CONFIG_LOG_DEFAULT_LEVEL_DEBUG
    return "DEBUG";
#elif CONFIG_LOG_DEFAULT_LEVEL_VERBOSE
    return "VERBOSE";
#else
    return "UNKNOWN";
#endif
}

std::string benchmark_validity_json()
{
#if CONFIG_COMPILER_OPTIMIZATION_PERF || CONFIG_COMPILER_OPTIMIZATION_SIZE
    constexpr bool opt_enabled = true;
#else
    constexpr bool opt_enabled = false;
#endif
#if CONFIG_COMPILER_OPTIMIZATION_ASSERTIONS_DISABLE
    constexpr bool asserts_enabled = false;
#else
    constexpr bool asserts_enabled = true;
#endif
    std::string json = R"({"draw_buf_ratio":1.0,"opa_scene":false,"asserts_enabled":)";
    json += asserts_enabled ? "true" : "false";
    json += R"(,"opt_enabled":)";
    json += opt_enabled ? "true" : "false";
    json += R"(,"log_level":")";
    json += benchmark_log_level();
    json += R"(","heap_trace_overflow":false,"source":"kconfig"})";
    return json;
}
} // namespace

#if CONFIG_BROOKESIA_GUI_BACKEND_GSP

// GSP-shaped metadata: the universal group plus the GSP group. The bundle
// fields come from the generated bundle config (runtime size, always exact)
// and from the build-time stamp header (component count, stamped by
// gspb_stamp.cmake from the compiled bundle's generated header). The
// parity-compared fields (board_id, git_sha, idf_version, cpu_freq_mhz,
// stat_basis, present_semantics, benchmark_validity) mirror emit_metadata()
// verbatim; display carries no refresh_period_ms because there is no LVGL
// refresh loop to measure.
void emit_metadata_gsp()
{
    const esp_app_desc_t *app = esp_app_get_description();
    const char *sha = (app != nullptr && app->version[0] != '\0') ? app->version : "unknown";

    // Bundle facts from the generated config (the same source the app session
    // opens), so the metadata cannot drift from the bundle actually shipped.
    const esp_gsp_config_t bundle_config = gsp_perf_eval_settings_config();
    const uint32_t bundle_bytes = static_cast<uint32_t>(bundle_config.bundle_size);
    const uint32_t component_count = static_cast<uint32_t>(PERF_EVAL_GSP_COMPONENTS);
    if (component_count == 0) {
        ESP_LOGW("PerfEval", "bundle component count stamped 0: build-info predates the bundle");
    }

    std::string json = "{";
    json += "\"board_id\":\"" + std::string(kBoardId) + "\",";
    json += "\"git_sha\":\"" + std::string(sha) + "\",";
    json += "\"idf_version\":\"" + std::string(esp_get_idf_version()) + "\",";
    json += "\"idf_preview\":true,";
    json += "\"sdkconfig_hash\":\"" PERF_EVAL_SDKCONFIG_HASH "\",";
    json += "\"cpu_freq_mhz\":" + std::to_string(CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ) + ",";
    json += "\"gspc_version\":\"" + std::string(kGspcVersion) + "\",";
    json += "\"bundle_name\":\"perf_eval_settings\",";
    json += "\"bundle_scenes\":" + std::to_string(PERF_EVAL_GSP_SCENE_COUNT) + ",";
    json += "\"bundle_bytes\":" + std::to_string(bundle_bytes) + ",";
    json += "\"bundle_queue_depth\":" + std::to_string(CONFIG_ESP_GSP_QUEUE_DEPTH) + ",";
    json += "\"content_complexity\":{\"scene_count\":" +
            std::to_string(PERF_EVAL_GSP_SCENE_COUNT) +
            ",\"component_count\":" + std::to_string(component_count) +
            ",\"bundle_bytes\":" + std::to_string(bundle_bytes) + "},";
    json += "\"fixture_version\":\"" + std::string(kFixtureVersion) + "\",";
    json += "\"fixture_provenance\":\"" + std::string(kFixtureProvenance) + "\",";
    json += "\"golden_case\":\"perf_eval/boot\",";
    json += "\"resource_scheme\":\"littlefs\",";
    json += "\"mem_budget_kb\":{\"sram\":" + std::to_string(sram_budget_kb) +
            ",\"psram\":" + std::to_string(psram_budget_kb) + "},";
    json += "\"display\":{\"width\":" + std::to_string(kDisplayW) + ",\"height\":" +
            std::to_string(kDisplayH) + "},";
    json += "\"touch\":{\"driver\":\"" + std::string(kTouchDriver) + "\",\"max_points\":5},";
    json += "\"core_affinity\":" + core_affinity_json() + ",";
    json += "\"profile_switches\":true,";
    json += "\"fast_action_dispatch\":false,";
    json += "\"stat_basis\":\"P95 for latency, mean for ratios\",";
    json += "\"present_semantics\":\"submitted\",";
    json += "\"benchmark_validity\":" + benchmark_validity_json();
    // Emitted before any scenario runs, so a dropped sample cannot shrink
    // the set compare.py requires of this capture.
    json += ",\"scenario_contract\":[\"app_session_cycle\",\"feedback_delay\","
            "\"lifecycle_leak\",\"mixed_load\",\"open_fixed\",\"push_ladder\","
            "\"push_load\",\"scene_cycle\",\"startup\",\"steady_state\"]";
    json += "}";

    Emitter emitter;
    emitter.set_runtime_type("GSP_BUNDLE");
    emitter.metadata(json.c_str());
}

#elif CONFIG_BROOKESIA_GUI_BACKEND_LVGL

// Emit_metadata is called from the backend flows, so it keeps external
// linkage: the flow TUs reach it through the prototype in perf_common.hpp.
void emit_metadata()
{
    const esp_app_desc_t *app = esp_app_get_description();
    const char *sha = (app != nullptr && app->version[0] != '\0') ? app->version : "unknown";

    std::string json = "{";
    json += "\"board_id\":\"" + std::string(kBoardId) + "\",";
    json += "\"git_sha\":\"" + std::string(sha) + "\",";
    json += "\"idf_version\":\"" + std::string(esp_get_idf_version()) + "\",";
    json += "\"idf_preview\":true,";
    json += "\"sdkconfig_hash\":\"" PERF_EVAL_SDKCONFIG_HASH "\",";
    json += "\"cpu_freq_mhz\":" + std::to_string(CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ) + ",";
    json += "\"lvgl_version\":\"" + std::to_string(LVGL_VERSION_MAJOR) + "." +
            std::to_string(LVGL_VERSION_MINOR) + "." + std::to_string(LVGL_VERSION_PATCH) + "\",";
    // esp_lv_adapter is managed by the component manager and exposes no version
    // macro, so it is pinned per-attribute from the locked component instead.
    json += "\"esp_lv_adapter_version\":\"" + std::string(kLvglAdapterVersion) + "\",";
    json += "\"json_ui_document_version\":1,";
    json += "\"fixture_version\":\"" + std::string(kFixtureVersion) + "\",";
    json += "\"fixture_provenance\":\"" + std::string(kFixtureProvenance) + "\",";
    json += "\"golden_case\":\"perf_eval/boot\",";
    json += "\"resource_scheme\":\"littlefs\",";
    json += "\"mem_budget_kb\":{\"sram\":" + std::to_string(sram_budget_kb) +
            ",\"psram\":" + std::to_string(psram_budget_kb) + "},";
    // section 3.2 records LV_DEF_REFR_PERIOD rather than a nominal 60 Hz figure:
    // this was hardcoded at 16.67 ms while the build actually runs LVGL at
    // CONFIG_LV_DEF_REFR_PERIOD, which is 33 ms unless overridden. FPS is defined as
    // the refresh loop rate, so the declared period has to be the real one.
    json += "\"display\":{\"width\":" + std::to_string(kDisplayW) + ",\"height\":" +
            std::to_string(kDisplayH) + ",\"refresh_period_ms\":" +
            std::to_string(LV_DEF_REFR_PERIOD) + "},";
    json += "\"touch\":{\"driver\":\"" + std::string(kTouchDriver) + "\",\"max_points\":5},";
    json += "\"core_affinity\":" + core_affinity_json() + ",";
    json += "\"profile_switches\":true,";
    json += "\"fast_action_dispatch\":false,";
    // section 3.1 reports doc_complexity as a measured object. The values come from
    // perf_eval_res.c, which measures the embedded tree when it is generated, so the
    // reported complexity cannot drift from the corpus actually on the device.
    json += "\"doc_complexity\":{\"nodes\":" + std::to_string(perf_eval_res_doc_nodes) +
            ",\"styles\":" + std::to_string(perf_eval_res_doc_styles) +
            ",\"images\":" + std::to_string(perf_eval_res_doc_images) +
            ",\"bytes\":" + std::to_string(perf_eval_res_doc_bytes) + "},";
    json += "\"stat_basis\":\"P95 for latency, mean for ratios\",";
    json += "\"present_semantics\":\"submitted\",";
    json += "\"benchmark_validity\":" + benchmark_validity_json();
    // Emitted before any scenario runs, so a dropped sample cannot shrink
    // the set compare.py requires of this capture.
    // batch_invalidate is compiled out on S31 (perf_eval_lvgl.cpp). The
    // contract has to follow that condition, or two complete S31 captures
    // fail coverage for a scenario neither side runs.
    json += ",\"scenario_contract\":[";
#if !CONFIG_ESP_BOARD_ESP32_S31_KORVO1
    json += "\"batch_invalidate\",";
#endif
    json += "\"binding_push\","
            "\"binding_stress\",\"composite_stress\",\"concurrency\","
            "\"feedback_delay\",\"lifecycle_leak\",\"mixed_load\","
            "\"mount_fixed_screen\",\"open_fixed\",\"push_ladder\",\"push_load\","
            "\"refresh_probe_full\",\"refresh_probe_local\",\"refresh_probe_static\","
            "\"render_stress\",\"scene_cycle\",\"screen_cycle\",\"startup\","
            "\"steady_state\"]";
    json += "}";

    Emitter emitter;
    emitter.metadata(json.c_str());
}

#endif // backend metadata

extern "C" void app_main(void)
{
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
    xTaskCreate(perf_eval_gsp_main, "perf_eval_main", 16384, nullptr, 4, nullptr);
#elif CONFIG_BROOKESIA_GUI_BACKEND_LVGL
    // Screen mount runs on the system worker and does not yield. At that
    // priority or below, this task stays off-CPU for the whole mount, so two
    // pushes inside one touch-to-first-frame interval land one mount apart
    // and the bench stops logging if a mount never returns. One step above
    // the worker lets the 20 ms cadence wake, enqueue, and sleep while the
    // mount continues. That step has to stay below configMAX_PRIORITIES:
    // xTaskCreate asserts on a higher value and, with assertions off, clamps
    // it back onto the worker (FreeRTOS-Kernel tasks.c).
    const unsigned worker_priority = static_cast<unsigned>(BROOKESIA_SYSTEM_CORE_WORKER_PRIORITY);
    const unsigned max_priorities = static_cast<unsigned>(configMAX_PRIORITIES);
    unsigned perf_priority = 0;
    if (!brookesia::perf_eval::sample_priority_above(worker_priority, max_priorities, &perf_priority)) {
        const unsigned highest_legal = (max_priorities == 0U) ? 0U : max_priorities - 1U;
        ESP_LOGE("PerfEval",
                 "refusing to start: LVGL sample task must run above system worker "
                 "priority %u, but FreeRTOS configMAX_PRIORITIES is %u (highest legal "
                 "%u). xTaskCreate asserts on a higher priority and, with assertions "
                 "off, clamps it to %u, so the task cannot preempt the worker. Lower "
                 "BROOKESIA_SYSTEM_CORE_WORKER_PRIORITY",
                 worker_priority, max_priorities, highest_legal, highest_legal);
        return;
    }
    xTaskCreate(perf_eval_lvgl_main, "perf_eval_main", 16384, nullptr,
                static_cast<UBaseType_t>(perf_priority), nullptr);
#else
    // First configure pass, before sdkconfig exists: neither backend is known,
    // mirroring gsp_app's pending stub. Configure-only; the real build
    // reconfigures with the generated sdkconfig and takes a real branch.
#endif
}
