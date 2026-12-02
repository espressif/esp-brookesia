/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host evidence generator for the native mode-B Launcher (Agent A / T1).
 *
 * Two outputs, both consumed by the T3 judge and both host-only:
 *
 *   --layout-dump --config <target.build_config.txt> --out <dump.txt>
 *       Renders the real ModeBLauncherApp home page (IApp::on_start ->
 *       LauncherProvider -> NativeAppPage -> ScreenManager) on an LVGL display
 *       of the target geometry and writes the resolved layout tree. This is the
 *       `layout_dump_path` artifact of `jsonui-native-launcher-alignment/1`.
 *
 *   --probe --out <probe.log> --rounds 10
 *       Runs a warm-up plus N start/stop rounds of the same launcher and emits
 *       `LVGL_PROBE v=1 monitor=counting ...` lines before and after, judged by
 *       tools/verification/lvgl_counting_probe.py.
 *
 *   --allocator-selftest --out <selftest.log>
 *       Exercises the counting allocator directly (`malloc -> realloc grow ->
 *       free`) and proves that `lv_mem_monitor_t::used_cnt` and the byte
 *       counters return to their baseline. A growing realloc must not create a
 *       block, otherwise `used_cnt` drifts and any no-growth judge that reads it
 *       (`jsonui_resource_test`) cannot be trusted.
 *
 * No device access, no flashing, no serial port.
 */
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <limits>
#include <memory>
#include <sstream>
#include <string>
#include <string_view>
#include <vector>

#if defined(__linux__)
#   include <pthread.h>
#endif

#include "lvgl.h"
// lv_obj_class_t::name is defined in the private header; the dump needs the
// widget class name to be comparable across generations of the launcher.
#include "lvgl/src/core/lv_obj_class_private.h"

#include "brookesia/app_mode_b_launcher/app.hpp"
#include "brookesia/gui_lvgl/memory_probe.hpp"
#include "brookesia/system_core/app/iapp.hpp"
#include "brookesia/system_core/system/system.hpp"

#include "host_system_services.hpp"

namespace core = esp_brookesia::system::core;
namespace probe = esp_brookesia::gui::lvgl;

namespace {

int g_failures = 0;

bool require(bool condition, const char *message)
{
    if (!condition) {
        std::fprintf(stderr, "FAIL: %s\n", message);
        ++g_failures;
        return false;
    }
    return true;
}

struct TargetConfig {
    std::string target;
    int width = 0;
    int height = 0;
    double density = 1.0;
    double font_scale = 1.0;
    std::string language;
    std::string theme;
};

bool parse_config_file(const std::filesystem::path &path, TargetConfig &config)
{
    std::ifstream stream(path);
    if (!stream) {
        std::fprintf(stderr, "cannot open target config: %s\n", path.c_str());
        return false;
    }
    std::string line;
    while (std::getline(stream, line)) {
        if (!line.empty() && line.back() == '\r') {
            line.pop_back();
        }
        if (line.empty() || line.front() == '#') {
            continue;
        }
        const auto separator = line.find('=');
        if (separator == std::string::npos) {
            continue;
        }
        const std::string key = line.substr(0, separator);
        const std::string value = line.substr(separator + 1);
        if (key == "target") {
            config.target = value;
        } else if (key == "width") {
            config.width = std::atoi(value.c_str());
        } else if (key == "height") {
            config.height = std::atoi(value.c_str());
        } else if (key == "density") {
            config.density = std::atof(value.c_str());
        } else if (key == "font_scale") {
            config.font_scale = std::atof(value.c_str());
        } else if (key == "language") {
            config.language = value;
        } else if (key == "theme") {
            config.theme = value;
        }
    }
    if (config.width <= 0 || config.height <= 0) {
        std::fprintf(stderr, "target config must define width/height: %s\n", path.c_str());
        return false;
    }
    if (config.target.empty()) {
        config.target = std::to_string(config.width) + "x" + std::to_string(config.height);
    }
    return true;
}

// The host has no FreeRTOS task, so the judge's `stack_hwm` column reports the
// live stack usage of the calling thread in words. The device harness passes
// uxTaskGetStackHighWaterMark() instead. Documented in the evidence README.
unsigned host_stack_usage_words()
{
#if defined(__linux__) && defined(__GLIBC__)
    pthread_attr_t attr;
    if (pthread_getattr_np(pthread_self(), &attr) != 0) {
        return 0;
    }
    void *stack_address = nullptr;
    std::size_t stack_size = 0;
    const int status = pthread_attr_getstack(&attr, &stack_address, &stack_size);
    pthread_attr_destroy(&attr);
    if (status != 0 || stack_address == nullptr) {
        return 0;
    }
    char marker = 0;
    const auto top = reinterpret_cast<std::uintptr_t>(stack_address) + stack_size;
    const auto here = reinterpret_cast<std::uintptr_t>(&marker);
    if (here >= top) {
        return 0;
    }
    return static_cast<unsigned>((top - here) / sizeof(void *));
#else
    return 0;
#endif
}

std::vector<lv_color_t> g_frame_buffer;

bool create_display(int width, int height)
{
    lv_init();
    g_frame_buffer.assign(static_cast<std::size_t>(width) * static_cast<std::size_t>(height),
                          lv_color_t{});
    lv_display_t *display = lv_display_create(width, height);
    if (display == nullptr) {
        return false;
    }
    lv_display_set_buffers(display, g_frame_buffer.data(), nullptr,
                           static_cast<std::uint32_t>(g_frame_buffer.size() * sizeof(lv_color_t)),
                           LV_DISPLAY_RENDER_MODE_FULL);
    lv_display_set_flush_cb(display, [](lv_display_t *disp, const lv_area_t *, uint8_t *) {
        lv_display_flush_ready(disp);
    });
    lv_display_set_default(display);
    return true;
}

core::System::Config make_config(const std::filesystem::path &storage_root)
{
    core::System::Config config;
    config.install_registered_apps = false;
    config.install_package_apps = false;
    config.storage.internal_override = core::StorageVolume{
        .id = "internal",
        .partition = core::StoragePartition::Internal,
        .mount_point = storage_root.generic_string(),
        .root_path = storage_root.generic_string(),
        .available = true,
    };
    return config;
}

// ---------------------------------------------------------------------------
// Layout dump
// ---------------------------------------------------------------------------

struct DumpContext {
    std::ofstream *out = nullptr;
    std::uint32_t objects = 0;
};

void dump_object(DumpContext &context, const lv_obj_t *object, int depth, const char *root_kind)
{
    if (object == nullptr) {
        return;
    }
    lv_area_t area{};
    lv_obj_get_coords(object, &area);
    const lv_obj_class_t *klass = lv_obj_get_class(object);
    const char *class_name = (klass != nullptr && klass->name != nullptr) ? klass->name : "?";
    const char *object_name = lv_obj_get_name(object);
    *context.out << depth << ' ' << root_kind << " class=" << class_name
                 << " name=" << ((object_name != nullptr && object_name[0] != '\0') ? object_name : "-")
                 << " x=" << area.x1 << " y=" << area.y1
                 << " w=" << lv_area_get_width(&area) << " h=" << lv_area_get_height(&area)
                 << " children=" << lv_obj_get_child_count(object) << '\n';
    ++context.objects;
    const std::uint32_t children = lv_obj_get_child_count(object);
    for (std::uint32_t index = 0; index < children; ++index) {
        dump_object(context, lv_obj_get_child(object, static_cast<std::int32_t>(index)),
                    depth + 1, root_kind);
    }
}

bool write_layout_dump(const TargetConfig &config, const std::filesystem::path &out_path,
                       const std::string &source_commit, const std::string &build_id)
{
    std::ofstream out(out_path);
    if (!out) {
        std::fprintf(stderr, "cannot open layout dump for writing: %s\n", out_path.c_str());
        return false;
    }
    out << "schema=jsonui-native-launcher-layout-dump/1\n"
        << "target=" << config.target << '\n'
        << "width_px=" << config.width << '\n'
        << "height_px=" << config.height << '\n'
        << "density=" << config.density << '\n'
        << "font_scale=" << config.font_scale << '\n'
        << "language=" << config.language << '\n'
        << "theme=" << config.theme << '\n'
        << "layout_engine=lvgl\n"
        << "source_commit=" << source_commit << '\n'
        << "build_id=" << build_id << '\n';

    lv_obj_update_layout(lv_screen_active());
    DumpContext context{.out = &out};
    lv_display_t *display = lv_display_get_default();
    dump_object(context, lv_display_get_screen_active(display), 0, "screen");
    dump_object(context, lv_display_get_layer_bottom(display), 0, "layer_bottom");
    dump_object(context, lv_display_get_layer_top(display), 0, "layer_top");
    dump_object(context, lv_display_get_layer_sys(display), 0, "layer_sys");
    out << "object_count=" << context.objects << '\n';
    out.flush();
    std::printf("layout dump written: %s (target=%s objects=%u)\n", out_path.c_str(),
                config.target.c_str(), context.objects);
    return out.good();
}

// ---------------------------------------------------------------------------
// Resource life cycle probe
// ---------------------------------------------------------------------------

bool run_probe(const std::filesystem::path &out_path, int rounds, const std::string &task,
               const TargetConfig &config)
{
    if (rounds <= 0) {
        std::fprintf(stderr, "probe rounds must be a positive integer, got %d\n", rounds);
        return false;
    }
    std::ofstream log(out_path);
    if (!log) {
        std::fprintf(stderr, "cannot open probe log for writing: %s\n", out_path.c_str());
        return false;
    }
    if (!probe::memory_probe_counting_available()) {
        // Fail closed: never fabricate numbers for a CLIB build.
        std::printf("LVGL_PROBE v=1 monitor=clib context=before no_data=LV_STDLIB_CLIB\n");
        std::printf("LVGL_PROBE v=1 monitor=clib context=after no_data=LV_STDLIB_CLIB\n");
        std::fprintf(stderr, "counting monitor unavailable: build with LV_USE_STDLIB_MALLOC=LV_STDLIB_CUSTOM\n");
        return false;
    }
    if (!create_display(config.width, config.height)) {
        std::fprintf(stderr, "cannot create %dx%d display\n", config.width, config.height);
        return false;
    }

    // Duplicate the probe lines into the log file; stdout stays observable.
    auto emit = [&log, &task](const char *context, int round_id) {
        const unsigned stack_words = host_stack_usage_words();
        const probe::MemoryProbeSample sample = probe::memory_probe_sample();
        if (sample.monitor == nullptr) {
            return sample;
        }
        std::printf("LVGL_PROBE v=1 monitor=%s round=%d context=%s heap_used=%zu heap_peak=%zu "
                    "objects=%u task=%s stack_hwm=%u\n",
                    sample.monitor, round_id, context, sample.heap_used, sample.heap_peak, sample.objects,
                    task.c_str(), stack_words);
        std::fflush(stdout);
        log << "LVGL_PROBE v=1 monitor=" << sample.monitor
            << " round=" << round_id
            << " context=" << context
            << " heap_used=" << sample.heap_used
            << " heap_peak=" << sample.heap_peak
            << " objects=" << sample.objects
            << " task=" << task
            << " stack_hwm=" << stack_words << '\n';
        log.flush();
        return sample;
    };

    const auto root = std::filesystem::temp_directory_path() / "native_launcher_evidence";
    std::error_code ec;
    std::filesystem::remove_all(root, ec);
    std::filesystem::create_directories(root, ec);

    core::System system;
    auto init = system.init(make_config(root / "system"));
    if (!require(init.has_value(), "system init")) {
        return false;
    }
    auto app = system.install_app(
                   std::make_shared<esp_brookesia::app::mode_b_launcher::ModeBLauncherAppProvider>()
                   ->create_app());
    if (!require(app.has_value(), "install mode B launcher")) {
        system.stop();
        return false;
    }
    const core::AppId launcher_id = *app;

    // Warm up allocator caches, thread/timer pools and LVGL internals before the
    // baseline; the judged loop is steady state, not first-use allocation.
    for (int warmup = 0; warmup < 2; ++warmup) {
        require(system.start_app(launcher_id).has_value(), "warmup start_app");
        require(system.stop_app(launcher_id).has_value(), "warmup stop_app");
    }

    for (int round = 1; round <= rounds; ++round) {
        emit("before", round);
        const auto start = system.start_app(launcher_id);
        require(start.has_value(), "round start_app");
        const auto stop = system.stop_app(launcher_id);
        require(stop.has_value(), "round stop_app");
        if (!start || !stop) {
            break;
        }
        emit("after", round);
    }

    system.stop();
    return g_failures == 0;
}

// ---------------------------------------------------------------------------
// Allocator accounting self-test
// ---------------------------------------------------------------------------

struct AllocCounters {
    std::size_t used_bytes = 0;
    std::size_t used_blocks = 0;
    std::size_t peak_bytes = 0;
};

AllocCounters read_alloc_counters()
{
    lv_mem_monitor_t monitor{};
    lv_mem_monitor(&monitor);
    AllocCounters counters;
    // `total_size - free_size` is the byte metric the resource-lifecycle judge
    // uses; a monitor that publishes nothing keeps total_size == free_size == 0.
    if (monitor.total_size >= monitor.free_size) {
        counters.used_bytes = monitor.total_size - monitor.free_size;
    }
    counters.used_blocks = monitor.used_cnt;
    counters.peak_bytes = monitor.max_used;
    return counters;
}

void record_line(std::ostream &log, const std::string &line)
{
    std::printf("%s\n", line.c_str());
    std::fflush(stdout);
    log << line << '\n';
    log.flush();
}

struct AllocCheck {
    std::size_t cases = 0;
    std::size_t failures = 0;
};

void expect_counters(AllocCheck &check, std::ostream &log, const char *step,
                     const AllocCounters &counters, std::size_t expected_blocks,
                     std::size_t expected_bytes)
{
    ++check.cases;
    const bool blocks_ok = counters.used_blocks == expected_blocks;
    const bool bytes_ok = counters.used_bytes == expected_bytes;
    if (!blocks_ok || !bytes_ok) {
        ++check.failures;
    }
    std::ostringstream text;
    text << "ALLOC_SELFTEST v=1 step=" << step
         << " status=" << ((blocks_ok && bytes_ok) ? "PASS" : "FAIL")
         << " used_cnt=" << counters.used_blocks
         << " expected_used_cnt=" << expected_blocks
         << " used_bytes=" << counters.used_bytes
         << " expected_used_bytes=" << expected_bytes;
    record_line(log, text.str());
}

bool run_allocator_selftest(const std::filesystem::path &out_path)
{
    std::ofstream log(out_path);
    if (!log) {
        std::fprintf(stderr, "cannot open allocator selftest log for writing: %s\n",
                     out_path.c_str());
        return false;
    }

    // Runtime capability check, not a compile-time macro: a build only counts
    // blocks if its allocator actually keeps them (CLIB does not).
    const AllocCounters base = read_alloc_counters();
    void *probe_block = lv_malloc(16);
    const AllocCounters after_probe = read_alloc_counters();
    const bool monitor_publishes = probe_block != nullptr &&
                                   (after_probe.used_blocks > base.used_blocks ||
                                    after_probe.used_bytes > base.used_bytes);
    lv_free(probe_block);
    if (!monitor_publishes) {
        std::ostringstream text;
        text << "ALLOC_SELFTEST v=1 status=UNSUPPORTED monitor=no_data"
             << " reason=allocator_publishes_no_counters"
             << " (build with LV_USE_STDLIB_MALLOC=LV_STDLIB_CUSTOM for the counting allocator)";
        record_line(log, text.str());
        return false;
    }

    record_line(log, "ALLOC_SELFTEST v=1 phase=begin blocks_baseline=" +
                std::to_string(base.used_blocks) + " bytes_baseline=" +
                std::to_string(base.used_bytes));

    AllocCheck check;
    // The regression the judge caught: grow accounting used to bump the block
    // counter, so this sequence ended at used_cnt=1 instead of the baseline.
    void *block = lv_malloc(64);
    expect_counters(check, log, "malloc-64", read_alloc_counters(),
                    base.used_blocks + 1, base.used_bytes + 64);

    block = lv_realloc(block, 4096);
    expect_counters(check, log, "realloc-grow-64-to-4096", read_alloc_counters(),
                    base.used_blocks + 1, base.used_bytes + 4096);

    block = lv_realloc(block, 128);
    expect_counters(check, log, "realloc-shrink-4096-to-128", read_alloc_counters(),
                    base.used_blocks + 1, base.used_bytes + 128);

    lv_free(block);
    expect_counters(check, log, "free-after-realloc", read_alloc_counters(),
                    base.used_blocks, base.used_bytes);

    // realloc(nullptr, n) is LVGL's malloc path and must add exactly one block.
    block = lv_realloc(nullptr, 2048);
    expect_counters(check, log, "realloc-null-as-malloc", read_alloc_counters(),
                    base.used_blocks + 1, base.used_bytes + 2048);
    lv_free(block);
    expect_counters(check, log, "free-after-realloc-null", read_alloc_counters(),
                    base.used_blocks, base.used_bytes);

    // Overflow guard: malloc/realloc with size near SIZE_MAX must fail cleanly
    // without wrapping header + size or corrupting existing blocks/counters.
    const std::size_t overflow_size = std::numeric_limits<std::size_t>::max();
    void *overflow_alloc = lv_malloc(overflow_size);
    ++check.cases;
    if (overflow_alloc != nullptr) {
        ++check.failures;
        lv_free(overflow_alloc);
    }
    expect_counters(check, log, "malloc-overflow-rejected", read_alloc_counters(),
                    base.used_blocks, base.used_bytes);

    void *guarded = lv_malloc(64);
    void *overflow_realloc = lv_realloc(guarded, overflow_size);
    ++check.cases;
    if (overflow_realloc != nullptr) {
        ++check.failures;
        guarded = overflow_realloc;
    }
    expect_counters(check, log, "realloc-overflow-preserves-block", read_alloc_counters(),
                    base.used_blocks + 1, base.used_bytes + 64);
    lv_free(guarded);
    expect_counters(check, log, "free-after-realloc-overflow", read_alloc_counters(),
                    base.used_blocks, base.used_bytes);

    // Steady state: repeated grow cycles must not accumulate phantom blocks.
    constexpr int kRounds = 100;
    for (int round = 0; round < kRounds; ++round) {
        void *repeated = lv_malloc(64);
        repeated = lv_realloc(repeated, 4096);
        lv_free(repeated);
    }
    const AllocCounters after_loop = read_alloc_counters();
    expect_counters(check, log, "loop-100-malloc-grow-free", after_loop,
                    base.used_blocks, base.used_bytes);

    // Peak memory must have observed the 4096-byte high-water mark.
    ++check.cases;
    const bool peak_ok = after_loop.peak_bytes >= base.peak_bytes + 4096;
    if (!peak_ok) {
        ++check.failures;
    }
    std::ostringstream peak_text;
    peak_text << "ALLOC_SELFTEST v=1 step=peak-observed"
              << " status=" << (peak_ok ? "PASS" : "FAIL")
              << " peak_bytes=" << after_loop.peak_bytes
              << " expected_min_bytes=" << (base.peak_bytes + 4096);
    record_line(log, peak_text.str());

    std::ostringstream summary;
    summary << "ALLOC_SELFTEST v=1 status=" << (check.failures == 0 ? "PASS" : "FAIL")
            << " cases=" << check.cases
            << " failures=" << check.failures
            << " blocks_baseline=" << base.used_blocks
            << " blocks_final=" << after_loop.used_blocks
            << " bytes_baseline=" << base.used_bytes
            << " bytes_final=" << after_loop.used_bytes;
    record_line(log, summary.str());
    return check.failures == 0;
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

struct Options {
    bool layout_dump = false;
    bool probe_run = false;
    bool allocator_selftest = false;
    std::string config;
    std::string out;
    std::string source_commit = "unknown";
    std::string build_id;
    int rounds = 10;
    std::string task = "host-main";
};

bool parse_positive_int(const std::string &raw, int &out)
{
    if (raw.empty()) {
        return false;
    }
    long long value = 0;
    for (const char ch : raw) {
        if (ch < '0' || ch > '9') {
            return false;
        }
        value = value * 10 + (ch - '0');
        if (value > std::numeric_limits<int>::max()) {
            return false;
        }
    }
    if (value <= 0) {
        return false;
    }
    out = static_cast<int>(value);
    return true;
}

bool parse_options(int argc, char **argv, Options &options)
{
    for (int index = 1; index < argc; ++index) {
        const std::string_view arg = argv[index];
        auto next = [&]() -> std::string {
            if (index + 1 >= argc)
            {
                return {};
            }
            return argv[++index];
        };
        if (arg == "--layout-dump") {
            options.layout_dump = true;
        } else if (arg == "--probe") {
            options.probe_run = true;
        } else if (arg == "--allocator-selftest") {
            options.allocator_selftest = true;
        } else if (arg == "--config") {
            options.config = next();
        } else if (arg == "--out") {
            options.out = next();
        } else if (arg == "--source-commit") {
            options.source_commit = next();
        } else if (arg == "--build-id") {
            options.build_id = next();
        } else if (arg == "--rounds") {
            const std::string raw = next();
            if (!parse_positive_int(raw, options.rounds)) {
                std::fprintf(
                    stderr,
                    "invalid --rounds value (must be a positive integer): '%s'\n",
                    raw.c_str()
                );
                return false;
            }
        } else if (arg == "--task") {
            options.task = next();
        } else {
            std::fprintf(stderr, "unknown argument: %s\n", argv[index]);
            return false;
        }
    }
    const int modes = static_cast<int>(options.layout_dump) +
                      static_cast<int>(options.probe_run) +
                      static_cast<int>(options.allocator_selftest);
    return modes == 1;
}

void usage()
{
    std::fprintf(stderr,
                 "usage:\n"
                 "  native_launcher_evidence --layout-dump --config <target.build_config.txt> "
                 "--out <dump.txt> [--source-commit SHA] [--build-id ID]\n"
                 "  native_launcher_evidence --probe --out <probe.log> [--rounds N] [--task NAME]\n"
                 "  native_launcher_evidence --allocator-selftest --out <selftest.log>\n");
}

} // namespace

int main(int argc, char **argv)
{
    Options options;
    if (!parse_options(argc, argv, options)) {
        usage();
        return 2;
    }
    if (options.out.empty()) {
        usage();
        return 2;
    }

    const auto out_path = std::filesystem::path(options.out);
    std::error_code ec;
    if (out_path.has_parent_path()) {
        std::filesystem::create_directories(out_path.parent_path(), ec);
    }

    if (!app_model_host::init_host_services()) {
        std::fprintf(stderr, "host service init failed\n");
        return 1;
    }

    bool ok = false;
    if (options.layout_dump) {
        TargetConfig config;
        if (!parse_config_file(options.config, config)) {
            app_model_host::deinit_host_services();
            return 2;
        }
        const std::string build_id = options.build_id.empty()
                                     ? ("layout-dump-" + config.target)
                                     : options.build_id;
        if (!create_display(config.width, config.height)) {
            app_model_host::deinit_host_services();
            return 1;
        }
        // A full System is required because LauncherProvider::start() refreshes
        // the installed app list through AppContext::system_service().
        const auto root = std::filesystem::temp_directory_path() /
                          ("native_launcher_layout_" + config.target);
        std::filesystem::remove_all(root, ec);
        std::filesystem::create_directories(root, ec);
        core::System system;
        auto init = system.init(make_config(root));
        if (!require(init.has_value(), "system init for layout dump")) {
            if (!init) {
                std::fprintf(stderr, "system init error: %s\n", init.error().c_str());
            }
            app_model_host::deinit_host_services();
            return 1;
        }
        auto app = system.install_app(
                       std::make_shared<esp_brookesia::app::mode_b_launcher::ModeBLauncherAppProvider>()
                       ->create_app());
        if (!require(app.has_value(), "install mode B launcher for layout dump")) {
            system.stop();
            app_model_host::deinit_host_services();
            return 1;
        }
        if (!require(system.start_app(*app).has_value(), "start mode B launcher for layout dump")) {
            system.stop();
            app_model_host::deinit_host_services();
            return 1;
        }
        ok = write_layout_dump(config, out_path, options.source_commit, build_id);
        system.stop();
    } else if (options.allocator_selftest) {
        ok = run_allocator_selftest(out_path);
    } else {
        TargetConfig config{.target = "1024x600", .width = 1024, .height = 600};
        if (!options.config.empty() && !parse_config_file(options.config, config)) {
            app_model_host::deinit_host_services();
            return 2;
        }
        ok = run_probe(out_path, options.rounds, options.task, config);
    }

    app_model_host::deinit_host_services();
    return ok && g_failures == 0 ? 0 : 1;
}
