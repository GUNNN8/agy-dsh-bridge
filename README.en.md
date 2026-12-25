<div align="center">
  <img src="https://raw.githubusercontent.com/GUNNN8/agy-dsh-bridge/main/assets/logo.svg" alt="agy-dsh-bridge logo" width="88" height="88" />
  <h1>agy-dsh-bridge</h1>
  <p><a href="https://github.com/GUNNN8/agy-dsh-bridge/blob/main/README.md">简体中文</a> · <b>English</b></p>
  <p>
    <a href="https://www.npmjs.com/package/agy-dsh-bridge"><img src="https://img.shields.io/npm/v/agy-dsh-bridge.svg" alt="npm version" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
    <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node-%3E%3D20-339933.svg" alt="Node >= 20" /></a>
    <a href="https://modelcontextprotocol.io/"><img src="https://img.shields.io/badge/Protocol-MCP%20%2B%20MCP%20Apps-6366f1.svg" alt="MCP Compatible" /></a>
    <img src="https://img.shields.io/badge/Runtime%20Deps-0-0ea5e9.svg" alt="Zero Runtime Dependencies" />
    <a href="https://glama.ai/mcp/servers/GUNNN8/agy-dsh-bridge"><img src="https://glama.ai/mcp/servers/GUNNN8/agy-dsh-bridge/badges/score.svg" alt="GUNNN8/agy-dsh-bridge MCP server" /></a>
  </p>
</div>

A **zero-runtime-dependency** MCP bridge and Antigravity sidebar plugin that connects [Antigravity (`agy`)](https://antigravity.google/) to **DSH (DeepSeek Harness / DeepSeekRuntime)** in headless mode (`dsh-headless`) with **native async background execution**, multi-provider model discovery, timeout/watchdog/concurrency guardrails, a **live sidebar run monitor with zero-AGY-token follow-up chat**, and an interactive settings panel.

<table>
  <tr>
    <td align="center" width="36%">
      <img src="https://raw.githubusercontent.com/GUNNN8/agy-dsh-bridge/main/assets/preview-chat.png" alt="DSH Bridge sidebar streaming chat with collapsible Activity Trace and Quote to Chat" />
      <br /><sub><b>Sidebar Streaming Chat (0 AGY Tokens · Activity Trace · Quote to Chat)</b></sub>
    </td>
    <td align="center" width="64%">
      <img src="https://raw.githubusercontent.com/GUNNN8/agy-dsh-bridge/main/assets/preview-settings.png" alt="DSH Bridge modular Settings panel with Bento status grid" />
      <br /><sub><b>Visual Settings Panel (Environment Status · Models · Permissions &amp; MCP Sync)</b></sub>
    </td>
  </tr>
</table>

---

## Key Features

- **Zero runtime npm dependencies**: Runs solely on Node.js built-in modules (`>= 20`) and the `@deepseek-ai/dsh` installation already present on your machine (including its internal `yaml` parser).
- **Minimal, context-isolated tool surface for the AI model (2 tools only)**:
  - `dsh_list_models`: Lists available chat models across all providers configured in your DSH source profile (live `GET /models` with 60s cache + static fallback for OpenAI-compatible endpoints) plus built-in `deepseek-official`, along with the current DSH default model.
  - `dsh_run`: Sends a task via `stdin` (no Windows 32 KB command-line limit) to headless DSH and returns the final answer + `session_id` for continuation. Prompt instructions ensure Antigravity invokes DSH only when you explicitly ask for it.
- **Native Async Background Mode & Rich Progress Stream (v0.4.0 / v0.5.0)**:
  - Through the plugin's `mcp_config.json` (`timeoutSeconds: -1` and `tools.dsh_run.background: "always"`), every `dsh_run` call in Antigravity **immediately returns a background task ID**, letting the main agent keep working on other tasks without blocking; once DSH finishes, Antigravity automatically pushes the result and wakes the main agent.
  - The bridge captures the full `dsh --json` stream (`thinking`, `text`, `tool_call` with parsed inputs, `tool_result`, and `step_end` token `usage`), redacts secrets, timestamps every event, and coalesces updates into `notifications/progress` (rate-limited to at most once every 2s, plus 15s heartbeats) straight into Antigravity's native background task log. Inspect live progress or cancel mid-run via `manage_task` (cancellation dispatches `notifications/cancelled` within milliseconds to terminate the full DSH child process tree).
  - **Seamless backward compatibility**: Standard MCP clients that do not support `tools.<name>.background` automatically call `dsh_run` synchronously as usual.
- **Built-in Long-Run Guardrails (Timeouts, Watchdogs, Concurrency & Dedup)**:
  - Configurable execution timeout (default `1800`s, standard range `10`–`3600`s, advanced ceiling `7200`s), startup watchdog (`180`s), and idle watchdog (default `1200`s, auto-raised to at least `1800`s for `xhigh`/`max` reasoning effort), plus global concurrency capping, in-process per-session locking, and duplicate submission protection.
- **Persistent Sidebar Session List, Streaming Chat & Settings Panel (MCP App, v0.5.0)**:
  - Registers as an Antigravity plugin (`agy-dsh-bridge`) with a **DSH Bridge** entrypoint in the **left sidebar** and the **side pane `+` menu** (with `hideFloatingComposer: true` in the side pane so the sticky chat composer stays unobstructed).
  - **Two-Level Session List & Zero-AGY-Token Chat ("Sessions" view)**: Aggregates multi-turn runs by `session_id` and persists up to `50` bridge sessions in `~/.dsh/agy-bridge-sessions.json` across restarts. Includes Active/Archived filtering, **`+ New`** to start a fresh 0-AGY-token session from the sidebar, and a per-session `⋯` menu to copy `session_id`, archive/restore, or delete (defaulting to bridge-only removal with an optional unchecked checkbox to also remove the raw `~/.dsh/sessions/` folder and its `session_projcache` file).
  - **Frameless Full-Height Streaming Chat & Unified Composer**: Click any session for a clean multi-turn conversation—right-aligned user bubbles, a collapsible vertical-rail **Activity Trace** grouping consecutive `thinking` and tool calls (auto-expanded while running, auto-collapsed into a 1-line summary on completion while respecting manual toggles), independent frameless Markdown replies, silence indicators, and smart auto-scroll with a floating `↓ Latest` button. Each DSH reply has its own **Quote** checkbox for **selective multi-reply quoting** (`Quote N to Chat`, up to `16,000` chars, always carrying `session_id` and `cwd`, 0 AGY tokens until sent; automatic `Copy N Quoted` clipboard fallback in `global` view). The unified sticky composer provides per-session **model & reasoning effort** switching, **4-mode permission** selection with inheritance, a real **SVG context occupancy ring** (`(inputTokens + cacheReadTokens + cacheWriteTokens) / contextWindow`), and a **dual-track attachment picker** (workspace file search + local file upload / `Ctrl+V` screenshot paste staged for DSH `read` / `read_image`).
  - **Visual Settings ("Settings" view)**: Inspect DSH environment health and host background/timeout status, pick a primary provider, adjust default timeout (`10`–`3600`s) & permission mode, toggle Office/free-search mounting, and select MCP servers to sync from your DSH `web` profile with checkboxes—without editing JSON files by hand.
  - All UI-only tools (`dsh_settings_*`, `dsh_sessions_*`, `dsh_session_*`, `dsh_runs_list`, `dsh_run_events`, `dsh_run_cancel`, `dsh_workspace_files`, `dsh_attachment_stage`) use `_meta.ui.visibility: ["app"]`, keeping the AI model's tool list clean (`dsh_list_models` and `dsh_run` only).
- **Multi-provider & `deepseek-official` friendly**:
  - Works out of the box if you only use `deepseek-official`, or with any custom providers declared under `llm-pi-ai` in your DSH `web` profile.
  - Supports both `provider/model` (e.g., `deepseek-official/deepseek-flash`, `openrouter/anthropic/claude-sonnet-4`) and bare `model` names.
- **Cross-platform (Windows / macOS / Linux)**:
  - Automatically discovers `@deepseek-ai/dsh/lib/bin.js` from `DSH_BIN`, Windows `%APPDATA%\npm`, Node prefix, `PATH` (resolving symlinks with `realpathSync`), and `npm root -g`.
  - Supports `notifications/progress` (15s heartbeat + live tool call events) and `notifications/cancelled` (kills the full DSH process tree across platforms).

---

## Prerequisites

1. **Node.js >= 20**
2. **DSH (`@deepseek-ai/dsh`)** installed globally (`npm install -g @deepseek-ai/dsh`) or reachable via `DSH_BIN`, with credentials configured via DSH (`~/.dsh/.credentials.yaml`) or environment variables (`DEEPSEEK_API_KEY`, etc.).
3. **Antigravity (`agy`)**

---

## Installation

### Option 1: One-command install via npm / npx (recommended)

No git clone required:

```bash
npx -y agy-dsh-bridge install
```

Or install globally first:

```bash
npm install -g agy-dsh-bridge
agy-dsh-bridge install
```

> When installed via `npx` or npm, the installer automatically copies the self-contained zero-dependency runtime (`dsh-mcp.mjs`, `lib/`, `ui/settings.html`, etc.) into `~/.gemini/config/plugins/agy-dsh-bridge/` and writes `${PLUGIN_ROOT}/dsh-mcp.mjs` into `mcp_config.json`—so clearing npm / `npx` caches never breaks the installed plugin.

### Option 2: Install from source (for local development)

Clone or download this repository, then run the cross-platform Node installer (references your checkout directly by default; pass `--copy` to copy runtime files instead):

```bash
node install.mjs
```

Platform shortcuts are also included:
- **Windows**: double-click `install.cmd` (or run `node install.mjs`)
- **macOS / Linux**: `./install.sh` (or run `node install.mjs`)

### What the installer touches

By default (`--mode plugin`), installation updates three locations safely and idempotently:

1. **DSH profile (`~/.dsh/profiles/agy-bridge/`)**: Created once from DSH's built-in `headless` template.
2. **Profile patch (`~/.dsh/profiles/agy-bridge/cordis.patch.yml`)**: Updates only the managed `# >>> agy-dsh-bridge ... # <<< agy-dsh-bridge` block to re-enable `credentials`, `authorization`, and `deepseek-account` (disabled by default in `headless`) so credentials saved in DSH GUI work seamlessly.
3. **Antigravity plugin (`~/.gemini/config/plugins/agy-dsh-bridge/`)**: Installs `plugin.json`, `assets/logo.svg`, `README.md`, and `mcp_config.json` (configuring `timeoutSeconds: -1` and `tools.dsh_run.background: "always"`, while preserving custom `env`; also copies the self-contained runtime when run via npm / `npx`). If you previously registered a standalone `"dsh-bridge"` server in `~/.gemini/config/mcp_config.json`, the installer backs it up, migrates your custom configuration, and removes the duplicate standalone entry.

### Upgrading & migration

To upgrade from npm or migrate from v0.3.x, simply re-run the installer:

```bash
npx -y agy-dsh-bridge@latest install
# From a source checkout: node install.mjs
```

- The installer refreshes the copied runtime, smoothly migrates any legacy positive `timeoutSeconds` value (such as `900`) to `-1`, and writes `tools.dsh_run.background: "always"` into `mcp_config.json` to enable Antigravity's native async background mode and long-run timeouts.
- If you intentionally want to keep a custom positive `timeoutSeconds` value, pass `--keep-timeout`:
  ```bash
  npx -y agy-dsh-bridge install --keep-timeout
  ```
- **Hot-reload notice**: Re-running the installer updates `mcp_config.json` and triggers an Antigravity Desktop Hub hot reload, gracefully stopping any currently running background DSH tasks (see [Process Lifecycle & Hot Reload](#process-lifecycle--hot-reload)).

> **Standalone MCP mode (without plugin UI)**: Run `npx -y agy-dsh-bridge install --mode standalone` (or `node install.mjs --mode standalone`) to register directly in `~/.gemini/config/mcp_config.json` instead (when run via npm / `npx`, the self-contained runtime is copied to `~/.dsh/agy-bridge-runtime/`; supports the same upgrade migration and `--keep-timeout` flag).

Restart Antigravity (or wait for Hub hot reload / refresh MCP servers) after installation so it picks up the plugin and sidebar entry.

---

## Usage

### Native Async Background Mode in Antigravity

By default, the Antigravity plugin configures `timeoutSeconds: -1` and `tools.dsh_run.background: "always"`:
- **Instant non-blocking dispatch**: Every `dsh_run` call immediately returns an Antigravity native background task ID so the main agent can proceed with other work right away. When DSH finishes in the background, Antigravity automatically delivers the result and wakes the main agent—no manual or model-driven polling needed.
- **Live progress & mid-run cancellation**: The bridge continuously streams turn counts, tool calls, elapsed time, and time since the last event via `notifications/progress` straight into Antigravity's native background task log. You or the main agent can inspect live progress or cancel the task via `manage_task`; cancellation fires `notifications/cancelled` within milliseconds and terminates the entire DSH child process tree.
- **Standard MCP client compatibility**: Clients that do not support `tools.<name>.background` automatically fall back to calling `dsh_run` synchronously.

### Sidebar Run Monitor, Follow-Up Chat & Settings Panel

Open **DSH Bridge** from Antigravity's **left sidebar** or the **side pane `+` menu**, and switch between **Sessions** and **Settings** at the top:

#### 1. Persistent Session List & Streaming Chat (v0.5.0)
- **Persistent multi-turn session list**: Groups main-agent `dsh_run` turns and sidebar follow-ups by `session_id` and persists up to `50` sessions in `~/.dsh/agy-bridge-sessions.json` across restarts. Switch between **Active** and **Archived** views, click **`+ New`** to start a fresh 0-AGY-token session from the sidebar, or open the right-side `⋯` menu to copy `session_id`, archive/restore, or delete (confirmation modal defaults to bridge-only removal with an optional unchecked checkbox to also delete the raw `~/.dsh/sessions/` folder and `session_projcache` file; active running sessions must be stopped first).
- **Frameless full-height streaming chat view**: Click any session to view all turns in one continuous stream—right-aligned user bubbles, collapsible vertical-rail **Activity Trace** groups for consecutive `thinking` and tool calls (auto-expanded while running, auto-collapsed to a 1-line summary when finished, expandable on click to inspect tool input/output), and independent frameless Markdown prose. Smart auto-scroll stays anchored at the bottom while streaming and reveals a floating `↓ Latest` button only when you scroll up; quiet deep-reasoning periods explicitly display *"Thinking · quiet Ns"*.
- **Zero-AGY-token chat & sticky composer footer**:
  - Messages run **fire-and-forget** decoupled from panel reloads while sharing the global concurrency cap and in-process `per-session` lock, with one-click **Stop** cancellation and **0 AGY tokens consumed**.
  - **Model & reasoning effort switcher**: Override the model and `reasoning_effort` for the next turn in the current session without modifying global Settings defaults.
  - **4-mode permission switcher with inheritance**: Choose among `read-only`, `workspace-write`, `auto`, and `danger-full-access` (visually highlighted as high risk); follow-ups automatically inherit the session's previous permission mode.
  - **Live context occupancy ring**: SVG circular indicator computed from DSH's latest step prompt pressure `(inputTokens + cacheReadTokens + cacheWriteTokens) / contextWindow`, with a click popover showing exact occupancy and cumulative session token usage.
  - **Dual-track attachments (`+` & `Ctrl+V`)**: Search and reference workspace files directly (zero-copy relative paths), or upload local files / paste screenshots (`≤ 4 MiB` per file, staged at `0o600` in `~/.dsh/.agy-bridge-tmp/attachments/` for DSH's `read` / `read_image` tools).
- **Selective multi-reply Quote to Chat**: Check **Quote** on 1–N key DSH replies and click **Quote N to Chat** to attach them via `updateModelContext` (up to `16,000` chars total, always including `session_id` and `cwd`, 0 AGY tokens until sent; automatically falls back to **Copy N Quoted** clipboard copy in the `global` sidebar view).

#### 2. Visual Settings
- **Runtime & native background status**: Shows DSH detection health, host `mcp_config.json` timeout alignment (`timeoutSeconds: -1` unlimited), and native background mode (`tools.dsh_run.background: "always"`) status; misalignment warnings appear when `timeoutSeconds` is omitted (host default `180`s) or set to a positive value below the bridge timeout plus `60`s headroom.
- **Default model & reasoning effort**: Searchable grouped picker across all configured providers, `deepseek-official`, and `deepseek-account` (if signed in), or keep `Auto` to follow DSH's source profile default (saved only in `~/.dsh/agy-bridge.json`, leaving your DSH GUI default untouched).
- **Default timeout** (standard range `10`–`3600` seconds, default `1800`s; raisable up to `7200`s via `DSH_BRIDGE_MAX_TIMEOUT`) and **Default permission mode** (`read-only`, `workspace-write`, `auto`, `danger-full-access`).
- **Advanced routing & diagnostics**: Source DSH profile (`webProfile`, default `web`), primary query provider (`primaryProvider`) for bare model names, and per-provider credential/endpoint status.
- **Capabilities & MCP Server Sync**: Conditional toggles for DSH's built-in Office suite and `dsh-free-search` (shown only when detected in your DSH installation), plus checkboxes automatically populated from `@deepseek-ai/dsh-mcp-client` entries in your source profile (entries marked `disabled: true` or missing their executable/URL are automatically skipped).

Settings saved in the UI are written to `~/.dsh/agy-bridge.json` (no API keys are ever stored there) and take effect immediately on the next `dsh_list_models` or `dsh_run` call.

> **Workspace `cwd` handling**: `dsh_run` instructs Antigravity to pass your active workspace directory as `cwd`. When `cwd` is omitted, the bridge checks the MCP client's `roots/list` workspace roots and falls back to your home directory (never the plugin install folder).

### Chat Prompts

Antigravity will only invoke DSH when you explicitly request it, for example:
- *"Use `dsh_list_models` to check what DSH models are available."*
- *"Use `dsh_run` with `cwd` set to this repo to review `src/auth` in the background while we continue implementing the next feature."*
- *"Continue `session_id=...` with `dsh_run` and ask DSH to write unit tests."*

---

## Timeouts, Watchdogs & Concurrency Guardrails

To keep long-running background tasks (such as large-repo reviews or high-effort reasoning) reliable and bounded, v0.4.0 enforces built-in timeout, watchdog, concurrency, and deduplication guardrails inside the bridge:

### Execution Timeout & Dual Watchdogs

| Guardrail | Default | Range / Toggle | Environment Variable |
|---|---|---|---|
| **Execution Timeout** | `1800`s (30 min) | Standard `10`–`3600`s (60 min); advanced ceiling up to `7200`s | `DSH_BRIDGE_TIMEOUT` / `DSH_BRIDGE_MAX_TIMEOUT` |
| **Startup Watchdog** | `180`s | `10`–`600`s; `0` disables | `DSH_BRIDGE_STARTUP_TIMEOUT` |
| **Idle Watchdog** | `1200`s (20 min) | `60`–`3600`s; `0` disables (auto `>= 1800`s for `xhigh`/`max` when enabled) | `DSH_BRIDGE_IDLE_TIMEOUT` |

Key behavioral rules:
1. **Startup watchdog**: If no initial `session` event arrives within the configured window (default `180`s) after spawning DSH, the bridge terminates the process early to prevent hung startups.
2. **Idle watchdog & deep reasoning protection**:
   - Because `dsh --json` emits output only at step commit points, `stdout` stays quiet during a single deep-reasoning step. When `reasoning_effort` is `xhigh` or `max` and the idle watchdog is enabled (`> 0`), the effective idle threshold is automatically raised to **at least `1800` seconds** to prevent false kills.
   - **Strict reset signal**: Only complete lines written to the DSH child process's `stdout` reset the idle timer. Neither the bridge's own 15-second progress heartbeat nor child `stderr` output resets it (so repeated 429/network retry spam on `stderr` cannot mask a true stall).
   - **Auto-disable when `idle >= timeout`**: Whenever the effective idle watchdog is `>=` the task's total timeout, the idle watchdog is treated as automatically disabled and the result header reports `idle=off(>=timeout)`, avoiding conflicting timers.
3. **Partial-progress recovery hint**: When a task is stopped by total timeout or a watchdog after a session has already been created, the result header prominently includes the `session_id` along with a resume-and-summarize hint so you can recover findings gathered so far at minimal cost.

### Concurrency Cap & Deduplication Guardrails

- **Global concurrency cap**: Allows at most **`3`** concurrent `dsh_run` tasks globally by default (configurable via `DSH_BRIDGE_MAX_CONCURRENT`, range `1`–`5`). Requests over the limit are **rejected immediately without queuing** and return a list of currently active tasks (workspace, session, elapsed time) so you can retry once a completion notification arrives.
- **In-process per-session lock**: Concurrent executions targeting the same `session_id` are rejected within the bridge process to prevent session corruption.
- **New-session duplicate submission guard**: Submitting a new-session request whose `(task, cwd)` exactly matches an already running task is rejected immediately, preventing accidental duplicate submissions in always-async mode.

---

## Permission Modes & Safety

| Mode | Behavior | Risk Level |
|---|---|---|
| `read-only` *(default)* | Read files under `cwd` only; cannot write files or run mutating commands. | Low *(recommended default, ideal for parallel background reviews)* |
| `workspace-write` | Edit files under `cwd` and run commands inside DSH's sandbox. | Moderate |
| `auto` | Mounts `@deepseek-ai/dsh-experimental-auto-review`: an LLM reviewer inspects each tool call against your prompt before **unsandboxed** execution. | **Elevated** — LLM review is probabilistic, not a strict OS sandbox. Prefer `workspace-write` when possible. |
| `danger-full-access` | **Unfiltered full host access** with **no sandbox** and **no Auto Review**. | **High Risk** — can read/modify/delete anything your OS user can access. Use only when explicitly required in trusted environments. |

Note: `permission_mode="auto"` requires `@deepseek-ai/dsh-experimental-auto-review` in your DSH installation; if unavailable, the bridge fails safely with a clear error.

---

## Configuration & Environment Variables

Saved UI overrides in `~/.dsh/agy-bridge.json` take precedence over environment variables until reset in the UI (or deleted).

| Variable | Default | Description |
|---|---|---|
| `DSH_BIN` | Auto-detected | Path to `@deepseek-ai/dsh/lib/bin.js` |
| `DSH_HOME` | `~/.dsh` | DSH data directory |
| `DSH_BRIDGE_PROFILE` | `agy-bridge` | DSH headless profile used by the bridge |
| `DSH_BRIDGE_WEB_PROFILE` | `web` | Source DSH profile for providers, default model, `dsh-free-search`, and MCP definitions |
| `DSH_BRIDGE_PROVIDER` | *(follows DSH default)* | Primary provider searched first for bare model names |
| `DSH_BRIDGE_MODEL` | *(follows source profile)* | Optional `provider/model` default override when `dsh_run` omits `model` |
| `DSH_BRIDGE_EFFORT` | *(follows model/profile)* | Optional default `reasoning_effort` override (`off`..`max`) |
| `DSH_BRIDGE_TIMEOUT` | `1800` | Default per-task timeout in seconds (standard range `10`–`3600`; capped by `DSH_BRIDGE_MAX_TIMEOUT`) |
| `DSH_BRIDGE_MAX_TIMEOUT` | `3600` | Advanced upper cap for per-task timeout in seconds, raisable up to `7200` |
| `DSH_BRIDGE_STARTUP_TIMEOUT` | `180` | Startup watchdog in seconds (`10`–`600`, `0` disables); kills if no initial `session` event arrives after spawn |
| `DSH_BRIDGE_IDLE_TIMEOUT` | `1200` | Idle watchdog in seconds (`60`–`3600`, `0` disables); auto-raised to `>= 1800` for `xhigh`/`max` when enabled; reset only by DSH `stdout` complete lines |
| `DSH_BRIDGE_MAX_CONCURRENT` | `3` | Global maximum concurrent `dsh_run` executions (`1`–`5`); excess calls fail fast without queuing |
| `DSH_BRIDGE_PERMISSION_MODE` | `read-only` | Default `permission_mode` when omitted in `dsh_run` |
| `DSH_BRIDGE_SYNC_MCP` | *(empty — none)* | Comma-separated `@deepseek-ai/dsh-mcp-client` row `id` / `serverName` values to sync from the source profile, or `*` for all enabled & valid entries |
| `DSH_BRIDGE_OFFICE` | `true` | Set `0` or `false` to disable mounting DSH's built-in Office suite |
| `DSH_BRIDGE_FREE_SEARCH` | `true` | Set `0` or `false` to disable mounting `dsh-free-search` |
| `DSH_BRIDGE_SETTINGS` | `~/.dsh/agy-bridge.json` | Custom path for persisted UI settings JSON |
| `DSH_BRIDGE_SESSIONS_FILE` | `~/.dsh/agy-bridge-sessions.json` | Custom path for persisted sidebar session store JSON |
| `DSH_BRIDGE_MCP_NAME` | `agy-dsh-bridge_dsh-bridge` (plugin) / `dsh-bridge` (standalone) | Server key checked on startup and in the settings panel for host timeout (`-1`) & background status |
| `AGY_CONFIG_DIR` | `~/.gemini/config` | Override Antigravity config directory |

---

## Security Hardening & Credential Boundaries

- **Credentials & scope**: Credentials are read on demand from `~/.dsh/.credentials.yaml` (`refs.<apiKeyEnv>`) with fallback to `process.env[apiKeyEnv]`. The bridge reads a provider's API key in memory **only** to send `Authorization: Bearer ...` when calling `GET {baseURL}/models` for live OpenAI-compatible discovery; actual model inference credentials are resolved by DSH itself.
- **Isolated temporary runtime patches & early deletion**:
  - Per-run temporary runtime patches are written inside a private directory `~/.dsh/.agy-bridge-tmp/` (directory mode `0o700`, file mode `0o600`), and stale files left behind by dead PIDs are swept automatically on bridge startup.
  - When the bridge profile does not set `patchReload: "live"` and does not mount `@deepseek-ai/dsh-hmr`, `@deepseek-ai/dsh-config-editor`, `@deepseek-ai/dsh-plugin-manager`, or `@deepseek-ai/dsh-web-app`, the temporary patch file is deleted immediately upon receiving the first `session` event—shrinking the on-disk exposure window to milliseconds. When any of those live-reload/config capabilities are active (or on abnormal exit), deletion automatically falls back to `finally` at task completion.
- **End-to-end output redaction**: Final `answer` payloads (both plain text and structured output) as well as all error messages (HTTP and subprocess failures) are consistently redacted for secrets and sensitive headers. When scanning custom provider HTTP headers, only sensitive header keys (such as `Authorization`, `Cookie`, `*api-key*`, `*token*`, `*secret*`, including bare tokens extracted from `Bearer` values) are added to the redaction set, so non-sensitive headers like `Content-Type: application/json` never cause false-positive redaction in normal answer text.
- **Zero-leak guarantee**: API keys and secret headers are **never** written to `~/.dsh/agy-bridge.json` or exposed to the settings UI (which sees only boolean `Configured` / `Missing`).

---

## Process Lifecycle & Hot Reload

- **Global singleton & shared lifecycle in Desktop Hub**:
  - In Antigravity Desktop Hub, `agy-dsh-bridge` runs as a global singleton shared across sessions (sharing the global concurrency limit).
  - Background DSH child processes share the lifecycle of the MCP bridge process: restarting Antigravity, disabling/toggling the plugin, or re-running `node install.mjs` (which modifies `mcp_config.json` and triggers a Hub hot reload) gracefully terminates all currently running background DSH tasks.
  - Sessions already persisted under `~/.dsh/sessions` remain intact and can still be resumed using their `session_id`.
- **Crash-safe orphan process cleanup**:
  - The bridge tracks active children in a lightweight pidfile (`~/.dsh/.agy-bridge-tmp/running-children.json`, mode `0o600`) recording both PID and process start time (to guard against OS PID reuse).
  - If the host crashes abnormally and leaves orphaned DSH processes behind, the bridge automatically verifies and cleans them up on its next startup.

---

## Sharing `~/.dsh/sessions` with the `web` Profile

Both the `web` profile and `agy-bridge` persist conversation logs under `~/.dsh/sessions`:
1. **Sessions appear in DSH history**: Tasks run through `dsh_run` are recorded under `~/.dsh/sessions` and can be inspected in DSH.
2. **Preset-based `web` sessions cannot be resumed via `dsh_run`**: Sessions created in the DSH Web/Desktop UI record an `agentPreset` (e.g., `standard`). Because `dsh-headless` does not compose preset rosters, passing a Web UI `session_id` to `dsh_run` will fail with an adoptability error. Only resume `session_id` values created by `agy-bridge` (or `headless`).
3. **`cwd` must match on resume**: DSH enforces that `cwd` equals the directory recorded when the session was created.
4. **Avoid cross-client concurrent writes**: Although the bridge enforces an in-process per-session lock for `dsh_run`, do not drive the same `session_id` simultaneously from DSH GUI and `dsh_run`.

---

## Verification & Development

### Offline unit tests (zero LLM quota)

Verify timeout/watchdog logic, concurrency & deduplication guardrails, temp patch isolation & early deletion, output redaction, pidfile cleanup, installer migration, and v0.5.0 event bus, persistent multi-turn session store, archive/delete guards, context occupancy math, model & 4-mode permission overrides, dual-track attachment safety, and UI bundle integrity without calling any LLM:

```bash
npm test
# Equivalent to:
node --test test/v04-guardrails.test.mjs test/v05-stream-runs.test.mjs test/v051-npm-packaging.test.mjs
```

### Syntax check & live end-to-end self-tests

```bash
npm run check
npx -y agy-dsh-bridge selftest
# From a source checkout: node selftest.mjs
```

Optional: force a specific model for the live smoke tests:

```bash
DSH_SELFTEST_MODEL=deepseek-official/deepseek-flash npx -y agy-dsh-bridge selftest
```

### Rebuild the single-file UI (developers only)

End users do **not** need `npm install`—the compiled single-file bundle `ui/settings.html` is committed directly in the repository. If you edit files under `ui-src/`:

```bash
npm install
npm run build:ui
```

### Uninstall / Rollback

```bash
npx -y agy-dsh-bridge uninstall
# Global install: agy-dsh-bridge uninstall
# From a source checkout: node uninstall.mjs
#
# Optional flags:
#   --remove-profile   also delete ~/.dsh/profiles/agy-bridge
#   --remove-settings  also delete ~/.dsh/agy-bridge.json
```

Source checkouts also include `uninstall.cmd` (Windows) / `./uninstall.sh` (macOS / Linux).

---

## License

[MIT](https://github.com/GUNNN8/agy-dsh-bridge/blob/main/LICENSE)
