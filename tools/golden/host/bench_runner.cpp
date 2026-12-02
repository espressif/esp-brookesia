/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host-side performance bench for the JSON UI golden samples. Measures the
 * same calibers the P5 device bench reports: the AOT page-create cost and
 * the runtime (JSON parser) load-to-first-frame e2e cost, on the golden
 * 320x480 environment. Output is a jsonui-bench/1 JSON report; the verification
 * ladder treats it as observational (no pass/fail threshold).
 *
 * Modes:
 *   aot     - time jsonui_golden_test_create() per iteration (page create)
 *   runtime - time load + mount + pump per iteration (the document is parsed
 *             once up front, so this measures the apply path, not file IO)
 */
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <memory>
#include <string>
#include <vector>

#include "lvgl.h"

#include "brookesia/gui_interface/parser.hpp"
#include "brookesia/gui_interface/runtime.hpp"
#include "brookesia/gui_lvgl.hpp"

extern "C" void jsonui_golden_test_init(const char *asset_path);
extern "C" lv_obj_t *jsonui_golden_test_create(const char *screen, lv_obj_t *parent);
extern "C" const lv_image_dsc_t jsonui_image_logo __attribute__((weak));

namespace {

constexpr int32_t kWidth = 320;
constexpr int32_t kHeight = 480;

lv_color_t g_frame[kWidth * kHeight];
lv_display_t *g_display = nullptr;

struct Options {
    std::string mode = "aot";
    std::string doc;
    std::string screen;
    std::string out;
    std::string sample;
    std::string env = "width=320,height=480,density=1.0,font_scale=1.0,language=en,theme=default";
    int iterations = 50;
    int warmup = 3;
};

Options parse_options(int argc, char **argv)
{
    Options options;
    for (int index = 1; index < argc; ++index) {
        const std::string key(argv[index]);
        auto next = [&](std::string & target) {
            if (index + 1 < argc) {
                target = argv[++index];
            }
        };
        if (key == "--mode") {
            next(options.mode);
        } else if (key == "--doc") {
            next(options.doc);
        } else if (key == "--screen") {
            next(options.screen);
        } else if (key == "--out") {
            next(options.out);
        } else if (key == "--sample") {
            next(options.sample);
        } else if (key == "--env") {
            next(options.env);
        } else if (key == "--iterations") {
            options.iterations = std::atoi(argv[++index]);
        } else if (key == "--warmup") {
            options.warmup = std::atoi(argv[++index]);
        } else if (key == "--help" || key == "-h") {
            std::printf(
                "Usage: jsonui_bench_<sample> [--mode aot|runtime] --screen <id> "
                "[--doc <root.json>] [--out <report.json>] [--sample <name>] "
                "[--iterations N] [--warmup N]\n"
            );
            std::exit(0);
        }
    }
    return options;
}

uint32_t tick_ms()
{
    static const auto start = std::chrono::steady_clock::now();
    return static_cast<uint32_t>(
               std::chrono::duration_cast<std::chrono::milliseconds>(
                   std::chrono::steady_clock::now() - start
               ).count()
           );
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

void ensure_display()
{
    if (g_display != nullptr) {
        return;
    }
    lv_init();
    lv_tick_set_cb(tick_ms);
    g_display = lv_display_create(kWidth, kHeight);
    lv_display_set_color_format(g_display, LV_COLOR_FORMAT_RGB565);
    lv_display_set_buffers(
        g_display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_FULL
    );
    lv_display_set_flush_cb(g_display, flush_cb);
    lv_display_set_default(g_display);
}

esp_brookesia::gui::Environment parse_environment(const std::string &spec)
{
    esp_brookesia::gui::Environment env;
    size_t start = 0;
    while (start <= spec.size()) {
        const auto end = spec.find(',', start);
        const std::string entry = spec.substr(start, end == std::string::npos ? std::string::npos : end - start);
        const auto eq = entry.find('=');
        if (eq != std::string::npos) {
            const std::string key = entry.substr(0, eq);
            const std::string value = entry.substr(eq + 1);
            if (key == "width") {
                env.width_px = std::stoi(value);
            } else if (key == "height") {
                env.height_px = std::stoi(value);
            } else if (key == "density") {
                env.density = std::stof(value);
            } else if (key == "font_scale") {
                env.font_scale = std::stof(value);
            } else if (key == "language") {
                env.language = value;
            } else if (key == "theme") {
                env.theme_id = value;
            }
        }
        if (end == std::string::npos) {
            break;
        }
        start = end + 1;
    }
    return env;
}

double percentile_us(std::vector<double> &samples, double fraction)
{
    if (samples.empty()) {
        return 0.0;
    }
    std::sort(samples.begin(), samples.end());
    const auto index = static_cast<size_t>(
                           std::min<double>(samples.size() - 1, fraction * (samples.size() - 1) + 0.5)
                       );
    return samples[index];
}

void run_aot_bench(const Options &options, std::vector<double> &samples)
{
    jsonui_golden_test_init("");
    lv_obj_t *parent = lv_display_get_screen_active(g_display);

    for (int index = 0; index < options.warmup; ++index) {
        lv_obj_clean(parent);
        (void)jsonui_golden_test_create(options.screen.c_str(), parent);
        lv_obj_update_layout(parent);
        lv_timer_handler();
    }

    for (int index = 0; index < options.iterations; ++index) {
        lv_obj_clean(parent);
        const auto start = std::chrono::steady_clock::now();
        lv_obj_t *page = jsonui_golden_test_create(options.screen.c_str(), parent);
        lv_obj_update_layout(parent);
        const auto end = std::chrono::steady_clock::now();
        if (page == nullptr) {
            std::fprintf(stderr, "bench: create returned null for screen %s\n", options.screen.c_str());
            std::exit(2);
        }
        samples.push_back(
            std::chrono::duration<double, std::micro>(end - start).count()
        );
        lv_timer_handler();
    }
}

void run_runtime_bench(const Options &options, std::vector<double> &samples)
{
    const auto environment = parse_environment(options.env);
    auto parsed = esp_brookesia::gui::parse_document_file(options.doc, environment);
    if (!parsed) {
        std::fprintf(stderr, "bench: parse failed: %s\n", parsed.error().c_str());
        std::exit(2);
    }

    auto run_once = [&]() {
        auto backend = std::make_unique<esp_brookesia::gui::lvgl::Backend>();
        esp_brookesia::gui::Runtime runtime(std::move(backend));
        if (&jsonui_image_logo != nullptr) {
            esp_brookesia::gui::RuntimeImageResource image;
            image.id = "logo";
            image.primary_src = "logo";
            image.native_src = reinterpret_cast<uintptr_t>(&jsonui_image_logo);
            image.width = 32;
            image.height = 32;
            image.preload = false;
            (void)runtime.register_image(image);
        }
        const auto start = std::chrono::steady_clock::now();
        auto document_id = runtime.load(options.doc, *parsed, environment);
        if (!document_id) {
            std::fprintf(stderr, "bench: runtime load failed: %s\n", document_id.error().c_str());
            std::exit(2);
        }
        esp_brookesia::gui::MountTarget target;
        target.layer = esp_brookesia::gui::GuiLayer::Default;
        target.mount_mode = esp_brookesia::gui::MountStackMode::Replace;
        auto mounted = runtime.mount_screen(*document_id, "/" + options.screen, target);
        if (!mounted) {
            std::fprintf(stderr, "bench: mount failed: %s\n", mounted.error().c_str());
            std::exit(2);
        }
        for (int pump = 0; pump < 8; ++pump) {
            (void)runtime.process_backend();
            lv_timer_handler();
        }
        const auto end = std::chrono::steady_clock::now();
        samples.push_back(
            std::chrono::duration<double, std::micro>(end - start).count()
        );
        (void)runtime.unmount_screen(*document_id, "/" + options.screen);
    };

    for (int index = 0; index < options.warmup; ++index) {
        run_once();
        samples.pop_back();
    }
    for (int index = 0; index < options.iterations; ++index) {
        run_once();
    }
}

} // namespace

int main(int argc, char **argv)
{
    const Options options = parse_options(argc, argv);
    if (options.screen.empty()) {
        std::fprintf(stderr, "bench: --screen is required\n");
        return 1;
    }
    if (options.mode != "aot" && options.mode != "runtime") {
        std::fprintf(stderr, "bench: unsupported mode %s\n", options.mode.c_str());
        return 1;
    }
    if (options.mode == "runtime" && options.doc.empty()) {
        std::fprintf(stderr, "bench: --doc is required in runtime mode\n");
        return 1;
    }

    ensure_display();

    std::vector<double> samples;
    if (options.mode == "aot") {
        run_aot_bench(options, samples);
    } else {
        run_runtime_bench(options, samples);
    }

    double total = 0.0;
    for (const double sample : samples) {
        total += sample;
    }
    const double mean = samples.empty() ? 0.0 : total / static_cast<double>(samples.size());
    const double p50 = percentile_us(samples, 0.50);
    const double p90 = percentile_us(samples, 0.90);
    const double minimum = samples.empty() ? 0.0 : *std::min_element(samples.begin(), samples.end());
    const double maximum = samples.empty() ? 0.0 : *std::max_element(samples.begin(), samples.end());

    char buffer[512];
    std::snprintf(
        buffer, sizeof(buffer),
        "{\"schema\":\"jsonui-bench/1\",\"sample\":\"%s\",\"mode\":\"%s\","
        "\"iterations\":%zu,\"unit\":\"us\",\"p50\":%.1f,\"p90\":%.1f,"
        "\"min\":%.1f,\"max\":%.1f,\"mean\":%.1f}\n",
        options.sample.c_str(), options.mode.c_str(), samples.size(),
        p50, p90, minimum, maximum, mean
    );
    std::fputs(buffer, stdout);
    if (!options.out.empty()) {
        std::ofstream output(options.out, std::ios::app);
        if (!output) {
            std::fprintf(stderr, "bench: cannot open %s\n", options.out.c_str());
            return 1;
        }
        output << buffer;
    }
    return 0;
}
