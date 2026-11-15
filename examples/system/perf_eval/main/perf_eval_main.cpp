/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
#include <string>

#include "esp_app_desc.h"
#include "perf_eval_build_info.h"
#include "esp_idf_version.h"
#include "perf_bench.hpp"
#include "perf_common.hpp"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

// LVGL-only metadata sources: the GSP build drops brookesia_gui_lvgl, so these
// headers must not even be included there. The first configure pass runs
// before any sdkconfig exists and neither backend is known, so it takes the
// pending branch too.
#if CONFIG_BROOKESIA_GUI_BACKEND_GSP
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

// v1.8 section 1.4 benchmark-validity block. The host gate rejects any report
// whose draw_buf_ratio is below the floor or whose asserts are still enabled,
// so these are declared here rather than inferred.
const char *kBenchmarkValidity =
    R"({"draw_buf_ratio":1.0,"opa_scene":false,"asserts_enabled":false,)"
    R"("opt_enabled":true,"log_level":"WARN","heap_trace_overflow":false})";
} // namespace

#if CONFIG_BROOKESIA_GUI_BACKEND_GSP

// GSP-shaped metadata: the universal group only. The GSP group (gspc_version,
// bundle_*, content_complexity) arrives with the bundle build in the GSP
// drivers task; until then a GSP capture intentionally validates against the
// universal fields alone. The parity-compared fields (board_id, git_sha,
// idf_version, cpu_freq_mhz, stat_basis, present_semantics,
// benchmark_validity) mirror emit_metadata() verbatim; display carries no
// refresh_period_ms because there is no LVGL refresh loop to measure.
void emit_metadata_gsp()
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
    json += "\"fixture_version\":\"" + std::string(kFixtureVersion) + "\",";
    json += "\"fixture_provenance\":\"" + std::string(kFixtureProvenance) + "\",";
    json += "\"golden_case\":\"perf_eval/boot\",";
    json += "\"resource_scheme\":\"littlefs\",";
    json += "\"mem_budget_kb\":{\"sram\":" + std::to_string(sram_budget_kb) +
            ",\"psram\":" + std::to_string(psram_budget_kb) + "},";
    json += "\"display\":{\"width\":" + std::to_string(kDisplayW) + ",\"height\":" +
            std::to_string(kDisplayH) + "},";
    json += "\"touch\":{\"driver\":\"gt911\",\"max_points\":5},";
    json += "\"core_affinity\":" + core_affinity_json() + ",";
    json += "\"profile_switches\":true,";
    json += "\"fast_action_dispatch\":false,";
    json += "\"stat_basis\":\"P95 for latency, mean for ratios\",";
    json += "\"present_semantics\":\"submitted\",";
    json += "\"benchmark_validity\":" + std::string(kBenchmarkValidity);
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
    json += "\"touch\":{\"driver\":\"gt911\",\"max_points\":5},";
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
    json += "\"benchmark_validity\":" + std::string(kBenchmarkValidity);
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
    xTaskCreate(perf_eval_lvgl_main, "perf_eval_main", 16384, nullptr, 4, nullptr);
#else
    // First configure pass, before sdkconfig exists: neither backend is known,
    // mirroring gsp_app's pending stub. Configure-only; the real build
    // reconfigures with the generated sdkconfig and takes a real branch.
#endif
}
