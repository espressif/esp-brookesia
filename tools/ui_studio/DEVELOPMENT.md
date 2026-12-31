# UI Studio 开发者文档

面向维护、调试或二次开发 `@brookesia/ui-studio` 的工程师。工具使用说明见 [README.md](./README.md)。

## 架构概览

编辑器由三层串行协作，布局与渲染以 C++ 引擎为唯一真值来源：

1. **React 状态层**（`src/`）：维护标准 JSON UI `0.1.1` 文档包（`JsonUiPackageBundle`）与编辑器侧边元数据（`StudioSidecarMeta`），所有模型变更通过 `src/ir/bundle-ops.ts` 提供的纯函数完成。
2. **WASM 渲染层**（`wasm/studio_kernel.cpp` + `src/wasm-bridge/studio-wasm-client.ts`）：将文档写入 Emscripten MEMFS，调用编译为 WebAssembly 的 `brookesia_gui_interface` + `brookesia_gui_lvgl` 执行解析、校验、LVGL 渲染、事件订阅与动画播放，并回传每个节点的实际像素框（`WasmResolvedFrame[]`）。
3. **SVG 交互叠加层**（`src/App.tsx` + `src/canvas/`）：直接基于 WASM 回传的坐标绘制选框、多选缩放手柄、吸附线、红线测距、`padding`/`gap` 作用区高亮和插入落点预览，不在 JS 侧重复实现 LVGL 排版计算。

## 目录速览

| 路径               | 职责                                       |
| ------------------ | ------------------------------------------ |
| `src/App.tsx`      | 工作台、历史、本地保存和实测状态           |
| `src/ir/`          | 文档模型、不可变变换、诊断与归档           |
| `src/agent/`       | Agent 批量编辑与浏览器实时桥接             |
| `src/components/`  | 图层、控件库、属性、交互和导入导出界面     |
| `src/canvas/`      | 画布命中、多选、吸附与拖拽                 |
| `src/wasm-bridge/` | WASM 调用队列与像素边界数据                |
| `wasm/`            | C++ 画布内核与构建配置                     |
| `bin/`             | 本地启动、MCP 桥接、目录服务和平台启动脚本 |
| `skills/`          | Agent 设计工作流                           |
| `scripts/`         | WASM 构建、产物检查、便携包打包和回归工具  |
| `test/`            | Vitest 与浏览器集成回归                    |
| `handoff/`         | 生成器接入说明、契约与样例                 |

## 从源码构建

准备 Node.js（>= 22，与 `tools/ui_studio/package.json` 中 `packageManager` 声明的 `pnpm@11.7.0` 对应；仅运行已构建 `dist/` 的本地启动器支持 Node.js >= 20）和 Corepack。WASM 构建还需要 Ninja、CMake 和 Emscripten `6.0.1`。

准备 Emscripten。已安装该版本时，可设置 `EMSDK_ROOT` 或 `EMSDK` 指向安装目录。

Bash 使用下面的命令。

```bash
git clone https://github.com/emscripten-core/emsdk.git ~/.cache/brookesia-ui-studio/emsdk
~/.cache/brookesia-ui-studio/emsdk/emsdk install 6.0.1
~/.cache/brookesia-ui-studio/emsdk/emsdk activate 6.0.1
```

Windows PowerShell 使用 `emsdk.bat`。

```powershell
git clone https://github.com/emscripten-core/emsdk.git "$env:USERPROFILE\.cache\brookesia-ui-studio\emsdk"
& "$env:USERPROFILE\.cache\brookesia-ui-studio\emsdk\emsdk.bat" install 6.0.1
& "$env:USERPROFILE\.cache\brookesia-ui-studio\emsdk\emsdk.bat" activate 6.0.1
```

然后进入 `tools/ui_studio` 安装依赖并构建画布引擎（`build-wasm.mjs` 首次会自动拉取 LVGL `v9.5.0` 到 `~/.cache/brookesia-ui-studio/lvgl`，也可通过 `LVGL_DIR` 指定本地路径）：

```bash
cd tools/ui_studio
corepack pnpm install --frozen-lockfile
corepack pnpm run build:wasm
```

> `scripts/build-wasm.mjs` 会优先探测已激活的 `emcmake`、`EMSDK_ROOT` / `EMSDK` 或 `~/.cache/brookesia-ui-studio/emsdk`。

启动开发服务、生产构建或生成本地分发包：

```bash
corepack pnpm run dev              # Vite 热更新开发服务 http://127.0.0.1:5178
corepack pnpm run build            # 检查 WASM 产物 -> tsc --noEmit -> vite build
corepack pnpm run start            # 用零依赖 Node 启动器在本地打开已构建的 dist/
corepack pnpm run package:offline --bundle-node --node-license "<path-to-node-LICENSE>"
```

`--bundle-node` 默认内置当前 Node.js 可执行文件，生成可在同平台解压启动的目录与 ZIP，输出到 `tools/ui_studio/release/`。为其他平台打包时，使用 `--platform <目标平台> --bundle-node <Node 可执行文件路径>`。平台值采用 `win`、`macos` 或 `linux` 加 `x64` 或 `arm64`，例如 `macos-arm64`。打包器会校验二进制格式和架构。省略 `--bundle-node` 时，启动器使用目标机安装的 Node.js。

分发内置 Node.js 的 ZIP 时，使用 `--node-license <Node 发行版 LICENSE 路径>` 提供与二进制版本对应的完整许可和第三方声明。省略 `--node-license` 时，打包器会查找二进制旁边或 `bin/` 上一级的 `LICENSE`。找不到完整的 Node.js 发行版 `LICENSE` 时，打包会失败。

发布便携包前，在对应平台解压并验证启动入口、WASM 画布、MCP 配对、本地工程读写和退出行为。打包器会检查运行时架构、许可文件、前端资源与 ZIP 内容。平台启动验证由相应系统执行。

`.github/workflows/build-ui-studio.yml` 提供 GitHub Actions 自动构建流程（支持 `push` 到 `master` 或手动触发），自动产出跨平台 `ui-studio-dist` 与四平台零 Node 便携包 Artifacts（保留 90 天）。

> `build` 先检查 `public/wasm/brookesia_gui_wasm.{mjs,wasm,data}` 是否齐全，以及 WASM 二进制是否导出了前端需要的函数。首次构建、产物缺失或提示导出函数缺失时，先运行上述 `build:wasm`，再构建前端。

Node 启动器会使用进程中已加载的服务代码。更新 `bin/` 后，重新启动该启动器，再验证 MCP 和目录操作。`dev` 用于带热更新的开发，`start` 用于验证已构建产物。`preview` 提供静态预览。

## Agent MCP 桥接与自行部署

`bin/studio-agent-hub.mjs` 统一挂载在 Vite 开发服务器（`vite.config.ts`）与独立 Node 启动器（`bin/brookesia-ui-studio.mjs`）上，提供以下端点：

- `POST /mcp`（支持 `DELETE /mcp`、`OPTIONS /mcp`）：标准 Streamable HTTP MCP 接口，返回 `Mcp-Session-Id` 并支持文本 + PNG 图像块。
- `GET /__studio_agent/config`、`/status`、`POST /__studio_agent/rpc`、`WS /__studio_agent/ws`：前端画布实时桥接与内部状态探测接口。

本地目录服务使用 `/__studio_fs/*`。Node 启动器只在回环监听且未启用可信反代时开放同源目录读写。其他部署方式使用 ZIP 导入导出工程。

HTTP 请求竞争同一工程锁时会异步等待，最长 10 秒，超时返回 `423 PROJECT_LOCKED`。直接调用同步目录 API 时，锁被占用会立即抛出 `PROJECT_BUSY`。遇到 `409 DISK_CONFLICT` 或 `PROJECT_LOCK_LOST`，先重新读取磁盘状态，勿用旧修订覆盖。

本地自动保存使用 `dist/studio-save-worker.js` 在关页后继续提交增量。浏览器禁用 Service Worker 或处于非安全上下文时，小请求使用 `keepalive`；超过 60 KiB 的增量无法在关页后继续，会在页面显示提示、触发 `beforeunload` 离开提醒，并写入带修订标记的浏览器恢复快照供下次打开校验。退出浏览器或停止服务仍可能中断保存。

`studio_apply_ops` 和 `studio_undo_redo` 超时或取消后，Hub 最多再等 5 秒确认画布是否已修改。HTTP 和 stdio 工具错误中的 `commitStatus` 为 `committed`、`not_committed` 或 `unknown`。若为 `committed`，先检查 `partialResult` 中已完成的操作；若为 `unknown`，先用 `studio_get_context` 核对画布，避免重复执行。提交状态指画布历史，不代表已写入磁盘。

### stdio 连接

需要 MCP 客户端按需启动 Studio 时，可使用下面的进程配置。此示例采用 `mcpServers` JSON 格式，其他客户端按自己的格式填写相同命令和参数。

```json
{
  "mcpServers": {
    "brookesia-ui-studio": {
      "command": "node",
      "args": ["/path/to/esp-brookesia/tools/ui_studio/bin/brookesia-ui-studio.mjs", "--mcp"]
    }
  }
}
```

也可用独立入口 `node /path/to/esp-brookesia/tools/ui_studio/bin/brookesia-ui-studio-mcp.mjs`（若本机装有外部 Toolkit CLI，也可用 `brookesia studio --mcp`）。启动新服务时，脚本会优先查找同级 `dist/` 或 `BROOKESIA_UI_STUDIO_DIST`。已有服务可通过 `BROOKESIA_STUDIO_URL` 定位。启用配对时，通过 `BROOKESIA_STUDIO_CODE` 指定目标画布。

`BROOKESIA_STUDIO_URL` 请填最终的 HTTP(S) 地址，stdio 不跟随重定向。可直接粘贴带 `/mcp?code=…` 的地址，脚本会提取配对码并移除查询和片段。反代需要 Basic 认证时，请使用 HTTPS，并对用户名和密码中的 `@`、`/`、`?`、`#` 等分隔符做百分号编码。

带用户名或密码时，地址后半段中的 `@` 可能是误放的凭据分隔符。stdio 只接受独立的 `/@me` 路径段、`?@handle`、`?handle@x`、`?email=a@b.com` 这类查询项和 `#section@1.5` 这类版本片段（含编码的 `@`）。其他含 `@` 的写法会在连接前报 `Invalid BROOKESIA_STUDIO_URL`。此时请核对主机、凭据编码并移除无关查询和片段；连接错误不会回显地址。

画布渲染在浏览器中执行，连接期间保持标签页打开并等待 `Kernel Ready`。进程启动日志写入 stderr，stdout 用于 MCP 消息。

### 环境变量

| 变量                                                                           | 用途                                                                                                                              |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| `BROOKESIA_UI_STUDIO_DIST`                                                     | 指定已构建的 UI Studio `dist/` 目录（本地启动器与 stdio MCP 共用）                                                                |
| `BROOKESIA_STUDIO_URL`                                                         | 指定 stdio MCP 或 `@brookesia/app-dev-plugin` 连接的 UI Studio 地址（默认 `http://127.0.0.1:5178`）                               |
| `BROOKESIA_STUDIO_CODE`                                                        | 指定默认 6 位画布配对码，用于定位目标标签页                                                                                       |
| `BROOKESIA_STUDIO_REQUIRE_PAIRING_CODE`                                        | 设为 `1` 或 `true` 时（等效 `--require-pairing-code`）始终强制校验 6 位配对码，即使经由本机反代重写了 `Host` 也不免码放行         |
| `BROOKESIA_STUDIO_ACCESS_TOKEN`                                                | Node 启动器的浏览器访问令牌，可用 `--access-token` 覆盖。非回环监听或启用可信反代时，未指定则每次启动随机生成 |
| `BROOKESIA_STUDIO_TRUST_PROXY`                                                 | 指定一个由反代设置的客户端地址头。`1` 和 `true` 等同于 `x-forwarded-for`，取最右一项。配置头缺失或没有地址时，按 TCP 对端地址计数 |
| `BROOKESIA_STUDIO_TRUSTED_PROXY_IPS`                                           | 除本机回环地址外，允许提供上述地址头的直连代理 IP 或 IPv4 CIDR，逗号分隔。等效启动参数为 `--trusted-proxy-ips` |
| `BROOKESIA_STUDIO_ALLOWED_ORIGINS`                                             | 允许的额外来源，逗号分隔，例如 `https://studio.example.com,https://[2001:db8::1]:8443`。配置后，签发浏览器连接票据时也会核对非回环主机名 |
| `BROOKESIA_STUDIO_HOST` / `BROOKESIA_STUDIO_PORT` / `BROOKESIA_STUDIO_NO_OPEN` | 覆盖 stdio MCP 自动拉起本地 Studio 时的监听地址、端口与是否打开浏览器（设为 `1` 关闭自动打开）                                    |
| `BROOKESIA_STUDIO_AUTO_EXIT_IDLE_MS`                                           | 空闲退出等待时间，单位为毫秒，正整数启用。也可使用 `--auto-exit-on-idle=秒数`                                                     |

### 自行部署与反向代理

若通过 Nginx、Caddy 等反向代理自行部署 Studio：

1. 使用已构建的 `dist/` 和 Node 启动器。设置 `BROOKESIA_STUDIO_TRUST_PROXY=x-forwarded-for`，让直连反代将客户端地址放在 `X-Forwarded-For` 的最后一项。Nginx 可使用 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`。若反代覆写 `X-Real-IP` 或 `CF-Connecting-IP`，将变量设为对应的头名。反代不在本机时，用 `--trusted-proxy-ips` 指定其地址。
2. 将 `/__studio_agent/ws` 配置为 WebSocket Upgrade 转发。页面和 WebSocket 请求都要保留 `Host`，并应用相同的地址头配置。
3. 用 HTTPS 访问代理站点，首次打开时保留启动链接的 `?accessToken=…` 参数。浏览器通过验证后可用同站 Cookie 刷新页面。代理地址头只用于识别来源，不能代替访问令牌。不要在访问日志中记录该参数。
4. 将 `/mcp` 转发到同一后端实例（保持 `POST` / `DELETE` / `OPTIONS` 与 `Mcp-Session-Id` / `MCP-Protocol-Version` 请求/响应头）。
5. 强制配对模式下，`/mcp` 初始化、工具调用和 `/__studio_agent/status` 共享配对限流，超过阈值后返回 `429` 和 `Retry-After`。未携带有效 6 位配对码的工具调用返回 `401`。`/__studio_agent/status` 只返回匹配配对码的会话详情。

### 回环与对外监听信任边界

- **默认本机回环模式**（`127.0.0.1` / `localhost` 且未设置 `--access-token` 或可信反代）：假定本机进程可信。回环来源的 WebSocket 连接只需通过 `Origin` 校验，无需启动访问令牌或一次性票据。
- **对外或反代发布模式**（监听 `0.0.0.0` / 非回环地址、启用 `BROOKESIA_STUDIO_TRUST_PROXY` 或显式设置 `--access-token`）：Node 启动器强制开启 `requireWsBootstrap`，包括本机回环 socket 在内的所有 WebSocket 连接都必须凭启动访问令牌换取一次性票据。
- **直接嵌入 `createStudioAgentHub()`**：默认按本机可信模型工作；若自行绑定到非回环监听地址，调用方需显式传入 `requireWsBootstrap: true`，且 `issueWsBootstrapToken(req)` 必须传入带客户端来源信息的请求对象。

## 测试与质量门禁

```bash
# 先构建 WASM 与前端产物，确保依赖 public/wasm 与 dist 的渲染/浏览器回归真正执行（否则相关用例会跳过）
corepack pnpm run build:wasm
corepack pnpm run build

# 在 tools/ui_studio 目录下运行单元测试
corepack pnpm run test

# Chromium + gui-wasm 端到端回归（需先运行 build 且已安装 Playwright Chromium）
corepack pnpm run test:e2e

# 重新生成 handoff 标准样例与 ZIP
corepack pnpm run export:handoff
```

---

- WASM/LVGL 运行不变量、模板作用域与状态同步约束：见 [ARCHITECTURE.md](./ARCHITECTURE.md)
- 代码生成器对接格式与 `0.1.1` 字段契约：见 [handoff/README.md](./handoff/README.md)
