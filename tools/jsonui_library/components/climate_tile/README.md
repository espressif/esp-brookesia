# climate_tile（MARS-7 / T4 新增场景组件）

`viewTemplate` `climate_tile`：场景温控卡片。

- 结构：`title`（房间名）+ `unit`（单位）+ `temperature`（当前温度，`jsonui_bind_hidden` 绑定 `commonProps.hidden`->`climate.temperature_hidden`）+ `setpoint`（`slider`，`value_changed`，`rangeProps` 5..35 step 1）+ `powered`（`switch`，`value_changed`，`toggleProps.checked`）。
- `<api>` 参数（默认值见 `root.json`）：`title`, `unit`, `temperature`, `setpoint`, `powered`。
- 事件 `action` 为 `""`（多实例安全：aot-core 校验 `Document action must be unique`，空 action 跳过；实测非空 action 的两个实例直接 parse 失败 `used by both 'probe.b1' and 'probe.b2'`）。运行期派发走事件内的 `emitAction` effect（每实例独立数据，携带源对象），因此实例仍可按 `target` 区分：

  | 节点 | 事件 | 运行期 action |
  |---|---|---|
  | `setpoint` | `value_changed` | `library.climate_tile.setpoint_changed` |
  | `powered` | `value_changed` | `library.climate_tile.power_toggled` |

- 绑定字段取自 aot-core `rules.json` `bindings` 表，**不改 rules**。
- 多实例：`templateRef` + `overrides`（`title`/`temperature`/`setpoint.rangeProps.value`/`powered.toggleProps.checked`...）。
- 校验：`python3 tools/jsonui_library/validate.py`；`python3 -m unittest ... test_component_library`。
- 来源：T4 新增；可参考 SmartHome `climate_card` native；不改 SmartHome/rules。
