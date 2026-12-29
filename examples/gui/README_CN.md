# GUI Launcher 示例

* [English](./README.md)

将 SquareLine Studio、NXP GUI Guider 或 LVGL Pro 导出的 LVGL C 源码转换为可在
ESP-Brookesia 上独立运行的 UI Launcher 工程，统一使用
[`tools/gui_import`](../../tools/gui_import/README_CN.md) 流水线完成预检、导入、
宿主工程生成、构建、芯片校验与烧录。

仓库内随附 SquareLine Studio 源工程示例（只提交 `.spj` 等可编辑源工程，不提交
导出的 `.c/.h`）与 LVGL Pro 手写 demo。NXP GUI Guider 不设独立示例目录，也不
提交 `NXP Proprietary` 导出源码；其导出需保存在仓库外本地目录，按下方流程通过
`--init` 或 `--example-dir` 使用。

## 仓库内示例

| 示例 | 仓库内保存的内容 | 一条命令 | 已验证板卡 |
| --- | --- | --- | --- |
| [`squareline_launcher`](./squareline_launcher/README_CN.md) | SquareLine Studio 源工程 `squareline_project/`（Smart Gadget，LVGL 9.5、16 位，`.spj`/`.sll`/`.slp`/components/assets）+ 包装脚本/说明；导出 C/H 不提交 | `./squareline.sh` | ESP32-P4X（1024×600）、ESP32-S31（800×480） |
| [`lvglpro_launcher`](./lvglpro_launcher/README_CN.md) | LVGL Pro 工程/导出结构 `lvglpro_project/`（Aurora Home + Analytics 双屏 Demo；手写原生 LVGL C，非 LVGL Pro Editor 原始导出） | `./lvglpro.sh` | ESP32-P4X（1024×600）、ESP32-S31（800×480） |

除 `squareline_launcher/squareline_project/` 源工程及其素材、以及 LVGL Pro 手写
demo 工程（含其 logo 图片与生成的 C 文件）外，不提交其他设计工程、GUI Guider
导出/源资源或转换生成物（`squareline_ui/`、`guider_ui/`、`lvglpro_ui/`、`main/`、
`host_common/`、构建目录）。

## SquareLine Studio 流程

仓库提交可编辑的 SquareLine Studio 源工程
`squareline_launcher/squareline_project/`（Smart Gadget，编辑版本 1.5.4，工程
LVGL 9.5、16 位，240×320），**不提交导出的 `.c/.h`**。`squareline.sh` 调用共享
后端、通过本机 SquareLine Studio 无头导出，在本地生成 `squareline_ui/` 下的
C/H 与宿主工程。

1. **设计与工具要求**：
   - SquareLine Studio **1.5.0–1.6.x**（已验证 1.6.3；可执行文件通过
     `SQUARELINE_STUDIO_BIN`/PATH/桌面入口/Downloads glob 定位）；
   - 工程 LVGL **9.2.2 或 9.5**，导出 `ui.c` 头版本 **9.1/9.2.2/9.5**，
     色深 **16 位**；入口自动识别 `ui_init()`；
   - 可用 SquareLine Studio 打开 `squareline_project/squareline_launcher.spj`
     修改并保存，也可传入自己的 `.spj` 或已导出的 `ui/` 目录。
2. **一条命令转换、构建并烧录**：

   ```bash
   cd examples/gui/squareline_launcher
   ./squareline.sh                            # .spj -> 本地 C/H -> 构建并烧录
   NO_FLASH=1 ./squareline.sh                 # 只转换/生成并构建
   BOARD=esp32_s31_korvo1 PORT=/dev/ttyUSB0 ./squareline.sh
   ./squareline.sh path/to/project.spj        # 其他 SquareLine 源工程
   ./squareline.sh path/to/exported/ui        # 直接导入已导出的 C/H
   ```

   脚本通过共享流水线导出 `.spj` 并生成本地 `squareline_ui/`（对应 `.c/.h`）、
   宿主工程（`main/`、`host_common/`、`CMakeLists.txt`、`sdkconfig.defaults`、
   分区表），随后按板卡构建、芯片校验并烧录；启动日志为
   `SquareLine UI started`。只生成 C/H 与宿主工程而不构建时执行：

   ```bash
   python3 -m brookesia_gui_import --tool squareline \
       --example-dir examples/gui/squareline_launcher \
       examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj \
       --apply-kconfig
   ```

3. **清理生成物**：

   ```bash
   python3 -m brookesia_gui_import --tool squareline --clean
   ```

   删除本地 `squareline_ui/`、`main/`、`host_common/`、配置/测试与构建目录，
   保留 `squareline_project/` 源工程与脚本。
4. **注意事项**：
   - 源工程画布为 240×320，在 P4/S31 上按默认 `auto` 策略保持原尺寸居中；从
     `.spj` 缩放到目标分辨率使用 `--resolution-policy auto|fill`（PNG 需要
     Pillow，自定义 `.fcfg` 字体需要源字体与 `lv_font_conv`，可复用 GUI Guider
     2.1 内置副本），或使用 `--resolution-policy center`；已导出的 `ui/` 不重写
     布局/坐标；
   - 索引图 I1/I8 自动转码为 RGB565A8；
   - SquareLine "Call function" 回调写在生成的 `squareline_ui/ui_events.c`；
   - UI/字体/图片静态编译并接管显示，无文件系统资源加载；素材过大时裁剪资源或
     调整板级 profile 分区。

## NXP GUI Guider 流程

仓库不提交 GUI Guider 导出文件或示例目录（生成文件带 `NXP Proprietary` 头），
使用共享 GUI Guider 后端配合本地导出或 `.guiguider` 工程：

1. **设计与版本要求**：
   - GUI Guider **2.1.x**（已验证 2.1.0-GA），工程/导出 LVGL **9.4.x 或 9.5**
     （拒绝 LVGL 8 API）；
   - 色深 **16 位**；
   - 画布匹配目标板显示：ESP32-P4X 使用 **1024×600**（
     `esp32_p4x_function_ev`），ESP32-S31 使用 **800×480**（
     `esp32_s31_korvo1`）。
2. **导出 C 源码**：
   - 手工导出：执行 `Tool > Export Code`，把生成的 `generated/` + `custom/`
     保存在仓库外本地目录，例如 `~/guider_exports/export_1024x600`，不要提交；
   - 可选无头导出：在 Linux 且已安装 GUI Guider 2.1 与 Node.js 时，把包含
     `resources/`/`custom/` 的 `.guiguider` 工程文件或目录传给 `--project`；
     工具会在临时副本上调用 GUI Guider 自带生成器。未安装 GUI Guider 时请手工导出。
3. **在仓库外生成脚手架并运行（推荐）**：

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

   `--init` 会把导出复制到 `project/`，并生成 `gui_import.json`、
   `gui_bindings.json`/`gui_bindings_user.c` 与 `launcher.sh`。
4. **或直接用 CLI 指定工作目录**：

   ```bash
   python3 -m brookesia_gui_import --tool guider \
       --example-dir ~/guider_work \
       --project ~/guider_exports/export_1024x600 \
       --board esp32_p4x_function_ev --apply-kconfig --build --flash /dev/ttyACM0
   ```

   必须通过 `--example-dir` 或 `--init` 指定工作目录；不传时工具会明确报错，
   不会在仓库内自动创建目录。已导出的目录也可直接作为位置参数传入。
5. **注意事项**：
   - 已导出的 C 不能自动缩放；请按目标分辨率重新导出、传入 `.guiguider` 源工程
     使用 `--resolution-policy auto|fill`（需要源 PNG），或对能放下的较小画布
     使用 `--resolution-policy center`；
   - 正常启动日志为 `GUI Guider UI started`；工程自定义回调写在
     `custom/custom.c`；
   - 后端默认使用 `factory=15400K`/`littlefs_data=520K` 分区，可在板级 profile 的
     `partitions` 覆盖。

## 其他用法

- **LVGL Pro**：随附示例可直接构建/烧录，也可传入其他 LVGL Pro 工程或导出目录：

  ```bash
  cd examples/gui/lvglpro_launcher && ./lvglpro.sh
  ./lvglpro.sh path/to/lvglpro_project-or-export
  ```

- **仓库外独立工作区**：任意后端均可先用 `--init` 生成脚手架，再通过
  `launcher.sh` 预检、构建和烧录：

  ```bash
  python3 -m brookesia_gui_import --init ~/my_launcher \
      --project /path/to/project-or-export \
      --board esp32_p4x_function_ev
  cd ~/my_launcher
  ./launcher.sh --check
  ./launcher.sh --board esp32_s31_korvo1 --flash /dev/ttyUSB0
  ```

- **清理生成物**：

  ```bash
  python3 -m brookesia_gui_import --tool squareline --clean
  python3 -m brookesia_gui_import --tool lvglpro --clean
  python3 -m brookesia_gui_import --tool guider --example-dir ~/guider_work --clean
  ```

完整兼容矩阵、分辨率策略、板卡/自定义 LCD profile、声明式绑定、预检、缓存、
插件和排障见 [`tools/gui_import/README_CN.md`](../../tools/gui_import/README_CN.md)。
