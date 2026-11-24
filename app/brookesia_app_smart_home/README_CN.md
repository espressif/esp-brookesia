# ESP-Brookesia 智能家居应用

* [English Version](./README.md)

## 概述

`brookesia_app_smart_home` 是面向 System Core 与 System Super 产品的内置原生 LVGL 9 智能家居中控屏应用。默认按 ESP32-S31-Korvo-1（800 × 480 横屏）调优，并会按当前显示屏缩放固定布局几何，因此同一应用也可运行于 ESP32-P4 function EV 开发板（1024 × 600）。

应用采用混合架构，将变化缓慢的结构与变化频繁的渲染分离。JSON 宏观布局（`package/res/layout.json`）在应用启动时**仅解析一次**，用于构建页面框架、侧边栏、顶栏、房间列表与卡片网格。原生 C++ 卡片（通过 `CardFactory` 注册的 `BaseCard` 子类）负责各设备的渲染、高频状态刷新与交互弹窗。内置 25 种原生卡片类型，覆盖灯光、空调、窗帘、媒体、能耗、传感器、场景等。

状态跨线程安全传递：应用任务只写入 `EntityStateStore` 与 `AsyncBridge`，由 `lv_async_call` 在 GUI 锁保护下将变更投递到 LVGL 线程。刷新由变更驱动——实体仅在状态真正变化时才投递更新（时钟卡片每个 tick 重新计算），因此空闲中控屏几乎不产生 LVGL 工作量。卡片不持有各自的定时器，刷新 tick 也绝不重新解析布局。

二次开发门槛低：

- 通过编辑 `layout.json` 即可调整房间顺序、卡片跨列与标题；也可在运行时由 LittleFS（`/littlefs/apps/brookesia.json.smart_home/res/layout.json`）覆盖布局，无需重新编译或烧录。
- `UniversalCard` 仅凭 JSON 即可渲染任意实体（图标、数值/单位、可选开关点击，以及多实体分组），无需编写新的 C++。
- `tools/scaffold_card.py` 可生成新的原生卡片并自动接入声明、工厂注册与布局条目（`--apply`），且拒绝覆盖已存在的 widget 文件。

顶栏时钟读取经 SNTP 同步的系统墙钟，Online/Offline 联网指示通过 Wi-Fi 服务沿用 super launcher 的 Wi-Fi 可见性映射，二者均与 launcher 保持一致。

完整应用（含 launcher 与硬件配置）请参考 [System Super 示例](../../examples/system/super/README.md)。

更多信息请参考 [ESP-Brookesia 编程指南](https://docs.espressif.com/projects/esp-brookesia/zh_CN/latest/getting_started.html)。

## 启用应用

应用由 `CONFIG_BROOKESIA_APP_SMART_HOME_ENABLE` 控制（默认 `y`）。组件参与编译时会向 System Core 应用注册表注册自身，并出现在 super launcher 中。

在 System Super 示例中启用时，将随附的 `sdkconfig.smarthome` 片段放在**最后**应用，以覆盖板级字体集：

```bash
idf.py -D SDKCONFIG_DEFAULTS="sdkconfig.defaults;sdkconfig.defaults.esp32s31;sdkconfig.s31;sdkconfig.smarthome" build
```

`sdkconfig.smarthome` 会开启应用、卡片所需的 Montserrat 字体与 LVGL 控件，以及门控设备测试 `CONFIG_BROOKESIA_EXAMPLE_SUPER_ENABLE_SMART_HOME_TEST`（默认 `n`，不进入交付配置）。若使用 ESP32-P4 function EV 开发板，先用 `idf.py gen-bmgr-config -b esp32_p4x_function_ev` 选板，并以 P4 默认配置（`sdkconfig.defaults.esp32p4`）替换 S31 片段。

## 如何使用

### 开发环境要求

请参考以下文档：

- [ESP-Brookesia 编程指南 - 版本说明](https://docs.espressif.com/projects/esp-brookesia/zh_CN/latest/getting_started.html#getting-started-versioning)
- [ESP-Brookesia 编程指南 - 开发环境搭建](https://docs.espressif.com/projects/esp-brookesia/zh_CN/latest/getting_started.html#getting-started-dev-environment)

### 添加到工程

请参考 [ESP-Brookesia 编程指南 - 如何获取和使用组件](https://docs.espressif.com/projects/esp-brookesia/zh_CN/latest/getting_started.html#getting-started-component-usage)。
