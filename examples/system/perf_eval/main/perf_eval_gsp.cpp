/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 */
// Minimal GSP-backend carrier flow: proves the GSP build chain, the
// runtime_type=GSP_BUNDLE metadata record and the framework-mandated GSP shell
// on the device. The scenario drivers arrive with the GSP drivers task; this TU
// only carries the bootstrap they reuse. The order mirrors
// examples/system/gsp_app/main/main_gsp.cpp, the proven native GSP bootstrap.
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "esp_err.h"
#include "esp_idf_version.h"
#include "esp_task_wdt.h"
#include "esp_littlefs.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "boost/json/array.hpp"
#include "brookesia/hal_adaptor/display/device.hpp"
#include "brookesia/hal_interface/interface.hpp"
#include "brookesia/hal_interface/interfaces/display/panel.hpp"
#include "brookesia/hal_interface/interfaces/display/touch.hpp"
#include "brookesia/lib_utils/describe_helpers.hpp"
#include "brookesia/service_display/service_display.hpp"
#include "brookesia/service_device/service_device.hpp"
#include "brookesia/service_helper/media/display.hpp"
#include "brookesia/service_helper/system/storage.hpp"
#include "brookesia/service_manager/common.hpp"
#include "brookesia/service_manager/service/manager.hpp"
#include "brookesia/service_storage/service_storage.hpp"
#include "brookesia/system_core.hpp"

#include "perf_common.hpp"
#include "perf_eval_app.hpp"
#include "perf_frame_wrap_gsp.hpp"
#include "perf_gsp_surface.hpp"

namespace {
const char *TAG = "PerfEval";

using DisplayHelper = esp_brookesia::service::helper::Display;
using AppId = esp_brookesia::system::core::AppId;
using StorageHelper = esp_brookesia::service::helper::Storage;

constexpr int kServiceTimeoutMs = 1000;

// Same backlight bring-up gsp_app runs: without it the shell renders into a
// dark panel and a visual scenario would read as a hang. Kept as a helper so
// the drivers task can re-run it after a session restart if a later scenario
// needs it.
bool turn_backlight_on()
{
    auto outputs_json = DisplayHelper::call_function_sync<boost::json::array>(
                            DisplayHelper::FunctionId::GetOutputs,
                            esp_brookesia::service::helper::Timeout(kServiceTimeoutMs));
    if (!outputs_json.has_value()) {
        ESP_LOGE(TAG, "GetOutputs failed: %s", outputs_json.error().c_str());
        return false;
    }
    std::vector<DisplayHelper::OutputInfo> outputs;
    if (!BROOKESIA_DESCRIBE_FROM_JSON(boost::json::value(outputs_json.value()), outputs) ||
            outputs.empty()) {
        ESP_LOGE(TAG, "no usable Display output");
        return false;
    }
    for (const auto &output : outputs) {
        if (!output.backlight.has_value()) {
            continue;
        }
        auto turned_on = DisplayHelper::call_function_sync(
                             DisplayHelper::FunctionId::SetBacklightOnOff,
                             static_cast<double>(output.id),
                             true,
                             esp_brookesia::service::helper::Timeout(kServiceTimeoutMs));
        if (!turned_on.has_value()) {
            ESP_LOGE(TAG, "SetBacklightOnOff failed: %s", turned_on.error().c_str());
            return false;
        }
        ESP_LOGI(TAG, "display output %u backlight on", (unsigned)output.id);
        return true;
    }
    // A panel without a backlight device (the S31 Korvo1 board's RGB panel has
    // none) still renders at its fixed hardware brightness, so this is a board
    // property and not a failure: warn and keep the carrier alive. The fatal
    // paths above are the ones where the display itself failed to enumerate.
    ESP_LOGW(TAG, "Display has no backlight output; continuing with fixed brightness");
    return true;
}

// One-shot task inventory after the shell is up. The GSP drivers task picks its
// steady_state stack-HWM task names from this line, so it prints every task
// alive once the framework-mandated shell has booted.
void log_task_inventory()
{
    const UBaseType_t total = uxTaskGetNumberOfTasks();
    if (total == 0) {
        return;
    }
    std::vector<TaskStatus_t> tasks(total);
    const UBaseType_t count = uxTaskGetSystemState(tasks.data(), total, nullptr);
    ESP_LOGI(TAG, "tasks: %u", (unsigned)count);
    for (UBaseType_t i = 0; i < count; ++i) {
        ESP_LOGI(TAG, "  task: %-16s prio=%2u hwm=%u", tasks[i].pcTaskName,
                 (unsigned)tasks[i].uxCurrentPriority, (unsigned)tasks[i].usStackHighWaterMark);
    }
}
} // namespace

void perf_eval_gsp_main(void *arg)
{
    (void)arg;
    // Direct stdout: CONFIG_LOG_DEFAULT_LEVEL_WARN drops ESP_LOGI, and the
    // pytest waits on this line before any scenario runs.
    printf("PerfEval: perf_eval(gsp): board=%s idf=%s\n", kBoardId, esp_get_idf_version());
    fflush(stdout);
    // Watchdog-subscribe the carrier task: a wedge under sustained set_text
    // load (observed intermittently in long GSP runs, always silent) then
    // self-diagnoses — the TWDT dump names the blocking frame after 10 s
    // instead of the run freezing without a trace.
    esp_task_wdt_add(nullptr);
    if (std::strcmp(kBoardId, "unknown") == 0 || kBoardId[0] == '\0') {
        // Reports must never be archived under an unresolved board: the cross
        // parity gate compares board ids, and a wrong one silently poisons the
        // bake-off.
        ESP_LOGE(TAG, "refusing to run with an unresolved board id");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }

    // Destructive by design, same contract as the LVGL flow: this image rebuilds
    // its own data partition on every boot, and that partition occupies the flash
    // region examples/system/super uses for its LittleFS image.
#if CONFIG_PERF_EVAL_ALLOW_DESTRUCTIVE_FORMAT
    esp_err_t fmt = esp_littlefs_format("perf_eval_data");
    if (fmt != ESP_OK) {
        ESP_LOGE(TAG, "failed to format the storage partition: %s", esp_err_to_name(fmt));
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
#else
    ESP_LOGE(TAG, "refusing to reformat perf_eval_data: enable "
             "PERF_EVAL_ALLOW_DESTRUCTIVE_FORMAT on a board dedicated to benchmarking");
    esp_task_wdt_delete(nullptr);
    vTaskDelete(nullptr);
    return;
#endif

    emit_metadata_gsp();

    // Borrow the panel/touch from the HAL like gsp_app does: this carrier keeps
    // the handles alive while System::init re-acquires its own owners for the
    // GSP session lease, so the raw pointers handed to the config stay valid.
    static auto panel =
        esp_brookesia::hal::acquire_interface<esp_brookesia::hal::display::PanelIface>(
            esp_brookesia::hal::DisplayDevice::LCD_PANEL_IMPL_NAME);
    static auto touch =
        esp_brookesia::hal::acquire_interface<esp_brookesia::hal::display::TouchIface>(
            esp_brookesia::hal::DisplayDevice::LCD_TOUCH_IMPL_NAME);
    if (!panel || !touch) {
        ESP_LOGE(TAG, "failed to acquire panel or touch");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    const auto &info = panel->get_info();
    if ((info.h_res != kDisplayW) || (info.v_res != kDisplayH)) {
        ESP_LOGE(TAG, "panel is %dx%d, expected %dx%d", (int)info.h_res, (int)info.v_res,
                 (int)kDisplayW, (int)kDisplayH);
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }

    // GSP reads the touchscreen in this carrier. Set that before Display starts.
    esp_brookesia::service::Display::set_touch_collection_owner(
        esp_brookesia::service::Display::TouchCollectionOwner::External);

    static std::unique_ptr<esp_brookesia::system::core::System> system;
    system = std::make_unique<esp_brookesia::system::core::System>();

    // Display, Device and Storage are registered as non-owning singletons with
    // the empty-deleter pattern, exactly like the LVGL flow.
    auto &services = esp_brookesia::service::ServiceManager::get_instance();
    if (!services.init()) {
        ESP_LOGE(TAG, "ServiceManager init failed");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    using ServiceBase = esp_brookesia::service::ServiceBase;
    const auto non_owning = [](ServiceBase *) {};
    if (!services.add_service(std::shared_ptr<ServiceBase>(
                                  &esp_brookesia::service::Display::get_instance(), non_owning))) {
        ESP_LOGE(TAG, "failed to add Display service");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    if (!services.add_service(std::shared_ptr<ServiceBase>(
                                  &esp_brookesia::service::Device::get_instance(), non_owning))) {
        ESP_LOGE(TAG, "failed to add Device service");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    if (!services.add_service(std::shared_ptr<ServiceBase>(
                                  &esp_brookesia::service::Storage::get_instance(), non_owning))) {
        ESP_LOGE(TAG, "failed to add Storage service");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    // No manual start() here. System::init with start_service_manager=true makes
    // one pass that adds the three system plugins and starts everything; a
    // bootstrap start first would strand them on a running manager, the exact
    // trap the LVGL flow's comments document.

    esp_brookesia::system::core::System::Config config;
    config.gsp_panel = &*panel;
    config.gsp_touch = &*touch;
    config.environment = {
        .width_px = kDisplayW,
        .height_px = kDisplayH,
        .density = 1.0F,
        .font_scale = 1.0F,
    };
    // start_service_manager stays at its true default, spelled out because the
    // service ordering above depends on it. No gui_backend: the GSP choice is
    // the compile-time backend, and the shell app is framework-mandated.
    config.start_service_manager = true;

    auto init_result = system->init(std::move(config));
    if (!init_result) {
        ESP_LOGE(TAG, "SystemCore init failed: %s", init_result.error().c_str());
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }

    // Bindings resolve only against a running manager, which init just started;
    // Storage keeps the persisted backlight state, Display drives it.
    static auto storage_binding = services.bind(StorageHelper::get_name().data());
    if (!storage_binding.is_valid()) {
        ESP_LOGE(TAG, "failed to bind Storage; Display cannot keep backlight state");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    static auto display_binding = services.bind(DisplayHelper::get_name().data());
    if (!display_binding.is_valid()) {
        ESP_LOGE(TAG, "failed to bind Display");
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    if (!turn_backlight_on()) {
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }

    auto start_result = system->start();
    if (!start_result) {
        ESP_LOGE(TAG, "SystemCore start failed: %s", start_result.error().c_str());
        esp_task_wdt_delete(nullptr);
        vTaskDelete(nullptr);
        return;
    }
    printf("PerfEval: SystemCore started; GSP shell is the framework-mandated session\n");
    fflush(stdout);

    // The wrap counters only carry frames from this carrier's session on; the
    // boot burst belongs to the shell's own first paint, so the window resets
    // once the framework has started and the shell is live.
    perf_gsp_wrap_reset_window();

    log_task_inventory();

    // Common-suite benchmark drivers (the bake-off scenario contract) plus the
    // gsp_only app_session_cycle. Everything runs inside the bench app's own
    // GSP session: the framework stops the shell when the bench app starts and
    // relaunches it only where the scenario set measures that (app_session_cycle).
    // Order is the contract's scenario order; lifecycle_leak, feedback_delay and
    // steady_state are the GSP implementations of the shared scenarios.
    brookesia::perf_eval::bench::Emitter emitter;
    brookesia::perf_eval::bench::MetricSet metrics;
    auto bench_app = std::make_shared<esp_brookesia::perf_eval::PerfEvalApp>();
    auto installed = system->install_app(bench_app);
    if (!installed) {
        ESP_LOGE(TAG, "bench app install failed: %s", installed.error().c_str());
    } else {
        const AppId bench_app_id = installed.value();
        if (!system->start_app(bench_app_id).has_value()) {
            ESP_LOGE(TAG, "bench app start failed");
        } else {
            brookesia::perf_eval::run_gsp_startup(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_scene_cycle(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_open_fixed(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_lifecycle_leak(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_push_load(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_push_ladder(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_mixed_load(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_feedback_delay(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_steady_state(*system, emitter, metrics);
            brookesia::perf_eval::run_gsp_app_session_cycle(*system, emitter, metrics);
        }
        (void)system->stop_app(bench_app_id);
        (void)system->uninstall_app(bench_app_id);
    }

    // ESP_LOG stops being reliable under a soaked render loop, while the direct
    // write used for [BENCH] records keeps working, so completion is reported on
    // that channel; a log-line marker would never be observed.
    fputs("[BENCH] {\"record\":\"completed\"}\n", stdout);
    fflush(stdout);
    esp_task_wdt_delete(nullptr);
    vTaskDelete(nullptr);
}
