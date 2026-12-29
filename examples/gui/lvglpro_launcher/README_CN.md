# LVGL Pro Launcher 示例

* [English](./README.md)

在 esp-brookesia 上运行 **LVGL Pro Editor** 工程（或遵循相同约定的通用
LVGL C 导出目录）。导出的原生 LVGL C UI 接管显示作为 Launcher，esp-brookesia
在下层提供 HAL、显示/触摸服务与系统生命周期。

> **说明**：随附的 `lvglpro_project/` 是 esp-brookesia 提供的复杂双屏演示工程
> （Aurora Home + Analytics，采用 LVGL Pro 目录/XML 命名与原生 LVGL C 导出
> 布局），用于展示导入后的独立 UI Launcher 跨屏、控件绑定与运行效果。它是
> 手写维护的原生 LVGL C 示例，**不是 LVGL Pro Editor 直接导出的原始工程**；
> 使用自己的真实 LVGL Pro 工程时请通过 `./lvglpro.sh <工程目录>` 或
> `--project` 指定。

随附的 `lvglpro_project/` 是一个较丰富的双屏 LVGL Pro 格式示例：

- `project.xml` 声明 LVGL 9.5 与两个显示目标（`p4` 1024×600、`s31`
  800×480），同一源工程可适配两块板；
- `globals.xml` 声明 subjects（温度、湿度、亮度、音量、灯光、空气质量、
  eco/boost、场景名）、64×64 logo 图片资源及共享样式；
- `screens/home/` 为 **Aurora Home** 仪表盘：带 logo 与在线状态的顶栏、绑定
  subject 的温度弧、空气质量 bar、能耗折线图、亮度/音量 slider、灯光/eco
  开关、四个场景预设（Party/Movie/Focus/Sleep）以及 Analytics 导航按钮；
- `screens/analytics/` 为 **Analytics** 页面：双序列折线图、舒适温度
  slider、Fan boost/Eco 开关和设备信息表格，支持动画返回；
- `*_gen.c/h` 为生成的 LVGL C 导出；`lvglpro_launcher.c/h` 为用户逻辑
  （2.5 秒温湿度刷新定时器、场景回调、页面切换）；
  `images/logo.png` 与 `images/logo_data.c` 为图片源和编译后的 RGB565A8 资源；
- 目录结构遵循 LVGL Pro Editor 工程/导出约定：`project.xml`、`globals.xml`、
  `screens/<name>/<name>.xml` 与 `*_gen.c/h`、`images/`、`components/`、
  `widgets/`、`fonts/`、`CMakeLists.txt`、`file_list_gen.cmake`、
  `component_lib_list_gen.cmake`、`user_config.cmake`；
- 随附导出 C 无需 CLI 或 LVGL Pro 授权即可构建。

自定义 UI：用 LVGL Pro Editor 打开 `lvglpro_project/` 修改 XML，点击
**Compile and export code**（或已登录的 `lvglpro generate`）后重新执行
`./lvglpro.sh`。用户代码放在 `lvglpro_launcher.c`、自定义 widget 放在
`widgets/`，因为 `*_gen.*` 文件每次导出都会被覆盖。

## 快速开始

```bash
./lvglpro.sh                               # 自动识别板卡/串口，构建并烧录
NO_FLASH=1 ./lvglpro.sh                    # 仅构建
BOARD=esp32_s31_korvo1 NO_FLASH=1 ./lvglpro.sh
PORT=/dev/ttyUSB0 ./lvglpro.sh
./lvglpro.sh path/to/lvgl_pro_project      # 其他 LVGL Pro 工程/导出目录
```

包装脚本调用共享 `tools/gui_import` 流水线：

1. 预检：`project.xml` 的 LVGL 版本须为 9.4/9.5（运行时 9.5，拒绝 9.6），
   display `color_format` 须为 16 位（`rgb565`），并匹配板卡分辨率的显示目标
   （较小画布可用 `auto`/`center` 居中）；
2. 导入：生成 C/H 复制到 `lvglpro_ui/` 并归一化 include（`lvgl/lvgl.h` →
   `lvgl.h`、`lvgl/lvgl_private.h` → `lvgl_private.h`），审计控件/特性；
   `main/gui_home.h` 调用 `<project>_init("")`，按目标调用
   `<project>_set_target(...)`（生成代码提供时），若用户 init 未调用
   `lv_screen_load(...)` 则自动加载首页；
3. 基于 `examples/system/super` 生成宿主工程，按板构建、芯片校验并烧录。

## 输入形态

- **已导出 C 目录**：含生成 C（`*_gen.c/h`、`<project>_init(const char *)`、
  屏幕 `*_create(void)`）的工程目录，带或不带 XML 均可；已有生成 C 时直接
  导入，无需 CLI。
- **仅 XML 的 LVGL Pro 源工程**：尚无生成 C 时调用 `@lvgl/lvglpro` CLI
  （`LVGLPRO_BIN`/PATH，需 `lvglpro login` 或 `LVGLPRO_CLI_TOKEN`；安装：
  `npm install -g @lvgl/lvglpro`）。
- **通用 LVGL C 导出**：含 `<screen>_create(void)` 和/或
  `<name>_init(const char *asset_path)` 的目录可用 `--tool lvglpro` 导入；
  多屏时用 `--home-screen <name>` 指定首页。

Online Share（<https://viewer.lvgl.io/>）工程同样是 `project.xml` +
`globals.xml` 布局：下载目录后，在 LVGL Pro Editor 或用 CLI 导出 C，再传入本工具。

当前 flash 常驻 Launcher 宿主不支持文件型资源（`<file>` 图像、
`as_file="true"` 字体、`<freetype>`），请在 LVGL Pro 中改用编译数据资源
（`<data>`、`as_file="false"`）后重新导出。

已在 ESP32-P4X（1024×600，`p4` 目标）与 ESP32-S31-Korvo-1（800×480，`s31`
目标）实板烧录并启动验证：日志输出 `LVGL Pro UI started`，无 panic/assert；
运行时布局/交互探针确认目标掩码（2/4）、Home/Analytics 卡片均在
1024×600 与 800×480 屏幕内、场景/温度/boost subjects 通过回调与控件正确
更新、Analytics/Home 页面切换正常。现场视觉/触摸确认仍需人工进行。

## 版本与使用边界

- **输入与版本**：支持 LVGL Pro 工程/导出目录（`project.xml` + 生成 C）、仅
  XML 的源工程（调用 `@lvgl/lvglpro` CLI，需登录/token），以及遵循
  `<name>_init(const char *)` / `<screen>_create(void)` 约定的通用 LVGL C
  导出目录。工具系列 2.0 ≤ 版本 < 3.0（已导出 C 验证）；工程 LVGL 须为
  **9.4 或 9.5**，拒绝 9.6；显示格式须为 16 位（`rgb565`）。
- **分辨率**：按 `project.xml` 多目标匹配板卡分辨率（如 `p4` 1024×600、
  `s31` 800×480）；不重写生成 C 坐标/字体/图片，需要其他分辨率时应在
  LVGL Pro 中添加目标后重新导出；较小画布只能按 `auto`/`center` 居中，
  需要缩放的不匹配会报错。
- **资源与运行时**：文件型资源（`<file>` 图像、`as_file="true"` 字体、
  `<freetype>`）不支持，需改为编译数据资源（`<data>`、`as_file="false"`）；
  UI 与资源静态编译进固件并接管显示，无文件系统资源加载或动态加载器。
  超出 flash 容量需裁剪资源或调整分区；声明式 `gui_bindings.json` 不用于
  LVGL Pro，交互使用原生 XML subjects/events 与用户 C 回调。
- **仓库与验证**：`lvglpro_project/` 是保留的手写原生 LVGL C 演示工程（非
  Editor 原始导出）；真实 LVGL Pro 工程通过脚本路径参数/`--project` 传入，
  转换生成目录在本地 `.gitignore` 中不提交。已在 P4X/S31 验证随附 demo；
  其他工程请按 `--check` → 构建 → 真机烧录/启动 → 人工视觉/触摸顺序验证；
  现场视觉/触摸确认仍需人工进行。

## 生成文件与清理

每次运行生成 `lvglpro_ui/`、`main/`、`host_common/`、根 `CMakeLists.txt`、`idf_ext.py`、
`partitions_16m.csv` 与 `pytest_lvglpro_launcher.py`（已由 `.gitignore`
忽略）。清理：

```bash
python3 -m brookesia_gui_import --tool lvglpro --clean
```

更多选项（板级 profile、自定义 LCD 驱动、配置/脚手架、预检、资源、缓存、
插件）见 [`tools/gui_import/README_CN.md`](../../../tools/gui_import/README_CN.md)。
