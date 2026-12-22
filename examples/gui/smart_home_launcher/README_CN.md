# Smart Home Launcher 二次开发指南

本示例是基于 ESP-Brookesia 的**独立中控桌面 Launcher**，区别于 `brookesia_system_super` 的固定 Shell，也不修改 `brookesia_app_smart_home`。MVP 使用本地模拟 entity 源（`panel_entity_source_sim`），真实后端由二开者替换。

## 二开三步

1. **改排版（零 C 代码）**：编辑 `ui/layout/dashboard.json`，调整 chips bar、房间分页与卡片槽位；用 `python3 -m jsonui_codegen ir --doc ui/layout/dashboard.json --out build/ir.json` 与 `verify --ir build/ir.json` 校验，再 `build` 生成 `ui/layout/generated/` 下的 LVGL Native C 骨架。同时编辑 `ui/layout/launcher_manifest.json`，把 slot path 绑定到 `card_type/entity_id/page_index`。字段必须来自 `jsonui_codegen doc-schema`，不支持属性会在生成期报错。

2. **加一张 Native C 卡片**：在 `ui/launcher/cards/` 新增卡片，通过 `card_registry` 实现 `panel_card_ops_t`（create/update/set_visible/destroy），调用 `panel_register_card_type()` 注册；卡片只保存非拥有引用，`set_visible(false)` 暂停动画/定时器，`destroy()` 回收资源。无需改 `PanelLauncherHost` 主干。

3. **接真实设备服务**：实现 `panel_entity_source` 的 `subscribe/publish_action/deinit`，替换 `panel_entity_source_sim`；把 `entity_id` 状态映射到 `panel_entity_state_t` 的具名字段（`primary_value/secondary_value/mode/rgb`），把动作映射到 `panel_ui_action_t` 的固定动作名。不修改 `service_device`，不改 stacked MR F2–F5。

## 契约与边界

- `panel_entity_source` 是唯一服务替换缝；MVP 模拟源固定 4 类实体（light/climate/sensor/scene）。
- `PanelLauncherHost` 负责槽位挂载、首页立即创建、非首页后台预热、分页可见性与 `entity_id` 增量刷新。
- 主目标板 P4 `esp32_p4_function_ev` 1024×600；S31 `esp32_s31_korvo1` 800×480 为次板。
- 构建示例：`cd examples/gui/smart_home_launcher && idf.py set-target esp32p4 && idf.py gen-bmgr-config -b esp32_p4_function_ev && idf.py build`。
- `user/app_hooks.cpp`（与 `user/app_hooks.h`）已直接纳入本示例 `main/CMakeLists.txt` 构建，同时提供配套的 7 屏 17 卡可复现 JSON-UI 设计输入 `ui/layout/smart_home_7screen/root.json`；使用 `PYTHONPATH=tools/jsonui_codegen python3 -m jsonui_codegen export --doc examples/gui/smart_home_launcher/ui/layout/smart_home_7screen/root.json --out <out_dir> --name smart_home_launcher --board esp32_p4x_function_ev --hooks-template examples/gui/smart_home_launcher/user/app_hooks.cpp --skip-littlefs-json` 可直接导出完整的 7 屏 17 卡真机工程。
- 单仓自检（7 屏全路径校验、Host/ESP 编译、NVS 迁移、晚绑定与 `idf_ext.py` 回归）：`python3 -m unittest discover -s examples/gui/smart_home_launcher/tests -v`。
- 代码生成器单元测试：`cd tools/jsonui_codegen && python3 -m unittest tests.test_codegen.InteractionAndBoardProfileTests -v`。
