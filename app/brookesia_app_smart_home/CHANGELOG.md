# ChangeLog

## v0.8.0 - 2026-11-24

### Initial Release:

- Initial release of `brookesia_app_smart_home`, a native LVGL 9 smart-home dashboard for the ESP32-S31-Korvo-1 (800x480 landscape).
- feat(gui): add a hybrid architecture — a JSON macro layout parsed once at start drives the page frame and card grid, while 25 native C++ card types drive rendering, refresh, and interactive modals.
- feat(refresh): add an EntityStateStore / AsyncBridge layer with change-driven, single-thread LVGL refresh and weak-pointer teardown guards.
- feat(dev): add runtime LittleFS layout override, the no-code UniversalCard, and the `tools/scaffold_card.py` new-card generator.
- feat(assets): add a 92x92 JPEG launcher icon with an imageSet index and manifest icon wiring.
- feat(super): wire the app into the System Super example with a gated device test (`CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_SMART_HOME_TEST`), kept out of delivery configs by default.
- fix(consistency): read the SNTP-synced system wall clock for the header time and mirror the launcher Wi-Fi visibility mapping for the Online/Offline link indicator.
- fix(state): merge GUI field updates under the entity-store lock so a tick's newer media progress is not replaced by a stale card snapshot.
- fix(modal): keep the dialog backdrop floating on the page and close it before a room rebuild drops the card it captured.
- fix(deps): require System Core `>=0.8.9,<0.9`, the release that adds `AppGuiRuntime::screen_registry()`.
