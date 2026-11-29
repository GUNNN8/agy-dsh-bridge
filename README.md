# agy-dsh-bridge

**简体中文** | [English](./README.en.md)

一个**零运行时第三方依赖**的 MCP 桥接器与 Antigravity 侧边栏可视化插件，让 [Antigravity (`agy`)](https://antigravity.google/) 能够以无头模式调用本地 **DSH (DeepSeek Harness / DeepSeekRuntime)**，并提供多渠道模型自动发现与侧边栏可视化设置面板。

---

## 核心特性

- **零运行时第三方 npm 依赖**：仅使用 Node.js 内置模块（`>= 20`）以及目标机已安装的 `@deepseek-ai/dsh` 内部依赖（复用其自带的 `yaml` 解析器）。
- **克制且隔离的 AI 工具面**：
  - `dsh_list_models`：读取 DSH 源配置（默认 `web`）下的所有已配置渠道（对 OpenAI 兼容端点实时拉取 `GET /models`，带 60 秒缓存和静态配置回退）以及内置 `deepseek-official`，并标注当前默认模型。
  - `dsh_run`：通过 `stdin` 把任务传给 DSH headless 模式（突破 Windows 32 KB 命令行长度限制），返回最终答案与用于续聊的 `session_id`。仅在用户明确点名使用 DSH / DeepSeek 时调用。
- **Antigravity 侧边栏可视化插件（MCP App）**：
  - 安装为标准 Antigravity 插件（`agy-dsh-bridge`），在**左侧边栏**和**右侧面板 `+` 菜单**提供 **DSH Bridge** 入口。
  - 可直接在界面里查看 DSH 运行环境状态、选择首选模型渠道、调整默认超时和默认权限级别、开关内置 Office / `dsh-free-search`，并用**勾选框**选择要从 DSH 同步哪些 MCP 插件，无需手改 JSON 或环境变量。
  - 界面工具通过 `_meta.ui.visibility: ["app"]` 对 AI 模型隐藏，AI 对话侧仍然只看到 `dsh_list_models` 和 `dsh_run`。
- **多渠道通用 & 官方直连兼容**：
  - 即使只配置了官方 `deepseek-official`（没有自建网关）也可开箱即用。
  - `dsh_run` 同时兼容 `渠道名/模型名`（如 `deepseek-official/deepseek-flash`）与裸 `模型名` 写法。
- **跨平台支持（Windows / macOS / Linux）**：
  - 自动从 `DSH_BIN`、Windows `%APPDATA%\npm`、Node 安装前缀、`PATH`（含 `realpathSync` 符号链接解析）以及 `npm root -g` 定位 `@deepseek-ai/dsh/lib/bin.js`。
  - 支持 `notifications/progress`（15 秒心跳与工具调用进度）和 `notifications/cancelled`（终止整棵 DSH 子进程树）。

---

## 前置条件

1. **Node.js >= 20**
2. **DSH (`@deepseek-ai/dsh`)**：已全局安装（`npm install -g @deepseek-ai/dsh`）或可通过 `DSH_BIN` 指定路径，且已在 DSH 中配置好凭据（`~/.dsh/.credentials.yaml` 或 `DEEPSEEK_API_KEY` 等环境变量）。
3. **Antigravity (`agy`)**

---

## 安装

下载或克隆本仓库后，在目录中执行跨平台安装命令：

```bash
node install.mjs
```

也提供各系统快捷脚本：
- **Windows**：双击 `install.cmd`（或运行 `node install.mjs`）
- **macOS / Linux**：运行 `./install.sh`（或 `node install.mjs`）

### 安装脚本会修改哪些位置？

默认以插件模式（`--mode plugin`）安装，幂等、可随时重复运行：

1. **DSH profile（`~/.dsh/profiles/agy-bridge/`）**：首次安装时从 DSH 内置的 `headless` 模板初始化。
2. **Profile 补丁（`~/.dsh/profiles/agy-bridge/cordis.patch.yml`）**：仅维护 `# >>> agy-dsh-bridge ... # <<< agy-dsh-bridge` 区块，重新启用 `credentials`、`authorization`、`deepseek-account`（`headless` 默认禁用交互凭据库），使你在 DSH 界面保存的 API Key 与账号登录可直接生效。
3. **Antigravity 插件（`~/.gemini/config/plugins/agy-dsh-bridge/`）**：写入 `plugin.json`、`assets/logo.svg`、`README.md` 与 `mcp_config.json`（保留自定义 `timeoutSeconds` 与 `env`）。若你之前在 `~/.gemini/config/mcp_config.json` 注册过旧版独立 `dsh-bridge` 条目，安装器会自动备份、迁移其中的自定义配置并移除重复条目。

> **独立 MCP 模式（不启用插件 UI）**：可运行 `node install.mjs --mode standalone`，仅向 `~/.gemini/config/mcp_config.json` 写入服务条目。

安装完成后，请重启 Antigravity（或刷新 MCP 服务），即可在侧边栏看到 **DSH Bridge**。

---

## 使用方式

### 侧边栏可视化设置面板

在 Antigravity **左侧边栏**或**右侧面板 `+` 菜单**点击 **DSH Bridge**，即可图形化调整：
- **默认模型与思考深度**：类似 DSH 的可搜索分组模型选择器，支持跨自定义网关、`deepseek-official` 与 `deepseek-account`（若已登录）点选默认模型及 `reasoning_effort`，也可选择“自动”跟随 DSH 默认模型（仅写入 `~/.dsh/agy-bridge.json`，不会覆盖你的 DSH 网页端默认设置）
- **默认超时**（`10`–`840` 秒）与 **默认运行权限级别**（`read-only` / `workspace-write` / `auto` / `danger-full-access`）
- **高级设置**：源 DSH Profile（默认 `web`）、裸模型名首选渠道（`primaryProvider`）以及各渠道连接/凭据状态表
- **扩展能力与 MCP 同步**：按需显示已检测到的 DSH 内置 Office 套件与 `dsh-free-search` 开关（未安装时自动隐藏），并自动扫描源 Profile 中所有 `@deepseek-ai/dsh-mcp-client` 条目生成勾选框（自动跳过已在源配置禁用或缺少程序/URL 的条目）。

界面保存的配置写入 `~/.dsh/agy-bridge.json`（绝不存储任何 API Key），下次调用 `dsh_list_models` 或 `dsh_run` 时立即生效。

> **关于工作区 `cwd`**：`dsh_run` 会要求 Antigravity 传入当前打开的项目工作区路径；若未传 `cwd`，桥接器会自动向客户端请求 MCP `roots/list` 工作区根目录，仍不可用时回退到用户主目录（绝不把插件安装目录当成默认工作区）。

### 对话触发示例

仅在你明确提到 DSH / DeepSeek 时才会调用：
- 「用 `dsh_list_models` 看看当前 DSH 有哪些可用模型」
- 「用 `dsh_run` 让 DSH 以当前项目为 `cwd` 帮我审查一下 `src/` 目录」
- 「接着刚才的 `session_id` 让 DSH 补充单元测试」

---

## 4 档运行权限与风险说明

| 权限级别                 | 行为说明                                                                            | 风险提示                                                        |
| -------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `read-only` *(默认)*   | 仅读取 `cwd` 目录下的文件，不可修改文件或执行写入类操作。                                                | 低风险（推荐默认）                                                   |
| `workspace-write`    | 允许修改 `cwd` 下的文件，并在 DSH 沙箱中执行命令。                                                 | 中等风险                                                        |
| `auto`               | 挂载 `@deepseek-ai/dsh-experimental-auto-review`，由模型逐条审查操作是否符合你的指令后，以**无沙箱**权限执行。 | **中高风险**：模型审查属于概率性判断而非系统级强沙箱，能用 `workspace-write` 时建议优先用后者。 |
| `danger-full-access` | **无沙箱、无任何安全审查的完全主机权限**。                                                         | **高风险**：可执行/读写/删除当前系统用户有权访问的一切资源，仅在完全信任且明确需要时使用。            |

注：`permission_mode="auto"` 依赖 DSH 安装包内的 `@deepseek-ai/dsh-experimental-auto-review`；若缺失会自动拒绝并返回清晰提示，不会静默降级为无保护执行。

---

## 配置项与环境变量

通过可视化界面保存在 `~/.dsh/agy-bridge.json` 中的设置优先级高于环境变量（可在界面点击 **恢复默认** 清空覆盖）。

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `DSH_BIN` | 自动探测 | `@deepseek-ai/dsh/lib/bin.js` 的路径 |
| `DSH_HOME` | `~/.dsh` | DSH 数据目录 |
| `DSH_BRIDGE_PROFILE` | `agy-bridge` | 桥接器使用的 DSH headless profile 名称 |
| `DSH_BRIDGE_WEB_PROFILE` | `web` | 读取模型渠道、默认模型、`dsh-free-search` 与 MCP 列表的源 profile |
| `DSH_BRIDGE_PROVIDER` | *(跟随 DSH 默认)* | 裸模型名优先查找的主 provider |
| `DSH_BRIDGE_MODEL` | *(跟随源配置)* | 可选的默认模型覆盖（格式 `provider/model`） |
| `DSH_BRIDGE_EFFORT` | *(跟随模型/源配置)* | 可选的默认思考深度覆盖（`off`..`max`） |
| `DSH_BRIDGE_TIMEOUT` | `600` | 默认单次任务超时秒数（`10`–`840`，为 Antigravity 的 `900s` 超时预留余量） |
| `DSH_BRIDGE_PERMISSION_MODE` | `read-only` | `dsh_run` 未显式传 `permission_mode` 时的默认权限 |
| `DSH_BRIDGE_SYNC_MCP` | *(空，默认不同步)* | 逗号分隔的要从源 profile 同步的 MCP `id` 或 `serverName`；设为 `*` 则同步全部已启用且程序/URL 有效的条目 |
| `DSH_BRIDGE_OFFICE` | `true` | 设为 `0` 或 `false` 可关闭内置 Office 套件挂载 |
| `DSH_BRIDGE_FREE_SEARCH` | `true` | 设为 `0` 或 `false` 可关闭 `dsh-free-search` 挂载 |
| `DSH_BRIDGE_SETTINGS` | `~/.dsh/agy-bridge.json` | 自定义 UI 设置 JSON 文件路径 |
| `DSH_BRIDGE_MCP_NAME` | `agy-dsh-bridge_dsh-bridge`（插件）/ `dsh-bridge`（独立） | 启动时用于核对超时对齐的服务名 |
| `AGY_CONFIG_DIR` | `~/.gemini/config` | 覆盖 Antigravity 配置目录路径 |

---

## 凭据读取与隐私边界

- **凭据来源**：按需读取 `~/.dsh/.credentials.yaml` 中的 `refs.<apiKeyEnv>`，未找到时回退到环境变量 `process.env[apiKeyEnv]`。
- **使用范围**：桥接进程仅在为 OpenAI 兼容渠道拉取 `GET {baseURL}/models` 时在内存中附带请求头；实际对话请求的鉴权仍完全由 DSH 自身进程处理。
- **零泄露保证**：任何 API Key、请求头密钥都不会写入 `~/.dsh/agy-bridge.json`，不会出现在日志、标准输出、工具返回文本或设置界面中（界面仅展示布尔状态“已配置 / 未配置”，HTTP 报错也会对敏感字符串脱敏）。

---

## 与 `web` Profile 共用 `~/.dsh/sessions` 的注意事项

`agy-bridge` 与 DSH `web` profile 共用 `~/.dsh/sessions` 会话目录：
1. **历史记录互通**：通过 `dsh_run` 跑过的任务会保存在 `~/.dsh/sessions` 中，可在 DSH 历史里看到。
2. **不能用 `dsh_run` 续聊网页端创建的 Preset 会话**：在 DSH Web/Desktop 界面新建的会话通常绑定了 `agentPreset`（例如 `standard`），而 `dsh-headless` 不加载 preset 组合，因此把网页端的 `session_id` 传给 `dsh_run` 会被 DSH 拒绝。只有通过 `agy-bridge` / `headless` 创建的 `session_id` 才能用 `dsh_run` 续聊。
3. **续聊时 `cwd` 必须一致**：DSH 会严格校验 `--session-id` 对应的工作区 `cwd`。
4. **避免并发写同一会话**：不要在同一时间从 DSH GUI 和 `dsh_run` 驱动同一个 `session_id`。

---

## 自检与开发

### 语法检查与端到端自检

```bash
node --check dsh-mcp.mjs
node selftest.mjs
```

如需指定冒烟测试模型：

```bash
DSH_SELFTEST_MODEL=deepseek-official/deepseek-flash node selftest.mjs
```

### 重新打包单文件界面（仅开发者修改 `ui-src/` 时需要）

普通用户无需执行 `npm install`，仓库已内置构建好的单文件 `ui/settings.html`。若二次开发修改了 `ui-src/`：

```bash
npm install
npm run build:ui
```

### 卸载与回滚

```bash
node uninstall.mjs
# 可选参数：
#   --remove-profile   同时删除 ~/.dsh/profiles/agy-bridge
#   --remove-settings  同时删除 ~/.dsh/agy-bridge.json
```

也可直接运行 `uninstall.cmd`（Windows）或 `./uninstall.sh`（macOS / Linux）。

---

## 开源协议

[MIT](./LICENSE)
