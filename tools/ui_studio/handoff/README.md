# 原生代码生成与固件接入

面向使用 UI Studio 设计界面、再将界面接入 ESP-Brookesia 固件的应用开发者。

完整流程为 **Studio 设计与实测 → Runtime ZIP → `jsonui_codegen export` → LVGL C 与 CMake → ESP-IDF 编译和上板**。页面显示、跳转和声明式交互来自导出的 JSON UI，设备通信与业务数据通过生成工程中的回调接入。

## 1. 在 Studio 中准备交付内容

先将画布分辨率和密度设置为目标设备使用的值，再逐页检查布局、文字、图片、跳转与动画。

打开顶部 **导出**，处理预检明细中的结构、引用、绑定类型与布局问题，然后选择 **Runtime ZIP**。将 ZIP 解压到一个目录，例如 `ui-runtime/`，确认其中存在 `root.json`。

```text
ui-runtime/
├── root.json
├── fontSet.json
├── screens/
├── templates/
├── constants/
├── styles/
├── flows/
└── images/
```

目录内容取决于工程中使用的资源。`fontSet.json` 是字体声明，位于 `root.json` 同级，供生成器自动发现。

通过本机目录服务导出的目录还会带有 `.brookesia-studio-files.json`，供 Studio 更新目录时管理生成文件。生成器以 `root.json` 的引用关系读取运行资源。

完整工程 ZIP 中，对应的入口为 `runtime/root.json`。它还包含供 Studio 编辑使用的 `studio.meta.json`。继续编辑时使用完整工程，生成固件时将 Runtime 入口交给生成器。

## 2. 生成原生工程

需要一份带有 `tools/jsonui_codegen` 的 `esp-brookesia` 仓库。先按照生成器文档准备宿主编译依赖，并构建 `jsonui_ir_dump`。可通过环境变量 `JSONUI_IR_DUMP` 指定该工具的完整路径。[生成器文档](../../jsonui_codegen/README.md)

在 `esp-brookesia` 仓库根目录执行下面的命令。示例使用 ESP32-P4-Function-EV 和 1024 × 600 画布；请将输入路径、板型和环境参数换成实际工程的值。Studio 导出窗口也提供可复制的生成命令。

### Bash

```bash
PYTHONPATH=tools/jsonui_codegen python3 -m jsonui_codegen export \
  --doc "/path/to/ui-runtime/root.json" \
  --out build/export/my_app \
  --name my_app \
  --board esp32_p4x_function_ev \
  --env "width=1024,height=600,density=1.0,font_scale=1.0,language=zh_CN,theme=default"
```

### Windows PowerShell

先准备可在本机运行的 `jsonui_ir_dump.exe`。下面按生成器文档中的构建目录设置路径，构建位置不同时请相应修改。

```powershell
$env:PYTHONPATH = "tools/jsonui_codegen"
$env:JSONUI_IR_DUMP = "$PWD/build/tools/jsonui_codegen_host/jsonui_ir_dump.exe"
python -m jsonui_codegen export `
  --doc "D:/ui-runtime/root.json" `
  --out build/export/my_app `
  --name my_app `
  --board esp32_p4x_function_ev `
  --env "width=1024,height=600,density=1.0,font_scale=1.0,language=zh_CN,theme=default"
```

`--board` 选择生成工程的板级模板。`--env` 的宽高表示像素，密度用于解析 `dp` / `sp`，语言和主题参与资源选择。这些参数应与设计和设备运行环境一致。

生成工程的主要目录如下。

```text
build/export/my_app/
├── design/                 # 保存本次输入，便于重新生成
├── generated/              # LVGL C、头文件和 CMake 文件清单
├── user/app_hooks.cpp      # 应用业务回调
├── host/                   # 宿主验证工程
└── idf/
    ├── main/               # ESP-IDF 应用入口
    └── littlefs/           # 字体等文件资源
```

## 3. 准备字体并编译

检查导出内容中的 `fontSet.json`，将其中引用的 TTF 文件放入生成工程的 `idf/littlefs/`，保持文件名和相对路径与 `src` 一致。

Studio 内置字体使用 `Telex-Regular.ttf` 和 `NotoSansSC-Regular.subset.ttf`，可从 SDK 的 `system/brookesia_system_super/resource/fonts/` 获取。例如，工程使用 Noto 时，在 SDK 根目录复制对应文件。

```bash
cp system/brookesia_system_super/resource/fonts/NotoSansSC-Regular.subset.ttf \
  build/export/my_app/idf/littlefs/
```

PowerShell 使用下面的写法。

```powershell
Copy-Item "system/brookesia_system_super/resource/fonts/NotoSansSC-Regular.subset.ttf" "build/export/my_app/idf/littlefs/"
```

激活目标工程要求的 ESP-IDF 环境后，进入生成工程的 `idf/` 目录，生成同一板型的配置并编译。此示例使用 ESP-IDF 6.x。

```bash
cd build/export/my_app/idf
idf.py gen-bmgr-config -b esp32_p4x_function_ev
idf.py build
```

确认板型、屏幕连接和实际串口后再烧录。下面以 Windows 的 `COM7` 为例，请替换成自己的串口。

```bash
idf.py -p COM7 flash monitor
```

如果 PowerShell 工具输出出现 GBK 编码错误，可在该终端设置 `$env:PYTHONIOENCODING = "utf-8"` 后重试对应命令。

## 接入业务数据和单位

在 `user/app_hooks.cpp` 中接入设备数据和动作处理。Studio 的本地模拟值用于调试；设备运行时的数据由固件业务提供。

同一个绑定键应保持一致的数据类型。数值控件与文字可使用 `brightness` 和 `brightness_text` 两个键，分别推送数值和带单位的文字。这也满足生成器的 `E031` 绑定类型检查。

下面假设滑条绑定 `brightness`，文字绑定 `brightness_text`，滑条的值变化动作为 `brightness_changed`。在生成的对应回调中填写逻辑，并添加所需头文件。

```cpp
#include <cstdio>
#include <cstring>

#include "brookesia/jsonui_aot/jsonui_aot.h"
#include "app_hooks.h"

void app_hooks_started(void)
{
    jsonui_subject_set_int("brightness", 50);
    jsonui_subject_set_string("brightness_text", "50%");
}

void app_hooks_action(const char *action, lv_obj_t *target)
{
    if (action == nullptr || target == nullptr ||
        std::strcmp(action, "brightness_changed") != 0) {
        return;
    }
    const int32_t value = lv_slider_get_value(target);
    char text[16];
    std::snprintf(text, sizeof(text), "%ld%%", static_cast<long>(value));
    jsonui_subject_set_int("brightness", value);
    jsonui_subject_set_string("brightness_text", text);
}
```

这里的 `50` 是示例初值。实际应用中，在启动或设备数据更新时推送业务值，并按导出的动作名处理交互。

这两个回调运行在界面执行路径中。从其他任务更新绑定时，需按 SDK 的要求使用 LVGL 线程锁，协调界面访问。

Studio 的单位预览格式保存在 `studio.meta.json` 中。固件端还可使用文字绑定卡片中的 **拆成 数值+单位 行**，将动态数值和静态单位放在两个相邻文字控件中。

## 更新界面与上板验收

设计调整后，重新导出 Runtime ZIP，对同一输出工程执行 `jsonui_codegen export --force`。生成器会更新界面产物，并保留 `user/` 中的业务实现；新增回调的处理记录位于 `user/upgrade-report.json`。重新生成后检查该记录，再编译和烧录。

上板后至少确认以下项目。

- 字体文件能加载，中文、符号和单位显示正确。
- 按钮跳转与返回路径正常。
- 固件推送的数据能更新绑定控件，滑条、开关等事件能进入业务回调。
- 屏幕方向、触摸坐标、内存和运行效果符合目标设备要求。

Studio 的自动预检和浏览器实测提供设计阶段的反馈，上板验收覆盖实际字库、外设与业务连接。

## 交接样例与格式约定

[温控样例目录](./golden-climate-hub/runtime/) 和 [Runtime ZIP](./golden-climate-hub-runtime.zip) 可作为生成器输入，使用时按目标设备设置导出环境。

Runtime 使用 Brookesia JSON UI `0.1.1`。页面、模板、样式、常量、流程与图片属于运行资源。`studio.meta.json` 保存编辑器信息。导入导出还会保留已有的 `*.aot.json` 伴生文件和自定义 JSON 字段。

生成器的宿主 IR 工具复用 SDK 的解析、校验和运行时解析规则，处理常量、表达式、单位与模板。维护格式或实现接入时，请参阅 [生成器契约](./GENERATOR_CONTRACT_V1.md)。
