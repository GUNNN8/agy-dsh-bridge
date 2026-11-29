# agy-dsh-bridge

[简体中文](./README.md) | **English**

A **zero-runtime-dependency** MCP bridge and Antigravity sidebar plugin that connects [Antigravity (`agy`)](https://antigravity.google/) to **DSH (DeepSeek Harness / DeepSeekRuntime)** in headless mode (`dsh-headless`), complete with multi-provider model discovery and an interactive **DSH Bridge** settings panel in Antigravity's sidebar.

---

## Key Features

- **Zero runtime npm dependencies**: Runs solely on Node.js built-in modules (`>= 20`) and the `@deepseek-ai/dsh` installation already present on your machine (including its internal `yaml` parser).
- **Minimal, context-isolated tool surface for the AI model**:
  - `dsh_list_models`: Lists available chat models across all providers configured in your DSH source profile (live `GET /models` with 60s cache + static fallback for OpenAI-compatible endpoints) plus built-in `deepseek-official`, along with the current DSH default model.
  - `dsh_run`: Sends a task via `stdin` (no Windows 32 KB command-line limit) to headless DSH and returns the final answer + `session_id` for continuation. Prompt instructions ensure Antigravity invokes DSH only when you explicitly ask for it.
- **Visual Antigravity Sidebar Plugin (MCP App)**:
  - Registers as an Antigravity plugin (`agy-dsh-bridge`) with a **DSH Bridge** entrypoint in the **left sidebar** and the **side pane `+` menu**.
  - Lets you inspect DSH environment health, pick a primary provider, adjust default timeout & permission mode, toggle Office/free-search mounting, and select MCP servers to sync from your DSH `web` profile with checkboxes—without editing JSON files by hand.
  - UI-only tools use `_meta.ui.visibility: ["app"]`, keeping the AI model's tool list clean.
- **Multi-provider & `deepseek-official` friendly**:
  - Works out of the box if you only use `deepseek-official`, or with any custom providers declared under `llm-pi-ai` in your DSH `web` profile.
  - Supports both `provider/model` (e.g., `deepseek-official/deepseek-flash`, `openrouter/anthropic/claude-sonnet-4`) and bare `model` names.
- **Cross-platform (Windows / macOS / Linux)**:
  - Automatically discovers `@deepseek-ai/dsh/lib/bin.js` from `DSH_BIN`, Windows `%APPDATA%\npm`, Node prefix, `PATH` (resolving symlinks with `realpathSync`), and `npm root -g`.
  - Supports `notifications/progress` (15s heartbeat + tool call events) and `notifications/cancelled` (kills the full DSH process tree).

---

## Prerequisites

1. **Node.js >= 20**
2. **DSH (`@deepseek-ai/dsh`)** installed globally (`npm install -g @deepseek-ai/dsh`) or reachable via `DSH_BIN`, with credentials configured via DSH (`~/.dsh/.credentials.yaml`) or environment variables (`DEEPSEEK_API_KEY`, etc.).
3. **Antigravity (`agy`)**

---

## Installation

Clone or download this repository, then run the cross-platform Node installer:

```bash
node install.mjs
```

Platform shortcuts are also included:
- **Windows**: double-click `install.cmd` (or run `node install.mjs`)
- **macOS / Linux**: `./install.sh` (or run `node install.mjs`)

### What `install.mjs` touches

By default (`--mode plugin`), `install.mjs` updates three locations safely and idempotently:

1. **DSH profile (`~/.dsh/profiles/agy-bridge/`)**: Created once from DSH's built-in `headless` template.
2. **Profile patch (`~/.dsh/profiles/agy-bridge/cordis.patch.yml`)**: Updates only the managed `# >>> agy-dsh-bridge ... # <<< agy-dsh-bridge` block to re-enable `credentials`, `authorization`, and `deepseek-account` (disabled by default in `headless`) so credentials saved in DSH GUI work seamlessly.
3. **Antigravity plugin (`~/.gemini/config/plugins/agy-dsh-bridge/`)**: Installs `plugin.json`, `assets/logo.svg`, `README.md`, and `mcp_config.json` (merge-updating `timeoutSeconds` and custom `env`). If you previously registered a standalone `"dsh-bridge"` server in `~/.gemini/config/mcp_config.json`, `install.mjs` backs it up, migrates your custom `env`/`timeoutSeconds`, and removes the duplicate standalone entry.

> **Standalone MCP mode (without plugin UI)**: Run `node install.mjs --mode standalone` to register directly in `~/.gemini/config/mcp_config.json` instead.

Restart Antigravity (or refresh MCP servers) after installation so it picks up the plugin and sidebar entry.

---

## Usage

### Sidebar Settings Panel

Open **DSH Bridge** from Antigravity's **left sidebar** or the **side pane `+` menu**. You can configure:
- **Default model & reasoning effort**: Searchable grouped picker across all configured providers, `deepseek-official`, and `deepseek-account` (if signed in), or keep `Auto` to follow DSH's source profile default (saved only in `~/.dsh/agy-bridge.json`, leaving your DSH GUI default untouched)
- **Default timeout** (`10`–`840` seconds) and **Default permission mode** (`read-only`, `workspace-write`, `auto`, `danger-full-access`)
- **Advanced routing & diagnostics**: Source DSH profile (`webProfile`, default `web`), primary query provider (`primaryProvider`) for bare model names, and per-provider credential/endpoint status
- **Capabilities & MCP Server Sync**: Conditional toggles for DSH's built-in Office suite and `dsh-free-search` (shown only when detected in your DSH installation), plus checkboxes automatically populated from `@deepseek-ai/dsh-mcp-client` entries in your source profile (entries marked `disabled: true` or missing their executable/URL are automatically skipped).

Settings saved in the UI are written to `~/.dsh/agy-bridge.json` (no API keys are ever stored there) and take effect immediately on the next `dsh_list_models` or `dsh_run` call.

> **Workspace `cwd` handling**: `dsh_run` instructs Antigravity to pass your active workspace directory as `cwd`. When `cwd` is omitted, the bridge checks the MCP client's `roots/list` workspace roots and falls back to your home directory (never the plugin install folder).

### Chat Prompts

Antigravity will only invoke DSH when you explicitly request it, for example:
- *"Use `dsh_list_models` to check what DSH models are available."*
- *"Use `dsh_run` with `cwd` set to this repo to get DSH's second opinion on `src/auth`."*
- *"Continue `session_id=...` with `dsh_run` and ask DSH to write unit tests."*

---

## Permission Modes & Safety

| Mode | Behavior | Risk Level |
|---|---|---|
| `read-only` *(default)* | Read files under `cwd` only; cannot write files or run mutating commands. | Low |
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
| `DSH_BRIDGE_TIMEOUT` | `600` | Default per-task timeout in seconds (`10`–`840`, leaving headroom under Antigravity's `900s` cap) |
| `DSH_BRIDGE_PERMISSION_MODE` | `read-only` | Default `permission_mode` when omitted in `dsh_run` |
| `DSH_BRIDGE_SYNC_MCP` | *(empty — none)* | Comma-separated `@deepseek-ai/dsh-mcp-client` row `id` / `serverName` values to sync from the source profile, or `*` for all enabled & valid entries |
| `DSH_BRIDGE_OFFICE` | `true` | Set `0` or `false` to disable mounting DSH's built-in Office suite |
| `DSH_BRIDGE_FREE_SEARCH` | `true` | Set `0` or `false` to disable mounting `dsh-free-search` |
| `DSH_BRIDGE_SETTINGS` | `~/.dsh/agy-bridge.json` | Custom path for persisted UI settings JSON |
| `DSH_BRIDGE_MCP_NAME` | `agy-dsh-bridge_dsh-bridge` (plugin) / `dsh-bridge` (standalone) | Server key checked for timeout alignment warnings |
| `AGY_CONFIG_DIR` | `~/.gemini/config` | Override Antigravity config directory |

---

## Security & Credential Boundaries

- **Credentials are read from `~/.dsh/.credentials.yaml` (`refs.<apiKeyEnv>`)** with fallback to `process.env[apiKeyEnv]`.
- The bridge reads a provider's API key in memory **only** to send `Authorization: Bearer ...` when calling `GET {baseURL}/models` for live OpenAI-compatible discovery; actual model inference credentials are resolved by DSH itself.
- API keys and secret headers are **never** written to `~/.dsh/agy-bridge.json`, returned in `dsh_list_models` / `dsh_run` outputs, exposed to the settings UI (which sees only boolean `Configured` / `Missing`), or printed in logs/error messages (HTTP errors are actively redacted).

---

## Sharing `~/.dsh/sessions` with the `web` Profile

Both the `web` profile and `agy-bridge` persist conversation logs under `~/.dsh/sessions`:
1. **Sessions appear in DSH history**: Tasks run through `dsh_run` are recorded under `~/.dsh/sessions` and can be inspected in DSH.
2. **Preset-based `web` sessions cannot be resumed via `dsh_run`**: Sessions created in the DSH Web/Desktop UI record an `agentPreset` (e.g., `standard`). Because `dsh-headless` does not compose preset rosters, passing a Web UI `session_id` to `dsh_run` will fail with an adoptability error. Only resume `session_id` values created by `agy-bridge` (or `headless`).
3. **`cwd` must match on resume**: DSH enforces that `cwd` equals the directory recorded when the session was created.
4. **Avoid concurrent writes**: Do not drive the same `session_id` simultaneously from DSH GUI and `dsh_run`.

---

## Verification & Development

### Run self-tests

```bash
node --check dsh-mcp.mjs
node selftest.mjs
```

Optional: force a specific model for the live smoke tests:

```bash
DSH_SELFTEST_MODEL=deepseek-official/deepseek-flash node selftest.mjs
```

### Rebuild the single-file UI (developers only)

End users do **not** need `npm install`—the compiled single-file bundle `ui/settings.html` is committed directly in the repository. If you edit files under `ui-src/`:

```bash
npm install
npm run build:ui
```

### Uninstall / Rollback

```bash
node uninstall.mjs
# Optional flags:
#   --remove-profile   also delete ~/.dsh/profiles/agy-bridge
#   --remove-settings  also delete ~/.dsh/agy-bridge.json
```

Or run `uninstall.cmd` (Windows) / `./uninstall.sh` (macOS / Linux).

---

## License

[MIT](./LICENSE)
