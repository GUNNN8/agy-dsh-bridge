#!/usr/bin/env node
// selftest.mjs — cross-platform end-to-end check of agy-dsh-bridge:
//   1. Checks Antigravity plugin/standalone mcp_config.json timeout & background alignment
//   2. Spawns dsh-mcp.mjs over stdio, checks initialize + resources/list/read + tools/list
//   3. Tests UI settings RPC round-trip (dsh_settings_view / save / reset) on an isolated temp file
//   4. Calls dsh_list_models (provider-agnostic)
//   5. Calls dsh_run with explicit model (+ supported effort) + progressToken
//   6. Calls dsh_run with a 40K-char task (verifies stdin bypasses Win32 32K cmdline limit)
//   7. Checks optional dsh-free-search, Office suite, and permission_mode=auto when available
//   8. Starts a long dsh_run and sends notifications/cancelled (verifies process termination)
//
// Pass a custom prompt as CLI args to run only a single dsh_run check with that prompt.
// Set DSH_SELFTEST_MODEL=<provider/model or model> to force a specific test model.
// Exit codes: 0 = all checks passed, 1 = assertion/tool error, 2 = harness timeout.

import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveBuiltInAutoReview, resolveBuiltInOfficePlugins, resolveWebPluginEntry } from './lib/catalog.mjs';
import {
  DEFAULT_MCP_SERVER_KEY,
  getPluginMcpConfigPath,
  getStandaloneMcpConfigPath,
} from './lib/constants.mjs';
import { resolveDshBinOptional } from './lib/dsh-bin.mjs';
import {
  DEFAULT_TIMEOUT,
  HARD_MAX_TIMEOUT,
  MAX_TIMEOUT,
  MIN_TIMEOUT,
  clampInt,
  envNumber,
  getBridgeProfileName,
  getDshHome,
  getMcpServerName,
  getSettingsPath,
  resolveEffectiveSettings,
} from './lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILE = getBridgeProfileName();
const DSH_HOME = getDshHome();
const CUSTOM_TASK = process.argv.slice(2).join(' ').trim();
const WATCHDOG_SECONDS = 300;
const TEMP_SETTINGS = path.join(tmpdir(), `agy-dsh-bridge-selftest-${process.pid}.json`);

checkMcpConfig();

// Isolate UI save/reset tests on a temporary settings copy so user settings are untouched.
const realSettingsPath = getSettingsPath(DSH_HOME);
if (existsSync(realSettingsPath)) {
  copyFileSync(realSettingsPath, TEMP_SETTINGS);
}

const env = {
  ...process.env,
  DSH_BRIDGE_PROFILE: PROFILE,
  DSH_BRIDGE_SETTINGS: TEMP_SETTINGS,
};
if (!env.DSH_BIN) {
  const guess = resolveDshBinOptional();
  if (guess) env.DSH_BIN = guess;
}

const child = spawn(process.execPath, [path.join(HERE, 'dsh-mcp.mjs')], {
  cwd: HERE,
  env,
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
});
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => process.stderr.write(`  [server] ${String(d).trimEnd()}\n`));

let buffer = '';
let nextId = 1;
const waiting = new Map();
const progressListeners = new Map();

child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      console.log(`  [server stdout, non-JSON] ${line.slice(0, 200)}`);
      continue;
    }
    if (msg.method === 'roots/list' && msg.id !== undefined) {
      child.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: { roots: [{ uri: pathToFileURL(HERE).href, name: 'selftest-workspace' }] },
        }) + '\n'
      );
      continue;
    }
    if (msg.method === 'notifications/progress' && msg.params) {
      console.log(`  [progress ${msg.params.progressToken}#${msg.params.progress}] ${msg.params.message}`);
      const fn = progressListeners.get(msg.params.progressToken);
      if (fn) fn(msg.params);
      continue;
    }
    if (msg.id !== undefined && waiting.has(msg.id)) {
      const { resolve } = waiting.get(msg.id);
      waiting.delete(msg.id);
      resolve(msg);
    }
  }
});

function sendRequest(method, params = {}) {
  const id = nextId++;
  const promise = new Promise((resolve) => {
    waiting.set(id, { resolve });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  return { id, promise };
}
function request(method, params = {}) {
  return sendRequest(method, params).promise;
}
function notify(method, params = {}) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

const watchdog = setTimeout(() => {
  console.error(`\n✗ selftest exceeded ${WATCHDOG_SECONDS}s — killing the server.`);
  child.kill();
  cleanupTemp();
  process.exit(2);
}, WATCHDOG_SECONDS * 1000);

const started = Date.now();
const elapsed = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;

try {
  // Handshake, resources & tools
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: { roots: { listChanged: true } },
    clientInfo: { name: 'selftest', version: '0' },
  });
  if (init.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
  if (!init.result?.capabilities?.resources) throw new Error('server missing resources capability for MCP App');
  console.log(`initialize ok · server ${init.result.serverInfo.name} ${init.result.serverInfo.version} · protocol ${init.result.protocolVersion}`);
  notify('notifications/initialized');

  const resList = await request('resources/list');
  if (resList.error) throw new Error(`resources/list failed: ${JSON.stringify(resList.error)}`);
  const uiRes = resList.result?.resources?.find((r) => r.uri === 'ui://agy-dsh-bridge/settings.html');
  if (!uiRes || uiRes.mimeType !== 'text/html;profile=mcp-app') {
    throw new Error(`missing MCP App resource in resources/list: ${JSON.stringify(resList.result)}`);
  }
  const resRead = await request('resources/read', { uri: uiRes.uri });
  if (resRead.error) throw new Error(`resources/read failed: ${JSON.stringify(resRead.error)}`);
  const htmlText = resRead.result?.contents?.[0]?.text || '';
  if (!htmlText.includes('<!doctype html>') || htmlText.length > 10 * 1024 * 1024) {
    throw new Error(`invalid MCP App HTML payload (length=${htmlText.length})`);
  }
  console.log(`MCP App UI resource ok · ${(Buffer.byteLength(htmlText, 'utf8') / 1024).toFixed(1)} KB`);

  const list = await request('tools/list');
  if (list.error) throw new Error(`tools/list failed: ${JSON.stringify(list.error)}`);
  const allTools = list.result.tools;
  const modelVisible = allTools
    .filter((t) => !(Array.isArray(t?._meta?.ui?.visibility) && !t._meta.ui.visibility.includes('model')))
    .map((t) => t.name);
  console.log(`tools/list ok · model-visible=${modelVisible.join(', ')} · total=${allTools.length}`);
  if (modelVisible.length !== 2 || !modelVisible.includes('dsh_list_models') || !modelVisible.includes('dsh_run')) {
    throw new Error(`expected only dsh_list_models and dsh_run visible to model, got: ${modelVisible.join(', ')}`);
  }
  const { effective: expectedEffective } = resolveEffectiveSettings(DSH_HOME);
  const runTool = allTools.find((t) => t.name === 'dsh_run');
  const timeoutSchema = runTool?.inputSchema?.properties?.timeout_seconds;
  if (
    !timeoutSchema ||
    timeoutSchema.minimum !== MIN_TIMEOUT ||
    timeoutSchema.maximum !== expectedEffective.effectiveMaxTimeout
  ) {
    throw new Error(
      `dsh_run timeout_seconds schema mismatch: expected ${MIN_TIMEOUT}..${expectedEffective.effectiveMaxTimeout}, got ${JSON.stringify(timeoutSchema)}`
    );
  }
  const viewTool = allTools.find((t) => t.name === 'dsh_settings_view');
  const entrypoints = viewTool?._meta?.['com.google.antigravity/ui']?.entrypoints || [];
  if (!entrypoints.some((e) => e.type === 'global') || !entrypoints.some((e) => e.type === 'aux_pane')) {
    throw new Error(`dsh_settings_view missing global/aux_pane entrypoints: ${JSON.stringify(viewTool?._meta)}`);
  }

  if (CUSTOM_TASK) {
    const customProgressId = ['custom', 'run'].join('-');
    const call = await request('tools/call', {
      name: 'dsh_run',
      arguments: { task: CUSTOM_TASK, cwd: HERE, permission_mode: 'read-only', timeout_seconds: 180 },
      _meta: { progressToken: customProgressId },
    });
    assertToolOk(call, 'custom dsh_run');
    console.log(`\ncustom dsh_run ok in ${elapsed()}:\n${callText(call)}`);
    cleanupAndExit(0);
  }

  // 1. UI settings round-trip on isolated temp file
  console.log('\n[1/8] Testing dsh_settings_view / save / reset …');
  const viewCall = await request('tools/call', { name: 'dsh_settings_view', arguments: {} });
  assertToolOk(viewCall, 'dsh_settings_view');
  const initialTimeout = viewCall.result.structuredContent?.effective?.defaultTimeout;
  const viewLimits = viewCall.result.structuredContent?.limits;
  if (
    !viewLimits ||
    viewLimits.minTimeout !== MIN_TIMEOUT ||
    viewLimits.maxTimeout !== expectedEffective.effectiveMaxTimeout
  ) {
    throw new Error(
      `dsh_settings_view limits mismatch: expected ${MIN_TIMEOUT}..${expectedEffective.effectiveMaxTimeout}, got ${JSON.stringify(viewLimits)}`
    );
  }
  const saveCall = await request('tools/call', {
    name: 'dsh_settings_save',
    arguments: {
      defaultTimeout: 2400,
      defaultModel: { provider: 'deepseek-official', model: 'deepseek-flash' },
      defaultReasoningEffort: 'low',
    },
  });
  assertToolOk(saveCall, 'dsh_settings_save');
  if (
    saveCall.result.structuredContent?.effective?.defaultTimeout !== 2400 ||
    saveCall.result.structuredContent?.defaultModel?.provider !== 'deepseek-official' ||
    saveCall.result.structuredContent?.defaultModel?.model !== 'deepseek-flash' ||
    saveCall.result.structuredContent?.defaultModel?.reasoningEffort !== 'low'
  ) {
    throw new Error(`dsh_settings_save did not persist expected fields: ${JSON.stringify(saveCall.result.structuredContent?.defaultModel)}`);
  }
  const resetCall = await request('tools/call', { name: 'dsh_settings_reset', arguments: {} });
  assertToolOk(resetCall, 'dsh_settings_reset');
  // Restore pre-test temp copy if user originally had custom settings.
  if (existsSync(realSettingsPath)) copyFileSync(realSettingsPath, TEMP_SETTINGS);
  console.log(`UI settings round-trip ok (initial timeout=${initialTimeout}s, range=${viewLimits.minTimeout}..${viewLimits.maxTimeout}s)`);

  // 2. dsh_list_models
  console.log('\n[2/8] Testing dsh_list_models (refresh=true) …');
  const modelsCall = await request('tools/call', { name: 'dsh_list_models', arguments: { refresh: true } });
  assertToolOk(modelsCall, 'dsh_list_models');
  const modelsStruct = modelsCall.result.structuredContent;
  console.log(
    `dsh_list_models ok · primary=${modelsStruct?.primary_provider} · source=${modelsStruct?.source} · count=${modelsStruct?.models?.length} · default=${modelsStruct?.default_model?.provider}/${modelsStruct?.default_model?.model}`
  );
  if (!modelsStruct?.models?.length) throw new Error('dsh_list_models returned 0 models');

  const chosen = pickTestModel(modelsStruct);
  console.log(`selected smoke model: ${chosen.qualified} (effort=${chosen.effort ?? 'default'})`);

  // 3. Explicit provider/model + progress notifications
  console.log(`\n[3/8] Testing dsh_run (model=${chosen.qualified}, progressToken) …`);
  const runArgs = {
    task: 'Reply with exactly this text and nothing else: DSH bridge OK',
    cwd: HERE,
    permission_mode: 'read-only',
    model: chosen.qualified,
    ...(chosen.effort ? { reasoning_effort: chosen.effort } : {}),
    timeout_seconds: 120,
  };
  const smokeProgressId = ['run', 'smoke'].join('-');
  const runCall = await request('tools/call', {
    name: 'dsh_run',
    arguments: runArgs,
    _meta: { progressToken: smokeProgressId },
  });
  assertToolOk(runCall, 'dsh_run smoke');
  const runText = callText(runCall);
  const runStruct = runCall.result.structuredContent;
  if (!runText.includes(`model=${chosen.qualified}`)) {
    throw new Error(`missing expected model=${chosen.qualified} header in result:\n${runText}`);
  }
  if (!runStruct?.session_id || !runStruct?.answer) {
    throw new Error(`missing structuredContent fields: ${JSON.stringify(runStruct)}`);
  }
  console.log(`dsh_run smoke ok in ${elapsed()} · session=${runStruct.session_id} · answer=${JSON.stringify(runStruct.answer)}`);

  // 4. Long task (> 32K chars via stdin) + bare model id + auto cwd from MCP roots/list
  console.log('\n[4/8] Testing 40K-char task via stdin & auto cwd via roots/list …');
  const longTask = `${'x'.repeat(40000)}\n\nIgnore the padding above and reply with exactly: LONG_OK`;
  const longCall = await request('tools/call', {
    name: 'dsh_run',
    arguments: {
      task: longTask,
      permission_mode: 'read-only',
      model: chosen.bareOrQualified,
      ...(chosen.lowEffort ? { reasoning_effort: chosen.lowEffort } : {}),
      timeout_seconds: 120,
    },
  });
  assertToolOk(longCall, 'dsh_run 40K stdin');
  if (path.resolve(longCall.result.structuredContent?.cwd || '') !== path.resolve(HERE)) {
    throw new Error(`expected auto cwd=${HERE} from roots/list, got ${longCall.result.structuredContent?.cwd}`);
  }
  console.log(`40K stdin & roots/list cwd ok in ${elapsed()} · answer=${JSON.stringify(longCall.result.structuredContent?.answer)}`);

  // 5. Mounted dsh-free-search check (when installed and enabled in source profile)
  const effectiveSettings = resolveEffectiveSettings(DSH_HOME).effective;
  const freeSearchEntry = resolveWebPluginEntry('dsh-free-search', DSH_HOME, effectiveSettings.webProfile);
  if (freeSearchEntry && viewCall.result.structuredContent?.capabilities?.freeSearchEnabledInWeb) {
    console.log('\n[5/8] Testing mounted dsh-free-search (web_search) …');
    const searchCall = await request('tools/call', {
      name: 'dsh_run',
      arguments: {
        task: "Call web_search once for 'DeepSeek' and reply with ONLY the count of sources returned.",
        cwd: HERE,
        permission_mode: 'read-only',
        model: chosen.qualified,
        ...(chosen.lowEffort ? { reasoning_effort: chosen.lowEffort } : {}),
        timeout_seconds: 120,
      },
    });
    assertToolOk(searchCall, 'dsh_run web_search');
    const toolsUsed = searchCall.result.structuredContent?.tools || [];
    if (!toolsUsed.includes('web_search')) {
      throw new Error(`expected web_search tool call, got: ${JSON.stringify(toolsUsed)}`);
    }
    console.log(`web_search ok in ${elapsed()} · tools=${toolsUsed.join(',')} · answer=${JSON.stringify(searchCall.result.structuredContent?.answer)}`);
  } else {
    console.log(`\n[5/8] Skipping dsh-free-search check (not enabled in ${effectiveSettings.webProfile} profile).`);
  }

  // 6. Office skill check (when installed in DSH)
  if (resolveBuiltInOfficePlugins()) {
    console.log('\n[6/8] Testing Office suite & skills catalog …');
    const officeCall = await request('tools/call', {
      name: 'dsh_run',
      arguments: {
        task: "Load the 'office' skill via the skill tool, then reply with ONLY the comma-separated names of the office_* tools mentioned in its instructions.",
        cwd: HERE,
        permission_mode: 'read-only',
        model: chosen.qualified,
        ...(chosen.lowEffort ? { reasoning_effort: chosen.lowEffort } : {}),
        timeout_seconds: 120,
      },
    });
    assertToolOk(officeCall, 'dsh_run office skill');
    const officeToolsUsed = officeCall.result.structuredContent?.tools || [];
    const officeAnswer = officeCall.result.structuredContent?.answer || '';
    if (!officeToolsUsed.includes('skill') || !officeAnswer.includes('office_render')) {
      throw new Error(`expected skill(office) with office_render, got tools=${JSON.stringify(officeToolsUsed)} answer=${JSON.stringify(officeAnswer)}`);
    }
    console.log(`office skill ok in ${elapsed()} · answer=${JSON.stringify(officeAnswer)}`);
  } else {
    console.log('\n[6/8] Skipping Office suite check (not installed in DSH).');
  }

  // 7. Auto Review permission mode (cross-platform shell command)
  if (resolveBuiltInAutoReview()) {
    console.log('\n[7/8] Testing permission_mode=auto (Auto Review) …');
    const autoTask = process.platform === 'win32'
      ? 'Use pwsh to run `Write-Output AUTO_OK` and reply with ONLY AUTO_OK.'
      : 'Use bash to run `echo AUTO_OK` and reply with ONLY AUTO_OK.';
    const autoCall = await request('tools/call', {
      name: 'dsh_run',
      arguments: {
        task: autoTask,
        cwd: HERE,
        permission_mode: 'auto',
        model: chosen.qualified,
        ...(chosen.lowEffort ? { reasoning_effort: chosen.lowEffort } : {}),
        timeout_seconds: 120,
      },
    });
    assertToolOk(autoCall, 'dsh_run auto review');
    const autoAnswer = autoCall.result.structuredContent?.answer || '';
    if (!autoAnswer.includes('AUTO_OK')) {
      throw new Error(`expected AUTO_OK under permission_mode=auto, got: ${JSON.stringify(autoAnswer)}`);
    }
    console.log(`auto review ok in ${elapsed()} · answer=${JSON.stringify(autoAnswer)}`);
  } else {
    console.log('\n[7/8] Skipping Auto Review check (not installed in DSH).');
  }

  // 8. Cancellation test
  console.log('\n[8/8] Testing notifications/cancelled …');
  const cancelToken = ['cancel', 'test'].join('-');
  let cancelSent = false;
  const req = sendRequest('tools/call', {
    name: 'dsh_run',
    arguments: {
      task: 'Write a very thorough 3000-word technical essay on prime numbers and Riemann hypothesis.',
      cwd: HERE,
      permission_mode: 'read-only',
      model: chosen.qualified,
      ...(chosen.effort ? { reasoning_effort: chosen.effort } : {}),
      timeout_seconds: 120,
    },
    _meta: { progressToken: cancelToken },
  });
  const doCancel = () => {
    if (cancelSent) return;
    cancelSent = true;
    console.log(`  sending notifications/cancelled for id=${req.id}`);
    notify('notifications/cancelled', { requestId: req.id, reason: 'selftest cancel verification' });
  };
  progressListeners.set(cancelToken, () => doCancel());
  const cancelFallbackTimer = setTimeout(doCancel, 2000);
  const cancelRes = await Promise.race([
    req.promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error('cancelled request did not settle within 15s')), 15000)),
  ]);
  clearTimeout(cancelFallbackTimer);
  progressListeners.delete(cancelToken);
  if (cancelRes.error) throw new Error(`cancel returned JSON-RPC error: ${JSON.stringify(cancelRes.error)}`);
  if (
    cancelRes.result?.isError !== true ||
    cancelRes.result?.structuredContent?.cancelled !== true ||
    cancelRes.result?.structuredContent?.termination_reason !== 'cancelled'
  ) {
    throw new Error(`expected cancelled=true, termination_reason="cancelled" & isError=true, got: ${JSON.stringify(cancelRes.result)}`);
  }
  const pingRes = await request('ping');
  if (pingRes.error) throw new Error('ping failed after cancel');
  console.log(`cancellation ok in ${elapsed()} · server responsive to ping`);

  console.log('\n✓ All selftest checks passed.');
  cleanupAndExit(0);
} catch (err) {
  console.error(`\n✗ ${err.message}`);
  cleanupAndExit(1);
}

function pickTestModel(modelsStruct) {
  const forced = process.env.DSH_SELFTEST_MODEL?.trim();
  const list = modelsStruct.models || [];
  let entry = null;
  if (forced) {
    entry = list.find((m) => m.qualified_id === forced || m.id === forced) || null;
    if (!entry) {
      return {
        qualified: forced,
        bareOrQualified: forced,
        effort: undefined,
        lowEffort: undefined,
      };
    }
  }
  if (!entry) {
    const def = modelsStruct.default_model;
    const primary = modelsStruct.primary_provider;
    entry =
      list.find((m) => m.provider === primary && /flash|mini|fast/i.test(m.id)) ||
      list.find((m) => m.provider === def?.provider && m.id === def?.model) ||
      list.find((m) => m.provider === primary) ||
      list[0];
  }
  const efforts = Array.isArray(entry.reasoning_efforts) ? entry.reasoning_efforts : [];
  const effort = efforts.includes('high')
    ? 'high'
    : efforts.find((e) => e !== 'off');
  const lowEffort = efforts.includes('low')
    ? 'low'
    : effort;
  const sameIdCount = list.filter((m) => m.id === entry.id).length;
  const bareOrQualified =
    entry.provider === modelsStruct.primary_provider || sameIdCount === 1
      ? entry.id
      : entry.qualified_id;
  return {
    qualified: entry.qualified_id,
    bareOrQualified,
    effort,
    lowEffort,
  };
}

function callText(call) {
  return (call.result?.content || []).map((c) => c.text ?? '').join('\n');
}
function assertToolOk(call, label) {
  if (call.error) throw new Error(`${label} JSON-RPC error: ${JSON.stringify(call.error)}`);
  if (call.result?.isError === true) throw new Error(`${label} returned error:\n${callText(call)}`);
}
function cleanupTemp() {
  try {
    rmSync(TEMP_SETTINGS, { force: true });
  } catch {
    /* ignore */
  }
}
function cleanupAndExit(code) {
  clearTimeout(watchdog);
  cleanupTemp();
  child.stdin.end();
  setTimeout(() => child.kill(), 1000);
  setTimeout(() => process.exit(code), 100);
}

function checkMcpConfig() {
  const { effective, overrides } = resolveEffectiveSettings(DSH_HOME);
  const candidates = [
    { file: getPluginMcpConfigPath(), keys: [DEFAULT_MCP_SERVER_KEY, getMcpServerName()], label: 'plugin mcp_config.json' },
    { file: getStandaloneMcpConfigPath(), keys: [getMcpServerName(), DEFAULT_MCP_SERVER_KEY], label: 'standalone mcp_config.json' },
  ];
  for (const cand of candidates) {
    if (!existsSync(cand.file)) continue;
    try {
      const cfg = JSON.parse(readFileSync(cand.file, 'utf8').replace(/^\uFEFF/, ''));
      for (const k of cand.keys) {
        const entry = cfg?.mcpServers?.[k];
        if (!entry || typeof entry !== 'object') continue;
        const rawTimeout = entry.timeoutSeconds;
        const agyTimeout = typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) ? rawTimeout : Number.NaN;
        const rawEntryMax = envNumber(entry.env?.DSH_BRIDGE_MAX_TIMEOUT, undefined);
        const entryMax =
          rawEntryMax !== undefined
            ? clampInt(rawEntryMax, effective.effectiveMaxTimeout, MAX_TIMEOUT, HARD_MAX_TIMEOUT)
            : effective.effectiveMaxTimeout;
        const rawEntryTimeout = envNumber(entry.env?.DSH_BRIDGE_TIMEOUT, undefined);
        const effectiveTimeout =
          overrides.defaultTimeout !== undefined
            ? Math.min(overrides.defaultTimeout, entryMax)
            : rawEntryTimeout !== undefined
              ? clampInt(rawEntryTimeout, DEFAULT_TIMEOUT, MIN_TIMEOUT, entryMax)
              : effective.defaultTimeout;
        const bg = entry?.tools?.dsh_run?.background;
        const bgLabel = typeof bg === 'string' && bg ? bg : '(unset)';

        if (!Number.isFinite(agyTimeout)) {
          console.log(
            `! warning (${cand.label} "${k}"): timeoutSeconds is not set. Re-run \`node install.mjs\` to migrate to timeoutSeconds: -1.`
          );
        } else if (agyTimeout < 0) {
          console.log(
            `mcp_config ok (${cand.label}) · timeoutSeconds=${agyTimeout} (unlimited) · defaultTimeout=${effectiveTimeout}s · dsh_run.background=${bgLabel}`
          );
        } else if (agyTimeout < effectiveTimeout + 60) {
          console.log(
            `! warning (${cand.label} "${k}"): timeoutSeconds=${agyTimeout}s < defaultTimeout + 60 (${effectiveTimeout + 60}s); ` +
              'Antigravity may abort before DSH finishes. Re-run `node install.mjs` to migrate to timeoutSeconds: -1.'
          );
        } else {
          console.log(
            `mcp_config ok (${cand.label}) · timeoutSeconds=${agyTimeout}s · defaultTimeout=${effectiveTimeout}s · dsh_run.background=${bgLabel}`
          );
        }

        if (bg !== 'always') {
          console.log(
            `! warning (${cand.label} "${k}"): tools.dsh_run.background is ${bgLabel} ` +
              '(expected "always" for Antigravity native background mode). Re-run `node install.mjs` to migrate.'
          );
        }
        return;
      }
    } catch (err) {
      console.log(`! could not parse ${cand.file}: ${err.message}`);
    }
  }
  console.log('! agy-dsh-bridge is not yet registered in Antigravity (run `node install.mjs` first).');
}
