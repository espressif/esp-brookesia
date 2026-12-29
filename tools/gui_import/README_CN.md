# brookesia-gui-import

* [English](./README.md)

把 SquareLine Studio、NXP GUI Guider、LVGL Pro 工程（或通用 LVGL C 导出
目录）转换为原生 LVGL C 代码的 UI Launcher，接管显示并运行在
**ESP-Brookesia** 上。一条命令完成无头导出、兼容性/版本校验、可选分辨率
转换、宿主工程生成、构建、芯片校验与烧录，支持 ESP32-P4X/P4 Function-EV、
ESP32-S31-Korvo-1 以及自定义屏幕/板级 profile。

```bash
./squareline.sh          # examples/gui/squareline_launcher 内
./lvglpro.sh             # examples/gui/lvglpro_launcher 内
# SquareLine 示例提交可编辑的 SquareLine Studio 源工程（squareline_project/）；
# 导出的 C/H 与转换产物仅在本地生成并被 git 忽略。
# NXP GUI Guider 不设独立示例：本地导出（NXP Proprietary，不提交）后
# 通过 --init 或 --example-dir 使用（详见下方 GUI Guider 流程）。
# 通用 CLI（从工程/导出路径或当前目录自动识别工具）：
python3 -m brookesia_gui_import --project path/to/project --build --flash
python3 -m pip install -e tools/gui_import   # 可选：提供 brookesia-gui-import 命令
```

## 方案使用流程

适用于把任意符合兼容性要求的 SquareLine Studio、NXP GUI Guider 或 LVGL Pro
工程转换为可在 ESP-Brookesia 上独立运行的原生 LVGL UI Launcher 工程。
SquareLine 示例提交可编辑的 SquareLine Studio 源工程（`squareline_project/`，
LVGL 9.5/16 位），通过 `./squareline.sh` 在本地导出生成 C/H 后构建，不提交导出
源码；LVGL Pro 示例保留手写 demo 工程 `lvglpro_project/`。NXP GUI Guider 不设
独立示例目录，也不提交 NXP Proprietary 导出源码；请把导出留在仓库外本地目录，
通过 `--example-dir`（或 `--init`）使用，详见下方 GUI Guider 流程。转换生成的
`*_ui/`、`main/`、`host_common/` 和构建目录都不纳入提交（由 `.gitignore` 忽略）。

1. **准备设计工程或导出目录**
   - 在 SquareLine Studio / GUI Guider / LVGL Pro Editor 中完成设计并导出 LVGL C
     源码（SquareLine `ui/`；GUI Guider `generated/` + `custom/`；LVGL Pro 工程/
     导出目录），或保留可直接无头导出的源工程（`.spj`、`.guiguider`、
     `project.xml`）。
   - SquareLine 示例随附可编辑的源工程
     `examples/gui/squareline_launcher/squareline_project/`，可直接转换（生成的
     `ui/` C/H 留在本地）；GUI Guider 需本地导出 `generated/` + `custom/`（例如
     `~/guider_exports/export_1024x600`，不要提交）；LVGL Pro 示例随附手写
     `lvglpro_project/`。
2. **选择入口**
   - 快速试用随附示例：进入 `examples/gui/squareline_launcher` 或
     `examples/gui/lvglpro_launcher`，使用默认目录或直接
     `./squareline.sh /path/to/ui`、`./lvglpro.sh /path/to/project`。GUI Guider
     没有随附示例，使用 `--init` 或 `--example-dir`（见下方流程）。
   - 对新工程/仓库外工程，推荐用 `--init` 生成独立通用 Launcher 示例（自带
     `launcher.sh`、`gui_import.json`、绑定文件和 `repo_root`），无需修改仓库示例
     脚本，支持全部三种后端：

     ```bash
     python3 -m brookesia_gui_import --init ~/my_launcher \
         --project /path/to/project-or-export \
         --board esp32_p4x_function_ev
     cd ~/my_launcher && ./launcher.sh --check
     ```

   - 直接调用 CLI（在仓库根先 `pip install -e tools/gui_import`，或设置
     `PYTHONPATH=$PWD/tools/gui_import/src`）：

     ```bash
     python3 -m brookesia_gui_import --tool auto /path/to/project-or-export \
         --board esp32_p4x_function_ev --apply-kconfig --build --flash /dev/ttyACM0
     ```

     GUI Guider 需加 `--tool guider --example-dir ~/guider_work`（或使用上面的
     `--init`），因为该后端没有默认示例目录；SquareLine 默认使用随附示例，
     自定义工作区可传 `--example-dir` 或使用 `--init`。
3. **预检**：先运行 `--check`（或 `./launcher.sh --check`）校验工具/版本/LVGL/
   色深/分辨率/资源/依赖，不写入文件也不构建。
4. **导入与生成**：去掉 `--check` 后，工具按需无头导出、导入 LVGL C、审计并更新
   Kconfig、生成独立 ESP-IDF Launcher 宿主工程；分辨率用 `--resolution-policy`，
   首页用 `--home-screen`，事件/数据绑定用 `--bindings` 或 `gui_bindings.json`。
5. **构建与烧录**：`--build` 编译并输出 app/factory 分区余量；`--flash [port]`
   在芯片/版本校验后烧录。首次接入建议先 `NO_FLASH=1` 或仅构建确认再烧录。
   若首次接管保留了既有 `build-<board>` 目录，IDF 会改用独立的
   `build-<board>-import` 目录，不复用用户目录；末尾打印的手动构建提示也复用
   同一构建目录。
6. **清理**：`--clean` 删除生成的宿主工程、UI 导入目录、构建目录及
   `sdkconfig*`，保留本地导出目录、源工程、包装脚本和用户自定义组件（仅删除
   生成的 `components/gen_bmgr_codes`）。只接受带忽略文件 `.brookesia-gui-import`
   标记的生成工作区/脚手架，或仓库登记的精确示例目录；任意 `launcher.sh`/包装
   脚本不能作为归属证明。首次接管时命中清理模式（如 `sdkconfig.old`、`build-*`）
   的既有根目录条目会记录在标记中并由 `--clean` 保留。GUI Guider 需显式传
   `--example-dir`（或使用脚手架内的
   `./launcher.sh --clean`），SquareLine 默认使用随附示例。

## 版本兼容矩阵

仓库运行时为 **LVGL 9.5.0**（`examples/system/super/dependencies.lock`）。
导出的设计文件必须来自受支持的设计工具系列、匹配 LVGL 版本且为 16 位色深
（`LV_COLOR_DEPTH=16`）。不匹配会在预检/导入阶段明确报错；仅实验时可用
`--allow-version-mismatch` 跳过，或用 `--expect-lvgl <major.minor>` 额外接受指定
LVGL minor 作为有意选择的运行时变体。

| 设计工具 | 已验证版本 | 支持系列 | 工程/导出 LVGL | 色深 | 入口 |
| --- | --- | --- | --- | --- | --- |
| SquareLine Studio | 1.6.3 | 1.5.0 ≤ 版本 < 1.7.0 | 工程 **9.2.2 或 9.5**；`ui.c` 头 **9.1（legacy 导出）、9.2.2 或 9.5**（1.6.3 导出的 LVGL 9 API 在运行时 9.5 上编译运行） | 16 位（`info.depth=1`） | `ui_init()` / `phone_app_squareline_ui_init()`（legacy 导出） |
| NXP GUI Guider | 2.1.0-GA | 2.1.0 ≤ 版本 < 2.2.0 | 工程 **9.4.x 或 9.5**（Smart Clock 为 9.4.0；生成 LVGL 9 API 在运行时 9.5 上运行）；生成头须为 2.1.x | 16 位（`colorDepth=16`） | `setup_ui()` + `custom_init()` |
| LVGL Pro（Editor/CLI） | CLI 2.2.1；已导出 C 验证 | 2.0 ≤ 版本 < 3.0 | 工程 **9.4.x 或 9.5**（9.5 已验证；**拒绝 9.6**，其 subject API 已变化） | 16 位（`display color_format="rgb565"`） | `<project>_init("")` + `<screen>_create()` |
| `lv_font_conv` | 1.5.3 | `LV_FONT_CONV`、PATH、全局 node_modules、缓存/按需从 GUI Guider 2.1 `app.asar` 提取 | — | — | SquareLine 自定义 `.fcfg` 字体再生成 |

校验节点：

- **预检（每次自动执行，`--check` 仅检查后退出）**：设计工具可用性与检测版本、
  工程工具版本、LVGL 版本、色深、分辨率计划、导出目录画布检测、自定义字体
  `.fcfg`/`lv_font_conv`/Pillow 可用性。导出目录若编码了色深也会校验
  （SquareLine `ui.c` 的 `#if LV_COLOR_DEPTH != N` 保护、GUI Guider 的
  `lv_conf.h`）。
- **导入**：SquareLine 再次校验 `ui.c` 头中的工具版本、LVGL 版本与色深保护；
  GUI Guider 校验生成头版本 2.1.x、LVGL 9 API（拒绝 LVGL 8.x API 导出），并在
  存在 `lv_conf.h` 时校验色深。
- **LVGL Pro / 通用 LVGL C**：校验 `project.xml` 的 `lvgl_version`、display
  `color_format`、按板卡显示匹配目标以及生成 C 是否存在；文件型资源
  （`<file>` 图像、`as_file="true"` 字体、`<freetype>`）会明确拒绝并提示改用
  编译数据资源。无 `project.xml` 的通用 LVGL C 导出目录按原样导入并提示
  版本/色深/画布未声明。
- `--list-versions` 输出兼容矩阵；`--list-boards` 输出板卡/显示 profile。

## 支持的板卡与自定义屏幕

| 板级 profile | 芯片/版本 | 有效屏幕 | 状态 |
| --- | --- | --- | --- |
| `esp32_p4x_function_ev` | ESP32-P4 rev ≥ 3 | 1024×600 | 实板验证 |
| `esp32_p4_function_ev` | ESP32-P4 rev < 3 | 1024×600 | 已支持 profile |
| `esp32_s31_korvo1` | ESP32-S31 | 800×480 | 实板验证 |
| `esp32_s3_korvo2_v3` / `esp_box_3` | ESP32-S3 | 320×240 | profile，未实板验证 |
| `esp_mosaico_v1_0` / `v1_2` | ESP32-S31 | 480×480 | profile，未实板验证 |
| JSON profile / 板目录 | 任意受支持 ESP-IDF target | `display.width/height` + `rotation` | 扩展接口 |

自动选板按检测到的芯片**及版本号**匹配 profile 的
`min_chip_revision`/`max_chip_revision`。自定义板卡和其他 LCD 驱动采用标准
ESP Board Manager 板目录（`board_info.yaml`、`board_devices.yaml` 声明 panel
芯片和 `espressif/esp_lcd_*` 依赖、`board_peripherals.yaml`、
`sdkconfig.defaults.board`、可选 `setup_device.c`），通过 JSON profile 选择：

```json
{
  "name": "my_panel_board",
  "target": "esp32p4",
  "chip": "ESP32-P4",
  "min_idf": [6, 0],
  "display": {"width": 1024, "height": 600, "rotation": 0, "color_depth": 16},
  "chip_revision": {"min": 3},
  "board_dir": "./my_panel_board",
  "sdkconfig_defaults": ["CONFIG_MY_PANEL_DRIVER=y"],
  "partitions": {"factory": "15400K", "littlefs_data": "520K"},
  "description": "自定义 panel 驱动板卡"
}
```

- `--board-profile profile.json` 或 `--board path/to/profile.json|board_dir`
  选择；随附包装脚本/脚手架可用 `BOARD=path/to/profile.json ./squareline.sh`
  / `./lvglpro.sh` 或 `BOARD=... ./launcher.sh`。
- `board_dir` 传给 `idf.py gen-bmgr-config -b <dir>`；`boards_dir` 使用
  `-c <root> -b <name>`。`display.rotation` 90/270 交换有效 UI 分辨率（驱动需
  应用相同旋转）。profile `display` 与 `board_dir/sdkconfig.defaults.board`
  不一致会打印警告并以 profile 为准。
- `sdkconfig_defaults` 写入示例 `sdkconfig.defaults` 托管区块；`partitions`
  覆盖分区模板。Python 插件可调用 `register_board(BoardSpec(...))`。

## 方案使用边界

以下边界由预检/导入明确校验；超出范围时先修正工程或导出方式，再重新运行：

- **工具与格式兼容性**：内建后端只覆盖上表版本矩阵（SquareLine 1.5.0–1.6.x +
  工程 LVGL 9.2.2/9.5、导出头 LVGL 9.1（legacy）/9.2/9.5 + 16 位；
  GUI Guider 2.1.x + LVGL 9.4/9.5 + 16 位并拒绝 LVGL 8 API；LVGL Pro 2.x +
  LVGL 9.4/9.5 + 16 位并拒绝 9.6）。其他 GUI 工具
  需通过 `--plugin` 注册 `HostSpec` 后端；无 XML 元数据的通用 LVGL C 目录必须
  遵循 `<name>_init(const char *)`/`<screen>_create(void)` 等导出约定。
  `--allow-version-mismatch` 仅用于实验，不代表兼容性验证通过。
- **导出环境**：SquareLine 无头导出需要本机 SquareLine 可执行文件
  （`SQUARELINE_STUDIO_BIN`/PATH/桌面入口/Downloads）；GUI Guider 无头导出仅
  Linux + 已安装 GUI Guider + Node；LVGL Pro 已有生成 C 时无需 CLI，仅 XML
  源工程需要 `@lvgl/lvglpro` CLI 登录或 `LVGLPRO_CLI_TOKEN`。无法无头导出时，
  在 GUI 工具中手工导出目录并传给 `--project`/脚本同样可用。
- **分辨率与画布**：源工程可按 `auto`/`fill`/`center`/`error` 缩放或居中
  （SquareLine 需 Pillow 处理 PNG、`lv_font_conv` 处理 `.fcfg` 自定义字体；
  GUI Guider 需源 PNG）；已导出的 C 目录不能安全改写坐标/字体/图片，分辨率
  不匹配时需重新导出、改传源工程或显式 `center`。LVGL Pro 不重写 C，按
  `project.xml` 多目标匹配板卡分辨率；文件型资源（`<file>`、`as_file="true"`、
  `<freetype>`）会被拒绝。
- **板卡与构建环境**：内置板卡列表见上表，只有已标“实板验证”的 P4X/S31 组合
  做过真机启动/烧录记录；其他 profile、自定义板卡目录和自定义 LCD 驱动需要
  自备 ESP Board Manager 配置/驱动并自行验证。构建依赖 ESP-IDF（各 target 有
  最低版本要求）、Node/Pillow/`lv_font_conv`（按功能启用）；串口自动探测要求
  可见且唯一可识别板卡，否则显式传 `BOARD`/`PORT`；烧录前强制校验芯片与版本。
- **运行与资源限制**：生成的 Launcher 接管显示并静态编译 UI 与字体/图片资源，
  不提供桌面环境、动态加载器或文件系统资源路径；GUI Guider 后端默认带
  `factory=15400K`/`littlefs_data=520K` 分区覆盖（面向大资源导出），可在板级
  profile 的 `partitions` 覆盖；资源过大时需要裁剪或使用更大 flash 布局。业务
  回调需在生成位置实现：SquareLine `squareline_ui/ui_events.c`、GUI Guider
  `custom/custom.c`、LVGL Pro 用户 C/XML subjects/events；声明式
  `gui_bindings.json` 不用于 LVGL Pro。
- **仓库与验证边界**：SquareLine 示例只提交可编辑的 SquareLine Studio 源工程
  `squareline_project/`（不提交导出/生成的 C/H），包装脚本通过本机 SquareLine
  Studio 在本地导出；NXP GUI Guider 不设独立示例目录，也不提交 NXP Proprietary
  生成文件，导出放在仓库外本地目录（`--example-dir` 或 `--init` 脚手架）；
  LVGL Pro 示例保留手写的 `lvglpro_project/` 演示工程。所有示例都不提交转换生成
  的宿主工程。CI 集成测试不调用专有 GUI 工具（SquareLine 与 GUI Guider 均使用
  临时合成最小导出）。实际新工程请按“`--check` → `NO_FLASH=1` 构建 →
  真机烧录/启动 → 人工视觉/触摸确认”的顺序验收；真机验证不能仅用编译通过替代。

## 分辨率适配

共享 `resolution.py` 按所选板级 profile 的实际分辨率转换设计画布
（`--resolution-policy`）：

| 策略 | 行为 |
| --- | --- |
| `auto`（默认） | 宽高比差异 ≤5% 时缩放（Smart Clock 800×480 → P4 1024×600）；宽高比差异更大但画布比目标大时缩小适配（如 800×480 用于 320×240 S3）；较小且不匹配的画布保持原样居中（240×320 Smart Gadget 在 P4/S31 上）。 |
| `fill` | 总是缩放到目标分辨率（可能拉伸宽高比）。 |
| `center` | 不缩放；GUI Guider、SquareLine 导出 C（画布尺寸明确时）与 LVGL Pro 运行时 `gui_import_fit_screen()` 居中并加黑边。 |
| `error` | 任何不匹配都报错。 |

- GUI Guider 缩放改写 `.guiguider` 几何/样式/字体/动画，并由后端按缩放后控件
  尺寸重采样源 PNG；工程导出无论分辨率是否一致都会把 `ARGB8888` 图像配置归一化
  为 `RGB565A8`（Alpha 不变，图像体积减少约 25%，适配 16 位色面板；直接导入的
  已导出 C 目录保留原图像格式）。
- SquareLine 缩放改写 `.spj`、`.ecomp` 组件模型和 `.sll` 画布尺寸，把内置
  `montserrat_N` 字号吸附到可用 LVGL 字号，通过 `lv_font_conv` 重新生成自定义
  `.fcfg` 字体，并缩放 PNG 资源（需要 Pillow）。
- LVGL Pro 工程不做 C 缩放：按板卡分辨率匹配 `project.xml` 多目标并通过
  `<project>_set_target(...)` 运行时选择目标；较小画布可用 `auto`/`center`
  居中，需要缩放的尺寸不匹配会报错并提示添加/选择匹配目标分辨率。

## 预检、资源、缓存与构建报告

- **已导出目录**：GUI Guider 与 SquareLine 导出 C 会从屏幕初始化代码解析画布
  尺寸；与目标屏不一致且需要缩放时预检报错，提示改传源 `.guiguider`/`.spj`
  工程（较小画布也可用 `--resolution-policy center`）；比目标屏更大的画布始终
  拒绝。画布无法识别时，`--resolution-policy error`/`fill` 会报错并提示从源工程
  导出或按目标分辨率重新导出，`auto`/`center` 则提示按原导出布局导入。居中注入
  仅作用于屏幕初始化函数内真实的可确认独立无条件尺寸语句（忽略注释、字符串和
  其他函数）；条件或非独立画布尺寸会在导入阶段明确拒绝，不生成无效 C。LVGL Pro
  导出使用 `project.xml` 目标；无元数据的通用
  LVGL C 目录按原样导入。
- **资源估算/分区**：导入后估算图片/字体字节数、体积最大的 5 个资源源文件，
  仅当估算超过当前下界时从 `littlefs_data` 划空间扩大 factory（littlefs 最小
  128K，16MB 布局安全总和 15920K），不缩小已验证默认布局；显式 `partitions`
  仍优先。链接后输出实际 app `.bin` 与 factory 分区及余量，超出时明确报错。
- **缓存**：成功导出结果和 GUI Guider 解包运行时缓存在
  `~/.cache/brookesia-gui-import`，键包含工程内容哈希 + 目标分辨率/策略 +
  工具签名 + 缓存 schema 版本，任一变化即失效。可用
  `BROOKESIA_GUI_IMPORT_CACHE_DIR` 改路径，`BROOKESIA_GUI_IMPORT_NO_CACHE=1`
  或 `--no-cache` 禁用。
- **`--check`**：仅预检不写入/不构建。
- **`--list-boards`、`--list-plugins`、`--list-versions`**：发现/矩阵输出。
- 生成工程会复制 `host_common/` 宿主公共胶水到工程内；生成的 `pytest_<tool>_launcher.py` 按当前 `--board` 写入 `target`/`env` 与测试名（P4X、S31 或自定义板卡）。

## CLI 参考

```bash
python3 -m brookesia_gui_import [--tool auto|squareline|guider|lvglpro] [path] ...
```

| 选项 | 用途 |
| --- | --- |
| `--tool` | 后端；默认 `auto`，根据工程/导出路径或示例 cwd 自动识别（SquareLine `.spj`/工程/`ui.c`；Guider `.guiguider`/工程/`generated/gui_guider.h`/`gui_guider.h`；LVGL Pro `project.xml`/`file_list_gen.cmake`/`*_gen.h`）。 |
| `--project`、位置参数 | 设计源工程（自动无头导出）**或**已导出目录（仅导入）：SquareLine `.spj` 文件/目录、GUI Guider `.guiguider` 文件/目录、LVGL Pro `project.xml`/目录；`--spj` 为 SquareLine 兼容别名。 |
| `--board`、`--board-profile`、`--idf-target` | 板名、JSON profile、板目录或显式 IDF target。 |
| `--resolution-policy` | `auto`/`fill`/`center`/`error`。 |
| `--check`、`--list-boards`、`--list-plugins`、`--list-versions` | 预检与列表。 |
| `--apply-kconfig`、`--build`、`--flash [port]` | 追加审计的 `LV_USE_*`/`LV_FONT_*` 使能、构建、芯片校验并烧录（裸 `--flash` 自动探测串口）。 |
| `--home-screen`、`--expect-lvgl`、`--allow-version-mismatch` | 后端覆盖/版本兼容逃逸口。 |
| `--config FILE` | 统一工程配置（`gui_import.json`/`.yaml`）：tool、project、board、分辨率策略、build/flash 标志、bindings、plugins。 |
| `--bindings FILE` | 声明式事件/数据绑定 JSON/YAML（或自动发现示例目录的 `gui_bindings.json`）。 |
| `--init DIR` | 基于 `--project` 在 `DIR` 创建通用 Launcher 脚手架（复制工程、生成配置/绑定/启动脚本/钩子/README；复制 `--board-profile` 及其相对 `board_dir`/`boards_dir`，并写入 `--idf-target`）。 |
| `--plugin`、`--no-cache`、`--clean` | 扩展、缓存控制、清理。 |
| `--example-dir DIR` | 显式示例/工作目录；GUI Guider 无随附示例，除非 `--config`/`--init` 提供否则必须传入；SquareLine 默认使用随附示例。 |

板卡/串口探测：给定 `PORT` 时按该口芯片/版本选板；给定 `BOARD` 无 `PORT` 时
按芯片族找唯一串口；都未给时扫描串口并要求唯一可识别板卡。烧录前强制芯片及
版本校验，阻止错板或 P4 rev<3 与 P4X profile 不匹配。

## 声明式绑定（无需手写胶水 C）

在示例目录放置 `gui_bindings.json`（或 `--bindings file`，或在
`gui_import.json` 中引用）。导入时工具将控件/屏幕名解析到生成 LVGL C 符号，
写出 `main/gui_bindings.c/.h`；共享宿主在 `GUI_UI_INIT()` 后于 LVGL 锁内调用
`gui_bindings_init()`。常见交互无需逐工程手写 C 胶水代码。

```json
{
  "events": [
    {"widget": "guider_ui.MainScr.btn_Home", "event": "clicked",
     "actions": [{"action": "screen_load", "screen": "ClockScr",
                  "animation": "FADE_ON"}]},
    {"widget": "ui_btn_Backlight", "event": "value_changed",
     "actions": [{"action": "hook", "name": "backlight",
                  "value_from": "target_value"}]}
  ],
  "data": [
    {"widget": "guider_ui.MainScr.label_Clock", "source": "time",
     "format": "%H:%M", "interval_ms": 1000},
    {"widget": "ui_Date", "source": "date", "format": "%d %b %Y"}
  ]
}
```

- 控件名：SquareLine `ui_<name>`/`cui_<name>`（前缀可省略）；GUI Guider
  `guider_ui.<Screen>.<field>`、`<Screen>.<field>` 或唯一字段名。
- 事件：常用 LVGL 事件（`clicked`、`pressed`、`released`、`value_changed`、
  `long_pressed`、`screen_loaded` 等或显式 `LV_EVENT_*`）。
- 事件动作：`screen_load`（SquareLine `lv_screen_load*`；GUI Guider 通过
  `gg_load_screen_animation` + `setup_<Screen>` 支持懒创建屏幕，可选
  `animation`）、`set_text`、`set_visible`、`set_checked`、`set_value`
  （`slider`/`bar`/`arc`，可显式 `widget_type`）、`call`（可选弱符号开发者
  函数）、`hook`（`name`、`value` 或 `value_from: "target_value"`）。
- 数据绑定：`source` 为 `time`、`date`（`strftime` 格式，使用系统时间）或
  `hook`（由 `brookesia_gui_binding_value(name)` 返回整数并按整数/`%%` 格式
  输出）。当前仅支持 label 的 `text` 属性。
- GUI Guider 绑定跟随懒创建屏幕的创建/销毁：屏幕创建完成后、切换/动画触发前
  注册回调，屏幕加载时刷新数据，定时更新遇到空控件指针会跳过，屏幕销毁时清空
  控件指针，重建后自动重新绑定。
- 服务钩子提供弱默认实现；可在示例根目录可选的 `gui_bindings_user.c` 中一次
  实现（存在时自动编译）：
  `void brookesia_gui_binding_action(const char *name, int value, const char *text);`
  与 `int brookesia_gui_binding_value(const char *name);`。

```c
/* gui_bindings_user.c（可选，存在时自动编译） */
#include "gui_bindings.h"
void brookesia_gui_binding_action(const char *name, int value, const char *text)
{
    if (strcmp(name, "backlight") == 0) { /* 调用产品显示服务 */ }
}
int brookesia_gui_binding_value(const char *name)
{
    if (strcmp(name, "battery") == 0) { return 85; }
    return 0;
}
```

## 脚手架与统一工程配置（`--init`）

无需手工复制脚本/文件即可创建完整通用 Launcher 示例（三种后端均支持；在仓库
外用 `REPO_ROOT`/`BROOKESIA_REPO_ROOT` 指向仓库即可）：

```bash
python3 -m brookesia_gui_import --init examples/gui/my_clock \
    --project path/to/designer_project \
    --tool auto --board esp32_p4x_function_ev \
    --bindings my_bindings.json
```

生成目录：

```
my_clock/
  gui_import.json        # 统一配置：tool、project、board、策略、build/flash、bindings
  gui_bindings.json      # 声明式绑定（可编辑）
  gui_bindings_user.c    # 可选强服务钩子（可编辑）
  launcher.sh            # 可执行通用包装脚本
  project/               # 复制的设计源工程/导出（GUI Guider 会丢弃 generated/ 与 platform/）
  README.md
  .gitignore
```

`--init` 会把自定义 `--board-profile`/`--board <路径>` 复制为
`board_profile.json` 或 `board/`（同时复制其相对 `board_dir`/`boards_dir` 目录），
并把 `--idf-target` 写入 `gui_import.json`。

`gui_import.json` 字段：`tool`、`project`、`board`/`board_profile`、
`resolution_policy`、`apply_kconfig`、`build`、`flash`、`bindings`，可选
`plugins`、`no_cache`、`expect_lvgl`、`idf_target`、`example_dir`、`repo_root`；
相对路径按配置文件所在目录解析；未传 `--config` 时会自动发现当前目录下的
配置文件。`--init` 会写入相对/绝对 `repo_root`，生成的 `launcher.sh` 优先用
`REPO_ROOT` 环境变量，其次读取 `gui_import.json` 的 `repo_root`，最后才尝试
`git rev-parse`，因此在仓库外运行不再必须手工导出环境变量。
命令行参数覆盖配置值：

```bash
./launcher.sh --check                  # 仅预检
./launcher.sh                          # 导出/导入 + 构建（flash 由配置决定）
./launcher.sh --flash                  # 构建 + 自动探测串口 + 烧录
./launcher.sh --board esp32_s31_korvo1 --flash /dev/ttyUSB0
```

`launcher.sh` 执行 `python3 -m brookesia_gui_import --config gui_import.json
--example-dir . "$@"`。`main/idf_component.yml` 的 override 路径和
`main/CMakeLists.txt` 的 common 目录会按示例实际位置重写为相对路径，示例不再
依赖固定仓库深度。

## 架构

```
设计工程 ──导出──▶ LVGL C 树 ──导入/审计──▶ 宿主工程 ──构建/烧录──▶ 设备
 (兼容性校验)      (分辨率)      (骨架/板型)
```

| 层 | 模块 | 职责 |
| --- | --- | --- |
| 兼容性 | `compat.py` | 集中的设计工具/LVGL/色深兼容矩阵与版本校验。 |
| 后端 | `squareline.py`、`guider.py`、`guider_export.py`、`lvglpro.py` | 工具定位/导出、首页探测、include 归一化、索引图转码、`gui_home.h`（`GUI_UI_INIT()`+启动日志行）。 |
| 分辨率 | `resolution.py`、`font_conv.py` | 共享画布→显示策略、GUI Guider/SquareLine 缩放、自定义字体再生成。 |
| 审计 | `audit.py` | include/索引图机械修正、LVGL 9 widget/布局/字体审计 → `sdkconfig.defaults` 使能、UI 资源字节估算与最大资源明细。 |
| 宿主/板型 | `skeleton.py`、`boards.py`、`templates/` | 从 `examples/system/super` 生成宿主工程并复制 `host_common/`（display/general services 宿主胶水）到生成工程内，`BoardSpec` profile、分区、IDF 芯片/版本校验、构建烧录。 |
| 扩展 | `pipeline.py`、`boards.py`、`cache.py` | `register_backend`/`register_board`、JSON profile、导出/运行时缓存。 |

宿主 App 对所有后端一致：启动通用 ESP-Brookesia 服务与显示，在 LVGL 锁内调用
`GUI_UI_INIT()`（接管式 UI Launcher）。导出 UI 的导航、屏幕、组件、动画原生
运行；开发者回调位于 `ui_events.c`（SquareLine）或 `custom/custom.c`（GUI Guider）。

## 后端说明

### SquareLine Studio

仓库提交可编辑的 SquareLine Studio 源工程
`examples/gui/squareline_launcher/squareline_project/`（`squareline_launcher.spj`，
Smart Gadget，编辑版本 1.5.4，工程 LVGL 9.5、16 位）及包装脚本/README。不提交
导出的 `.c/.h`：`./squareline.sh` 或 CLI 调用 SquareLine Studio batchmode
无头导出，在本地生成 `squareline_ui/` C/H 与宿主工程。

1. **在 SquareLine Studio 1.5.0–1.6.x 中设计**（已验证 1.6.3）：源工程
   LVGL **9.2.2 或 9.5**，导出 `ui.c` 头 **9.1/9.2.2/9.5**，**16 位**色深
   （`info.depth=1`）；可编辑 `squareline_project/squareline_launcher.spj`，
   也可传入其他 `.spj` 或已导出的 `ui/` 目录。入口自动识别 `ui_init()`；
   `--home-screen` 可覆盖首页推导，并在加载前按需初始化 Temporary/非常驻目标屏。
2. **通过随附包装脚本转换**：

   ```bash
   cd examples/gui/squareline_launcher
   ./squareline.sh                            # .spj -> 本地 C/H -> 构建并烧录
   NO_FLASH=1 ./squareline.sh                 # 只转换/生成并构建
   ./squareline.sh path/to/project.spj        # 其他源工程
   ./squareline.sh path/to/exported/ui        # 已导出的 C/H 目录
   ```

   脚本通过共享流水线执行：通过本机 `SQUARELINE_STUDIO_BIN` / PATH / 桌面入口 /
   Downloads glob 定位 SquareLine Studio 并 `-batchmode` 无头导出 →
   `squareline_ui/` C/H（include 归一化、I1/I8 转 RGB565A8、首页/控件/字体审计）
   → 宿主工程；生成的 C/H 仅留在本地并被 git 忽略。无 SquareLine 可执行文件时
   请手工导出并传入 `ui/` 目录。
3. **仅生成 C/H（不构建）**：

   ```bash
   python3 -m brookesia_gui_import --tool squareline \
       --example-dir examples/gui/squareline_launcher \
       examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj \
       --apply-kconfig
   ```

   随附示例是 `--tool squareline` 的默认示例目录；自定义工作区可传
   `--example-dir` 或使用 `--init`。
4. **分辨率/运行时注意**：
   - 源工程画布 240×320，在 P4/S31 上按默认 `auto` 保持原尺寸居中；从 `.spj`
     缩放使用 `--resolution-policy auto|fill`（PNG 缩放需要 Pillow；自定义
     `.fcfg` 字体需要源字体 + `lv_font_conv`，可复用 GUI Guider 2.1 内置副本），
     或使用 `--resolution-policy center`；已导出的 C 目录不编码画布信息且按原样
     导入；
   - 索引图 I1/I8 转码 RGB565A8；正常启动日志为 `SquareLine UI started`；
     SquareLine "Call function" 回调写在生成的 `squareline_ui/ui_events.c`；
     UI/字体/图片静态编译并接管显示（无文件系统资源加载）；素材过大需裁剪或
     调整分区。

技术说明：

- `.spj` schema 以 1.6.3 验证；无头 `-batchmode` 导出通过
  `SQUARELINE_STUDIO_BIN`/PATH/桌面入口/Downloads glob。
- 自定义字体需 `.fcfg` 源文件和 `lv_font_conv`（可复用 GUI Guider 2.1 内置副本）。

### NXP GUI Guider

GUI Guider 不设独立示例目录：生成文件带 `NXP Proprietary` 版权/许可头，不进入
仓库。请用共享导入流水线配合本地导出或源工程操作：

1. **在 GUI Guider 2.1.x 中设计并导出**（已验证 2.1.0-GA）：工程/导出使用
   LVGL **9.4.x 或 9.5**、**16 位**色深；画布匹配目标显示（P4X 为 `1024×600`，
   S31 为 `800×480`）。执行 `Tool > Export Code`，把 `generated/` + `custom/`
   保存在仓库外本地目录，例如 `~/guider_exports/export_1024x600`（不要提交）。
2. **生成独立工作区并运行（推荐）**：

   ```bash
   python3 -m brookesia_gui_import --init ~/my_guider_launcher \
       --tool guider \
       --project ~/guider_exports/export_1024x600 \
       --board esp32_p4x_function_ev
   cd ~/my_guider_launcher
   ./launcher.sh --check
   ./launcher.sh
   ./launcher.sh --flash /dev/ttyACM0
   ```

3. **或直接用 CLI 指定工作目录**：

   ```bash
   python3 -m brookesia_gui_import --tool guider \
       --example-dir ~/guider_work \
       --project ~/guider_exports/export_1024x600 \
       --board esp32_p4x_function_ev --apply-kconfig --build --flash /dev/ttyACM0
   ```

   必须传 `--example-dir` 或使用 `--init`；该后端没有注册默认示例目录，两者
   都未提供时会明确报错退出。已导出的目录也可用位置参数代替 `--project`。
4. **分辨率/无头导出注意**：
   - 已导出的 C 不能自动缩放；按目标分辨率重新导出、传入 `.guiguider` 源工程
     配合 `--resolution-policy auto|fill`（需要源 PNG），或对能放下的较小画布使用
     `--resolution-policy center`；
   - 无头工程导出仅支持 Linux 且需要已安装 GUI Guider 2.1 + Node.js：把
     `.guiguider` 工程文件或目录传给 `--project`，工具会在临时副本上调用 GUI
     Guider 自带生成器；未安装 IDE 时请手工 `Tool > Export Code` 后传入导出目录；
   - 启动日志为 `GUI Guider UI started`；工程回调写在 `custom/custom.c`；
     后端默认分区 `factory=15400K` / `littlefs_data=520K`（可在板级 profile 的
     `partitions` 覆盖）。

技术说明：

- GUI Guider 2.1.0 无无头 CLI；`guider_export.py` 解出并运行已安装 IDE 的
  生成器（`/opt/GUIGuider/resources/app.asar`、`backend/uic/uic_generator.js`），
  用系统 Node 在临时副本执行，丢弃 `platform/`，使用直通 astyle（内置二进制
  需要更新 glibc）。
- 导出形态：`generated/`（`gui_guider.h`/`gg_utils.c`、`screens/gg_*.c`、
  `events/gg_event*.c`、`assets/...`）+ `custom/`；排除 `lv_conf.h`/`*.mk`
  仿真器产物。2.1 每屏事件在 `setup_ui()` 内注册；`gui_home.h` 依次调用
  `setup_ui(&guider_ui)`、`custom_init(&guider_ui)`；`main/gui_home.c` 定义
  `gg_ui_t guider_ui;`（`custom.c` 引用）。
- 注入 `gui_import_fit_screen()` 作为较小导出画布在大屏上居中的运行时兜底。
- 工程导出会把 `ARGB8888` 图像配置重写为 `RGB565A8`；`lv_conf.h` 不进入宿主
  构建，但存在时会用于色深校验。

### LVGL Pro Editor / 通用 LVGL C 导出

- 输入：LVGL Pro 工程目录（`project.xml`、`globals.xml`、screens/components/
  widgets 与已生成 `*_gen.c/h`），或遵循相同约定的通用 LVGL C 导出目录
  （`<name>_init(const char *asset_path)` 和/或 `<screen>_create(void)`）。
  已有生成 C 时直接导入，无需 CLI/license；仅 XML 源工程会调用已安装的
  `@lvgl/lvglpro` CLI（`LVGLPRO_BIN` 或 PATH，需 `lvglpro login` 或
  `LVGLPRO_CLI_TOKEN`）并缓存生成结果。
- 约定：调用 `<project>_init("")`；可用时按目标调用
  `<project>_set_target(...)`；若用户 init 未调用 `lv_screen_load(...)` 则
  自动加载首页（`<screen>_create()` 或 permanent screen 全局指针）；较小画布
  居中时注入 `gui_import_fit_screen()`；`--home-screen` 可覆盖首页。
- 复制 `screens/`、`components/`、`widgets/`（含自定义 C widget 与用户
  `<project>.c`），跳过 sim/build/tests 目录；归一化 `lvgl/lvgl.h` 与
  `lvgl/lvgl_private.h`；审计自动使能 `LV_USE_OBJ_NAME`、`LV_USE_OBSERVER`、
  `LV_USE_FLOAT`、`LV_USE_TRANSLATION`、`LV_USE_TINY_TTF` 及控件/布局。
- Online Share / <https://viewer.lvgl.io/> 工程同样是 `project.xml` +
  `globals.xml` 布局：下载目录后用 `--tool lvglpro` 传入（仅 XML 时调用
  CLI），或先在 Editor 中导出 C。
- LVGL Pro 不使用声明式 `gui_bindings.json`（使用原生 XML subjects/events
  和用户 C 回调）；文件型资源不支持——请用 `<data>`/`as_file="false"` 编译
  数据资源。

## 扩展接口

插件通过 `--plugin <file.py|模块>` 加载，可在模块导入时或 `register()` 中调用
`register_backend`/`register_board`：

```python
from brookesia_gui_import import BoardSpec, HostSpec, register_backend, register_board

def get_backend():
    return HostSpec(
        tool_name="my_tool", ui_dir_name="my_tool_ui",
        home_header_name="gui_home.h", init_macro="GUI_UI_INIT()",
        started_log="My Tool UI started", project_name="example_my_tool",
        pytest_name="pytest_my_tool.py", import_export=my_import_export,
        is_project=lambda p: (p / "project.mytool").exists(),
        export_project=my_export_project,   # 可选 contextmanager -> UI 目录
        preflight=my_preflight,            # 可选 dict(notes=[])
    )

def register():
    register_backend("my_tool", get_backend, "my_tool_launcher")
    register_board(BoardSpec(name="my_panel", target="esp32p4", chip="ESP32-P4",
                             min_idf=(6, 0), lcd_width=1024, lcd_height=600))
```

共享流水线提供板卡/IDF/芯片校验、骨架生成、审计、资源估算、分区、缓存、构建
烧录与版本校验；自定义后端只需实现
`import_export(source, dest, home_header, ...) -> info`（写含 `GUI_UI_INIT()`
和 `GUI_UI_STARTED_LOG` 的 `gui_home.h`）以及可选工程/导出回调。

## 验证、CI 与容器

- 单元测试：97 个，覆盖兼容性校验、分辨率策略、SquareLine/GUI Guider 缩放、
  LVGL Pro 工程/导出导入、通用 LVGL C 导出回退、目标/版本/色深门禁、CLI 导出
  集成、字体再生成集成、预检、画布检测、导入/导出色深校验、LVGL 9 widget/
  特性 Kconfig 审计、资源估算、分区、缓存键、板级 profile、插件、工具自动识别、
  声明式绑定与工程脚手架/配置解析。
- 集成回归：`test_integration.py` 使用临时合成的最小 SquareLine 与 GUI Guider
  导出及随附 LVGL Pro 工程跑 CLI 端到端导入、生成独立宿主工程并校验
  `host_common` 本地化、`override_path` 可解析、generic pytest 模板与
  `--clean`、SquareLine 默认示例解析、GUI Guider 缺工作区报错，以及仓库内
  SquareLine 源工程存在；同时验证三种后端在仓库外 `--init` 脚手架与
  `repo_root` 自动定位。仓库不提交导出 C/H 或转换生成的宿主工程。
- 命令：`python3 -m unittest discover -s tools/gui_import/tests -v`、
  `python3 -m flake8 --config=.flake8 tools/gui_import/src tools/gui_import/tests`。
- CI：`.gitlab/ci/pre/check.yml` 的 `check_gui_import` job 对
  `tools/gui_import/**` 或 `examples/gui/**` 变更运行测试 + flake8。
- 容器：`tools/gui_import/Dockerfile`（Python + Node + Pillow +
  `lv_font_conv`）。构建
  `docker build -t brookesia-gui-import -f tools/gui_import/Dockerfile .`；
  运行时挂载仓库到 `/work` 以及可选 `/opt/GUIGuider` / SquareLine，例如
  SquareLine（随附源工程，挂载本机 SquareLine Studio 二进制用于 `--check`/导出）：
  `docker run --rm -v "$PWD":/work -v "$HOME/Downloads/SquareLine_Studio_Linux_v1_6_3:/squareline:ro"
  -e SQUARELINE_STUDIO_BIN=/squareline/SquareLine_Studio.x86_64 brookesia-gui-import
  --check --tool squareline /work/examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj`。
  GUI Guider（本地导出单独挂载，且必须传 `--example-dir`）：
  `docker run --rm -v "$PWD":/work -v /opt/GUIGuider:/opt/GUIGuider:ro
  -v "$HOME/guider_exports:/guider:ro" brookesia-gui-import --check --tool guider
  --example-dir /tmp/guider_work /guider/export_1024x600`。
  镜像构建与 SquareLine/GUI Guider 的容器内 `--check` 已在本地验证。
- 实板验证：GUI Guider Smart Clock 2.1.0 导出源码（本地导出，不提交）在 P4
  （1024×600）与 S31（800×480）构建/烧录/启动日志干净（`GUI Guider UI started`，
  无 panic/assert）；源工程 `examples/gui/squareline_launcher/squareline_project/`
  经 SquareLine Studio 1.6.3 导出在 P4/S31 构建、烧录和启动干净（`SquareLine
  UI started`，无 panic/assert）；带自定义字体再生成的 SquareLine 缩放导出
  编译通过。脚手架 + 声明式绑定已完成端到端验证：
  三种后端生成的示例在仓库外
  （设置 `REPO_ROOT`）均构建通过；带事件 + 时间数据绑定的 GUI Guider 脚手架
  已烧录 P4 并启动干净；带绑定的 SquareLine 脚手架编译通过。
  LVGL Pro 导出：真实 metronome_ui 工程（LVGL 9.5，含自定义 C widget 与编译
  字体/图片）及随附 `examples/gui/lvglpro_launcher` 多目标工程（Aurora Home +
  Analytics 复杂双屏演示；手写原生 LVGL C 示例，非 LVGL Pro 原始导出工程）在
  P4X（1024×600）与 S31（800×480）构建、烧录并启动干净（输出 `LVGL Pro UI
  started`，无 panic/assert）；临时诊断定时器确认 P4/S31 目标掩码分别为 2/4、
  两页布局均适配 1024×600 与 800×480、亮度/温度/Fan boost/场景预设等控件与
  subjects 更新正常且页面切换正常。现场视觉/触摸确认仍需硬件现场进行。

## 开发

```bash
python3 -m unittest discover -s tools/gui_import/tests -v
python3 -m flake8 --config=.flake8 tools/gui_import/src tools/gui_import/tests
pre-commit run --all-files
```

## 排障

- **版本不匹配错误**：SquareLine 对齐 1.5.0–1.6.x + LVGL 9.2.2/9.5 工程（或
  9.1/9.2/9.5 导出头）与 16 位，GUI Guider 对齐 2.1.0-GA + LVGL 9.4/9.5 + 16 位，
  LVGL Pro 对齐 9.4/9.5 + 16 位后重新导出；实验可用 `--allow-version-mismatch`。
- **工具未找到**：设置 `SQUARELINE_STUDIO_BIN`、`GUIGUIDER_HOME`/安装
  `/opt/GUIGuider`、`NODE`/PATH；LVGL Pro 设置 `LVGLPRO_BIN`/PATH 并
  `lvglpro login` 或 `LVGLPRO_CLI_TOKEN`；备选手工 `Tool > Export Code` 后传导出目录。
- **自定义字体缩放失败**：提供 `.fcfg` 与源字体；安装 `lv_font_conv` 或
  GUI Guider 2.1（内置），或设置 `LV_FONT_CONV`；PNG 缩放需要 Pillow。
- **导出目录分辨率报错**：改传源工程 `--project` 按目标分辨率导出；较小画布
  可用 `--resolution-policy center`。
- **GUI Guider 报无默认示例目录**：传入 `--example-dir <工作目录>`，或用
  `--init <目录> --tool guider --project <导出目录>` 创建独立工作区；仓库不提供
  GUI Guider 示例目录。SquareLine 有随附源工程示例，自定义工作区同样可用
  `--example-dir`/`--init`。
- **分区错误**：查看资源估算/实际 app 大小报告；裁剪图片/字体或设置板级
  profile `partitions`。
- **缓存过期**：使用 `--no-cache` 或删除缓存目录。
