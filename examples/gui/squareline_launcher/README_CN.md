# SquareLine Launcher 示例

* [English](./README.md)

把 SquareLine Studio 源工程转换为在 esp-brookesia 上独立运行的原生 LVGL UI
Launcher 工程。仓库只提交可编辑的 SquareLine Studio 源工程
`squareline_project/`，不提交导出的 LVGL C/H 文件；后续通过
`squareline.sh`（内部调用共享 [`tools/gui_import`](../../../tools/gui_import/README_CN.md)）
调用本机 SquareLine Studio 无头导出，在本地生成 `squareline_ui/` 下的 `.c/.h`
和宿主工程。

## 源工程

- `squareline_project/squareline_launcher.spj`：SquareLine Studio Smart Gadget
  示例工程源文件（编辑版本 1.5.4，工程 LVGL **9.5**，16 位色，240×320 画布），
  以及 `.sll`/`.slp`、`components/`、`assets/`（PNG 与自定义字体资源）。
- 工程要求 SquareLine Studio **1.5.0–1.6.x**（已验证 1.6.3，二进制自动通过
  `SQUARELINE_STUDIO_BIN`/PATH/桌面入口/Downloads glob 定位）、LVGL
  **9.2.2 或 9.5**、**16 位**色深。
- 导出的入口 `ui_init()` 会被自动识别；`--home-screen` 可覆盖首页推导。

## 使用流程

### 1. 可选：在 SquareLine Studio 中修改源工程

打开 `squareline_project/squareline_launcher.spj` 修改并保存；也可以换成自己的
`.spj` 工程目录。未安装 SquareLine Studio 时可直接传入已导出的 `ui/` 目录。

### 2. 转换、构建并烧录

在本示例目录执行：

```bash
./squareline.sh                            # 导出源工程 -> 本地生成 C/H -> 构建并烧录
NO_FLASH=1 ./squareline.sh                 # 只转换/生成并构建，不烧录
BOARD=esp32_s31_korvo1 PORT=/dev/ttyUSB0 ./squareline.sh
./squareline.sh path/to/project.spj        # 使用其他 SquareLine 源工程
./squareline.sh path/to/exported/ui        # 直接导入已导出的 C/H 目录
```

脚本通过共享导入流水线完成：SquareLine Studio batchmode 无头导出 → 在本地生成
`squareline_ui/`（对应导出的 `.c/.h`，include 归一化、I1/I8 索引图转
RGB565A8、首页/控件/字体审计）→ 生成独立 ESP-IDF Launcher 宿主工程
（`main/`、`host_common/`、`CMakeLists.txt`、`sdkconfig.defaults`、分区表）
→ 按板卡构建、芯片校验并烧录；启动日志为 `SquareLine UI started`。

只生成 C/H 和宿主工程、暂不构建时，可在仓库根执行：

```bash
python3 -m brookesia_gui_import --tool squareline \
    --example-dir examples/gui/squareline_launcher \
    examples/gui/squareline_launcher/squareline_project/squareline_launcher.spj \
    --apply-kconfig
```

### 3. 清理生成文件

```bash
python3 -m brookesia_gui_import --tool squareline --clean
```

只删除 `squareline_ui/`、`main/`、`host_common/`、配置/分区/测试文件和构建目录，
保留 `squareline_project/` 源工程与脚本。

## 说明

- **仓库边界**：提交 `squareline_project/`、`squareline.sh`、`.gitignore` 与
  README；`squareline_ui/` 中的导出 C/H、`main/`、`host_common/`、`sdkconfig*`、
  `pytest_*`、构建目录等均由脚本在本地生成并被 `.gitignore` 忽略，不提交。
- **分辨率与字体**：源工程画布为 240×320，在 P4（1024×600）/S31（800×480）
  上默认 `auto` 策略保持原尺寸居中；传入 `.spj` 并按目标分辨率缩放时使用
  `--resolution-policy auto|fill`（PNG 缩放需要 Pillow；自定义 `.fcfg` 字体需要
  源字体与 `lv_font_conv`，可复用 GUI Guider 2.1 内置副本），或使用
  `--resolution-policy center`。已导出的 `ui/` 目录不重写布局/坐标。
- **字体授权**：自定义 `Number` 字体由 DejaVu Sans Condensed Oblique 生成
  （Bitstream Vera/DejaVu 许可，见
  `squareline_project/assets/fonts/DejaVuSans-LICENSE.txt`）。
- **回调与资源**：SquareLine "Call function" 回调写在生成的
  `squareline_ui/ui_events.c`；UI、字体、图片全部静态编译进固件并接管显示，
  无文件系统资源加载或动态加载器；素材过大时裁剪资源或调整板级 profile 分区。

更多选项（板级 profile、自定义 LCD 驱动、声明式绑定、缓存、插件、排障）见
[`tools/gui_import/README_CN.md`](../../../tools/gui_import/README_CN.md)。
