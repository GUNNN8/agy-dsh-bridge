<div align="center">
  <img src="https://raw.githubusercontent.com/GUNNN8/agy-dsh-bridge/main/assets/logo.svg" alt="agy-dsh-bridge logo" width="88" height="88" />
  <h1>agy-dsh-bridge</h1>
  <p><b>简体中文</b> · <a href="https://github.com/GUNNN8/agy-dsh-bridge/blob/main/README.en.md">English</a></p>
  <p>
    <a href="https://www.npmjs.com/package/agy-dsh-bridge"><img src="https://img.shields.io/npm/v/agy-dsh-bridge.svg" alt="npm version" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node-%3E%3D20-339933.svg" alt="Node >= 20" /></a>
    <a href="https://modelcontextprotocol.io/"><img src="https://img.shields.io/badge/Protocol-MCP%20%2B%20MCP%20Apps-6366f1.svg" alt="MCP Compatible" /></a>
    <img src="https://img.shields.io/badge/Runtime%20Deps-0-0ea5e9.svg" alt="Zero Runtime Dependencies" />
    <a href="https://glama.ai/mcp/servers/GUNNN8/agy-dsh-bridge"><img src="https://glama.ai/mcp/servers/GUNNN8/agy-dsh-bridge/badges/score.svg" alt="GUNNN8/agy-dsh-bridge MCP server" /></a>
  </p>
</div>

一个**零运行时第三方依赖**的 MCP 桥接器与 Antigravity 侧边栏可视化插件，让 [Antigravity (`agy`)](https://antigravity.google/) 能够以**原生异步后台模式**调用本地无头 **DSH (DeepSeek Harness / DeepSeekRuntime)**，并提供多渠道模型自动发现、超时/看门狗/并发护栏、**侧边栏实时会话流与零 AGY 额度轻追问**以及可视化设置面板。

<table>
  <tr>
    <td align="center" width="36%">
      <img src="https://raw.githubusercontent.com/GUNNN8/agy-dsh-bridge/main/assets/preview-chat.png" alt="DSH Bridge 侧边栏流式聊天与可折叠活动轨迹" />
      <br /><sub><b>侧边栏流式聊天（0 AGY Token 续聊 · 活动轨迹 · 引用到主对话）</b></sub>
    </td>
    <td align="center" width="64%">
      <img src="https://raw.githubusercontent.com/GUNNN8/agy-dsh-bridge/main/assets/preview-settings.png" alt="DSH Bridge 模块化可视化设置与 Bento 运行环境面板" />
      <br /><sub><b>可视化设置面板（运行环境状态 · 模型渠道 · 权限与 MCP 同步）</b></sub>
    </td>
  </tr>
</table>

---

## 核心特性

- **零运行时第三方 npm 依赖**：仅使用 Node.js 内置模块（`>= 20`）以及目标机已安装的 `@deepseek-ai/dsh` 内部依赖（复用其自带的 `yaml` 解析器）。
- **克制且隔离的 AI 工具面（仅 2 个工具）**：
  - `dsh_list_models`：读取 DSH 源配置（默认 `web`）下的所有已配置渠道（对 OpenAI 兼容端点实时拉取 `GET /models`，带 60 秒缓存和静态配置回退）以及内置 `deepseek-official`，并标注当前默认模型。
  - `dsh_run`：通过 `stdin` 把任务传给 DSH headless 模式（突破 Windows 32 KB 命令行长度限制），返回最终答案与用于续聊的 `session_id`。仅在用户明确点名使用 DSH / DeepSeek 时调用。
- **Antigravity 原生异步后台模式 & 丰富进度流（v0.4.0 / v0.5.0）**：
  - 通过插件 `mcp_config.json` 配置 `timeoutSeconds: -1` 与 `tools.dsh_run.background: "always"`，在 Antigravity 中每次调用 `dsh_run` 都会**立即返回后台任务 ID**，不阻塞主代理继续其他开发任务；任务完成后由 Antigravity 自动推送结果并唤醒主代理。
  - 桥接器完整捕获 DSH `--json` 的 `thinking`、`text`、`tool_call(input)`、`tool_result` 与 `step_end(usage)` 事件（统一脱敏并打时间戳），按最多每 2 秒限流合并推送到 `notifications/progress`（含思考摘要、工具名与关键参数、结果状态/长度、每步 token 用量及 15 秒心跳），直接写入 Antigravity 原生后台任务日志；可通过 `manage_task` 随时查看或取消（取消时毫秒级下发 `notifications/cancelled` 终止整棵 DSH 子进程树）。
  - **天然向后兼容**：其他不支持 `tools.<name>.background` 的标准 MCP 客户端会自动按普通同步方式调用 `dsh_run`。
- **长任务护栏（超时、双看门狗、并发与防重）**：
  - 内置可配置总超时（默认 `1800` 秒、常规范围 `10`–`3600` 秒、高级上限 `7200` 秒）、启动看门狗（`180` 秒）与空闲看门狗（默认 `1200` 秒，`xhigh`/`max` 思考深度自动抬高至 `1800` 秒），以及全局并发上限、进程内 `per-session` 锁与新会话重复提交拦截。
- **Antigravity 侧边栏持久化会话列表、流式聊天与设置面板（MCP App，v0.5.0）**：
  - 安装为标准 Antigravity 插件（`agy-dsh-bridge`），在**左侧边栏**和**右侧面板 `+` 菜单**提供 **DSH Bridge** 入口（右侧栏开启 `hideFloatingComposer: true`，避免底部浮动输入框遮挡聊天栏）。
  - **两级会话列表与零 AGY 额度聊天（「会话」页）**：按 `session_id` 将多轮运行聚合为统一会话并轻量持久化至 `~/.dsh/agy-bridge-sessions.json`（重启 Antigravity 不丢记录），支持「活跃 / 已归档」筛选、**`+ 新会话`**、以及每条会话右侧 `⋯` 菜单的复制 `session_id`、归档/恢复与删除（删除确认弹窗默认仅移除桥接器索引，可选勾选同时清理 `~/.dsh/sessions/` 原始目录及对应 `session_projcache` 缓存）。
  - **全高无框流式聊天视图与一体化吸底输入栏**：点进会话可连续查看多轮对话——右对齐用户气泡、**可折叠竖线轨道活动轨迹**（连续 `thinking` 与多轮工具调用运行中自动展开、完成后自动折叠为一行摘要，并尊重手动展开/收起）、独立呈现的安全 Markdown 助手正文、静默时长与手动上滑浮出的 `↓ 回到底部` 按钮。每条 DSH 回复支持独立勾选「引用」，选好关键回复后一键 **引用到对话 (N)** 附为主对话上下文 pill（总上限 `16,000` 字，发送前 0 token，在 `global` 视图自动降级为 **复制引用 (N)**）。一体化底部输入栏支持本会话**模型 & 思考深度**切换、四档**权限切换与沿用**、基于 DSH 真实请求压力计算的 **SVG 上下文占用圆环**，以及**双轨附件选取**（搜索引用工作区文件 + 选择本机文件/`Ctrl+V` 粘贴截图暂存，由 DSH `read` / `read_image` 读取）。
  - **可视化设置（「设置」页）**：可直接查看 DSH 运行环境与宿主后台模式状态、选择首选模型渠道、调整默认超时（`10`–`3600` 秒）和默认权限级别、开关内置 Office / `dsh-free-search`，并用**勾选框**选择要从 DSH 同步哪些 MCP 插件，无需手改 JSON 或环境变量。
  - 所有界面工具（`dsh_settings_*`、`dsh_sessions_*`、`dsh_session_*`、`dsh_runs_list`、`dsh_run_events`、`dsh_run_cancel`、`dsh_workspace_files`、`dsh_attachment_stage`）均通过 `_meta.ui.visibility: ["app"]` 对 AI 模型隐藏，AI 对话侧仍然只看到 `dsh_list_models` 和 `dsh_run`。
- **多渠道通用 & 官方直连兼容**：
  - 即使只配置了官方 `deepseek-official`（没有自建网关）也可开箱即用。
  - `dsh_run` 同时兼容 `渠道名/模型名`（如 `deepseek-official/deepseek-flash`）与裸 `模型名` 写法。
- **跨平台支持（Windows / macOS / Linux）**：
  - 自动从 `DSH_BIN`、Windows `%APPDATA%\npm`、Node 安装前缀、`PATH`（含 `realpathSync` 符号链接解析）以及 `npm root -g` 定位 `@deepseek-ai/dsh/lib/bin.js`。
  - 支持 `notifications/progress`（15 秒心跳与实时工具事件）和 `notifications/cancelled`（跨平台终止整棵 DSH 子进程树）。

---

## 前置条件

1. **Node.js >= 20**
2. **DSH (`@deepseek-ai/dsh`)**：已全局安装（`npm install -g @deepseek-ai/dsh`）或可通过 `DSH_BIN` 指定路径，且已在 DSH 中配置好凭据（`~/.dsh/.credentials.yaml` 或 `DEEPSEEK_API_KEY` 等环境变量）。
3. **Antigravity (`agy`)**

---

## 安装

### 方式一：通过 npm / npx 一键安装（推荐）

无需克隆仓库，直接运行：

```bash
npx -y agy-dsh-bridge install
```

或全局安装后再执行：

```bash
npm install -g agy-dsh-bridge
agy-dsh-bridge install
```

> 通过 `npx` 或全局 npm 安装时，安装器会自动把零依赖运行时文件（`dsh-mcp.mjs`、`lib/`、`ui/settings.html` 等）**自包含拷贝**到 `~/.gemini/config/plugins/agy-dsh-bridge/`，并在 `mcp_config.json` 中使用 `${PLUGIN_ROOT}/dsh-mcp.mjs`——即使后续清理 npm / `npx` 缓存，插件依然永久可用。

### 方式二：从源码仓库安装（适合二次开发）

下载或克隆本仓库后，在目录中执行跨平台安装命令（默认直接引用当前源码目录，修改代码后刷新 MCP 即可生效；如需强制拷贝运行文件可加 `--copy`）：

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
3. **Antigravity 插件（`~/.gemini/config/plugins/agy-dsh-bridge/`）**：写入 `plugin.json`、`assets/logo.svg`、`README.md` 与 `mcp_config.json`（默认配置 `timeoutSeconds: -1` 与 `tools.dsh_run.background: "always"`，并保留自定义 `env`；通过 npm / `npx` 安装时同时拷贝完整运行时文件）。若你之前在 `~/.gemini/config/mcp_config.json` 注册过旧版独立 `dsh-bridge` 条目，安装器会自动备份、迁移其中的自定义配置并移除重复条目。

### 升级与迁移

无论是从 npm 升级到新版还是从 `v0.3.x` 迁移，只需重新运行安装命令即可：

```bash
npx -y agy-dsh-bridge@latest install
# 源码仓库用户：node install.mjs
```

- 安装器会自动覆盖更新自包含运行时文件，并将旧版 `mcp_config.json` 中的正数 `timeoutSeconds`（例如 `900`）平滑迁移为 `-1`，同时写入 `tools.dsh_run.background: "always"`，以启用 Antigravity 原生异步后台模式与长任务超时上限。
- 若你希望保留自定义的正数超时值，可传入 `--keep-timeout` 参数：
  ```bash
  npx -y agy-dsh-bridge install --keep-timeout
  ```
- **热重载提醒**：重跑安装命令更新 `mcp_config.json` 会触发 Antigravity Desktop Hub 热重载，优雅终止当前运行中的后台 DSH 任务（详见[进程生命周期与热重载](#进程生命周期与热重载)）。

> **独立 MCP 模式（不启用插件 UI）**：可运行 `npx -y agy-dsh-bridge install --mode standalone`（或 `node install.mjs --mode standalone`），仅向 `~/.gemini/config/mcp_config.json` 写入服务条目（通过 npm / `npx` 运行时会自动将运行时拷贝至 `~/.dsh/agy-bridge-runtime/`，同样支持升级迁移与 `--keep-timeout`）。

安装完成后，请重启 Antigravity（或等待 Hub 自动热重载 / 刷新 MCP 服务），即可在侧边栏看到 **DSH Bridge**。

---

## 使用方式

### Antigravity 原生异步后台模式

在 Antigravity 中，插件默认启用 `timeoutSeconds: -1` 与 `tools.dsh_run.background: "always"`：
- **提交即返回，不阻塞主代理**：每次调用 `dsh_run` 会立即返回 Antigravity 原生后台任务 ID，主代理可马上继续其他开发或分析工作；DSH 在后台独立完成后，Antigravity 会自动推送结果并唤醒主代理，无需人工或模型轮询。
- **实时进度与中途取消**：桥接器持续通过 `notifications/progress` 上报轮次、工具调用、已耗时与上次事件间隔，直接写入 Antigravity 原生后台任务日志。主代理或用户可随时通过 `manage_task` 查看实时日志，或执行取消操作——取消时 Antigravity 会在毫秒级发送 `notifications/cancelled`，桥接器随即终止整棵 DSH 子进程树。
- **向后兼容标准 MCP 客户端**：在不支持 `tools.<name>.background` 的其他标准 MCP 客户端中，`dsh_run` 会自动按普通同步工具方式运行并等待结果返回。

### 侧边栏会话监视、轻追问与可视化设置面板

在 Antigravity **左侧边栏**或**右侧面板 `+` 菜单**点击 **DSH Bridge**，顶部可在 **会话** 与 **设置** 两个视图间切换：

#### 1. 会话列表与流式聊天（v0.5.0）
- **持久化多轮会话列表**：按 `session_id` 将主代理 `dsh_run` 与面板追问聚合为统一会话并持久化至 `~/.dsh/agy-bridge-sessions.json`（最多保留 50 条，重启不丢失）；支持「活跃 / 已归档」切换、顶部 **`+ 新会话`** 直接发起零 AGY token 对话，以及每条会话右侧 `⋯` 菜单的复制 `session_id`、归档/取消归档与删除（删除确认框默认仅删桥接器索引与暂存附件，可选勾选同时清理 `~/.dsh/sessions/` 原始目录与 `session_projcache` 投影缓存；运行中会话需先停止再删）。
- **全高无框流式聊天视图**：点进任一会话即可连续查看多轮完整对话——右对齐用户气泡、聚合连续 `thinking` 与多轮工具调用的**竖线轨道活动轨迹**（运行中自动展开，完成后自动折叠为一行摘要，点击可随时展开检查入参与返回结果）、独立排版的 Markdown 过程说明与最终回复。默认智能吸底，手动上翻时右下角浮出 `↓ 回到底部` 按钮；深度思考静默期间单行提示「思考中 · 已静默 Ns」。
- **零 AGY 额度多轮对话与吸底工具栏**：
  - 提交采用 **fire-and-forget** 解耦执行（切换面板或重载不会误杀 DSH），复用同一套全局并发上限与 `per-session` 锁，支持随时点击 **停止** 终止整棵 DSH 子进程树，全程 **0 AGY token 消耗**。
  - **模型 & 思考深度切换**：在输入框下方随时为本会话下一轮切换模型与 `reasoning_effort`（不改动全局默认设置）。
  - **四档权限切换与沿用**：支持 `read-only` / `workspace-write` / `auto` / `danger-full-access`（高危权限醒目警示），续聊自动沿用该会话上次权限级别。
  - **真实上下文占用圆环**：按 DSH 最近一步请求上下文压力 `(inputTokens + cacheReadTokens + cacheWriteTokens) / contextWindow` 实时渲染 SVG 圆环，点击可看占用占比与会话累计消耗。
  - **双轨附件选取（`+` 与 `Ctrl+V`）**：支持搜索勾选当前工作区文件（零拷贝引用路径），也支持选择本机文件或直接 `Ctrl+V` 粘贴截图（单文件 ≤ `4 MiB`，暂存至 `~/.dsh/.agy-bridge-tmp/attachments/`，`0o600` 权限，交由 DSH `read` / `read_image` 读取）。
- **多选「引用到主对话」**：每条 DSH 回复底部带独立「引用」复选框，挑选 1~N 条关键回复后点击顶部 **引用到对话 (N)** 即可通过 `updateModelContext` 附到主对话输入框 pill（总上限 `16,000` 字，始终附带 `session_id` 与 `cwd`，发送前 0 token；在 `global` 视图自动降级为 **复制引用 (N)**）。

#### 2. 可视化设置
- **运行环境与后台模式状态**：展示 DSH 安装探测结果、宿主 `mcp_config.json` 超时配置（如 `timeoutSeconds: -1` 不限时长）与原生后台模式（`tools.dsh_run.background: "always"`）生效状态；当宿主省略 `timeoutSeconds`（默认 `180` 秒）或配置了小于桥接器默认超时 `+ 60` 秒余量的正数时，会提示未对齐告警。
- **默认模型与思考深度**：类似 DSH 的可搜索分组模型选择器，支持跨自定义网关、`deepseek-official` 与 `deepseek-account`（若已登录）点选默认模型及 `reasoning_effort`，也可选择“自动”跟随 DSH 默认模型（仅写入 `~/.dsh/agy-bridge.json`，不会覆盖你的 DSH 网页端默认设置）。
- **默认超时**（常规范围 `10`–`3600` 秒，默认 `1800` 秒；若通过 `DSH_BRIDGE_MAX_TIMEOUT` 放宽上限最高可达 `7200` 秒）与 **默认运行权限级别**（`read-only` / `workspace-write` / `auto` / `danger-full-access`）。
- **高级设置**：源 DSH Profile（默认 `web`）、裸模型名首选渠道（`primaryProvider`）以及各渠道连接/凭据状态表。
- **扩展能力与 MCP 同步**：按需显示已检测到的 DSH 内置 Office 套件与 `dsh-free-search` 开关（未安装时自动隐藏），并自动扫描源 Profile 中所有 `@deepseek-ai/dsh-mcp-client` 条目生成勾选框（自动跳过已在源配置禁用或缺少程序/URL 的条目）。

界面保存的配置写入 `~/.dsh/agy-bridge.json`（绝不存储任何 API Key），下次调用 `dsh_list_models` 或 `dsh_run` 时立即生效。

> **关于工作区 `cwd`**：`dsh_run` 会要求 Antigravity 传入当前打开的项目工作区路径；若未传 `cwd`，桥接器会自动向客户端请求 MCP `roots/list` 工作区根目录，仍不可用时回退到用户主目录（绝不把插件安装目录当成默认工作区）。

### 对话触发示例

仅在你明确提到 DSH / DeepSeek 时才会调用：
- 「用 `dsh_list_models` 看看当前 DSH 有哪些可用模型」
- 「用 `dsh_run` 让 DSH 以当前项目为 `cwd` 帮我后台审查一下 `src/` 目录，你先继续处理下一个需求」
- 「接着刚才的 `session_id` 让 DSH 补充单元测试」

---

## 超时、看门狗与并发护栏

针对后台长任务（尤其是大仓库审查或高思考深度推理），v0.4.0 在桥接器内部内置了完整的超时、双看门狗、并发与防重护栏：

### 执行超时与双看门狗

| 保护机制 | 默认值 | 可调范围 / 开关 | 环境变量 |
|---|---|---|---|
| **单次执行总超时** | `1800` 秒（30 分钟） | 常规 `10`–`3600` 秒（60 分钟）；高级上限最高 `7200` 秒 | `DSH_BRIDGE_TIMEOUT` / `DSH_BRIDGE_MAX_TIMEOUT` |
| **启动看门狗** | `180` 秒 | `10`–`600` 秒；设 `0` 关闭 | `DSH_BRIDGE_STARTUP_TIMEOUT` |
| **空闲看门狗** | `1200` 秒（20 分钟） | `60`–`3600` 秒；设 `0` 关闭（`xhigh`/`max` 启用时自动 `>= 1800` 秒） | `DSH_BRIDGE_IDLE_TIMEOUT` |

关键行为规则：
1. **启动看门狗**：子进程 spawn 后若在规定时间内（默认 `180` 秒）未收到 DSH 的首条 `session` 事件，即判定启动异常并自动止损终止。
2. **空闲看门狗与深度推理保护**：
   - DSH `--json` 仅在每个步骤提交点（commit point）输出事件，深度思考单步期间 `stdout` 会保持静默。因此当 `reasoning_effort` 为 `xhigh` 或 `max` 且空闲看门狗处于开启状态（`> 0`）时，有效空闲阈值会自动抬高至**至少 `1800` 秒**，避免深度推理单步静默被误杀。
   - **严格的重置信号**：仅当 DSH 子进程 `stdout` 输出完整行时才重置空闲计时；桥接器自身的 15 秒心跳通知与子进程 `stderr` 输出**均不重置**空闲计时（防止 429/网络重试刷屏掩盖真正卡死）。
   - **与总超时的冲突规避**：当有效空闲看门狗 `>=` 当前任务总超时时，视为自动关闭空闲看门狗（结果头部标注 `idle=off(>=timeout)`），避免两个计时器冲突造成误判。
3. **超时 / 看门狗阶段性成果恢复提示**：当任务因总超时或看门狗被终止、且 DSH 已成功创建会话时，结果头部会醒目给出 `session_id` 与续聊总结提示（例如用该 `session_id` 续聊请 DSH 总结已有发现），方便零成本回收阶段性成果。

### 并发上限与防重护栏

- **全局并发上限**：默认全局最多同时运行 **`3`** 个 `dsh_run` 任务（通过 `DSH_BRIDGE_MAX_CONCURRENT` 配置，范围 `1`–`5`）。达到上限时**直接拒绝、不排队**，并返回当前运行中任务清单（含工作区、会话与已运行时长），等待任一任务完成通知到达后再重试即可。
- **进程内 `per-session` 锁**：同一 `session_id` 禁止在桥接进程内并发执行，避免并发写破坏会话状态。
- **新会话防重复提交**：在全异步模式下，若已有运行中的任务具有完全相同的 `(task, cwd)`，新提交的重复请求会被立即拒绝，防止模型在等待期间误重复提交同一任务。

---

## 4 档运行权限与风险说明

| 权限级别 | 行为说明 | 风险提示 |
|---|---|---|
| `read-only` *(默认)* | 仅读取 `cwd` 目录下的文件，不可修改文件或执行写入类操作。 | 低风险（推荐默认，最适合后台并行审查） |
| `workspace-write` | 允许修改 `cwd` 下的文件，并在 DSH 沙箱中执行命令。 | 中等风险 |
| `auto` | 挂载 `@deepseek-ai/dsh-experimental-auto-review`，由模型逐条审查操作是否符合你的指令后，以**无沙箱**权限执行。 | **中高风险**：模型审查属于概率性判断而非系统级强沙箱，能用 `workspace-write` 时建议优先用后者。 |
| `danger-full-access` | **无沙箱、无任何安全审查的完全主机权限**。 | **高风险**：可执行/读写/删除当前系统用户有权访问的一切资源，仅在完全信任且明确需要时使用。 |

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
| `DSH_BRIDGE_TIMEOUT` | `1800` | 默认单次任务超时秒数（常规范围 `10`–`3600`；上限受 `DSH_BRIDGE_MAX_TIMEOUT` 约束） |
| `DSH_BRIDGE_MAX_TIMEOUT` | `3600` | 高级配置：单次任务超时的允许上限秒数，最高可放宽至 `7200` 秒 |
| `DSH_BRIDGE_STARTUP_TIMEOUT` | `180` | 启动看门狗秒数（`10`–`600`，`0` 关闭）；spawn 后未收到首条 `session` 事件即止损 |
| `DSH_BRIDGE_IDLE_TIMEOUT` | `1200` | 空闲看门狗秒数（`60`–`3600`，`0` 关闭）；`xhigh`/`max` 且开启时自动 `>= 1800`，仅 DSH `stdout` 完整行重置 |
| `DSH_BRIDGE_MAX_CONCURRENT` | `3` | 全局允许并发运行的 `dsh_run` 最大数量（`1`–`5`），超限直接拒绝不排队 |
| `DSH_BRIDGE_PERMISSION_MODE` | `read-only` | `dsh_run` 未显式传 `permission_mode` 时的默认权限 |
| `DSH_BRIDGE_SYNC_MCP` | *(空，默认不同步)* | 逗号分隔的要从源 profile 同步的 MCP `id` 或 `serverName`；设为 `*` 则同步全部已启用且程序/URL 有效的条目 |
| `DSH_BRIDGE_OFFICE` | `true` | 设为 `0` 或 `false` 可关闭内置 Office 套件挂载 |
| `DSH_BRIDGE_FREE_SEARCH` | `true` | 设为 `0` 或 `false` 可关闭 `dsh-free-search` 挂载 |
| `DSH_BRIDGE_SETTINGS` | `~/.dsh/agy-bridge.json` | 自定义 UI 设置 JSON 文件路径 |
| `DSH_BRIDGE_SESSIONS_FILE` | `~/.dsh/agy-bridge-sessions.json` | 自定义侧边栏持久化会话索引 JSON 文件路径 |
| `DSH_BRIDGE_MCP_NAME` | `agy-dsh-bridge_dsh-bridge`（插件）/ `dsh-bridge`（独立） | 启动与设置面板用于核对宿主超时配置（含 `-1` 与后台模式）的服务名 |
| `AGY_CONFIG_DIR` | `~/.gemini/config` | 覆盖 Antigravity 配置目录路径 |

---

## 凭据读取、安全加固与隐私边界

- **凭据来源与使用范围**：按需读取 `~/.dsh/.credentials.yaml` 中的 `refs.<apiKeyEnv>`（未找到时回退到 `process.env[apiKeyEnv]`），仅在为 OpenAI 兼容渠道拉取 `GET {baseURL}/models` 时在内存中附带请求头；实际对话请求的鉴权仍完全由 DSH 自身进程处理。
- **临时补丁隔离与早删**：
  - 每次运行生成的临时运行时补丁均写入私有目录 `~/.dsh/.agy-bridge-tmp/`（目录权限 `0o700`、文件权限 `0o600`），且桥接器启动时会自动清扫已死 PID 遗留的临时文件。
  - 当桥接 profile 未开启 `patchReload: "live"` 且未挂载 `@deepseek-ai/dsh-hmr`、`@deepseek-ai/dsh-config-editor`、`@deepseek-ai/dsh-plugin-manager` 或 `@deepseek-ai/dsh-web-app` 时，桥接器在收到 DSH 首条 `session` 事件后即刻删除临时补丁文件，将磁盘暴露窗口压缩到毫秒级；若启用了上述热重载/动态配置能力或发生异常退出，则自动退回由 `finally` 在任务结束时兜底删除。
- **全链路输出脱敏**：最终回答 `answer`（包括纯文本内容与结构化输出）以及所有错误信息（含 HTTP 与子进程报错）均经过统一脱敏处理。收集渠道自定义 HTTP 请求头时，仅采集命中敏感键名模式的请求头（如 `Authorization`、`Cookie`、`*api-key*`、`*token*`、`*secret*` 等，并同步提取 `Bearer` 裸 token），避免 `Content-Type: application/json` 等普通非敏感头误伤正常回答正文。
- **零泄露保证**：任何 API Key、请求头密钥都不会写入 `~/.dsh/agy-bridge.json`，也不会暴露给侧边栏设置界面（界面仅展示布尔状态“已配置 / 未配置”）。

---

## 进程生命周期与热重载

- **Desktop Hub 全局单例与同生共死机制**：
  - 在 Antigravity Desktop Hub 中，`agy-dsh-bridge` 作为全局单例常驻运行，跨会话共享同一个桥接进程与并发配额。
  - 后台 DSH 子进程与 MCP 桥接进程**同生共死**：重启 Antigravity、禁用/开关插件，或重新运行 `node install.mjs`（修改 `mcp_config.json` 会触发 Hub 热重载）均会触发桥接器优雅终止当前所有运行中的后台 DSH 任务。
  - 已持久化的会话位于 `~/.dsh/sessions`，中断后仍可直接用对应的 `session_id` 续聊恢复。
- **异常崩溃后的孤儿进程清扫**：
  - 桥接器使用轻量 pidfile（`~/.dsh/.agy-bridge-tmp/running-children.json`，权限 `0o600`）登记运行中子进程的 PID 与进程启动时间（防止系统 PID 复用误杀）。
  - 若宿主发生异常崩溃导致子进程未能随父进程退出，桥接器在下次启动时会自动校验并清扫残留的孤儿 DSH 进程。

---

## 与 `web` Profile 共用 `~/.dsh/sessions` 的注意事项

`agy-bridge` 与 DSH `web` profile 共用 `~/.dsh/sessions` 会话目录：
1. **历史记录互通**：通过 `dsh_run` 跑过的任务会保存在 `~/.dsh/sessions` 中，可在 DSH 历史里看到。
2. **不能用 `dsh_run` 续聊网页端创建的 Preset 会话**：在 DSH Web/Desktop 界面新建的会话通常绑定了 `agentPreset`（例如 `standard`），而 `dsh-headless` 不加载 preset 组合，因此把网页端的 `session_id` 传给 `dsh_run` 会被 DSH 拒绝。只有通过 `agy-bridge` / `headless` 创建的 `session_id` 才能用 `dsh_run` 续聊。
3. **续聊时 `cwd` 必须一致**：DSH 会严格校验 `--session-id` 对应的工作区 `cwd`。
4. **避免跨端并发写同一会话**：桥接器进程内已对同一 `session_id` 加锁，但仍请勿在同一时间从 DSH GUI 和 `dsh_run` 驱动同一个 `session_id`。

---

## 自检与开发

### 离线单元测试（零 LLM 额度消耗）

验证超时/双看门狗、并发与防重护栏、临时补丁隔离与早删、输出脱敏、pidfile 清扫、安装器迁移，以及 v0.5.0 事件总线、持久化多轮会话聚合、归档/删除护栏、上下文占用计算、模型与四档权限覆盖、双轨附件安全校验与 UI 包完整性：

```bash
npm test
# 等价于：
node --test test/v04-guardrails.test.mjs test/v05-stream-runs.test.mjs test/v051-npm-packaging.test.mjs
```

### 语法检查与端到端自检

```bash
npm run check
npx -y agy-dsh-bridge selftest
# 源码仓库用户：node selftest.mjs
```

如需指定冒烟测试模型：

```bash
DSH_SELFTEST_MODEL=deepseek-official/deepseek-flash npx -y agy-dsh-bridge selftest
```

### 重新打包单文件界面（仅开发者修改 `ui-src/` 时需要）

普通用户无需执行 `npm install`，仓库已内置构建好的单文件 `ui/settings.html`。若二次开发修改了 `ui-src/`：

```bash
npm install
npm run build:ui
```

### 卸载与回滚

```bash
npx -y agy-dsh-bridge uninstall
# 全局安装用户：agy-dsh-bridge uninstall
# 源码仓库用户：node uninstall.mjs
#
# 可选参数：
#   --remove-profile   同时删除 ~/.dsh/profiles/agy-bridge
#   --remove-settings  同时删除 ~/.dsh/agy-bridge.json
```

源码仓库也提供快捷脚本 `uninstall.cmd`（Windows）或 `./uninstall.sh`（macOS / Linux）。

---

## 开源协议

[MIT](https://github.com/GUNNN8/agy-dsh-bridge/blob/main/LICENSE)
