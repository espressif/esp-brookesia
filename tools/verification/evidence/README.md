# JSON UI MVP 验证入口与证据契约

本目录属于 Agent E。这里保存验证工具契约测试和可复现证据；产品实现仍由 A/B/C/D 拥有。所有判定遵循 `docs/jsonui_platform_development/05_test_and_integration_acceptance.md`：

- 返回码 `0/1/2` 分别表示 `PASS/FAIL/INCOMPLETE`。
- 核心 `SKIP` 归一化为 `INCOMPLETE`，核心 `N/A` 为 `FAIL`。
- 性能字段缺失/非法为 `FAIL`；无样本/无证据为 `INCOMPLETE`。
- Host、WASM、目标构建、设备运行必须分别报告；历史日志不能替代当前 commit。
- `run_all_gates.py` 除返回码外还扫描 `[INCOMPLETE]`/`NO_DATA`/`[SKIP]`/`skipped=N`：命令退出 0 但输出声明缺数据时仍记 `INCOMPLETE`。unittest 命令只检查 `skipped=N`，避免契约测试的负例输出被误判。

## 工具

### Fixture 台账

`tools/verification/fixtures.yaml` 使用 JSON-compatible YAML，保持 Python 标准库可运行。

```bash
python3 tools/verification/fixture_manifest.py check \
  --manifest tools/verification/fixtures.yaml --repo .

python3 tools/verification/fixture_manifest.py check \
  --manifest tools/verification/fixtures.yaml --repo . \
  --case IT-07 --require-all
```

默认检查已锁定 fixture；`--require-all` 才把选中用例的未锁定/缺失 fixture 计为 `INCOMPLETE`。哈希不一致或路径穿越/符号链接逃逸为 `FAIL`。`generate` 只生成候选清单，不静默更新锁定值。

台账的 `migration_closure` 按 06 §9 记录每个迁移包（owner、依赖文件、测试、fixture、覆盖用例）。`--check-closure` 或独立 `closure` 子命令会校验依赖闭包：

```bash
python3 tools/verification/fixture_manifest.py closure \
  --manifest tools/verification/fixtures.yaml --repo .

python3 tools/verification/fixture_manifest.py check \
  --manifest tools/verification/fixtures.yaml --repo . \
  --case IT-01 --require-all --check-closure
```

缺依赖文件/测试/fixture 为 `INCOMPLETE`（不得用历史 PASS 代替）；未登记 fixture、非法 owner、重复 id、越界/符号链接路径为 `FAIL`。`run_poc.py` 的 `fixture-ledger` 步骤已默认带 `--check-closure`。

### 6 PoC / 8 IT runner

```bash
python3 tools/verification/run_poc.py --list

python3 tools/verification/run_poc.py \
  --case POC-UI-EXPORT --repo . --board host --target host-golden \
  --out build/verification/POC-UI-EXPORT

python3 tools/verification/run_poc.py \
  --case all --repo . --board host --target host-golden \
  --out build/verification/integration
```

runner 调用 A/B/C/D 的真实脚本和 Host 二进制，不复制其实现。每个步骤日志写入 `logs/`，汇总写入 `report.json`。缺少 Host 构建产物、IDF、T4 fixture、性能样本或当前设备报告时保持 `INCOMPLETE`。

与 `run_all_gates.py` 一致，非 unittest 步骤即使退出 0，只要日志含 `[INCOMPLETE]`/`NO_DATA`/`INCOMPLETE metric`/`[SKIP]`/`skipped=N` 仍记 `INCOMPLETE`；unittest 步骤只看真实 `skipped=N`，避免契约负例误判。fixture 台账缺失时报告哈希留空并记 `INCOMPLETE`，不会因读文件异常崩溃。

Host 三方对拍之外还有 `wasm-provenance` 步骤：`build/wasm/web/build-provenance.json` 必须是 `source=fresh-build`、`status=built`。使用 pinned prebuilt 内核（`tools/wasm/build.sh --stage-dump`）时该步骤记 `INCOMPLETE`，stock sample 的 PASS 不能归因于本次运行。

IDF 腿通过导出工程自带的 `build.sh` 构建（`--idf-path <ESP-IDF root>`，脚本内部 `source export.sh`），只构建、不刷写、不擦除；P4/S31 会同时设置 `BOARD`/`IDF_TARGET`。

设备步骤只读取 `archive_evidence.py` 生成的 `jsonui-acceptance/1` 报告，并校验 `case_id/commit/board/target/build_id/evidence`。runner 不包含 flash、reset、erase 或串口命令。`--case all` 只有同时满足以下条件才置 `release_candidate=true`：6 PoC 与 8 IT 全部 PASS；全部用例来自同一 commit；核心 IT 归档在 P4/S31 设备板。Host 结果不会被聚合成发布候选。

### 证据归档

```bash
python3 tools/verification/archive_evidence.py \
  --case IT-02 --commit <40-hex> \
  --board esp32_s31_korvo1 --target 800x480 --build-id <firmware-id> \
  --result PASS --evidence-class real-board --evidence-class probe-injected \
  --input ./logs --input ./tree.json \
  --out build/verification
```

`--evidence-class` 可重复，取值固定为 `compile / host / simulation / device-build / real-board / real-finger / probe-injected / historical`，设备归档必须显式提供：

- `historical` 永不 PASS，只能 `INCOMPLETE`；
- 仅 `compile`/`simulation` 不能证明运行时行为；
- 所有设备板归档必须包含 `device-build`/`real-board`/`real-finger` 之一，`host`/`compile` 不能挂设备板；
- `IT-02/03/04/06/07/08` 的设备报告还必须含 `real-board` 或 `real-finger`；
- `real-finger` 与 `probe-injected` 互斥；`touch_mode` 由 class 推导并写入 manifest，探针注入不得写成真实手指。

输出布局：

```text
build/verification/<case>/<commit>/<board>/<target>/
├── manifest.yaml
├── SHA256SUMS
├── logs/
├── tree.json
└── ...
```

归档拒绝覆盖已有目录、绝对/越界证据路径和符号链接。`manifest.yaml` 是 JSON-compatible YAML，记录原始结果、归一化结果、fixture 清单 SHA-256、每个证据文件的 SHA-256、性能状态和限制。性能 PASS 还会校验 commit/board/target/build id 与全部行状态；设备报告由 runner 重新核对归档文件的实际哈希，不能只凭 manifest 自述放行。

## 用例映射与当前边界

| 用例 | 可执行 Host 部分 | 仍必须补齐 |
|---|---|---|
| POC-BASE | `run_all_gates.py`、代码生成单测、Host golden/nm | 当前 commit 的完整 Host 证据 |
| POC-LAUNCHER | `app_model_test`、ScreenManager/Registry | Launcher mock A/B、两种 Launcher 实板证据 |
| POC-UI-EXPORT | `import-runtime`、导出单测、Host golden、WASM 三方对拍 | climate-hub 可配置三方对拍、IDF/设备证据 |
| POC-NATIVE-MIXED | mixed golden、App/ScreenManager Host 测试 | runtime+AOT+native 实际混合 fixture/设备树 |
| POC-DATA-TARGET | subject/resource Host 测试、三 target codegen | Launcher target 输入、资源数值证据 |
| POC-PERF-NM | AOT-only nm、严格性能判定器 | P4/S31 完整结构化性能与 10 轮稳定性 |
| IT-01 | ZIP→IR→C、Host/WASM 回归、T4 模板/组件导出 | climate-hub 三方对拍、IDF/设备交互 |
| IT-02 | App/ScreenManager/Registry | 当前 native App + runtime Launcher 设备报告 |
| IT-03 | 启动期 Launcher 选择 Host 测试 | AOT C Launcher fixture 与同 App 互换 |
| IT-04 | mixed golden、owner/layer Host 测试 | 实际三态混合页与设备树/像素 |
| IT-05 | subject/resource/target Host 测试 | Launcher target、T4、设备释放证据 |
| IT-06 | nm、性能判定器 | B-only `RUNTIME_NONE` 设备 ELF、双板性能 |
| IT-07 | T4 `validate.py` 模板/组件导出、fixture 哈希 | 实板模板运行与像素证据 |
| IT-08 | App 生命周期 Host 测试 | 双板 10 轮 heap/对象/任务/残影证据 |

`tools/wasm/check_three_way.py` 当前只接受仓库内置 stock sample；其 PASS 不能替代 ui-studio `golden-climate-hub-runtime.zip` 的三方对拍。device pixel 第四腿是 Should，但核心设备交互/构建/性能证据仍为 Must。

## 本地契约测试

```bash
python3 -m unittest discover -s tools/verification/evidence/tests -v
```

测试覆盖哈希漂移、缺项、路径穿越、符号链接、归档不可覆盖、核心 SKIP/N/A、性能 FAIL/INCOMPLETE、设备元数据不一致、设备板 provenance、NO_DATA 缺数据降级、WASM provenance、混合 commit/设备板发布门禁、T4 缺项和发布候选聚合。
