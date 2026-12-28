# Smart Home Launcher 内部接口说明

本示例采用内聚构建方式（源码直接由 `examples/gui/smart_home_launcher/main/CMakeLists.txt` 编译，不作为独立公共组件发布），核心扩展接口位于 `ui/launcher/` 下：

## `ui/launcher/panel_launcher_host.h`
`PanelLauncherHost`：`init(api, registry, action_cb, user_ctx)`、`bind(bindings,count)`、`mount_next()`、`switch_page(page)`、`post_entity_state(state)`、`flush_batch()`、`tick()`、`deinit()`、`mounted_count()`。
负责：首页立即挂载、非首页 timer 单步预热、hidden 暂停、`entity_id` 增量刷新、批量异步与 deinit 清理。

## `ui/launcher/cards/cards.h` & `ui/launcher/card_registry.h`
`panel_card_ops_t{create,update,set_visible,destroy}`；`panel_register_card_type/find_card_type`；`panel_builtin_ops(type)`；`register_generated_builtin_cards()`；`card_instance_online()`；`panel_build_detail()`。
新增卡片：在 `ui/launcher/cards/` 下实现 `panel_card_ops_t`，并通过 `ui/launcher/cards/registry.cpp`（或 `ui/launcher/generated/panel_cards_generated.cpp`）完成注册。

## `ui/launcher/panel_entity_source.h`
`panel_entity_source{subscribe,publish_action,deinit}`；`panel_entity_state_t` / `panel_ui_action_t` 具名字段。
MVP=`panel_entity_source_sim`；真实后端实现该接口替换，**不改 `service_device`、不改 SmartHome App**。

## `ui/launcher/generated/panel_bindings_generated.h`
`panel_slot_binding_t{path,card_type,entity_id,page_index}`；`panel_bindings()` / `panel_binding_count()`。
由 `ir.json` + `launcher_manifest.json` 构建期生成；运行期只读，无动态映射。

## 边界
- `panel_aot_adapter` 是内部适配，二开不直接调用。
- 不支持 `mount_meta`（生成器丢弃）；绑定靠 `ir.json` path。
- 设备端零 JSON runtime parse；不引入 JS 工具链。
