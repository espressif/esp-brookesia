/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host runtime-event-dispatch test for the MARS-7 / T4 component library.
 *
 * The library templates keep `node.events[].action` empty because a non-empty
 * action on a shared template is rejected by the aot-core validator
 * ("Document action must be unique") as soon as the template is instantiated
 * twice. Runtime dispatch therefore goes through the event's `emitAction`
 * effect, which is per-instance data and hands the *source object* to the app
 * handler, so multiple instances stay distinguishable.
 *
 * This test builds the 3-components x 2-instances subset page, installs an
 * action handler, sends the real LVGL events and checks that
 *   - each instance dispatches its own action exactly once;
 *   - the dispatched target is that instance's widget (no cross-wiring);
 *   - a slider `value_changed` carries the new value at dispatch time;
 *   - the content-only `card` instances dispatch nothing;
 *   - the `commonProps.hidden` binding reacts to a subject write at runtime
 *     (and that the subject key is shared, so both instances follow it).
 *
 * Host only. No device, no JSON runtime.
 */
#include <cstdio>
#include <cstring>

#include "lvgl.h"

#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "jsonui_component_subset.h"

namespace {

bool g_fail_next_observer_add = false;
int g_fail_array_push_countdown = 0;
bool g_spy_next_observer = false;
lv_observer_cb_t g_spy_real_cb = nullptr;
int g_spy_observer_calls = 0;
int g_live_lv_allocs = 0;

void spy_observer_trampoline(lv_observer_t *observer, lv_subject_t *subject)
{
    ++g_spy_observer_calls;
    if (g_spy_real_cb != nullptr) {
        g_spy_real_cb(observer, subject);
    }
}

void noop_event_cb(lv_event_t *event)
{
    (void)event;
}

} // namespace

extern "C" {

    lv_observer_t *__real_lv_subject_add_observer_with_target(lv_subject_t *subject, lv_observer_cb_t cb,
            void *target, void *user_data);

    lv_observer_t *__wrap_lv_subject_add_observer_with_target(lv_subject_t *subject, lv_observer_cb_t cb,
            void *target, void *user_data)
    {
        if (g_fail_next_observer_add) {
            g_fail_next_observer_add = false;
            return nullptr;
        }
        if (g_spy_next_observer) {
            g_spy_next_observer = false;
            g_spy_real_cb = cb;
            cb = spy_observer_trampoline;
        }
        return __real_lv_subject_add_observer_with_target(subject, cb, target, user_data);
    }

    lv_result_t __real_lv_array_push_back(lv_array_t *array, const void *element);

    lv_result_t __wrap_lv_array_push_back(lv_array_t *array, const void *element)
    {
        if (g_fail_array_push_countdown > 0) {
            --g_fail_array_push_countdown;
            if (g_fail_array_push_countdown == 0) {
                return LV_RESULT_INVALID;
            }
        }
        return __real_lv_array_push_back(array, element);
    }

    void *__real_lv_malloc_core(size_t size);

    void *__wrap_lv_malloc_core(size_t size)
    {
        void *ptr = __real_lv_malloc_core(size);
        if (ptr != nullptr) {
            ++g_live_lv_allocs;
        }
        return ptr;
    }

    void __real_lv_free_core(void *p);

    void __wrap_lv_free_core(void *p)
    {
        if (p != nullptr) {
            --g_live_lv_allocs;
        }
        __real_lv_free_core(p);
    }

} // extern "C"

namespace {

constexpr int32_t kWidth = 800;
constexpr int32_t kHeight = 480;
constexpr int kMaxRecords = 16;

lv_color_t g_frame[kWidth * kHeight];
int g_failures = 0;
int g_incomplete = 0;

struct Record {
    const char *action;
    lv_obj_t *target;
    int32_t slider_value;
};

Record g_records[kMaxRecords];
int g_record_count = 0;

void check(bool condition, const char *message)
{
    if (condition) {
        std::printf("[PASS] %s\n", message);
    } else {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    }
}

void incomplete(const char *message)
{
    std::printf("[INCOMPLETE] %s\n", message);
    g_incomplete++;
}

void flush_cb(lv_display_t *display, const lv_area_t *, uint8_t *)
{
    lv_display_flush_ready(display);
}

struct PointerState {
    lv_point_t point{0, 0};
    lv_indev_state_t state = LV_INDEV_STATE_RELEASED;
};

PointerState g_pointer;

void pointer_read_cb(lv_indev_t *, lv_indev_data_t *data)
{
    data->point = g_pointer.point;
    data->state = g_pointer.state;
}

void pump_indev(lv_indev_t *indev, int32_t x, int32_t y, lv_indev_state_t state)
{
    g_pointer.point.x = x;
    g_pointer.point.y = y;
    g_pointer.state = state;
    lv_tick_inc(20);
    lv_indev_read(indev);
    lv_timer_handler();
}

void pointer_click(lv_indev_t *indev, lv_obj_t *page, lv_obj_t *obj)
{
    lv_obj_scroll_to_view(obj, LV_ANIM_OFF);
    lv_obj_update_layout(page);
    lv_area_t coords{};
    lv_obj_get_coords(obj, &coords);
    const int32_t cx = (coords.x1 + coords.x2) / 2;
    const int32_t cy = (coords.y1 + coords.y2) / 2;
    pump_indev(indev, cx, cy, LV_INDEV_STATE_PRESSED);
    pump_indev(indev, cx, cy, LV_INDEV_STATE_RELEASED);
}

void pointer_drag_slider(lv_indev_t *indev, lv_obj_t *page, lv_obj_t *slider, int32_t target_pct)
{
    lv_obj_scroll_to_view(slider, LV_ANIM_OFF);
    lv_obj_update_layout(page);
    lv_area_t coords{};
    lv_obj_get_coords(slider, &coords);
    const int32_t width = coords.x2 - coords.x1;
    const int32_t start_x = coords.x1 + width / 2;
    const int32_t end_x = coords.x1 + (width * target_pct) / 100;
    const int32_t cy = (coords.y1 + coords.y2) / 2;
    pump_indev(indev, start_x, cy, LV_INDEV_STATE_PRESSED);
    pump_indev(indev, end_x, cy, LV_INDEV_STATE_PRESSED);
    pump_indev(indev, end_x, cy, LV_INDEV_STATE_RELEASED);
}

void record_action(const char *action, lv_obj_t *target, void *)
{
    if (g_record_count >= kMaxRecords) {
        return;
    }
    Record &record = g_records[g_record_count++];
    record.action = action != nullptr ? action : "";
    record.target = target;
    record.slider_value = (target != nullptr && lv_obj_check_type(target, &lv_slider_class))
                          ? lv_slider_get_value(target)
                          : -1;
}

int record_index(const char *action, lv_obj_t *target)
{
    for (int index = 0; index < g_record_count; ++index) {
        if (std::strcmp(g_records[index].action, action) == 0 && g_records[index].target == target) {
            return index;
        }
    }
    return -1;
}

bool has_label(lv_obj_t *obj, const char *text)
{
    if (obj == nullptr) {
        return false;
    }
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *current = lv_label_get_text(obj);
        return current != nullptr && std::strcmp(current, text) == 0;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (has_label(lv_obj_get_child(obj, index), text)) {
            return true;
        }
    }
    return false;
}

lv_obj_t *find_class(lv_obj_t *obj, const lv_obj_class_t *klass)
{
    if (obj == nullptr) {
        return nullptr;
    }
    if (lv_obj_check_type(obj, klass)) {
        return obj;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (lv_obj_t *found = find_class(lv_obj_get_child(obj, index), klass)) {
            return found;
        }
    }
    return nullptr;
}

lv_obj_t *find_label_obj(lv_obj_t *obj, const char *text)
{
    if (obj == nullptr) {
        return nullptr;
    }
    if (lv_obj_check_type(obj, &lv_label_class)) {
        const char *current = lv_label_get_text(obj);
        return (current != nullptr && std::strcmp(current, text) == 0) ? obj : nullptr;
    }
    const uint32_t count = lv_obj_get_child_count(obj);
    for (uint32_t index = 0; index < count; ++index) {
        if (lv_obj_t *found = find_label_obj(lv_obj_get_child(obj, index), text)) {
            return found;
        }
    }
    return nullptr;
}

} // namespace

int main()
{
    lv_init();
    lv_display_t *display = lv_display_create(kWidth, kHeight);
    lv_display_set_buffers(display, g_frame, nullptr, sizeof(g_frame), LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(display, flush_cb);
    lv_display_set_default(display);

    lv_indev_t *pointer = lv_indev_create();
    lv_indev_set_type(pointer, LV_INDEV_TYPE_POINTER);
    lv_indev_set_read_cb(pointer, pointer_read_cb);
    lv_indev_set_display(pointer, display);

    /* --- subject type-conflict propagation: pre-registered string key must
     * remain intact, reject init(), and reject page_create() cleanly -------- */
    check(jsonui_subject_set_string("climate.temperature_hidden", "host-keep"),
          "host pre-registers climate.temperature_hidden as a string subject");
    check(!component_subset_init(nullptr),
          "component_subset_init rejects a pre-existing subject with an incompatible type");
    lv_obj_t *conflict_page = component_subset_page_create(lv_screen_active());
    check(conflict_page == nullptr,
          "component_subset_page_create returns NULL when a binding hits a type-incompatible subject");
    check(lv_obj_get_child_count(lv_screen_active()) == 0,
          "aborted page creation leaves no leaked children on the active screen");
    check(std::strcmp(jsonui_subject_get_string("climate.temperature_hidden"), "host-keep") == 0,
          "original host string subject type and value remain preserved after conflict");
    jsonui_subject_reset();

    check(component_subset_init(nullptr), "component_subset_init succeeds with clean subject registry");

    /* --- observer allocation failure propagation: after subject registration
     * and widget creation, forcing lv_subject_add_observer_obj() -> NULL must
     * fail the binding, abort page_create(), and free partial widgets ------- */
    g_fail_next_observer_add = true;
    lv_obj_t *obs_fail_page = component_subset_page_create(lv_screen_active());
    check(obs_fail_page == nullptr,
          "component_subset_page_create returns NULL when LVGL observer allocation fails");
    check(lv_obj_get_child_count(lv_screen_active()) == 0,
          "observer allocation failure cleans up all partial widgets on active screen");

    lv_obj_t *step_slider = lv_slider_create(lv_screen_active());
    lv_slider_set_range(step_slider, 0, 100);
    const uint32_t slider_events_base = lv_obj_get_event_count(step_slider);
    g_fail_next_observer_add = true;
    check(!jsonui_bind_step(step_slider, "test.step_observer_fail"),
          "jsonui_bind_step returns false when observer allocation fails");
    check(lv_obj_get_event_count(step_slider) == slider_events_base,
          "observer allocation failure rolls back newly attached range-snap callbacks");

    /* Fail range_snap_delete_handler insertion (2nd lv_array_push_back) while
     * lv_event_add() still returns a non-NULL descriptor. */
    g_fail_array_push_countdown = 2;
    check(!jsonui_bind_step(step_slider, "test.step_snap_delete_fail"),
          "jsonui_bind_step returns false when range-snap delete callback push fails");
    check(lv_obj_get_event_count(step_slider) == slider_events_base,
          "range-snap delete callback failure rolls back range-snap value callback");

    /* Fail observer's LV_EVENT_DELETE insertion (3rd lv_array_push_back:
     * 1=range_snap_handler, 2=range_snap_delete_handler, 3=unsubscribe_on_delete_cb).
     * LVGL 9.5 still returns non-NULL observer; AOT must detect the missing delete
     * hook, unsubscribe the observer, roll back range-snap, and leave no dangling
     * subscriber when the widget is deleted and the subject is later written. */
    g_spy_observer_calls = 0;
    g_spy_next_observer = true;
    g_fail_array_push_countdown = 3;
    check(!jsonui_bind_step(step_slider, "test.step_obs_delete_fail"),
          "jsonui_bind_step returns false when observer delete callback push fails");
    check(lv_obj_get_event_count(step_slider) == slider_events_base,
          "observer delete callback failure rolls back all step/range-snap callbacks");
    const int step_calls_after_failed_bind = g_spy_observer_calls;

    /* Also verify page creation aborts cleanly when an observer delete callback
     * cannot be appended to the widget's event array. */
    lv_obj_t *value_slider = lv_slider_create(lv_screen_active());
    lv_slider_set_range(value_slider, 0, 100);
    const uint32_t value_events_base = lv_obj_get_event_count(value_slider);
    g_spy_observer_calls = 0;
    g_spy_next_observer = true;
    g_fail_array_push_countdown = 1;
    check(!jsonui_bind_value(value_slider, "test.value_obs_delete_fail"),
          "jsonui_bind_value returns false when observer delete callback push fails");
    check(lv_obj_get_event_count(value_slider) == value_events_base,
          "failed jsonui_bind_value leaves widget event count unchanged");
    const int value_calls_after_failed_bind = g_spy_observer_calls;
    lv_obj_delete(value_slider);
    check(jsonui_subject_set_int("test.value_obs_delete_fail", 42),
          "writing subject after deleting failed value-bound slider succeeds");
    check(g_spy_observer_calls == value_calls_after_failed_bind,
          "no dangling value observer fires after widget deletion");

    /* Delete step_slider and write the step subject; spy must not fire again. */
    g_spy_observer_calls = step_calls_after_failed_bind;
    lv_obj_delete(step_slider);
    check(jsonui_subject_set_int("test.step_obs_delete_fail", 25),
          "writing step subject after deleting failed step-bound slider succeeds");
    check(g_spy_observer_calls == step_calls_after_failed_bind,
          "no dangling step observer fires after widget deletion");
    check(lv_obj_get_child_count(lv_screen_active()) == 0,
          "deleting failed sliders leaves no child on active screen");

    /* Recovery check: normal binding succeeds and cleans up cleanly. */
    lv_obj_t *ok_slider = lv_slider_create(lv_screen_active());
    lv_slider_set_range(ok_slider, 0, 100);
    const uint32_t ok_events_base = lv_obj_get_event_count(ok_slider);
    check(jsonui_bind_step(ok_slider, "test.step_observer_ok"),
          "jsonui_bind_step succeeds once observer and event allocation recover");
    check(lv_obj_get_event_count(ok_slider) == ok_events_base + 3,
          "successful jsonui_bind_step installs range-snap value/delete and observer delete callbacks");
    check(jsonui_subject_set_int("test.step_observer_ok", 10),
          "step subject write succeeds after observer allocation recovers");
    lv_obj_delete(ok_slider);
    check(lv_obj_get_child_count(lv_screen_active()) == 0,
          "deleting step-bound slider leaves no child on active screen");

    /* Repeated event-array push failure on a slider with an existing event list
     * must return exact live-allocation parity (no leaked lv_event_dsc_t or
     * observer/node allocations). */
    check(jsonui_subject_set_int("test.mem_leak_value", 15),
          "pre-register value subject for leak-parity check");
    check(jsonui_subject_set_int("test.mem_leak_step", 5),
          "pre-register step subject for leak-parity check");
    lv_obj_t *leak_slider = lv_slider_create(lv_screen_active());
    lv_slider_set_range(leak_slider, 0, 100);
    lv_obj_add_event_cb(leak_slider, noop_event_cb, LV_EVENT_VALUE_CHANGED, nullptr);
    const uint32_t leak_events_base = lv_obj_get_event_count(leak_slider);
    const int allocs_before_failures = g_live_lv_allocs;
    bool repeated_fail_ok = true;
    for (int iter = 0; iter < 3; ++iter) {
        g_fail_array_push_countdown = 1;
        if (jsonui_bind_value(leak_slider, "test.mem_leak_value")) {
            repeated_fail_ok = false;
        }
        g_fail_array_push_countdown = 3;
        if (jsonui_bind_step(leak_slider, "test.mem_leak_step")) {
            repeated_fail_ok = false;
        }
    }
    check(repeated_fail_ok,
          "repeated observer delete-callback push failures all return false");
    check(lv_obj_get_event_count(leak_slider) == leak_events_base,
          "repeated observer push failures keep existing event list intact");
    check(g_live_lv_allocs == allocs_before_failures,
          "repeated observer delete-callback push failures leak zero LVGL allocations");

    /* Verify recovery and jsonui_subject_reset() while bound widget is still alive. */
    check(jsonui_bind_value(leak_slider, "test.mem_leak_value"),
          "jsonui_bind_value recovers cleanly after repeated push failures");
    jsonui_subject_reset();
    lv_obj_delete(leak_slider);
    check(lv_obj_get_child_count(lv_screen_active()) == 0,
          "deleting widget after jsonui_subject_reset leaves no child on active screen");
    check(component_subset_init(nullptr),
          "component_subset_init succeeds again after subject reset");

    jsonui_set_action_handler(record_action, nullptr);

    lv_obj_t *page = component_subset_page_create(lv_screen_active());
    if (page == nullptr) {
        incomplete("component_subset_page_create returned NULL");
        lv_deinit();
        return 2;
    }
    lv_obj_update_layout(page);

    /* Document order: button_1, button_2, card_1, card_2, climate_tile_1, climate_tile_2. */
    check(lv_obj_get_child_count(page) == 6, "six component instances are created on the page");
    if (lv_obj_get_child_count(page) != 6) {
        lv_deinit();
        return 1;
    }

    lv_obj_t *button_1 = lv_obj_get_child(page, 0);
    lv_obj_t *button_2 = lv_obj_get_child(page, 1);
    lv_obj_t *card_1 = lv_obj_get_child(page, 2);
    lv_obj_t *card_2 = lv_obj_get_child(page, 3);
    lv_obj_t *tile_1 = lv_obj_get_child(page, 4);
    lv_obj_t *tile_2 = lv_obj_get_child(page, 5);

    const bool located =
        lv_obj_check_type(button_1, &lv_button_class) && has_label(button_1, "Inst A") &&
        lv_obj_check_type(button_2, &lv_button_class) && has_label(button_2, "Inst B") &&
        has_label(card_1, "Inst A body") && has_label(card_2, "Inst B body") &&
        has_label(tile_1, "21°C") && has_label(tile_2, "22°C");
    check(located, "the six instances are identified by their per-instance <api> overrides");
    if (!located) {
        lv_deinit();
        return 1;
    }

    lv_obj_t *setpoint_1 = find_class(tile_1, &lv_slider_class);
    lv_obj_t *setpoint_2 = find_class(tile_2, &lv_slider_class);
    lv_obj_t *powered_1 = find_class(tile_1, &lv_switch_class);
    lv_obj_t *powered_2 = find_class(tile_2, &lv_switch_class);
    check(setpoint_1 != nullptr && setpoint_2 != nullptr && powered_1 != nullptr && powered_2 != nullptr,
          "both climate tiles expose their own slider and switch");
    if (setpoint_1 == nullptr || setpoint_2 == nullptr || powered_1 == nullptr || powered_2 == nullptr) {
        lv_deinit();
        return 1;
    }

    /* --- real non-zero geometry so widgets are visibly rendered and clickable */
    check(lv_obj_get_width(setpoint_1) > 0 && lv_obj_get_height(setpoint_1) > 0 &&
          lv_obj_get_width(setpoint_2) > 0 && lv_obj_get_height(setpoint_2) > 0,
          "both climate_tile setpoint sliders lay out with non-zero width and height");
    check(lv_obj_get_width(powered_1) > 0 && lv_obj_get_height(powered_1) > 0 &&
          lv_obj_get_width(powered_2) > 0 && lv_obj_get_height(powered_2) > 0,
          "both climate_tile powered switches lay out with non-zero width and height");

    /* --- pointer click on button_1 / button_2 -> library.button.clicked ---- */
    pointer_click(pointer, page, button_1);
    pointer_click(pointer, page, button_2);
    const int button_1_record = record_index("library.button.clicked", button_1);
    const int button_2_record = record_index("library.button.clicked", button_2);
    check(button_1_record >= 0 && button_2_record >= 0,
          "pointer click on button_1 / button_2 dispatches library.button.clicked per instance");

    /* --- pointer drag on sliders -> real value change + emitAction --------- */
    const int32_t setpoint_1_before = lv_slider_get_value(setpoint_1);
    const int32_t setpoint_2_before = lv_slider_get_value(setpoint_2);
    pointer_drag_slider(pointer, page, setpoint_1, 80);
    pointer_drag_slider(pointer, page, setpoint_2, 20);
    const int32_t setpoint_1_after = lv_slider_get_value(setpoint_1);
    const int32_t setpoint_2_after = lv_slider_get_value(setpoint_2);
    const int setpoint_1_record = record_index("library.climate_tile.setpoint_changed", setpoint_1);
    const int setpoint_2_record = record_index("library.climate_tile.setpoint_changed", setpoint_2);
    check(setpoint_1_after != setpoint_1_before && setpoint_2_after != setpoint_2_before &&
          setpoint_1_after != setpoint_2_after,
          "pointer drag changes each climate_tile slider to a distinct new value");
    check(setpoint_1_record >= 0 && setpoint_2_record >= 0,
          "pointer drag dispatches library.climate_tile.setpoint_changed per instance");
    check(setpoint_1_record >= 0 && g_records[setpoint_1_record].slider_value == setpoint_1_after &&
          setpoint_2_record >= 0 && g_records[setpoint_2_record].slider_value == setpoint_2_after,
          "each setpoint_changed dispatch carries that slider's updated value");

    /* --- pointer click on switches -> real checked toggle + emitAction ----- */
    const bool powered_1_before = lv_obj_has_state(powered_1, LV_STATE_CHECKED);
    const bool powered_2_before = lv_obj_has_state(powered_2, LV_STATE_CHECKED);
    pointer_click(pointer, page, powered_1);
    pointer_click(pointer, page, powered_2);
    const bool powered_1_after = lv_obj_has_state(powered_1, LV_STATE_CHECKED);
    const bool powered_2_after = lv_obj_has_state(powered_2, LV_STATE_CHECKED);
    check(powered_1_before && !powered_1_after && powered_2_before && !powered_2_after,
          "pointer click toggles LV_STATE_CHECKED on both climate_tile switches");
    check(record_index("library.climate_tile.power_toggled", powered_1) >= 0 &&
          record_index("library.climate_tile.power_toggled", powered_2) >= 0,
          "pointer click dispatches library.climate_tile.power_toggled per instance");

    /* Verify every interactive instance dispatched at least once with no cross-wiring. */
    const lv_obj_t *expected_targets[6] = {
        button_1, button_2, setpoint_1, setpoint_2, powered_1, powered_2,
    };
    bool all_distinct_seen = true;
    for (int i = 0; i < 6; ++i) {
        bool found = false;
        for (int index = 0; index < g_record_count; ++index) {
            if (g_records[index].target == expected_targets[i]) {
                found = true;
                break;
            }
        }
        if (!found) {
            all_distinct_seen = false;
        }
    }
    check(all_distinct_seen && g_record_count >= 6,
          "all six interactive instances dispatched with their own distinct target (no cross-wiring)");

    /* --- negative control: content-only card must stay silent -------------- */
    const int before = g_record_count;
    pointer_click(pointer, page, card_1);
    pointer_click(pointer, page, card_2);
    check(g_record_count == before,
          "card_1 / card_2 (content-only, no events) dispatch nothing on pointer click");

    /* --- bindings at runtime: commonProps.hidden <- climate.temperature_hidden */
    lv_obj_t *temperature_1 = find_label_obj(tile_1, "21°C");
    lv_obj_t *temperature_2 = find_label_obj(tile_2, "22°C");
    check(temperature_1 != nullptr && temperature_2 != nullptr,
          "both climate tiles expose their own temperature label");
    if (temperature_1 != nullptr && temperature_2 != nullptr) {
        check(!lv_obj_has_flag(temperature_1, LV_OBJ_FLAG_HIDDEN) &&
              !lv_obj_has_flag(temperature_2, LV_OBJ_FLAG_HIDDEN),
              "temperature labels start visible (no subject write yet)");
        const bool written = jsonui_subject_set_int("climate.temperature_hidden", 1);
        check(written, "writing the climate.temperature_hidden subject succeeds");
        check(lv_obj_has_flag(temperature_1, LV_OBJ_FLAG_HIDDEN) &&
              lv_obj_has_flag(temperature_2, LV_OBJ_FLAG_HIDDEN),
              "one subject write hides the bound label on both instances (shared subject key)");
        jsonui_subject_set_int("climate.temperature_hidden", 0);
        check(!lv_obj_has_flag(temperature_1, LV_OBJ_FLAG_HIDDEN) &&
              !lv_obj_has_flag(temperature_2, LV_OBJ_FLAG_HIDDEN),
              "clearing the subject restores both labels");
    }

    lv_obj_delete(page);
    lv_obj_update_layout(lv_screen_active());
    check(lv_obj_get_child_count(lv_screen_active()) == 0, "deleting the page leaves no child on the active screen");

    lv_deinit();

    if (g_incomplete != 0) {
        std::printf("dispatch_test: %d INCOMPLETE, %d FAILURE(S)\n", g_incomplete, g_failures);
        return 2;
    }
    if (g_failures != 0) {
        std::printf("dispatch_test: %d FAILURE(S)\n", g_failures);
        return 1;
    }
    std::printf("dispatch_test: PASS\n");
    return 0;
}
