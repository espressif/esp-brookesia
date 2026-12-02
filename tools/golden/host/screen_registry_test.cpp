/*
 * SPDX-FileCopyrightText: 2026 Espressif Systems (Shanghai) CO LTD
 *
 * SPDX-License-Identifier: Apache-2.0
 *
 * Host test for the LVGL-agnostic A/B ScreenRegistry.
 */
#include <cstdio>

#include "brookesia/system_core/system/screen_registry.hpp"

namespace {

int g_failures = 0;

void check(bool condition, const char *message)
{
    if (!condition) {
        std::printf("[FAIL] %s\n", message);
        g_failures++;
    } else {
        std::printf("[PASS] %s\n", message);
    }
}

} // namespace

int main()
{
    using esp_brookesia::system::core::ScreenDescriptor;
    using esp_brookesia::system::core::ScreenRegistry;

    ScreenRegistry registry;
    int a_shown = 0;
    int a_hidden = 0;
    int a_prewarmed = 0;
    int a_destroyed = 0;
    int b_shown = 0;

    ScreenDescriptor a;
    a.id = "a";
    a.path = "/a";
    a.show = [&]() {
        a_shown++;
    };
    a.hide = [&]() {
        a_hidden++;
    };
    a.prewarm = [&]() {
        a_prewarmed++;
    };
    a.destroy = [&]() {
        a_destroyed++;
    };
    a.prewarm_on_start = true;
    registry.register_screen(a);

    ScreenDescriptor b;
    b.id = "b";
    b.path = "/b";
    b.show = [&]() {
        b_shown++;
    };
    registry.register_screen(b);

    registry.bind_action("go_a", "a");
    registry.bind_action("go_b", "b");

    check(registry.contains("a") && registry.contains("b"), "screens registered");
    check(registry.navigate("go_a"), "navigate(go_a)");
    check(a_shown == 1 && registry.active() == "a", "a shown and active");

    check(registry.navigate("go_b"), "navigate(go_b)");
    check(a_hidden == 1 && b_shown == 1 && registry.active() == "b", "radio switch to b");

    check(registry.navigate("go_a"), "navigate(go_a) again");
    check(a_shown == 2 && registry.active() == "a", "a shown again");

    registry.prewarm_all();
    check(a_prewarmed == 0, "created screen is not prewarmed twice");

    check(registry.destroy("a"), "destroy(a)");
    check(a_destroyed == 1 && registry.active().empty(), "a destroyed and inactive");

    check(registry.prewarm("a"), "prewarm(a)");
    check(a_prewarmed == 1, "a prewarmed");

    check(registry.unregister_screen("a"), "unregister(a)");
    check(!registry.contains("a"), "a unregistered");
    check(!registry.navigate("go_a"), "unbound action after unregister");

    check(registry.unregister_screen("b"), "unregister(b)");
    check(!registry.contains("b"), "b unregistered");

    using esp_brookesia::system::core::ScreenLayer;
    using esp_brookesia::system::core::SYSTEM_SCREEN_OWNER;
    int c_shown = 0;
    int c2_hidden = 0;
    int d_hidden = 0;
    int d_destroyed = 0;
    ScreenDescriptor c;
    c.id = "c";
    c.owner = "app1";
    c.show = [&]() {
        c_shown++;
    };
    ScreenDescriptor c2;
    c2.id = "c2";
    c2.owner = "app1";
    c2.hide = [&]() {
        c2_hidden++;
    };
    ScreenDescriptor d;
    d.id = "d";
    d.owner = "app2";
    d.hide = [&]() {
        d_hidden++;
    };
    d.destroy = [&]() {
        d_destroyed++;
    };
    registry.register_screen(c);
    registry.register_screen(c2);
    registry.register_screen(d);

    check(registry.show("c2"), "show(c2)");
    check(registry.show("c"), "show(c)");
    check(c_shown == 1 && c2_hidden == 1, "same-owner radio hides c2");
    check(registry.active("app1") == "c", "per-owner active");
    check(registry.show("d"), "show(d)");
    check(d_hidden == 0 && c2_hidden == 1, "cross-owner show does not hide app1");

    int bg_hidden = 0;
    int top_hidden = 0;
    ScreenDescriptor bg;
    bg.id = "bg";
    bg.owner = "shell";
    bg.layer = ScreenLayer::SystemBottom;
    bg.hide = [&]() {
        bg_hidden++;
    };
    ScreenDescriptor top;
    top.id = "top";
    top.owner = "shell";
    top.layer = ScreenLayer::AppTop;
    top.hide = [&]() {
        top_hidden++;
    };
    registry.register_screen(bg);
    registry.register_screen(top);
    check(registry.show("bg"), "show(bg)");
    check(registry.show("top"), "show(top)");
    check(registry.show("c2"), "show(c2) after layers");
    check(bg_hidden == 0 && top_hidden == 0, "layer show does not hide other layers");

    int system_hidden = 0;
    ScreenDescriptor system_overlay;
    system_overlay.id = std::string(SYSTEM_SCREEN_OWNER) + ":overlay";
    system_overlay.owner = std::string(SYSTEM_SCREEN_OWNER);
    system_overlay.layer = ScreenLayer::AppTop;
    system_overlay.hide = [&]() {
        system_hidden++;
    };
    registry.register_screen(system_overlay);
    check(registry.show(system_overlay.id), "show(system overlay)");
    check(registry.active(SYSTEM_SCREEN_OWNER) == system_overlay.id, "system owner active");

    int e_prewarmed = 0;
    ScreenDescriptor e;
    e.id = "e";
    e.owner = "app1";
    e.prewarm_on_start = true;
    e.prewarm = [&]() {
        e_prewarmed++;
    };
    registry.register_screen(e);
    registry.prewarm_group("app1");
    check(e_prewarmed == 1, "prewarm_group prewarms owned screen");
    registry.hide_group("app1", ScreenLayer::AppDefault);
    check(registry.active("app1").empty(), "hide_group clears owner active");
    check(registry.last_active("app1") == "c2", "hide_group retains last active for resume");
    registry.hide_group("app1");
    check(registry.active("app1").empty(), "hide_group all layers clears active");
    check(registry.last_active("app1") == "c2", "hide_group all layers retains last active");
    registry.show_group("app1");
    check(registry.active("app1") == "c2", "show_group restores last primary");
    check(registry.last_active("app1") == "c2", "show_group keeps last active");
    check(d_hidden == 1, "show_group cross-hides other app");
    check(bg_hidden == 0, "show_group keeps SystemBottom");
    check(system_hidden == 0, "show_group keeps system owner");
    check(registry.active(SYSTEM_SCREEN_OWNER) == system_overlay.id, "show_group keeps system active");
    registry.destroy_group("app2");
    check(d_destroyed == 1, "destroy_group destroys owned screens");

    ScreenRegistry resume;
    int page_a_shown = 0;
    int page_b_shown = 0;
    int overlay_shown = 0;
    ScreenDescriptor page_a;
    page_a.id = "page_a";
    page_a.owner = "files";
    page_a.show = [&]() {
        page_a_shown++;
    };
    ScreenDescriptor page_b;
    page_b.id = "page_b";
    page_b.owner = "files";
    page_b.show = [&]() {
        page_b_shown++;
    };
    ScreenDescriptor page_top;
    page_top.id = "page_top";
    page_top.owner = "files";
    page_top.layer = ScreenLayer::AppTop;
    page_top.show = [&]() {
        overlay_shown++;
    };
    resume.register_screen(page_a);
    resume.register_screen(page_b);
    resume.register_screen(page_top);
    check(resume.show("page_b"), "select second main page");
    resume.hide_group("files");
    resume.show_group("files");
    check(resume.is_visible("page_b"), "show_group restores the last main page");
    check(!resume.is_visible("page_a"), "show_group does not fall back to the first main page");
    check(resume.is_visible("page_top"), "show_group restores the owner overlay");
    check(resume.last_active("files") == "page_b", "overlay show does not replace main history");
    check(overlay_shown == 1 && page_b_shown >= 2, "overlay and last main were both shown");

    std::printf(g_failures == 0 ? "ALL PASS\n" : "%d FAILURES\n", g_failures);
    return g_failures == 0 ? 0 : 1;
}
