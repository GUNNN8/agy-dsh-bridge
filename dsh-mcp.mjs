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
//   DSH_BRIDGE_TIMEOUT         default per-task timeout in seconds (default 600, max 840)
//   DSH_BRIDGE_PERMISSION_MODE default permission mode (default: read-only)
//   DSH_BRIDGE_SYNC_MCP        comma-separated MCP ids from web profile, or '*' (default: none)
//   DSH_BRIDGE_OFFICE          '0'/'false' to disable built-in Office suite mounting
//   DSH_BRIDGE_FREE_SEARCH     '0'/'false' to disable dsh-free-search mounting
//   DSH_BRIDGE_SETTINGS        override path to bridge settings JSON
//   DSH_BRIDGE_MCP_NAME        server key for startup timeout alignment check
//
// stdout carries only JSON-RPC; everything diagnostic goes to stderr.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearModelCache,
  collectCatalogSecrets,
  listAvailableProfiles,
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

const INSTRUCTIONS = [
  'agy-dsh-bridge connects Antigravity to DSH (DeepSeekRuntime, headless) and its configured model providers.',
  'Only invoke dsh_run or dsh_list_models when the user explicitly asks to ask DSH, offload to DSH/DeepSeek, or cross-check with DSH.',
  'Use dsh_list_models to inspect available models across configured providers and the current default model.',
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
            maximum: MAX_TIMEOUT,
            description: `Kill the DSH process after this many seconds. Default ${effective.defaultTimeout}, max ${MAX_TIMEOUT}.`,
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
            { type: 'aux_pane', title: 'DSH Bridge' },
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
  ];
}

// ---------- state ----------

let buffer = '';
let clientSupportsRoots = false;
let cachedRootDir = null;
let nextServerReqId = 1;
const activeRuns = new Map(); // requestId -> runState
const pendingClientRequests = new Map(); // id -> { resolve, timer }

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
  for (const pending of pendingClientRequests.values()) {
    clearTimeout(pending.timer);
  }
  pendingClientRequests.clear();
  for (const run of activeRuns.values()) {
    if (run.child && !run.child.killed) killTree(run.child);
    safeUnlink(run.patchFile);
  }
  activeRuns.clear();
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

function handleCancelled(params) {
  const reqId = params.requestId;
  if (reqId === undefined || reqId === null) return;
  const run = activeRuns.get(reqId) ?? activeRuns.get(String(reqId));
  if (!run) return;
  run.cancelled = true;
  run.cancelReason = typeof params.reason === 'string' && params.reason.trim() ? params.reason.trim() : 'cancelled by client';
  log(`cancelling request id=${String(reqId)} (${run.cancelReason})`);
  if (run.child && !run.child.killed) killTree(run.child);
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

async function handleRun(args, requestId, progressToken) {
  const problems = validateRunArgs(args);
  if (problems.length) {
    return { content: [{ type: 'text', text: `Invalid arguments:\n- ${problems.join('\n- ')}` }], isError: true };
  }

  const settings = resolveEffectiveSettings(DSH_HOME);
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
    return { content: [{ type: 'text', text: err.message }], isError: true };
  }
  catalog = resolved.catalog;

  const resolvedCwd = args.cwd ? path.resolve(String(args.cwd)) : await resolveDefaultCwd();
  const options = {
    task: String(args.task),
    cwd: resolvedCwd,
    sessionId: args.session_id ? String(args.session_id) : undefined,
    permissionMode: args.permission_mode || settings.effective.defaultPermissionMode || 'read-only',
    timeout: clampInt(args.timeout_seconds, settings.effective.defaultTimeout, MIN_TIMEOUT, MAX_TIMEOUT),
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
      content: [{ type: 'text', text: 'permission_mode="auto" requires @deepseek-ai/dsh-experimental-auto-review, which could not be resolved from the DSH installation.' }],
      isError: true,
    };
  }

  let patchFile;
  try {
    patchFile = await writeTempPatch(catalog, options, DSH_HOME);
  } catch (err) {
    return { content: [{ type: 'text', text: `agy-dsh-bridge could not build runtime patch: ${err?.message ?? err}` }], isError: true };
  }

  let run;
  try {
    run = await runDsh(options, patchFile, requestId, progressToken);
  } catch (err) {
    safeUnlink(patchFile);
    return { content: [{ type: 'text', text: `agy-dsh-bridge could not start DSH: ${err?.message ?? err}` }], isError: true };
  } finally {
    safeUnlink(patchFile);
  }

  const secrets = await collectCatalogSecrets(catalog, DSH_HOME);
  const text = formatResult(run, options, secrets);
  const answer = (run.final?.text ?? '').trim();
  const ok = !run.cancelled && run.code === 0 && run.final?.reason?.kind === 'completed' && answer !== '';
  const structuredContent = {
    session_id: run.session?.sessionId ?? run.final?.sessionId ?? null,
    provider: options.provider,
    model: options.model,
    reasoning_effort: options.reasoningEffort ?? null,
    permission_mode: options.permissionMode,
    cwd: options.cwd,
    exit_code: run.code ?? null,
    reason: run.final?.reason?.kind ?? null,
    tool_calls: run.totalToolCalls,
    tools: run.toolCalls.map((t) => t.tool),
    answer: answer || null,
    cancelled: run.cancelled,
    timed_out: run.timedOut,
    error: run.errorEvent?.message
      ? sanitizeError(run.errorEvent.message, secrets)
      : run.spawnError?.message
        ? sanitizeError(run.spawnError.message, secrets)
        : null,
  };
  return { content: [{ type: 'text', text }], structuredContent, isError: ok ? undefined : true };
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
  return {
    serverVersion: SERVER_VERSION,
    dshBinFound: Boolean(dshBinPath),
    dshBinPath,
    bridgeProfileReady,
    bridgeProfileName: PROFILE,
    webProfile: settings.effective.webProfile,
    availableProfiles,
    webPatchFound: Boolean(catalog.patchPath),
    settingsPath: settings.settingsPath,
    effective: settings.effective,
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

function validateRunArgs(args) {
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
    if (!Number.isFinite(n) || n < MIN_TIMEOUT || n > MAX_TIMEOUT) {
      problems.push(`timeout_seconds must be between ${MIN_TIMEOUT} and ${MAX_TIMEOUT}`);
    }
  }
  return problems;
}

// ---------- DSH subprocess runner ----------

function runDsh({ task, cwd, sessionId, permissionMode, timeout, freeSearch, office, mcpCount, autoReview }, patchFile, requestId, progressToken) {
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
    log(`spawning ${process.execPath} ${args.join(' ')} <stdin ${task.length} chars> cwd=${cwd} timeout=${timeout}s freeSearch=${freeSearch ? 'on' : 'off'} office=${office ? 'on' : 'off'} syncedMcp=${mcpCount} autoReview=${autoReview ? 'on' : 'off'}`);

    const child = spawn(process.execPath, args, {
      cwd,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const runState = {
      child,
      patchFile,
      cancelled: false,
      cancelReason: null,
      session: undefined,
      final: undefined,
      errorEvent: undefined,
      toolCalls: [],
      totalToolCalls: 0,
      lastTurn: 0,
      unparsed: '',
      stderr: '',
      timedOut: false,
      spawnError: null,
    };
    if (requestId !== undefined) activeRuns.set(requestId, runState);

    const startedAt = Date.now();
    let progressCount = 0;
    const emitProgress = (msg) => {
      if (progressToken === undefined || progressToken === null) return;
      const secs = Math.floor((Date.now() - startedAt) / 1000);
      notifyProgress(progressToken, ++progressCount, `[DSH ${secs}s] ${msg}`);
    };

    let stdoutBuf = '';
    let settled = false;

    const timer = setTimeout(() => {
      runState.timedOut = true;
      killTree(child);
    }, timeout * 1000);

    const heartbeat = progressToken !== undefined && progressToken !== null
      ? setInterval(() => {
          emitProgress(`running (turn ${runState.lastTurn || 1}, tool_calls=${runState.totalToolCalls})`);
        }, PROGRESS_HEARTBEAT_MS)
      : null;

    const processLine = (raw) => {
      const line = raw.trim();
      if (!line) return;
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
          emitProgress('session started');
          break;
        case 'status':
          if (typeof event.turn === 'number') runState.lastTurn = event.turn;
          if (event.phase === 'turn_start') emitProgress(`turn ${event.turn} started`);
          break;
        case 'tool_call':
          runState.totalToolCalls += 1;
          if (runState.toolCalls.length < MAX_TOOL_CALL_SUMMARIES) {
            runState.toolCalls.push({ callId: event.callId, tool: event.tool });
          }
          emitProgress(`tool: ${event.tool}`);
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
    };

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (heartbeat) clearInterval(heartbeat);
      if (requestId !== undefined) activeRuns.delete(requestId);
      if (stdoutBuf.trim()) processLine(stdoutBuf);
      stdoutBuf = '';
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
        cancelled: runState.cancelled,
        cancelReason: runState.cancelReason,
        spawnError: runState.spawnError,
        timeout,
      });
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
  });
}

function killTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
  }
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

function formatResult(run, options, secrets = []) {
  const modelPart = `${options.provider}/${options.model}`;
  const effortPart = options.reasoningEffort ? ` · effort=${options.reasoningEffort}` : '';
  const lines = [
    `DSH headless · profile=${PROFILE} · model=${modelPart}${effortPart} · permission=${options.permissionMode} · cwd=${options.cwd} · exit=${run.code ?? run.signal ?? '?'} · reason=${run.final?.reason?.kind ?? (run.cancelled ? 'cancelled' : 'no-terminal-turn')} · tool_calls=${run.totalToolCalls}`,
    `session_id=${run.session?.sessionId ?? run.final?.sessionId ?? '(none)'}`,
  ];
  if (run.toolCalls.length) {
    const suffix = run.totalToolCalls > run.toolCalls.length ? ` (+${run.totalToolCalls - run.toolCalls.length} more)` : '';
    lines.push(`tools: ${run.toolCalls.map((t) => t.tool).join(', ')}${suffix}`);
  }
  const answer = (run.final?.text ?? '').trim();
  const notes = [];
  if (run.spawnError) notes.push(`SPAWN ERROR: ${sanitizeError(run.spawnError.message, secrets)}`);
  if (run.cancelled) notes.push(`CANCELLED (${run.cancelReason || 'cancelled by client'}) — the DSH process was terminated.`);
  if (run.timedOut) notes.push(`TIMED OUT after ${run.timeout}s — the DSH process was killed; retry with a larger timeout_seconds (max ${MAX_TIMEOUT}s) or continue with session_id.`);
  if (run.errorEvent) notes.push(`ERROR event: ${sanitizeError(run.errorEvent.message, secrets)}`);
  if (run.code !== 0 && !run.timedOut && !run.cancelled && !run.spawnError) notes.push(`DSH exited with code ${run.code}.`);
  const stderrTail = cleanStderr(run.stderr, secrets);
  if (answer) {
    lines.push('', '--- answer ---', answer);
  } else {
    lines.push('', '(DSH produced no final answer text)');
  }
  if (stderrTail && (!answer || run.code !== 0 || run.timedOut || run.cancelled)) {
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

function inspectMcpTimeoutAlignment(defaultTimeout) {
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
        if (!entry) continue;
        const agyTimeout = Number(entry.timeoutSeconds);
        if (Number.isFinite(agyTimeout) && defaultTimeout > agyTimeout - 60) {
          return {
            aligned: false,
            agyTimeout,
            location: cand.file,
            warning: `Default timeout (${defaultTimeout}s) is within 60s of mcp_config timeoutSeconds (${agyTimeout}s); Antigravity may abort before DSH finishes.`,
          };
        }
        return { aligned: true, agyTimeout: Number.isFinite(agyTimeout) ? agyTimeout : null, location: cand.file, warning: null };
      }
    } catch {
      /* ignore unreadable mcp_config */
    }
  }
  return { aligned: true, agyTimeout: null, location: null, warning: null };
}

function checkStartupAlignment() {
  const { effective, envDefaults } = resolveEffectiveSettings(DSH_HOME);
  if (envDefaults.rawEnvTimeout !== undefined && envDefaults.rawEnvTimeout > MAX_TIMEOUT) {
    log(`warning: DSH_BRIDGE_TIMEOUT=${envDefaults.rawEnvTimeout} exceeds max ${MAX_TIMEOUT}s; clamped to ${envDefaults.defaultTimeout}s.`);
  }
  const status = inspectMcpTimeoutAlignment(effective.defaultTimeout);
  if (status.warning) log(`warning: ${status.warning}`);
  log(`ready · v${SERVER.version} · profile=${PROFILE} · web=${effective.webProfile} · timeout=${effective.defaultTimeout}s/${MAX_TIMEOUT}s · node ${process.version} · pid ${process.pid}`);
}

checkStartupAlignment();
