#!/usr/bin/env node
// agy-dsh-bridge — MCP stdio server & Antigravity MCP App plugin bridging
// Antigravity (agy) to DSH (DeepSeekRuntime) in headless mode.
//
// Environment overrides (also configurable via the sidebar settings panel):
//   DSH_BIN                    absolute path to @deepseek-ai/dsh/lib/bin.js
//   DSH_HOME                   DSH data directory (default: ~/.dsh)
//   DSH_BRIDGE_PROFILE         DSH profile to run (default: agy-bridge)
//   DSH_BRIDGE_WEB_PROFILE     source profile for providers/default model (default: web)
//   DSH_BRIDGE_PROVIDER        optional primary query provider (default: DSH default provider)
//   DSH_BRIDGE_MODEL           optional default model override ("provider/model")
//   DSH_BRIDGE_EFFORT          optional default reasoning effort override
//   DSH_BRIDGE_TIMEOUT         default per-task timeout in seconds (default 1800, max 3600 or DSH_BRIDGE_MAX_TIMEOUT)
//   DSH_BRIDGE_MAX_TIMEOUT     advanced upper cap for per-task timeout in seconds (3600..7200, default 3600)
//   DSH_BRIDGE_STARTUP_TIMEOUT startup watchdog in seconds (10..600, 0 to disable, default 180)
//   DSH_BRIDGE_IDLE_TIMEOUT    idle watchdog in seconds (60..3600, 0 to disable, default 1200; >=1800 for xhigh/max)
//   DSH_BRIDGE_MAX_CONCURRENT  max concurrent dsh_run tasks (1..5, default 3)
//   DSH_BRIDGE_PERMISSION_MODE default permission mode (default: read-only)
//   DSH_BRIDGE_SYNC_MCP        comma-separated MCP ids from web profile, or '*' (default: none)
//   DSH_BRIDGE_OFFICE          '0'/'false' to disable built-in Office suite mounting
//   DSH_BRIDGE_FREE_SEARCH     '0'/'false' to disable dsh-free-search mounting
//   DSH_BRIDGE_SETTINGS        override path to bridge settings JSON
//   DSH_BRIDGE_MCP_NAME        server key for startup timeout alignment check
//
// stdout carries only JSON-RPC; everything diagnostic goes to stderr.

import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cleanupStaleStagedAttachments,
  listWorkspaceFiles,
  stageAttachment,
  validateAndFormatAttachments,
} from './lib/attachments.mjs';
import {
  cleanupStaleTempPatches,
  clearModelCache,
  collectCatalogSecrets,
  ensureBridgeTmpDir,
  getBridgeTmpDir,
  listAvailableProfiles,
  profileAllowsEarlyPatchCleanup,
  resolveCatalog,
  resolveSelection,
  sanitizeError,
  writeTempPatch,
} from './lib/catalog.mjs';
import {
  DEFAULT_MCP_SERVER_KEY,
  LEVEL_ORDER_CONST,
  getPluginMcpConfigPath,
  getStandaloneMcpConfigPath,
} from './lib/constants.mjs';
import { resolveDshBin, resolveDshBinOptional } from './lib/dsh-bin.mjs';
import {
  MAX_RETAINED_RUNS,
  PROGRESS_COALESCE_MS,
  RunRegistry,
  createProgressCoalescer,
} from './lib/runs.mjs';
import {
  MAX_PERSISTED_SESSIONS,
  SessionStore,
} from './lib/sessions.mjs';
import {
  DEFAULT_TIMEOUT,
  HARD_MAX_TIMEOUT,
  HIGH_EFFORT_MIN_IDLE_TIMEOUT,
  MAX_TIMEOUT,
  MIN_TIMEOUT,
  PERMISSION_MODES,
  SERVER_VERSION,
  clampInt,
  getBridgeProfileName,
  getDshHome,
  getMcpServerName,
  resetUserSettings,
  resolveEffectiveSettings,
  writeUserSettings,
} from './lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(HERE, 'ui', 'settings.html');
const APP_URI = 'ui://agy-dsh-bridge/settings.html';
const APP_MIME = 'text/html;profile=mcp-app';

const SERVER = { name: 'agy-dsh-bridge', version: SERVER_VERSION };
const PROFILE = getBridgeProfileName();
const MCP_SERVER_NAME = getMcpServerName();
const DSH_HOME = getDshHome();
const PROGRESS_HEARTBEAT_MS = 15_000;
const MAX_TOOL_CALL_SUMMARIES = 500;
const MAX_STDOUT_LINE_BYTES = 16 * 1024 * 1024;
const PIDFILE_NAME = 'running-children.json';

const INSTRUCTIONS = [
  'agy-dsh-bridge connects Antigravity to DSH (DeepSeekRuntime, headless) and its configured model providers.',
  'Only invoke dsh_run or dsh_list_models when the user explicitly asks to ask DSH, offload to DSH/DeepSeek, or cross-check with DSH.',
  'Use dsh_list_models to inspect available models across configured providers and the current default model.',
  'In Antigravity, dsh_run executes natively in the background: submitting returns a background task ID immediately so you can continue other work, and results arrive automatically via completion notification. Do NOT poll and do NOT re-submit the same task; use manage_task only to inspect live progress or cancel.',
  'Always pass cwd=<active workspace path> when the user has an open project workspace; pass session_id with the same cwd to continue a DSH session.',
].join(' ');

function buildToolsList() {
  const { effective } = resolveEffectiveSettings(DSH_HOME);
  return [
    {
      name: 'dsh_list_models',
      description:
        'List available chat models across DSH configured providers (live GET /models for OpenAI-compatible endpoints, cached 60s; ' +
        'falls back to profile static config on failure) and built-in DeepSeek routes, plus the current DSH default model.',
      inputSchema: {
        type: 'object',
        properties: {
          refresh: {
            type: 'boolean',
            description: 'Bypass the 60s cache and fetch the latest model lists from OpenAI-compatible endpoints.',
          },
          provider: {
            type: 'string',
            description: 'Optional provider id filter (e.g., deepseek-official or a custom provider id).',
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: 'dsh_run',
      description:
        'Run one task on DSH (DeepSeekRuntime, headless) and return its final answer. ' +
        'Only call when the user explicitly asks to use DSH / DeepSeek / cross-check with DSH. ' +
        'In Antigravity, dsh_run runs natively in the background: it returns a background task ID immediately so you can continue other work, and the result is delivered automatically via completion notification — do NOT poll and do NOT re-submit duplicate tasks; use manage_task to check progress or cancel. ' +
        'Defaults to the current default model in DSH profile; pass model (either "provider/model" or bare "model") and optional reasoning_effort to override. ' +
        'In the default read-only mode DSH cannot modify files. The result header carries session_id for continuation.',
      inputSchema: {
        type: 'object',
        properties: {
          task: { type: 'string', description: 'Task or question, sent verbatim to DSH via stdin.' },
          cwd: {
            type: 'string',
            description:
              'Directory DSH treats as its workspace root. Always pass the active project workspace path when working in a project. ' +
              'If omitted, uses the MCP client workspace root (roots/list) or user home (never the plugin install directory). Must equal the previous run when session_id is given.',
          },
          session_id: {
            type: 'string',
            description: 'Continue a previous DSH session (session_id from an earlier dsh_run). cwd must match.',
          },
          permission_mode: {
            type: 'string',
            enum: PERMISSION_MODES,
            description:
              "DSH permission preset. 'read-only' (default): read files under cwd; " +
              "'workspace-write': edit files under cwd in sandbox; " +
              "'auto': full access with per-tool-call LLM Auto Review (checks each call against user instruction before unsandboxed execution; prefer over 'danger-full-access'); " +
              "'danger-full-access': unfiltered full host access without sandbox or Auto Review (use only when explicitly requested).",
          },
          model: {
            type: 'string',
            description:
              'Optional model id ("provider/model" or bare "model", see dsh_list_models). ' +
              'Defaults to DSH profile default model (also when session_id is passed).',
          },
          reasoning_effort: {
            type: 'string',
            enum: LEVEL_ORDER_CONST,
            description: 'Optional reasoning effort level supported by the selected model.',
          },
          timeout_seconds: {
            type: 'number',
            minimum: MIN_TIMEOUT,
            maximum: effective.effectiveMaxTimeout,
            description: `Kill the DSH process after this many seconds. Default ${effective.defaultTimeout}, max ${effective.effectiveMaxTimeout}.`,
          },
        },
        required: ['task'],
        additionalProperties: false,
      },
    },
    {
      name: 'dsh_settings_view',
      title: 'DSH Bridge',
      description: 'Open or refresh the DSH Bridge settings view (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          refresh: { type: 'boolean', description: 'Force live refresh of model endpoints.' },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['app'],
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'DSH Bridge', hideFloatingComposer: true },
            { type: 'global', title: 'DSH Bridge' },
          ],
        },
      },
    },
    {
      name: 'dsh_settings_save',
      description: 'Persist DSH Bridge UI settings (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          webProfile: { type: ['string', 'null'] },
          primaryProvider: { type: ['string', 'null'] },
          defaultModel: {
            anyOf: [
              {
                type: 'object',
                properties: {
                  provider: { type: 'string' },
                  model: { type: 'string' },
                },
                required: ['provider', 'model'],
                additionalProperties: false,
              },
              { type: 'null' },
            ],
          },
          defaultReasoningEffort: { type: ['string', 'null'] },
          defaultTimeout: { type: ['number', 'null'] },
          defaultPermissionMode: { type: ['string', 'null'] },
          enableOffice: { type: ['boolean', 'null'] },
          enableFreeSearch: { type: ['boolean', 'null'] },
          syncMcp: {
            anyOf: [
              { type: 'string' },
              { type: 'array', items: { type: 'string' } },
              { type: 'null' },
            ],
          },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_settings_reset',
      description: 'Reset DSH Bridge UI settings to environment defaults (UI only).',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_runs_list',
      description: 'List active and recently completed DSH runs tracked by this bridge process (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          limit: { type: 'number', minimum: 1, maximum: MAX_RETAINED_RUNS },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_run_events',
      description: 'Fetch incremental timeline events for a tracked DSH run (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          runKey: { type: 'string' },
          cursor: { type: 'number', minimum: 0 },
          limit: { type: 'number', minimum: 1, maximum: 500 },
        },
        required: ['runKey'],
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_session_continue',
      description: 'Start a fire-and-forget follow-up run on an existing DSH session from the UI panel (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          session_id: { type: 'string' },
          sessionKey: { type: 'string' },
          prompt: { type: 'string' },
          runKey: { type: 'string' },
          cwd: { type: 'string' },
          model: { type: 'string' },
          reasoning_effort: { type: 'string', enum: LEVEL_ORDER_CONST },
          permission_mode: { type: 'string', enum: PERMISSION_MODES },
          attachments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['workspace', 'staged'] },
                name: { type: 'string' },
                relPath: { type: 'string' },
                path: { type: 'string' },
                isImage: { type: 'boolean' },
              },
              required: ['kind'],
              additionalProperties: true,
            },
          },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_session_start',
      description: 'Start a new fire-and-forget DSH session directly from the UI panel (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          cwd: { type: 'string' },
          model: { type: 'string' },
          reasoning_effort: { type: 'string', enum: LEVEL_ORDER_CONST },
          permission_mode: { type: 'string', enum: PERMISSION_MODES },
          attachments: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['workspace', 'staged'] },
                name: { type: 'string' },
                relPath: { type: 'string' },
                path: { type: 'string' },
                isImage: { type: 'boolean' },
              },
              required: ['kind'],
              additionalProperties: true,
            },
          },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_sessions_list',
      description: 'List persistent multi-turn DSH sessions tracked by this bridge (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          includeArchived: { type: 'boolean' },
          archivedOnly: { type: 'boolean' },
          limit: { type: 'number', minimum: 1, maximum: MAX_PERSISTED_SESSIONS },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_session_timeline',
      description: 'Fetch multi-turn timeline and incremental active events for a bridge session (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          sessionKey: { type: 'string' },
          cursorRunKey: { type: 'string' },
          cursorSeq: { type: 'number', minimum: 0 },
        },
        required: ['sessionKey'],
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_session_archive',
      description: 'Archive or unarchive a bridge session in the sidebar list (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          sessionKey: { type: 'string' },
          archived: { type: 'boolean' },
        },
        required: ['sessionKey', 'archived'],
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_session_delete',
      description: 'Delete a non-running session from the bridge store and optionally its ~/.dsh/sessions directory (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          sessionKey: { type: 'string' },
          deleteDiskSession: { type: 'boolean' },
        },
        required: ['sessionKey'],
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_workspace_files',
      description: 'Search and list workspace files under cwd for chat attachment picking (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          cwd: { type: 'string' },
          query: { type: 'string' },
          limit: { type: 'number', minimum: 1, maximum: 100 },
        },
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_attachment_stage',
      description: 'Stage a bounded local file or pasted image into the bridge temp directory for DSH read/read_image (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          sessionKey: { type: 'string' },
          name: { type: 'string' },
          mimeType: { type: 'string' },
          base64: { type: 'string' },
        },
        required: ['name', 'base64'],
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    {
      name: 'dsh_run_cancel',
      description: 'Cancel a running DSH task by runKey from the UI panel (UI only).',
      inputSchema: {
        type: 'object',
        properties: {
          runKey: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['runKey'],
        additionalProperties: false,
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
  ];
}

// ---------- state ----------

let buffer = '';
let clientSupportsRoots = false;
let cachedRootDir = null;
let nextServerReqId = 1;
let shuttingDown = false;
const activeRuns = new Map(); // runKey -> runState
const requestToRunKey = new Map(); // MCP requestId -> runKey (only for agent-initiated dsh_run)
const activeSessions = new Map(); // sessionId -> runSummary
const activeFingerprints = new Map(); // sha256(task.trim() + '\0' + cwd) -> runSummary
const liveChildPids = new Set(); // pids currently alive owned by this process
const pendingClientRequests = new Map(); // id -> { resolve, timer }
const runRegistry = new RunRegistry();
const sessionStore = new SessionStore({ dshHome: DSH_HOME, log });
let pidfileQueue = Promise.resolve();

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) void onLine(line);
  }
});
process.stdin.on('end', () => shutdown());
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const pending of pendingClientRequests.values()) {
    clearTimeout(pending.timer);
  }
  pendingClientRequests.clear();
  for (const run of activeRuns.values()) {
    if (typeof run.clearWatchdogs === 'function') run.clearWatchdogs();
    if (run.child && !run.child.killed) killTree(run.child);
    safeUnlink(run.patchFile);
  }
  activeRuns.clear();
  requestToRunKey.clear();
  activeSessions.clear();
  activeFingerprints.clear();
  liveChildPids.clear();
  sessionStore.flushIfDirty();
  removeOwnedPidfileEntriesSync(DSH_HOME, process.pid);
  process.exit(0);
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}
function reply(id, result) {
  send({ jsonrpc: '2.0', id, result });
}
function replyError(id, code, message, data) {
  send({ jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message, ...(data ? { data } : {}) } });
}
function notifyProgress(progressToken, progress, message) {
  if (progressToken === undefined || progressToken === null) return;
  send({
    jsonrpc: '2.0',
    method: 'notifications/progress',
    params: { progressToken, progress, message },
  });
}
function log(line) {
  process.stderr.write(`[agy-dsh-bridge] ${line}\n`);
}

// ---------- JSON-RPC dispatch ----------

async function onLine(line) {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.method === undefined) {
    if (msg.id !== undefined) {
      const pending = pendingClientRequests.get(msg.id) ?? pendingClientRequests.get(String(msg.id));
      if (pending) {
        clearTimeout(pending.timer);
        pendingClientRequests.delete(msg.id);
        pendingClientRequests.delete(String(msg.id));
        pending.resolve(msg);
      }
    }
    return;
  }
  if (msg.id === undefined) {
    if (msg.method === 'notifications/cancelled') handleCancelled(msg.params || {});
    else if (msg.method === 'notifications/roots/list_changed') cachedRootDir = null;
    return;
  }
  try {
    switch (msg.method) {
      case 'initialize':
        clientSupportsRoots = Boolean(msg.params?.capabilities?.roots);
        cachedRootDir = null;
        reply(msg.id, {
          protocolVersion: msg.params?.protocolVersion || '2025-06-18',
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false, subscribe: false },
          },
          serverInfo: SERVER,
          instructions: INSTRUCTIONS,
        });
        return;
      case 'ping':
        reply(msg.id, {});
        return;
      case 'tools/list':
        reply(msg.id, { tools: buildToolsList() });
        return;
      case 'resources/list':
        reply(msg.id, handleResourcesList());
        return;
      case 'resources/templates/list':
        reply(msg.id, { resourceTemplates: [] });
        return;
      case 'resources/read':
        reply(msg.id, handleResourcesRead(msg.params || {}));
        return;
      case 'tools/call': {
        const started = Date.now();
        log(`tools/call ${msg.params?.name} id=${String(msg.id)}`);
        const result = await handleCall(msg.params || {}, msg.id);
        log(`tools/call done in ${((Date.now() - started) / 1000).toFixed(1)}s isError=${result.isError === true}`);
        reply(msg.id, result);
        return;
      }
      default:
        replyError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (err) {
    if (err && typeof err.rpcCode === 'number') {
      replyError(msg.id, err.rpcCode, err.message);
      return;
    }
    replyError(msg.id, -32603, `Internal error: ${err?.message ?? err}`);
  }
}

function handleResourcesList() {
  if (!existsSync(UI_HTML_PATH)) return { resources: [] };
  return {
    resources: [
      {
        uri: APP_URI,
        name: 'DSH Bridge Settings',
        description: 'Interactive configuration and diagnostics panel for agy-dsh-bridge.',
        mimeType: APP_MIME,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
}

function handleResourcesRead(params) {
  const uri = params?.uri;
  if (uri !== APP_URI) {
    const err = new Error(`Resource not found: ${uri}`);
    err.rpcCode = -32002;
    throw err;
  }
  if (!existsSync(UI_HTML_PATH)) {
    const err = new Error(`UI asset missing: ${UI_HTML_PATH}`);
    err.rpcCode = -32603;
    throw err;
  }
  const html = readFileSync(UI_HTML_PATH, 'utf8');
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  };
}

function cancelRunState(run, reason = 'cancelled by client') {
  if (!run) return false;
  run.cancelled = true;
  run.cancelReason = typeof reason === 'string' && reason.trim() ? reason.trim() : 'cancelled by client';
  if (!run.terminationTrigger) run.terminationTrigger = 'cancelled';
  if (typeof run.clearWatchdogs === 'function') run.clearWatchdogs();
  log(`cancelling run=${run.runKey || '?'} (${run.cancelReason})`);
  if (run.child && !run.child.killed) killTree(run.child);
  return true;
}

function handleCancelled(params) {
  const reqId = params.requestId;
  if (reqId === undefined || reqId === null) return;
  const runKey =
    requestToRunKey.get(reqId) ??
    requestToRunKey.get(String(reqId)) ??
    (typeof reqId === 'string' && /^\d+$/.test(reqId) ? requestToRunKey.get(Number(reqId)) : undefined);
  if (!runKey) return;
  const run = activeRuns.get(runKey);
  if (!run) return;
  cancelRunState(run, params.reason);
}

// ---------- tool handlers ----------

async function handleCall(params, requestId) {
  const name = params.name;
  const args = params.arguments || {};
  switch (name) {
    case 'dsh_list_models':
      return handleListModels(args);
    case 'dsh_run':
      return handleRun(args, requestId, params._meta?.progressToken);
    case 'dsh_settings_view':
      return handleSettingsView(args);
    case 'dsh_settings_save':
      return handleSettingsSave(args);
    case 'dsh_settings_reset':
      return handleSettingsReset();
    case 'dsh_runs_list':
      return handleRunsList(args);
    case 'dsh_run_events':
      return handleRunEvents(args);
    case 'dsh_sessions_list':
      return handleSessionsList(args);
    case 'dsh_session_timeline':
      return handleSessionTimeline(args);
    case 'dsh_session_start':
      return handleSessionStart(args);
    case 'dsh_session_continue':
      return handleSessionContinue(args);
    case 'dsh_session_archive':
      return handleSessionArchive(args);
    case 'dsh_session_delete':
      return handleSessionDelete(args);
    case 'dsh_workspace_files':
      return handleWorkspaceFiles(args);
    case 'dsh_attachment_stage':
      return handleAttachmentStage(args);
    case 'dsh_run_cancel':
      return handleRunCancel(args);
    default:
      return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
  }
}

async function handleListModels(args) {
  if (args.refresh !== undefined && typeof args.refresh !== 'boolean') {
    return { content: [{ type: 'text', text: 'Invalid arguments:\n- refresh must be a boolean' }], isError: true };
  }
  if (args.provider !== undefined && (typeof args.provider !== 'string' || !args.provider.trim())) {
    return { content: [{ type: 'text', text: 'Invalid arguments:\n- provider must be a non-empty string' }], isError: true };
  }

  const settings = resolveEffectiveSettings(DSH_HOME);
  const catalog = await resolveCatalog({
    dshHome: DSH_HOME,
    webProfile: settings.effective.webProfile,
    bridgeProfile: PROFILE,
    effective: settings.effective,
    refresh: args.refresh === true,
    log,
  });

  const filterProvider = args.provider ? args.provider.trim() : null;
  const providersToShow = filterProvider
    ? catalog.providers.filter((p) => p.id === filterProvider)
    : catalog.providers;

  if (filterProvider && !providersToShow.length) {
    const known = catalog.providers.map((p) => p.id).join(', ');
    return {
      content: [{ type: 'text', text: `Unknown provider "${filterProvider}". Available providers: ${known}` }],
      isError: true,
    };
  }

  const text = formatModelList(catalog, providersToShow);
  const flatModels = [];
  const providerSummaries = providersToShow.map((p) => {
    for (const m of p.models) {
      flatModels.push({
        id: m.id,
        provider: p.id,
        qualified_id: `${p.id}/${m.id}`,
        raw_id: m.rawId,
        display_name: m.name,
        credits: m.credits ?? null,
        context_window: m.contextWindow,
        max_tokens: m.maxTokens,
        input: m.input,
        reasoning_efforts: m.reasoningEfforts === false ? [] : Object.keys(m.reasoningEfforts || {}),
        default_effort: m.defaultEffort ?? null,
        is_preset: Boolean(m.isPreset),
        in_web_config: Boolean(m.inWebConfig),
      });
    }
    return {
      id: p.id,
      display_name: p.displayName,
      api: p.api,
      source: p.source,
      cached: p.cached,
      has_base_url: Boolean(p.baseURL),
      has_credential: p.hasCredential,
      delegates_to_catalog: Boolean(p.delegatesToCatalog),
      ...(p.fallbackReason ? { fallback_reason: p.fallbackReason } : {}),
      model_count: p.models.length,
    };
  });

  const primaryObj = catalog.providerMap.get(catalog.primaryProvider);
  const structuredContent = {
    source: primaryObj?.source ?? 'builtin',
    cached: Boolean(primaryObj?.cached),
    primary_provider: catalog.primaryProvider,
    web_profile: catalog.webProfile,
    default_model: catalog.defaultModel,
    providers: providerSummaries,
    models: flatModels,
    ...(primaryObj?.fallbackReason ? { fallback_reason: primaryObj.fallbackReason } : {}),
  };
  return { content: [{ type: 'text', text }], structuredContent };
}

function computeRunFingerprint(task, cwd) {
  const normalizedCwd = process.platform === 'win32' ? cwd.toLowerCase() : cwd;
  return createHash('sha256').update(`${task.trim()}\0${normalizedCwd}`).digest('hex');
}

function computeWatchdogConfig({ timeout, startupTimeout, idleTimeout, reasoningEffort }) {
  const startupActive = startupTimeout > 0 && startupTimeout < timeout;
  const effectiveStartupTimeout = startupActive ? startupTimeout : 0;

  const isHighEffort = reasoningEffort === 'xhigh' || reasoningEffort === 'max';
  const boostedIdle = idleTimeout > 0 && isHighEffort ? Math.max(idleTimeout, HIGH_EFFORT_MIN_IDLE_TIMEOUT) : idleTimeout;

  let idleMode;
  let effectiveIdleTimeout;
  if (boostedIdle <= 0) {
    idleMode = 'off';
    effectiveIdleTimeout = 0;
  } else if (boostedIdle >= timeout) {
    idleMode = 'off_ge_timeout';
    effectiveIdleTimeout = 0;
  } else {
    idleMode = 'active';
    effectiveIdleTimeout = boostedIdle;
  }

  return {
    startupActive,
    effectiveStartupTimeout,
    idleMode,
    effectiveIdleTimeout,
    baseIdleTimeout: idleTimeout,
    boostedIdleTimeout: boostedIdle,
  };
}

function deriveTerminationReason(run, ok) {
  if (run.terminationTrigger === 'cancelled' || run.cancelled) return 'cancelled';
  if (run.terminationTrigger === 'startup_timeout' || run.startupTimedOut) return 'startup_timeout';
  if (run.terminationTrigger === 'idle_timeout' || run.idleTimedOut) return 'idle_timeout';
  if (run.terminationTrigger === 'timed_out' || run.timedOut) return 'timed_out';
  if (ok) return 'completed';
  return 'error';
}

async function launchDshExecution({
  args,
  source = 'agent',
  parentRunKey = null,
  requestId = null,
  progressToken = null,
  displayPrompt = null,
  attachments = [],
}) {
  const settings = resolveEffectiveSettings(DSH_HOME);
  const effectiveMaxTimeout = settings.effective.effectiveMaxTimeout;
  const problems = validateRunArgs(args, effectiveMaxTimeout);
  if (problems.length) {
    return {
      ok: false,
      response: { content: [{ type: 'text', text: `Invalid arguments:\n- ${problems.join('\n- ')}` }], isError: true },
    };
  }

  const ctx = {
    dshHome: DSH_HOME,
    webProfile: settings.effective.webProfile,
    bridgeProfile: PROFILE,
    effective: settings.effective,
    log,
  };

  let catalog = await resolveCatalog({ ...ctx, refresh: false });
  let resolved;
  try {
    resolved = await resolveSelection(args, catalog, ctx);
  } catch (err) {
    return { ok: false, response: { content: [{ type: 'text', text: err.message }], isError: true } };
  }
  catalog = resolved.catalog;
  const resolvedProvObj = catalog.providerMap.get(resolved.provider);
  const resolvedModelObj = resolvedProvObj?.models?.find((m) => m.id === resolved.model || m.rawId === resolved.model) || null;
  const modelContextWindow =
    typeof resolvedModelObj?.contextWindow === 'number' && resolvedModelObj.contextWindow > 0
      ? resolvedModelObj.contextWindow
      : null;

  const resolvedCwd = args.cwd ? path.resolve(String(args.cwd)) : await resolveDefaultCwd();
  const timeout = clampInt(args.timeout_seconds, settings.effective.defaultTimeout, MIN_TIMEOUT, effectiveMaxTimeout);
  const watchdog = computeWatchdogConfig({
    timeout,
    startupTimeout: settings.effective.startupTimeout,
    idleTimeout: settings.effective.idleTimeout,
    reasoningEffort: resolved.reasoningEffort,
  });

  const options = {
    task: String(args.task),
    cwd: resolvedCwd,
    sessionId: args.session_id ? String(args.session_id).trim() : undefined,
    permissionMode: args.permission_mode || settings.effective.defaultPermissionMode || 'read-only',
    timeout,
    effectiveMaxTimeout,
    watchdog,
    provider: resolved.provider,
    model: resolved.model,
    reasoningEffort: resolved.reasoningEffort,
    freeSearch: Boolean(catalog.freeSearch),
    office: Boolean(catalog.officeSuite),
    mcpCount: catalog.selectedMcpEntries.length,
    autoReview: Boolean(catalog.autoReviewEntry),
  };

  if (options.permissionMode === 'auto' && !catalog.autoReviewEntry) {
    return {
      ok: false,
      response: {
        content: [
          {
            type: 'text',
            text: 'permission_mode="auto" requires @deepseek-ai/dsh-experimental-auto-review, which could not be resolved from the DSH installation.',
          },
        ],
        isError: true,
      },
    };
  }

  // Collect redaction secrets upfront so streaming thinking/tool events & progress are redacted in real time.
  const secrets = await collectCatalogSecrets(catalog, DSH_HOME);

  // 1. Global concurrency cap (reject immediately without queueing; shared across agent & panel runs)
  if (activeRuns.size >= settings.effective.maxConcurrent) {
    const now = Date.now();
    const runningLines = [...activeRuns.values()].map((r, idx) => {
      const elapsedSec = Math.max(0, Math.floor((now - r.startedAt) / 1000));
      const sid = r.sessionId || '(starting)';
      return `${idx + 1}. [${r.source}] cwd=${r.cwd} · session_id=${sid} · elapsed=${elapsedSec}s · model=${r.provider}/${r.model}`;
    });
    const text = [
      `Concurrency limit reached (${activeRuns.size}/${settings.effective.maxConcurrent} dsh_run tasks running). Request rejected without queueing.`,
      'Currently running tasks:',
      ...runningLines,
      'Wait for one of the running background tasks to finish (its completion notification will arrive automatically) before retrying.',
    ].join('\n');
    return { ok: false, response: { content: [{ type: 'text', text }], isError: true } };
  }

  // 2. Per-session lock
  if (options.sessionId && activeSessions.has(options.sessionId)) {
    const existing = activeSessions.get(options.sessionId);
    const elapsedSec = Math.max(0, Math.floor((Date.now() - existing.startedAt) / 1000));
    const text =
      `Session "${options.sessionId}" already has an active dsh_run in progress ` +
      `(cwd=${existing.cwd}, model=${existing.provider}/${existing.model}, elapsed=${elapsedSec}s). ` +
      'Concurrent execution on the same session_id is blocked; wait for its completion notification before continuing.';
    return { ok: false, response: { content: [{ type: 'text', text }], isError: true } };
  }

  // 3. Duplicate submission guard (only for new sessions without session_id)
  const fingerprint = options.sessionId ? null : computeRunFingerprint(options.task, options.cwd);
  if (fingerprint && activeFingerprints.has(fingerprint)) {
    const existing = activeFingerprints.get(fingerprint);
    const elapsedSec = Math.max(0, Math.floor((Date.now() - existing.startedAt) / 1000));
    const sidPart = existing.sessionId ? `session_id=${existing.sessionId}` : 'session_id=(starting)';
    const text =
      `Duplicate dsh_run rejected: an identical (task, cwd) task is already running in the background ` +
      `(cwd=${existing.cwd}, ${sidPart}, model=${existing.provider}/${existing.model}, elapsed=${elapsedSec}s). ` +
      'Do not re-submit; wait for the native background completion notification (or inspect progress with manage_task).';
    return { ok: false, response: { content: [{ type: 'text', text }], isError: true } };
  }

  // Reserve locks and register in RunRegistry + SessionStore synchronously before any async patch write / spawn
  const startedAt = Date.now();
  const runKey = `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const runRecord = runRegistry.createRun({
    runKey,
    source,
    parentRunKey,
    cwd: options.cwd,
    provider: options.provider,
    model: options.model,
    reasoningEffort: options.reasoningEffort ?? null,
    permissionMode: options.permissionMode,
    contextWindow: modelContextWindow,
    sessionId: options.sessionId || null,
    task: options.task,
    displayPrompt,
    attachments,
    timeout,
    watchdog,
    startedAt,
    secrets,
  });
  const startedSessionTurn = sessionStore.startTurn({
    runKey,
    source,
    sessionId: options.sessionId || null,
    cwd: options.cwd,
    provider: options.provider,
    model: options.model,
    reasoningEffort: options.reasoningEffort ?? null,
    permissionMode: options.permissionMode,
    contextWindow: modelContextWindow,
    task: options.task,
    displayPrompt,
    attachments,
    startedAt,
    secrets,
  });

  const runSummary = {
    runKey,
    source,
    requestId,
    cwd: options.cwd,
    sessionId: options.sessionId || null,
    provider: options.provider,
    model: options.model,
    startedAt,
  };
  const runState = {
    ...runSummary,
    child: null,
    patchFile: null,
    registeredSessionIds: new Set(),
    clearWatchdogs: null,
    cancelled: false,
    cancelReason: null,
    terminationTrigger: null,
    sessionReceived: false,
    session: undefined,
    final: undefined,
    errorEvent: undefined,
    toolCalls: [],
    totalToolCalls: 0,
    lastTurn: 0,
    unparsed: '',
    stderr: '',
    timedOut: false,
    idleTimedOut: false,
    startupTimedOut: false,
    lastStdoutEventAt: startedAt,
    lastEventAgeSec: null,
    spawnError: null,
    timeout,
    watchdog,
  };

  runRecord.cancelFn = (reason) => cancelRunState(runState, reason);
  activeRuns.set(runKey, runState);
  // Only agent-initiated dsh_run binds to MCP requestId cancellation; panel runs stay decoupled from pane lifecycle.
  if (source === 'agent' && requestId !== undefined && requestId !== null) {
    requestToRunKey.set(requestId, runKey);
  }
  if (options.sessionId) {
    activeSessions.set(options.sessionId, runSummary);
    runState.registeredSessionIds.add(options.sessionId);
  }
  if (fingerprint) {
    activeFingerprints.set(fingerprint, runSummary);
  }

  const done = (async () => {
    let patchFile = null;
    let run = null;
    try {
      try {
        patchFile = await writeTempPatch(catalog, options, DSH_HOME);
        runState.patchFile = patchFile;
      } catch (err) {
        const msg = `agy-dsh-bridge could not build runtime patch: ${err?.message ?? err}`;
        const cleanMsg = sanitizeError(msg, secrets);
        runRegistry.finishRun(runKey, {
          terminationReason: 'error',
          errorMessage: cleanMsg,
        });
        sessionStore.finishTurn(runKey, {
          status: 'failed',
          terminationReason: 'error',
          errorMessage: cleanMsg,
          lastActivity: `failed: ${cleanMsg.slice(0, 60)}`,
        });
        return { content: [{ type: 'text', text: msg }], isError: true };
      }

      if (runState.cancelled) {
        run = {
          session: undefined,
          final: undefined,
          errorEvent: undefined,
          toolCalls: [],
          totalToolCalls: 0,
          unparsed: '',
          stderr: '',
          code: null,
          signal: null,
          timedOut: false,
          idleTimedOut: false,
          startupTimedOut: false,
          cancelled: true,
          cancelReason: runState.cancelReason,
          terminationTrigger: 'cancelled',
          lastEventAgeSec: null,
          spawnError: null,
          timeout,
          watchdog,
        };
      } else {
        try {
          run = await runDsh(options, runState, runSummary, patchFile, progressToken, secrets, runRecord);
        } catch (err) {
          const msg = `agy-dsh-bridge could not start DSH: ${err?.message ?? err}`;
          const cleanMsg = sanitizeError(msg, secrets);
          runRegistry.finishRun(runKey, {
            terminationReason: 'error',
            errorMessage: cleanMsg,
          });
          sessionStore.finishTurn(runKey, {
            status: 'failed',
            terminationReason: 'error',
            errorMessage: cleanMsg,
            lastActivity: `failed: ${cleanMsg.slice(0, 60)}`,
          });
          return { content: [{ type: 'text', text: msg }], isError: true };
        }
      }
    } finally {
      activeRuns.delete(runKey);
      if (source === 'agent' && requestId !== undefined && requestId !== null && requestToRunKey.get(requestId) === runKey) {
        requestToRunKey.delete(requestId);
      }
      for (const sid of runState.registeredSessionIds) {
        if (activeSessions.get(sid) === runSummary) activeSessions.delete(sid);
      }
      if (fingerprint && activeFingerprints.get(fingerprint) === runSummary) {
        activeFingerprints.delete(fingerprint);
      }
      safeUnlink(patchFile);
      runState.patchFile = null;
    }

    const rawAnswer = (run.final?.text ?? '').trim();
    const sanitizedAnswer = rawAnswer ? sanitizeError(rawAnswer, secrets) : '';
    const ok =
      !run.cancelled &&
      !run.timedOut &&
      !run.idleTimedOut &&
      !run.startupTimedOut &&
      run.code === 0 &&
      run.final?.reason?.kind === 'completed' &&
      sanitizedAnswer !== '';
    const terminationReason = deriveTerminationReason(run, ok);
    const sessionId = run.session?.sessionId ?? run.final?.sessionId ?? options.sessionId ?? null;
    const errorMsg = run.errorEvent?.message
      ? sanitizeError(run.errorEvent.message, secrets)
      : run.spawnError?.message
        ? sanitizeError(run.spawnError.message, secrets)
        : null;

    const finishedRec = runRegistry.finishRun(runKey, {
      terminationReason,
      exitCode: run.code ?? null,
      signal: run.signal ?? null,
      cancelReason: run.cancelReason ?? null,
      errorMessage: errorMsg,
      answerText: sanitizedAnswer,
      lastEventAgeSec: run.lastEventAgeSec ?? null,
      sessionId,
    });
    sessionStore.finishTurn(runKey, {
      status: finishedRec?.status || (ok ? 'completed' : 'failed'),
      terminationReason,
      exitCode: run.code ?? null,
      cancelReason: run.cancelReason ?? null,
      errorMessage: errorMsg,
      answerText: sanitizedAnswer,
      sessionId,
      lastActivity: finishedRec?.lastActivity || null,
      lastContextTokens: finishedRec?.lastContextTokens ?? 0,
    });

    const text = formatResult(run, options, secrets, terminationReason);
    const structuredContent = {
      run_key: runKey,
      session_id: sessionId,
      provider: options.provider,
      model: options.model,
      reasoning_effort: options.reasoningEffort ?? null,
      permission_mode: options.permissionMode,
      cwd: options.cwd,
      exit_code: run.code ?? null,
      reason: run.final?.reason?.kind ?? null,
      termination_reason: terminationReason,
      last_event_age_s: run.lastEventAgeSec ?? null,
      tool_calls: run.totalToolCalls,
      tools: run.toolCalls.map((t) => t.tool),
      answer: sanitizedAnswer || null,
      cancelled: run.cancelled,
      timed_out: run.timedOut,
      error: errorMsg,
    };
    return { content: [{ type: 'text', text }], structuredContent, isError: ok ? undefined : true };
  })();

  return { ok: true, runKey, sessionKey: startedSessionTurn.session.sessionKey, runRecord, done };
}

async function handleRun(args, requestId, progressToken) {
  const launched = await launchDshExecution({
    args,
    source: 'agent',
    requestId,
    progressToken,
  });
  if (!launched.ok) return launched.response;
  return launched.done;
}

async function handleRunsList(args) {
  const settings = resolveEffectiveSettings(DSH_HOME);
  const runs = runRegistry.listSummaries(args?.limit ?? MAX_RETAINED_RUNS);
  const structuredContent = {
    runs,
    activeCount: activeRuns.size,
    maxConcurrent: settings.effective.maxConcurrent,
    maxRetainedRuns: MAX_RETAINED_RUNS,
    serverPid: process.pid,
  };
  return {
    content: [{ type: 'text', text: `Tracked ${runs.length} DSH runs (${activeRuns.size} active, pid=${process.pid}).` }],
    structuredContent,
  };
}

async function handleRunEvents(args) {
  const runKey = typeof args?.runKey === 'string' ? args.runKey.trim() : '';
  if (!runKey) {
    return { content: [{ type: 'text', text: 'Invalid arguments: runKey must be a non-empty string' }], isError: true };
  }
  const result = runRegistry.getEvents(runKey, args?.cursor ?? 0, args?.limit ?? 200);
  if (!result) {
    return { content: [{ type: 'text', text: `Run not found: ${runKey}` }], isError: true };
  }
  return {
    content: [{ type: 'text', text: `Loaded ${result.events.length} events for ${runKey} (cursor=${result.nextCursor}).` }],
    structuredContent: result,
  };
}

async function handleSessionsList(args) {
  const settings = resolveEffectiveSettings(DSH_HOME);
  const includeArchived = args?.includeArchived !== false;
  const archivedOnly = args?.archivedOnly === true;
  const limit = args?.limit ?? MAX_PERSISTED_SESSIONS;
  const { sessions, activeSessionsCount, archivedSessionsCount } = sessionStore.listSummaries({
    includeArchived,
    archivedOnly,
    limit,
    runRegistry,
  });
  const defaultCwd = await resolveDefaultCwd();
  return {
    content: [
      {
        type: 'text',
        text: `Tracked ${sessions.length} DSH sessions (${activeRuns.size} active runs, ${archivedSessionsCount} archived).`,
      },
    ],
    structuredContent: {
      sessions,
      activeSessionsCount,
      archivedSessionsCount,
      activeCount: activeRuns.size,
      maxConcurrent: settings.effective.maxConcurrent,
      maxPersistedSessions: MAX_PERSISTED_SESSIONS,
      defaultCwd,
      serverPid: process.pid,
    },
  };
}

async function handleSessionTimeline(args) {
  const sessionKey = typeof args?.sessionKey === 'string' ? args.sessionKey.trim() : '';
  if (!sessionKey) {
    return { content: [{ type: 'text', text: 'Invalid arguments: sessionKey must be a non-empty string' }], isError: true };
  }
  const cursorRunKey = typeof args?.cursorRunKey === 'string' && args.cursorRunKey.trim() ? args.cursorRunKey.trim() : null;
  const cursorSeq = typeof args?.cursorSeq === 'number' && Number.isFinite(args.cursorSeq) ? Math.max(0, Math.trunc(args.cursorSeq)) : 0;
  const timeline = sessionStore.getTimeline(sessionKey, { cursorRunKey, cursorSeq, runRegistry });
  if (!timeline) {
    return { content: [{ type: 'text', text: `Session not found: ${sessionKey}` }], isError: true };
  }
  return {
    content: [{ type: 'text', text: `Loaded ${timeline.mode} timeline for ${timeline.session.sessionKey}.` }],
    structuredContent: timeline,
  };
}

async function handleSessionStart(args) {
  const rawPrompt = typeof args?.prompt === 'string' ? args.prompt.trim() : '';
  const hasAttachments = Array.isArray(args?.attachments) && args.attachments.length > 0;
  if (!rawPrompt && !hasAttachments) {
    return { content: [{ type: 'text', text: 'Invalid arguments: prompt or attachments is required' }], isError: true };
  }

  const settings = resolveEffectiveSettings(DSH_HOME);
  const requestedPerm = args?.permission_mode
    ? String(args.permission_mode).trim()
    : settings.effective.defaultPermissionMode || 'read-only';
  if (!PERMISSION_MODES.includes(requestedPerm)) {
    return {
      content: [{ type: 'text', text: `Invalid permission_mode. Allowed: ${PERMISSION_MODES.join(', ')}` }],
      isError: true,
    };
  }

  const cwd = typeof args?.cwd === 'string' && args.cwd.trim() ? path.resolve(args.cwd.trim()) : await resolveDefaultCwd();
  if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
    return { content: [{ type: 'text', text: `cwd is not an existing directory: ${cwd}` }], isError: true };
  }

  let validatedAttachments = [];
  let promptPrefix = '';
  try {
    const att = validateAndFormatAttachments({ attachments: args?.attachments, cwd, dshHome: DSH_HOME });
    validatedAttachments = att.validated;
    promptPrefix = att.promptPrefix;
  } catch (err) {
    return { content: [{ type: 'text', text: err?.message ?? String(err) }], isError: true };
  }

  const displayPrompt = rawPrompt || 'Please inspect the attached file(s).';
  const fullTask = promptPrefix ? `${promptPrefix}${displayPrompt}` : displayPrompt;

  const startArgs = {
    task: fullTask,
    cwd,
    permission_mode: requestedPerm,
    ...(typeof args?.model === 'string' && args.model.trim() ? { model: args.model.trim() } : {}),
    ...(typeof args?.reasoning_effort === 'string' && args.reasoning_effort.trim()
      ? { reasoning_effort: args.reasoning_effort.trim() }
      : {}),
  };

  const launched = await launchDshExecution({
    args: startArgs,
    source: 'panel',
    parentRunKey: null,
    requestId: null,
    progressToken: null,
    displayPrompt,
    attachments: validatedAttachments,
  });
  if (!launched.ok) return launched.response;

  launched.done.catch((err) => {
    log(`panel session start ${launched.runKey} failed unexpectedly: ${err?.message ?? err}`);
  });

  const sessionRec = sessionStore.getSession(launched.sessionKey);
  const sessionSummary = sessionRec ? sessionStore.serializeSummary(sessionRec, { runRegistry }) : null;
  const runSummary = runRegistry.serializeSummary(launched.runRecord);
  return {
    content: [{ type: 'text', text: `Started new panel session ${launched.sessionKey} (${launched.runKey}).` }],
    structuredContent: {
      sessionKey: launched.sessionKey,
      runKey: launched.runKey,
      session: sessionSummary,
      run: runSummary,
      serverPid: process.pid,
    },
  };
}

async function handleSessionContinue(args) {
  const rawSessionKey = typeof args?.sessionKey === 'string' ? args.sessionKey.trim() : '';
  const rawSessionId = typeof args?.session_id === 'string' ? args.session_id.trim() : '';
  const rawPrompt = typeof args?.prompt === 'string' ? args.prompt.trim() : '';
  const hasAttachments = Array.isArray(args?.attachments) && args.attachments.length > 0;

  if (!rawSessionId && !rawSessionKey) {
    return { content: [{ type: 'text', text: 'Invalid arguments: session_id or sessionKey must be a non-empty string' }], isError: true };
  }
  if (!rawPrompt && !hasAttachments) {
    return { content: [{ type: 'text', text: 'Invalid arguments: prompt must be a non-empty string' }], isError: true };
  }

  const existingSession =
    (rawSessionKey ? sessionStore.getSession(rawSessionKey) : null) ||
    (rawSessionId ? sessionStore.getSession(rawSessionId) : null);
  const sessionId = existingSession?.sessionId || rawSessionId;
  if (!sessionId) {
    return { content: [{ type: 'text', text: 'Waiting for DSH session_id before continuing this session.' }], isError: true };
  }

  const refRunKey = typeof args?.runKey === 'string' ? args.runKey.trim() : '';
  const prev =
    (refRunKey ? runRegistry.get(refRunKey) : null) ||
    runRegistry.findLatestBySessionId(sessionId);

  const settings = resolveEffectiveSettings(DSH_HOME);
  const inheritedPerm =
    existingSession?.permissionMode ||
    prev?.permissionMode ||
    settings.effective.defaultPermissionMode ||
    'read-only';
  const requestedPerm = args?.permission_mode ? String(args.permission_mode).trim() : inheritedPerm;
  if (!PERMISSION_MODES.includes(requestedPerm)) {
    return {
      content: [{ type: 'text', text: `Invalid permission_mode. Allowed: ${PERMISSION_MODES.join(', ')}` }],
      isError: true,
    };
  }

  const cwd =
    existingSession?.cwd ||
    prev?.cwd ||
    (typeof args?.cwd === 'string' && args.cwd.trim() ? path.resolve(args.cwd.trim()) : null);
  if (!cwd) {
    return {
      content: [{ type: 'text', text: `No tracked run context found for session "${sessionId}" and no cwd provided.` }],
      isError: true,
    };
  }

  let validatedAttachments = [];
  let promptPrefix = '';
  try {
    const att = validateAndFormatAttachments({ attachments: args?.attachments, cwd, dshHome: DSH_HOME });
    validatedAttachments = att.validated;
    promptPrefix = att.promptPrefix;
  } catch (err) {
    return { content: [{ type: 'text', text: err?.message ?? String(err) }], isError: true };
  }

  const prevProvider = existingSession?.provider || prev?.provider || null;
  const prevModel = existingSession?.model || prev?.model || null;
  const prevModelQualified = prevProvider && prevModel ? `${prevProvider}/${prevModel}` : null;
  const prevEffort = existingSession?.reasoningEffort ?? prev?.reasoningEffort ?? null;

  const requestedModel = typeof args?.model === 'string' && args.model.trim() ? args.model.trim() : null;
  const modelChanged = Boolean(requestedModel && prevModelQualified && requestedModel !== prevModelQualified);
  const requestedEffort =
    typeof args?.reasoning_effort === 'string' && args.reasoning_effort.trim() ? args.reasoning_effort.trim() : null;

  const effectiveModel = requestedModel || prevModelQualified;
  // When switching to a different model without explicitly passing reasoning_effort,
  // omit reasoning_effort so resolveSelection chooses a level valid for the new model.
  const effectiveEffort = requestedEffort || (!modelChanged && prevEffort ? prevEffort : null);

  const displayPrompt = rawPrompt || 'Please inspect the attached file(s).';
  const fullTask = promptPrefix ? `${promptPrefix}${displayPrompt}` : displayPrompt;

  const followUpArgs = {
    task: fullTask,
    cwd,
    session_id: sessionId,
    permission_mode: requestedPerm,
    ...(effectiveModel ? { model: effectiveModel } : {}),
    ...(effectiveEffort ? { reasoning_effort: effectiveEffort } : {}),
  };

  // Fire-and-forget: launch decoupled from the panel's MCP requestId so pane close/reload never kills DSH.
  const launched = await launchDshExecution({
    args: followUpArgs,
    source: 'panel',
    parentRunKey: prev?.runKey || existingSession?.turns?.[existingSession.turns.length - 1]?.runKey || null,
    requestId: null,
    progressToken: null,
    displayPrompt,
    attachments: validatedAttachments,
  });
  if (!launched.ok) return launched.response;

  launched.done.catch((err) => {
    log(`panel follow-up ${launched.runKey} failed unexpectedly: ${err?.message ?? err}`);
  });

  const updatedSession = sessionStore.getSession(launched.sessionKey);
  const summary = runRegistry.serializeSummary(launched.runRecord);
  return {
    content: [{ type: 'text', text: `Started panel follow-up ${launched.runKey} on session ${sessionId}.` }],
    structuredContent: {
      sessionKey: launched.sessionKey,
      runKey: launched.runKey,
      sessionId,
      session: updatedSession ? sessionStore.serializeSummary(updatedSession, { runRegistry }) : null,
      run: summary,
      serverPid: process.pid,
    },
  };
}

async function handleSessionArchive(args) {
  const sessionKey = typeof args?.sessionKey === 'string' ? args.sessionKey.trim() : '';
  if (!sessionKey) {
    return { content: [{ type: 'text', text: 'Invalid arguments: sessionKey must be a non-empty string' }], isError: true };
  }
  const archived = args?.archived === true;
  const res = sessionStore.setArchived(sessionKey, archived);
  if (!res.ok) {
    return { content: [{ type: 'text', text: res.error }], isError: true };
  }
  const summary = sessionStore.serializeSummary(res.session, { runRegistry });
  return {
    content: [{ type: 'text', text: `${archived ? 'Archived' : 'Unarchived'} session ${summary.sessionKey}.` }],
    structuredContent: {
      ok: true,
      session: summary,
      serverPid: process.pid,
    },
  };
}

async function handleSessionDelete(args) {
  const sessionKey = typeof args?.sessionKey === 'string' ? args.sessionKey.trim() : '';
  if (!sessionKey) {
    return { content: [{ type: 'text', text: 'Invalid arguments: sessionKey must be a non-empty string' }], isError: true };
  }
  const deleteDiskSession = args?.deleteDiskSession === true;
  const res = sessionStore.deleteSession(sessionKey, { deleteDiskSession, runRegistry });
  if (!res.ok) {
    return { content: [{ type: 'text', text: res.error }], isError: true };
  }
  return {
    content: [
      {
        type: 'text',
        text: res.deletedDiskSession
          ? `Deleted session ${res.sessionKey} (and disk directory ${res.deletedDiskPath}).`
          : `Deleted session ${res.sessionKey} from bridge store.`,
      },
    ],
    structuredContent: {
      ...res,
      serverPid: process.pid,
    },
  };
}

async function handleWorkspaceFiles(args) {
  try {
    const cwd = typeof args?.cwd === 'string' && args.cwd.trim() ? path.resolve(args.cwd.trim()) : await resolveDefaultCwd();
    const res = listWorkspaceFiles({
      cwd,
      query: typeof args?.query === 'string' ? args.query : '',
      limit: args?.limit ?? 40,
    });
    return {
      content: [{ type: 'text', text: `Found ${res.files.length} workspace file(s) in ${res.cwd}.` }],
      structuredContent: res,
    };
  } catch (err) {
    return { content: [{ type: 'text', text: err?.message ?? String(err) }], isError: true };
  }
}

async function handleAttachmentStage(args) {
  try {
    const staged = stageAttachment({
      dshHome: DSH_HOME,
      sessionKey: typeof args?.sessionKey === 'string' && args.sessionKey.trim() ? args.sessionKey.trim() : 'draft',
      name: args?.name,
      mimeType: args?.mimeType,
      base64: args?.base64,
    });
    return {
      content: [{ type: 'text', text: `Staged attachment ${staged.name} (${staged.size} bytes).` }],
      structuredContent: staged,
    };
  } catch (err) {
    return { content: [{ type: 'text', text: err?.message ?? String(err) }], isError: true };
  }
}

async function handleRunCancel(args) {
  const runKey = typeof args?.runKey === 'string' ? args.runKey.trim() : '';
  if (!runKey) {
    return { content: [{ type: 'text', text: 'Invalid arguments: runKey must be a non-empty string' }], isError: true };
  }
  const reason = typeof args?.reason === 'string' && args.reason.trim() ? args.reason.trim() : 'cancelled from panel';
  const res = runRegistry.cancel(runKey, reason);
  if (!res.ok) {
    return {
      content: [{ type: 'text', text: res.error || `Failed to cancel run ${runKey}` }],
      structuredContent: { cancelled: false, runKey, ...(res.run ? { run: res.run } : {}), serverPid: process.pid },
      isError: true,
    };
  }
  return {
    content: [{ type: 'text', text: `Cancellation requested for ${runKey}.` }],
    structuredContent: { cancelled: true, runKey, run: res.run, serverPid: process.pid },
  };
}

async function buildSettingsSnapshot(refresh = false) {
  const settings = resolveEffectiveSettings(DSH_HOME);
  const dshBinPath = resolveDshBinOptional();
  const bridgeProfileDir = path.join(DSH_HOME, 'profiles', PROFILE);
  const bridgeProfileReady = existsSync(path.join(bridgeProfileDir, 'package.json'));
  const availableProfiles = listAvailableProfiles(DSH_HOME, PROFILE);

  const catalog = await resolveCatalog({
    dshHome: DSH_HOME,
    webProfile: settings.effective.webProfile,
    bridgeProfile: PROFILE,
    effective: settings.effective,
    refresh,
    log,
  });

  const mcpStatus = inspectMcpTimeoutAlignment(settings.effective.defaultTimeout);
  const defaultCwd = await resolveDefaultCwd();
  return {
    serverVersion: SERVER_VERSION,
    serverPid: process.pid,
    activeRunCount: activeRuns.size,
    defaultCwd,
    dshBinFound: Boolean(dshBinPath),
    dshBinPath,
    bridgeProfileReady,
    bridgeProfileName: PROFILE,
    webProfile: settings.effective.webProfile,
    availableProfiles,
    webPatchFound: Boolean(catalog.patchPath),
    settingsPath: settings.settingsPath,
    effective: settings.effective,
    limits: {
      minTimeout: MIN_TIMEOUT,
      defaultTimeout: DEFAULT_TIMEOUT,
      maxTimeout: settings.effective.effectiveMaxTimeout,
      hardMaxTimeout: HARD_MAX_TIMEOUT,
      startupTimeout: settings.effective.startupTimeout,
      idleTimeout: settings.effective.idleTimeout,
      highEffortMinIdleTimeout: HIGH_EFFORT_MIN_IDLE_TIMEOUT,
      maxConcurrent: settings.effective.maxConcurrent,
    },
    webDefaultModel: catalog.webDefaultModel,
    defaultModel: catalog.defaultModel,
    providers: catalog.providers.map((p) => ({
      id: p.id,
      displayName: p.displayName,
      api: p.api,
      hasBaseUrl: Boolean(p.baseURL),
      hasCredential: p.hasCredential,
      apiKeyEnv: p.apiKeyEnv,
      source: p.source,
      ...(p.fallbackReason ? { fallbackReason: p.fallbackReason } : {}),
      models: p.models.map((m) => ({
        id: m.id,
        displayName: m.name,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        input: m.input,
        isDefault: catalog.defaultModel.provider === p.id && catalog.defaultModel.model === m.id,
        isWebDefault: catalog.webDefaultModel.provider === p.id && catalog.webDefaultModel.model === m.id,
        reasoningEfforts:
          m.reasoningEfforts === false ? [] : m.reasoningEfforts ? Object.keys(m.reasoningEfforts) : null,
        defaultEffort: m.defaultEffort ?? null,
      })),
    })),
    capabilities: {
      officeInstalled: catalog.officeInstalled,
      freeSearchInstalled: catalog.freeSearchInstalled,
      freeSearchEnabledInWeb: catalog.freeSearchEnabledInWeb,
      autoReviewInstalled: Boolean(catalog.autoReviewEntry),
    },
    mcpServers: catalog.mcpCatalog.map((m) => ({
      id: m.id,
      serverName: m.serverName,
      transport: m.transport,
      disabledInWeb: m.disabledInWeb,
      binaryAvailable: m.binaryAvailable,
    })),
    mcpConfigStatus: mcpStatus,
  };
}

async function handleSettingsView(args) {
  const refresh = args?.refresh === true;
  const snapshot = await buildSettingsSnapshot(refresh);
  return {
    content: [{ type: 'text', text: `DSH Bridge settings loaded (webProfile=${snapshot.webProfile}, primaryProvider=${snapshot.effective.primaryProvider || snapshot.defaultModel.provider}).` }],
    structuredContent: snapshot,
  };
}

async function handleSettingsSave(args) {
  try {
    writeUserSettings(args || {}, DSH_HOME);
    clearModelCache();
    const snapshot = await buildSettingsSnapshot(false);
    return {
      content: [{ type: 'text', text: `Saved DSH Bridge settings to ${snapshot.settingsPath}.` }],
      structuredContent: snapshot,
    };
  } catch (err) {
    return {
      content: [{ type: 'text', text: `Failed to save settings: ${err?.message ?? err}` }],
      isError: true,
    };
  }
}

async function handleSettingsReset() {
  resetUserSettings(DSH_HOME);
  clearModelCache();
  const snapshot = await buildSettingsSnapshot(false);
  return {
    content: [{ type: 'text', text: 'Reset DSH Bridge settings to environment defaults.' }],
    structuredContent: snapshot,
  };
}

function requestClient(method, params = {}, timeoutMs = 1500) {
  const id = `srv-${nextServerReqId++}`;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingClientRequests.delete(id);
      resolve(null);
    }, timeoutMs);
    pendingClientRequests.set(id, { resolve, timer });
    try {
      send({ jsonrpc: '2.0', id, method, params });
    } catch {
      clearTimeout(timer);
      pendingClientRequests.delete(id);
      resolve(null);
    }
  });
}

async function resolveDefaultCwd() {
  if (clientSupportsRoots) {
    if (cachedRootDir && existsSync(cachedRootDir)) return cachedRootDir;
    const resp = await requestClient('roots/list', {}, 1500);
    const roots = Array.isArray(resp?.result?.roots) ? resp.result.roots : [];
    for (const r of roots) {
      if (typeof r?.uri !== 'string' || !r.uri.startsWith('file://')) continue;
      try {
        const dir = path.resolve(fileURLToPath(r.uri));
        if (existsSync(dir) && statSync(dir).isDirectory()) {
          cachedRootDir = dir;
          return dir;
        }
      } catch {
        /* ignore invalid file URI */
      }
    }
  }
  const procCwd = path.resolve(process.cwd());
  if (procCwd !== path.resolve(HERE) && existsSync(procCwd)) return procCwd;
  return homedir();
}

function validateRunArgs(args, maxTimeout = MAX_TIMEOUT) {
  const problems = [];
  if (typeof args.task !== 'string' || !args.task.trim()) problems.push('task must be a non-empty string');
  if (args.cwd !== undefined) {
    const p = String(args.cwd);
    if (!existsSync(p) || !statSync(p).isDirectory()) problems.push(`cwd is not an existing directory: ${p}`);
  }
  if (args.session_id !== undefined && !String(args.session_id).trim()) problems.push('session_id must be a non-empty string');
  if (args.permission_mode !== undefined && !PERMISSION_MODES.includes(args.permission_mode)) {
    problems.push(`permission_mode must be one of ${PERMISSION_MODES.join(', ')}`);
  }
  if (args.model !== undefined && (typeof args.model !== 'string' || !args.model.trim())) {
    problems.push('model must be a non-empty string');
  }
  if (args.reasoning_effort !== undefined && !LEVEL_ORDER_CONST.includes(String(args.reasoning_effort))) {
    problems.push(`reasoning_effort must be one of ${LEVEL_ORDER_CONST.join(', ')}`);
  }
  if (args.timeout_seconds !== undefined) {
    const n = Number(args.timeout_seconds);
    if (!Number.isFinite(n) || n < MIN_TIMEOUT || n > maxTimeout) {
      problems.push(`timeout_seconds must be between ${MIN_TIMEOUT} and ${maxTimeout}`);
    }
  }
  return problems;
}

// ---------- DSH subprocess runner & pidfile orphan cleanup ----------

function getPidfilePath(dshHome) {
  return path.join(getBridgeTmpDir(dshHome), PIDFILE_NAME);
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    return true;
  }
}

function readPidfileEntries(dshHome) {
  const file = getPidfilePath(dshHome);
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.children)) return parsed.children;
    return [];
  } catch {
    return [];
  }
}

function writePidfileEntriesAtomic(dshHome, entries) {
  const dir = ensureBridgeTmpDir(dshHome);
  const target = path.join(dir, PIDFILE_NAME);
  const tmp = path.join(dir, `.running-children.${process.pid}.${randomUUID()}.tmp`);
  const content = JSON.stringify(entries, null, 2) + '\n';
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      /* ignore on Windows */
    }
    try {
      renameSync(tmp, target);
    } catch {
      writeFileSync(target, content, { encoding: 'utf8', mode: 0o600 });
      safeUnlink(tmp);
    }
    try {
      chmodSync(target, 0o600);
    } catch {
      /* ignore on Windows */
    }
  } catch {
    safeUnlink(tmp);
  }
}

function mutatePidfile(dshHome, mutator) {
  const next = pidfileQueue.then(() => {
    try {
      const current = readPidfileEntries(dshHome);
      const updated = mutator(current);
      if (Array.isArray(updated)) {
        writePidfileEntriesAtomic(dshHome, updated);
      }
    } catch {
      /* ignore pidfile write errors */
    }
  });
  pidfileQueue = next.catch(() => {});
  return next;
}

function removeRunningChild(dshHome, pid, ownerPid) {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve();
  return mutatePidfile(dshHome, (entries) =>
    entries.filter((e) => !(e && e.pid === pid && e.ownerPid === ownerPid))
  );
}

function removeOwnedPidfileEntriesSync(dshHome, ownerPid) {
  const file = getPidfilePath(dshHome);
  if (!existsSync(file)) return;
  try {
    const current = readPidfileEntries(dshHome);
    const remaining = current.filter((e) => !(e && e.ownerPid === ownerPid));
    if (remaining.length !== current.length) {
      writePidfileEntriesAtomic(dshHome, remaining);
    }
  } catch {
    /* ignore */
  }
}

function queryProcessStartTime(pid) {
  const numPid = Math.trunc(Number(pid));
  if (!Number.isInteger(numPid) || numPid <= 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      const script =
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${numPid}" -ErrorAction SilentlyContinue; ` +
        `if ($p -and $p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString('o') }`;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', timeout: 5000, windowsHide: true },
        (err, stdout) => {
          if (err) return resolve(null);
          const trimmed = String(stdout || '').trim();
          resolve(trimmed || null);
        }
      );
    } else {
      execFile(
        'ps',
        ['-o', 'lstart=', '-p', String(numPid)],
        { encoding: 'utf8', timeout: 5000, env: { ...process.env, LC_ALL: 'C' } },
        (err, stdout) => {
          if (err) return resolve(null);
          const trimmed = String(stdout || '').trim();
          resolve(trimmed || null);
        }
      );
    }
  });
}

function killTreeByPid(pid) {
  const numPid = Math.trunc(Number(pid));
  if (!Number.isInteger(numPid) || numPid <= 0) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(numPid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } else {
    try {
      process.kill(-numPid, 'SIGKILL');
    } catch {
      try {
        process.kill(numPid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
}

function killTreeByPidAsync(pid) {
  const numPid = Math.trunc(Number(pid));
  if (!Number.isInteger(numPid) || numPid <= 0) return Promise.resolve();
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(numPid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve());
    });
  }
  killTreeByPid(numPid);
  return Promise.resolve();
}

async function cleanupOrphanChildren(dshHome, logger = log) {
  const file = getPidfilePath(dshHome);
  if (!existsSync(file)) return;
  const snapshot = readPidfileEntries(dshHome);
  if (!snapshot.length) return;

  const staleKeys = new Set();
  const entryKey = (e) => `${e?.ownerPid}:${e?.pid}:${e?.startedAt ?? ''}`;

  for (const entry of snapshot) {
    if (!entry || typeof entry !== 'object') continue;
    const pid = Math.trunc(Number(entry.pid));
    const ownerPid = Math.trunc(Number(entry.ownerPid));
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ownerPid) || ownerPid <= 0) {
      staleKeys.add(entryKey(entry));
      continue;
    }
    if (ownerPid === process.pid) continue;
    if (isPidAlive(ownerPid)) continue;

    // Owner is dead (ESRCH). Mark this entry for cleanup regardless of child outcome.
    staleKeys.add(entryKey(entry));
    if (!isPidAlive(pid)) continue;

    const recordedStart = typeof entry.startTime === 'string' ? entry.startTime.trim() : '';
    if (!recordedStart) {
      logger(`orphan cleanup: skipping pid=${pid} (missing startTime; preventing PID reuse mismatch)`);
      continue;
    }

    const actualStart = await queryProcessStartTime(pid);
    if (actualStart && actualStart === recordedStart) {
      logger(`orphan cleanup: terminating orphan DSH process tree pid=${pid} (dead ownerPid=${ownerPid}, startTime matched)`);
      await killTreeByPidAsync(pid);
    } else {
      logger(`orphan cleanup: skipping pid=${pid} (startTime mismatch or unreadable; possible PID reuse)`);
    }
  }

  if (staleKeys.size > 0) {
    await mutatePidfile(dshHome, (entries) =>
      entries.filter((e) => {
        if (!e || typeof e !== 'object') return false;
        return !staleKeys.has(entryKey(e));
      })
    );
  }
}

function runDsh(options, runState, runSummary, patchFile, progressToken, secrets = [], runRecord = null) {
  const { task, cwd, sessionId, permissionMode, timeout, watchdog, freeSearch, office, mcpCount, autoReview } = options;
  return new Promise((resolve) => {
    const bin = resolveDshBin();
    const args = [
      bin,
      '--profile', PROFILE,
      '--patch', patchFile,
      '--json',
      '--permission-mode', permissionMode,
      '--approval-policy', 'never',
    ];
    if (sessionId) args.push('--session-id', sessionId);
    args.push('-');

    const canEarlyDeletePatch = profileAllowsEarlyPatchCleanup(DSH_HOME, PROFILE);
    const idleLog =
      watchdog.idleMode === 'active'
        ? `${watchdog.effectiveIdleTimeout}s`
        : watchdog.idleMode === 'off_ge_timeout'
          ? 'off(>=timeout)'
          : 'off';
    const startupLog = watchdog.startupActive ? `${watchdog.effectiveStartupTimeout}s` : 'off';
    log(
      `spawning ${process.execPath} ${args.join(' ')} <stdin ${task.length} chars> ` +
        `cwd=${cwd} timeout=${timeout}s startup=${startupLog} idle=${idleLog} ` +
        `earlyPatchCleanup=${canEarlyDeletePatch ? 'on' : 'off'} ` +
        `freeSearch=${freeSearch ? 'on' : 'off'} office=${office ? 'on' : 'off'} syncedMcp=${mcpCount} autoReview=${autoReview ? 'on' : 'off'}`
    );

    const child = spawn(process.execPath, args, {
      cwd,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(process.platform !== 'win32' ? { detached: true } : {}),
    });

    runState.child = child;
    const startedAt = runState.startedAt;
    runState.lastStdoutEventAt = startedAt;

    let stdoutBuf = '';
    let settled = false;
    let progressCount = 0;

    const childPid = child.pid;
    if (childPid) {
      liveChildPids.add(childPid);
      const startedAtIso = new Date(startedAt).toISOString();
      void (async () => {
        const startTime = await queryProcessStartTime(childPid);
        if (!liveChildPids.has(childPid) || settled) return;
        await mutatePidfile(DSH_HOME, (entries) => {
          if (settled || !liveChildPids.has(childPid)) return entries;
          const filtered = entries.filter((e) => !(e && e.pid === childPid && e.ownerPid === process.pid));
          filtered.push({
            pid: childPid,
            startTime,
            startedAt: startedAtIso,
            cwd,
            ownerPid: process.pid,
          });
          return filtered;
        });
      })();
    }

    const emitProgress = (detail) => {
      if (progressToken === undefined || progressToken === null) return;
      const secs = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      const turn = runState.lastTurn || 1;
      const tools = runState.totalToolCalls;
      notifyProgress(progressToken, ++progressCount, `[DSH ${secs}s | turn ${turn} | tools ${tools}] ${detail}`);
    };

    const progressCoalescer =
      progressToken !== undefined && progressToken !== null
        ? createProgressCoalescer({ emitRaw: emitProgress, intervalMs: PROGRESS_COALESCE_MS })
        : null;

    let totalTimer = null;
    let startupTimer = null;
    let idleTimer = null;
    let heartbeat = null;

    const clearWatchdogs = () => {
      if (progressCoalescer) progressCoalescer.stop(false);
      if (totalTimer) {
        clearTimeout(totalTimer);
        totalTimer = null;
      }
      if (startupTimer) {
        clearTimeout(startupTimer);
        startupTimer = null;
      }
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
    };
    runState.clearWatchdogs = clearWatchdogs;

    const resetIdleTimer = () => {
      if (watchdog.idleMode !== 'active' || settled || runState.terminationTrigger || runState.cancelled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled || runState.terminationTrigger || runState.cancelled) return;
        runState.terminationTrigger = 'idle_timeout';
        runState.idleTimedOut = true;
        runState.lastEventAgeSec = Math.max(0, Math.floor((Date.now() - runState.lastStdoutEventAt) / 1000));
        clearWatchdogs();
        log(`idle watchdog triggered after ${watchdog.effectiveIdleTimeout}s (last stdout event ${runState.lastEventAgeSec}s ago)`);
        killTree(child);
      }, watchdog.effectiveIdleTimeout * 1000);
    };

    totalTimer = setTimeout(() => {
      if (settled || runState.terminationTrigger || runState.cancelled) return;
      runState.terminationTrigger = 'timed_out';
      runState.timedOut = true;
      runState.lastEventAgeSec = Math.max(0, Math.floor((Date.now() - runState.lastStdoutEventAt) / 1000));
      clearWatchdogs();
      log(`total timeout triggered after ${timeout}s`);
      killTree(child);
    }, timeout * 1000);

    if (watchdog.startupActive) {
      startupTimer = setTimeout(() => {
        if (settled || runState.terminationTrigger || runState.cancelled || runState.sessionReceived) return;
        runState.terminationTrigger = 'startup_timeout';
        runState.startupTimedOut = true;
        runState.lastEventAgeSec = Math.max(0, Math.floor((Date.now() - runState.lastStdoutEventAt) / 1000));
        clearWatchdogs();
        log(`startup watchdog triggered after ${watchdog.effectiveStartupTimeout}s without DSH session event`);
        killTree(child);
      }, watchdog.effectiveStartupTimeout * 1000);
    }

    resetIdleTimer();

    if (progressToken !== undefined && progressToken !== null) {
      heartbeat = setInterval(() => {
        const idleAge = Math.max(0, Math.floor((Date.now() - runState.lastStdoutEventAt) / 1000));
        emitProgress(`running (last event ${idleAge}s ago)`);
      }, PROGRESS_HEARTBEAT_MS);
    }

    const processLine = (raw) => {
      const line = raw.trim();
      if (!line) return;
      const now = Date.now();
      runState.lastStdoutEventAt = now;
      if (runRecord) runRecord.lastStdoutEventAt = now;
      resetIdleTimer();
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        if (runState.unparsed.length < 2048) runState.unparsed += line + '\n';
        return;
      }
      if (!event || typeof event !== 'object' || typeof event.type !== 'string') return;
      switch (event.type) {
        case 'session':
          runState.session = { sessionId: event.sessionId, cwd: event.cwd };
          if (!runState.sessionReceived) {
            runState.sessionReceived = true;
            if (startupTimer) {
              clearTimeout(startupTimer);
              startupTimer = null;
            }
            if (canEarlyDeletePatch) {
              safeUnlink(patchFile);
              runState.patchFile = null;
            }
          }
          if (typeof event.sessionId === 'string' && event.sessionId) {
            runState.sessionId = event.sessionId;
            runSummary.sessionId = event.sessionId;
            if (!activeSessions.has(event.sessionId)) {
              activeSessions.set(event.sessionId, runSummary);
              runState.registeredSessionIds.add(event.sessionId);
            }
          }
          break;
        case 'status':
          if (typeof event.turn === 'number') runState.lastTurn = event.turn;
          break;
        case 'tool_call':
          runState.totalToolCalls += 1;
          if (runState.toolCalls.length < MAX_TOOL_CALL_SUMMARIES) {
            runState.toolCalls.push({ callId: event.callId, tool: event.tool });
          }
          break;
        case 'error':
          runState.errorEvent = event;
          break;
        case 'final':
          runState.final = event;
          break;
        default:
          break;
      }

      if (runRecord) {
        const mapped = runRegistry.recordDshEvent(runRecord.runKey, event, secrets, now);
        if (mapped?.recorded) {
          sessionStore.recordEvent(runRecord.runKey, mapped.recorded, runRecord);
        }
        if (mapped?.progressDetail && progressCoalescer) {
          progressCoalescer.push(mapped.progressDetail, mapped.immediateProgress === true);
        }
      }
    };

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearWatchdogs();
      if (stdoutBuf.trim()) processLine(stdoutBuf);
      stdoutBuf = '';
      if (runState.lastEventAgeSec === null) {
        runState.lastEventAgeSec = Math.max(0, Math.floor((Date.now() - runState.lastStdoutEventAt) / 1000));
      }
      const finalize = () => {
        resolve({
          session: runState.session,
          final: runState.final,
          errorEvent: runState.errorEvent,
          toolCalls: runState.toolCalls,
          totalToolCalls: runState.totalToolCalls,
          unparsed: runState.unparsed,
          stderr: runState.stderr,
          code,
          signal,
          timedOut: runState.timedOut,
          idleTimedOut: runState.idleTimedOut,
          startupTimedOut: runState.startupTimedOut,
          cancelled: runState.cancelled,
          cancelReason: runState.cancelReason,
          terminationTrigger: runState.terminationTrigger,
          lastEventAgeSec: runState.lastEventAgeSec,
          spawnError: runState.spawnError,
          timeout,
          watchdog,
        });
      };
      if (childPid) {
        liveChildPids.delete(childPid);
        void removeRunningChild(DSH_HOME, childPid, process.pid).finally(finalize);
      } else {
        finalize();
      }
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      stdoutBuf += d;
      let nl;
      while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        processLine(line);
      }
      if (stdoutBuf.length > MAX_STDOUT_LINE_BYTES) {
        if (runState.unparsed.length < 2048) {
          runState.unparsed += stdoutBuf.slice(0, 2048 - runState.unparsed.length);
        }
        stdoutBuf = '';
      }
    });
    child.stderr.on('data', (d) => {
      if (runState.stderr.length < 16 * 1024) runState.stderr += d;
    });
    child.on('error', (err) => {
      runState.spawnError = err;
      setTimeout(() => finish(-1, null), 200);
    });
    child.on('close', (code, signal) => finish(code, signal));

    child.stdin.on('error', () => {
      /* ignore EPIPE if child exits before consuming stdin */
    });
    child.stdin.end(task, 'utf8');

    if (runState.cancelled) {
      clearWatchdogs();
      killTree(child);
    }
  });
}

function killTree(child) {
  if (!child?.pid) return;
  killTreeByPid(child.pid);
}

function safeUnlink(file) {
  if (!file) return;
  try {
    rmSync(file, { force: true });
  } catch {
    /* ignore */
  }
}

// ---------- output formatting ----------

function formatModelList(catalog, providers) {
  const def = catalog.defaultModel;
  const lines = [
    `DSH models · source_profile=${catalog.webProfile} · primary_provider=${catalog.primaryProvider}`,
    `default (from ${catalog.webProfile} profile): ${def.provider}/${def.model}${def.reasoningEffort ? ` · effort=${def.reasoningEffort}` : ''}`,
  ];

  for (const p of providers) {
    lines.push('');
    const srcLabel = `${p.source}${p.cached ? ' (cached)' : ''}`;
    const credLabel = p.hasCredential ? 'cred=ok' : p.apiKeyEnv ? `cred=missing(${p.apiKeyEnv})` : 'cred=ambient';
    lines.push(`## ${p.id} (${p.displayName}) · source=${srcLabel} · ${credLabel}${p.baseURL ? ` · endpoint=${p.baseURL}` : ''}`);
    if (p.fallbackReason) {
      lines.push(`NOTE: /models unavailable (${p.fallbackReason}); showing static profile models.`);
    }
    if (!p.models.length) {
      lines.push(p.delegatesToCatalog ? '- (uses DSH built-in pi-ai catalog; pass provider/model explicitly)' : '- (no models listed)');
      continue;
    }
    for (const m of p.models) {
      const isDefault = def.provider === p.id && def.model === m.id;
      const efforts = m.reasoningEfforts === false
        ? 'none'
        : m.reasoningEfforts
          ? Object.keys(m.reasoningEfforts).join('/')
          : 'default';
      const tags = [
        isDefault ? 'DEFAULT' : null,
        m.isPreset ? 'preset' : null,
        p.openAiCompatible && !m.inWebConfig ? 'live-only' : null,
      ].filter(Boolean);
      const tagStr = tags.length ? ` [${tags.join(', ')}]` : '';
      const meta = `ctx=${Math.round(m.contextWindow / 1000)}k · out=${Math.round(m.maxTokens / 1000)}k · efforts=${efforts}`;
      lines.push(`- ${p.id}/${m.id}${tagStr} — ${m.name} (${meta})`);
    }
  }
  return lines.join('\n');
}

function formatWatchdogSummary(run) {
  const wd = run.watchdog;
  if (!wd) return `timeout=${run.timeout}s`;
  const idlePart =
    wd.idleMode === 'active'
      ? `${wd.effectiveIdleTimeout}s`
      : wd.idleMode === 'off_ge_timeout'
        ? 'off(>=timeout)'
        : 'off';
  const startupPart = wd.startupActive ? `${wd.effectiveStartupTimeout}s` : 'off';
  return `timeout=${run.timeout}s idle=${idlePart} startup=${startupPart}`;
}

function formatResult(run, options, secrets = [], terminationReason = deriveTerminationReason(run, false)) {
  const modelPart = `${options.provider}/${options.model}`;
  const effortPart = options.reasoningEffort ? ` · effort=${options.reasoningEffort}` : '';
  const sessionId = run.session?.sessionId ?? run.final?.sessionId ?? options.sessionId ?? null;
  const reasonLabel =
    run.final?.reason?.kind ??
    (terminationReason !== 'completed' && terminationReason !== 'error' ? terminationReason : 'no-terminal-turn');
  const lines = [
    `DSH headless · profile=${PROFILE} · model=${modelPart}${effortPart} · permission=${options.permissionMode} · cwd=${options.cwd} · exit=${run.code ?? run.signal ?? '?'} · reason=${reasonLabel} · tool_calls=${run.totalToolCalls}`,
    `session_id=${sessionId ?? '(none)'} · ${formatWatchdogSummary(run)}`,
  ];
  const isTimeoutTermination =
    terminationReason === 'timed_out' ||
    terminationReason === 'idle_timeout' ||
    terminationReason === 'startup_timeout';
  if (isTimeoutTermination && sessionId) {
    lines.push(`Tip: continue with session_id=${sessionId} and ask DSH to summarize its findings so far.`);
  }
  if (run.toolCalls.length) {
    const suffix = run.totalToolCalls > run.toolCalls.length ? ` (+${run.totalToolCalls - run.toolCalls.length} more)` : '';
    lines.push(`tools: ${run.toolCalls.map((t) => t.tool).join(', ')}${suffix}`);
  }
  const rawAnswer = (run.final?.text ?? '').trim();
  const answer = rawAnswer ? sanitizeError(rawAnswer, secrets) : '';
  const notes = [];
  if (run.spawnError) notes.push(`SPAWN ERROR: ${sanitizeError(run.spawnError.message, secrets)}`);
  if (terminationReason === 'cancelled') {
    notes.push(`CANCELLED (${run.cancelReason || 'cancelled by client'}) — the DSH process was terminated.`);
  }
  if (terminationReason === 'startup_timeout') {
    notes.push(
      `STARTUP TIMEOUT after ${run.watchdog?.effectiveStartupTimeout ?? '?'}s without receiving a DSH session event — the DSH process was killed.`
    );
  }
  if (terminationReason === 'idle_timeout') {
    notes.push(
      `IDLE TIMEOUT after ${run.watchdog?.effectiveIdleTimeout ?? '?'}s without stdout events (last event ${run.lastEventAgeSec ?? '?'}s ago) — the DSH process was killed.`
    );
  }
  if (terminationReason === 'timed_out') {
    notes.push(
      `TIMED OUT after ${run.timeout}s — the DSH process was killed; retry with a larger timeout_seconds (max ${options.effectiveMaxTimeout ?? MAX_TIMEOUT}s) or continue with session_id.`
    );
  }
  if (run.errorEvent) notes.push(`ERROR event: ${sanitizeError(run.errorEvent.message, secrets)}`);
  if (run.code !== 0 && terminationReason === 'error' && !run.spawnError) {
    notes.push(`DSH exited with code ${run.code}.`);
  }
  const stderrTail = cleanStderr(run.stderr, secrets);
  if (answer) {
    lines.push('', '--- answer ---', answer);
  } else {
    lines.push('', '(DSH produced no final answer text)');
  }
  if (stderrTail && (!answer || run.code !== 0 || terminationReason !== 'completed')) {
    lines.push('', '--- dsh stderr (tail) ---', stderrTail);
  }
  if (run.unparsed && !answer) lines.push('', '--- non-JSON stdout (head) ---', sanitizeError(run.unparsed, secrets));
  if (notes.length) lines.push('', ...notes.map((n) => `NOTE: ${n}`));
  return lines.join('\n');
}

function cleanStderr(text, secrets = []) {
  const stripped = sanitizeError(String(text || ''), secrets)
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l, i, arr) => !(l === '' && arr[i - 1] === ''))
    .join('\n')
    .trim();
  const kept = stripped.split('\n').slice(-40).join('\n');
  return kept.length > 6000 ? kept.slice(-6000) : kept;
}

// ---------- startup timeout consistency check ----------

const HOST_DEFAULT_TIMEOUT_WHEN_UNSET = 180;
const HOST_TIMEOUT_HEADROOM_SEC = 60;

function inspectMcpTimeoutAlignment(defaultTimeout) {
  const requiredTimeout = defaultTimeout + HOST_TIMEOUT_HEADROOM_SEC;
  const candidates = [
    { file: getPluginMcpConfigPath(), keys: [DEFAULT_MCP_SERVER_KEY, MCP_SERVER_NAME] },
    { file: getStandaloneMcpConfigPath(), keys: [MCP_SERVER_NAME, DEFAULT_MCP_SERVER_KEY] },
  ];
  for (const cand of candidates) {
    if (!existsSync(cand.file)) continue;
    try {
      const cfg = JSON.parse(readFileSync(cand.file, 'utf8').replace(/^\uFEFF/, ''));
      for (const k of cand.keys) {
        const entry = cfg?.mcpServers?.[k];
        if (!entry || typeof entry !== 'object') continue;
        const rawTimeout = entry.timeoutSeconds;
        const configuredTimeout =
          typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) ? rawTimeout : null;
        const unlimited = configuredTimeout !== null && configuredTimeout < 0;
        const bg = entry?.tools?.dsh_run?.background;
        const dshRunBackground = typeof bg === 'string' ? bg : null;
        const backgroundConfigured = bg === 'always';
        let aligned = true;
        let warning = null;
        if (!unlimited) {
          if (configuredTimeout === null) {
            if (requiredTimeout > HOST_DEFAULT_TIMEOUT_WHEN_UNSET) {
              aligned = false;
              warning =
                `mcp_config omits timeoutSeconds (host defaults to ${HOST_DEFAULT_TIMEOUT_WHEN_UNSET}s), ` +
                `which is below required ${requiredTimeout}s (defaultTimeout ${defaultTimeout}s + ${HOST_TIMEOUT_HEADROOM_SEC}s headroom). ` +
                'Re-run `node install.mjs` to migrate to timeoutSeconds: -1.';
            }
          } else if (configuredTimeout < requiredTimeout) {
            aligned = false;
            warning =
              `Default timeout (${defaultTimeout}s + ${HOST_TIMEOUT_HEADROOM_SEC}s headroom = ${requiredTimeout}s) ` +
              `exceeds mcp_config timeoutSeconds (${configuredTimeout}s); Antigravity may abort before DSH finishes. ` +
              'Re-run `node install.mjs` without --keep-timeout to migrate to timeoutSeconds: -1.';
          }
        }
        return {
          found: true,
          path: cand.file,
          location: cand.file,
          serverKey: k,
          configuredTimeout,
          agyTimeout: configuredTimeout,
          requiredTimeout,
          unlimited,
          aligned,
          dshRunBackground,
          backgroundConfigured,
          warning,
        };
      }
    } catch {
      /* ignore unreadable mcp_config */
    }
  }
  return {
    found: false,
    path: null,
    location: null,
    serverKey: null,
    configuredTimeout: null,
    agyTimeout: null,
    requiredTimeout,
    unlimited: false,
    aligned: true,
    dshRunBackground: null,
    backgroundConfigured: false,
    warning: null,
  };
}

function checkStartupAlignment() {
  const { effective, envDefaults } = resolveEffectiveSettings(DSH_HOME);
  if (envDefaults.rawEnvTimeout !== undefined && envDefaults.rawEnvTimeout > effective.effectiveMaxTimeout) {
    log(
      `warning: DSH_BRIDGE_TIMEOUT=${envDefaults.rawEnvTimeout} exceeds max ${effective.effectiveMaxTimeout}s; clamped to ${envDefaults.defaultTimeout}s.`
    );
  }
  if (
    envDefaults.rawEnvMaxTimeout !== undefined &&
    (envDefaults.rawEnvMaxTimeout < MAX_TIMEOUT || envDefaults.rawEnvMaxTimeout > HARD_MAX_TIMEOUT)
  ) {
    log(
      `warning: DSH_BRIDGE_MAX_TIMEOUT=${envDefaults.rawEnvMaxTimeout} clamped to ${effective.effectiveMaxTimeout}s (allowed ${MAX_TIMEOUT}..${HARD_MAX_TIMEOUT}s).`
    );
  }
  const status = inspectMcpTimeoutAlignment(effective.defaultTimeout);
  if (status.warning) log(`warning: ${status.warning}`);
  log(
    `ready · v${SERVER.version} · profile=${PROFILE} · web=${effective.webProfile} · ` +
      `timeout=${effective.defaultTimeout}s/${effective.effectiveMaxTimeout}s · ` +
      `startup=${effective.startupTimeout}s · idle=${effective.idleTimeout}s · ` +
      `maxConcurrent=${effective.maxConcurrent} · node ${process.version} · pid ${process.pid}`
  );

  // Non-blocking background housekeeping (must never block MCP initialize handshake)
  setImmediate(() => {
    cleanupStaleTempPatches(DSH_HOME, log);
    cleanupStaleStagedAttachments(DSH_HOME, undefined, log);
    void cleanupOrphanChildren(DSH_HOME, log);
  });
}

checkStartupAlignment();
