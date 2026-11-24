# ESP-Brookesia Smart Home App

* [中文版本](./README_CN.md)

## Overview

`brookesia_app_smart_home` is the built-in native LVGL 9 smart-home dashboard for System Core and System Super products. It ships tuned for the ESP32-S31-Korvo-1 (800 × 480 landscape) and scales its fixed layout geometry to the active display, so the same app also runs on the ESP32-P4 function EV board (1024 × 600).

The app uses a hybrid architecture that separates slow-changing structure from fast-changing rendering. A JSON macro layout (`package/res/layout.json`) is parsed **once** at app start to build the page frame, sidebar, header, room list, and card grid. Native C++ cards (`BaseCard` subclasses registered through `CardFactory`) drive per-device rendering, high-frequency state refresh, and interactive modals. 25 native card types cover lighting, climate, curtains, media, energy, sensors, scenes, and more.

State crosses threads safely: the app task writes only the `EntityStateStore` and `AsyncBridge`, and `lv_async_call` delivers changes to the LVGL thread under the GUI lock. Refresh is change-driven — an entity posts an update only when its state actually changes (the clock card recomputes every tick), so an idle dashboard produces almost no LVGL work. Cards own no per-card timers and the layout is never re-parsed on a refresh tick.

Secondary development is low-friction:

- The macro layout can be reordered, re-spanned, and renamed by editing `layout.json`, or overridden at runtime from LittleFS (`/littlefs/apps/brookesia.json.smart_home/res/layout.json`) with no rebuild or reflash.
- `UniversalCard` renders any entity from JSON alone (icon, value/unit, optional on/off tap, and multi-entity groups) without writing new C++.
- `tools/scaffold_card.py` generates a new native card and wires its declaration, factory registration, and layout entry (`--apply`), refusing to overwrite an existing widget.

The header clock reads the SNTP-synced system wall clock, and the Online/Offline link indicator mirrors the super launcher's Wi-Fi visibility mapping through the Wi-Fi service, so both stay consistent with the launcher.

For a complete application with a launcher and hardware setup, see the [System Super example](../../examples/system/super/README.md).

For more information, see the [ESP-Brookesia Programming Guide](https://docs.espressif.com/projects/esp-brookesia/en/latest/getting_started.html).

## Enable the app

The app is gated by `CONFIG_BROOKESIA_APP_SMART_HOME_ENABLE` (default `y`). When the component is in the build it registers itself with the System Core app registry and shows up in the super launcher.

To enable it in the System Super example, apply the bundled `sdkconfig.smarthome` fragment **last** so it overrides the board font set:

```bash
idf.py -D SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.defaults.esp32s31;sdkconfig.s31;sdkconfig.smarthome" build
```

`sdkconfig.smarthome` turns on the app plus the Montserrat fonts and LVGL widgets the cards use, and the gated device test `CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_SMART_HOME_TEST` (default `n`, kept out of the delivery configs). For the ESP32-P4 function EV board, select the board with `idf.py gen-bmgr-config -b esp32_p4x_function_ev` and substitute the P4 defaults (`sdkconfig.defaults.esp32p4`) for the S31 fragments.

## How to Use

### Environment Requirements

Please refer to the following documentation:

- [ESP-Brookesia Programming Guide - Versioning](https://docs.espressif.com/projects/esp-brookesia/en/latest/getting_started.html#getting-started-versioning)
- [ESP-Brookesia Programming Guide - Development Environment Setup](https://docs.espressif.com/projects/esp-brookesia/en/latest/getting_started.html#getting-started-dev-environment)

### Add to Your Project

Please refer to [ESP-Brookesia Programming Guide - How to Obtain and Use Components](https://docs.espressif.com/projects/esp-brookesia/en/latest/getting_started.html#getting-started-component-usage).
