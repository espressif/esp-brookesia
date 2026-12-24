# ChangeLog

## Unreleased

### Enhancements:

- feat(example): the Super example now integrates `brookesia_app_smart_home`. The
  app is opt-in via `BROOKESIA_APP_SMART_HOME_ENABLE` (default y) and selects the
  LVGL chart widget and Montserrat fonts it references. The on-device dashboard
  test stays behind `BROOKESIA_EXAMPLE_SUPER_ENABLE_SMART_HOME_TEST`.

## v0.8.7 - 2026-12-02

### Enhancements:

- feat(system): resolve the selected Launcher once at startup through `startup_launcher.hpp`, using the single core `LauncherConfig` entry without changing the Super config layout.

### Bug Fixes:

- fix(shell): guard Shell foreground and display routing while an explicitly selected Launcher starts first, avoiding an empty `context_` during startup.


## v0.8.6 - 2026-11-19

### Enhancements:

- feat(example): with `BROOKESIA_GUI_INTERFACE_ENABLE_ASSET_BUNDLE` enabled, the Super example
  packs each document's JSON into `assets.bundle` in a staged copy of the LittleFS tree when the
  `tools/gui_asset_bundle` packing tool is available (e.g. inside the esp-brookesia monorepo).
  When the example is downloaded standalone (e.g. from the ESP Registry) and the tool is absent,
  the build emits a warning and falls back to per-file reads from the staged resource tree.
  With the option off, the image is always built from the staged resource tree.

## v0.8.5 - 2026-11-11

### Bug Fixes:

- fix(shell): deliver status and touch events safely on the app task during shutdown.

## v0.8.4 - 2026-10-27

### Enhancements:

- feat(gui): add 480x480 shell, startup, theme, and font resource variants.
- feat(expansion): notify users when supported expansion modules are attached, removed, or fail to initialize.

### Bug Fixes:

- fix(deps): declare the Service Helper dependency required by expansion notifications.

## v0.8.3 - 2026-08-05

### Bug Fixes:

- fix(keyboard): make common punctuation and symbols available in the special-key layout.

## v0.8.2 - 2026-07-27

### Enhancements:

- feat(build): split shell lifecycle, display, input, resource, and launch modules.
- chore(deps): rely on System Core contracts instead of direct utility linkage.

## v0.8.1 - 2026-07-13

### Enhancements:

- feat(logging): print the component version during system initialization.
- feat(utils): consume Utils profiler snapshots and events for Shell overlay rendering.

### Bug Fixes:

- fix(build): use `idf_component.yml` as the single component version source.
- fix(debug): remove profiler and debug scheduler lifecycle ownership from ShellApp.
- fix(debug): remove the obsolete GUI debug provider from the Shell lifecycle.

## v0.8.0 - 2026-06-28

### Initial Release:

- Initial release of `brookesia_system_super` with launcher shell, overlay, app navigation, and startup UI resources.
- Provides built-in app and service-backed product shell integration.
