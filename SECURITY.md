# Security Policy

## Local-First Security Architecture

`agy-dsh-bridge` is a local, zero-runtime-dependency MCP bridge between Google Antigravity and a locally installed DeepSeek Harness (`@deepseek-ai/dsh`):

1. **Zero Runtime Third-Party Dependencies**:
   - Runtime files (`dsh-mcp.mjs`, `lib/`, `cli.mjs`, `install.mjs`, `uninstall.mjs`) depend strictly on Node.js built-in modules (`>= 20`) and the user's existing local `@deepseek-ai/dsh` installation.
2. **Credential & Header Redaction**:
   - Bridge output, live progress notifications, and persisted run events redact credential values from `~/.dsh/.credentials.yaml`, sensitive request headers (`Authorization`, `X-Api-Key`, etc.), and `Bearer` tokens before returning text to the host or UI.
   - `agy-dsh-bridge` never transmits credentials to third-party services; all model calls go directly through the user's locally configured DSH runtime.
3. **Process & Workspace Isolation**:
   - Tasks are streamed to headless DSH via `stdin` without shell interpolation, and cancellation terminates the spawned DSH process tree cleanly.
   - Workspace attachment resolution enforces path containment inside the active workspace root, and staged uploads are validated and scoped to the bridge staging directory.
   - Internal UI and session management tools are hidden from AI models via `_meta.ui.visibility: ["app"]`; only `dsh_list_models` and `dsh_run` are exposed to the model.

## Supported Versions

| Version | Supported |
|---|---|
| `0.5.x` | Yes |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities (such as credential leakage, path traversal, or command execution bypasses).

Instead:
1. Use **GitHub Security Advisories** ("Report a vulnerability" under the repository's **Security** tab) to report privately;
2. Include reproduction steps, affected OS / Node / DSH version, and potential impact;
3. Reports will be acknowledged promptly and coordinated before public disclosure.
