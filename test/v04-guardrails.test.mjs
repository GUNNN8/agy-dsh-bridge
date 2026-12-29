// Zero-LLM-cost offline end-to-end guardrail test suite for agy-dsh-bridge v0.4.0.
// Uses only Node 20+ built-in modules (node:test, node:assert/strict) in isolated temp dirs.
// Never touches the user's real ~/.dsh or ~/.gemini directories.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_IDLE_TIMEOUT,
  DEFAULT_MAX_CONCURRENT,
  DEFAULT_STARTUP_TIMEOUT,
  DEFAULT_TIMEOUT,
  HARD_MAX_TIMEOUT,
  HIGH_EFFORT_MIN_IDLE_TIMEOUT,
  MAX_IDLE_TIMEOUT,
  MAX_MAX_CONCURRENT,
  MAX_STARTUP_TIMEOUT,
  MAX_TIMEOUT,
  MIN_IDLE_TIMEOUT,
  MIN_MAX_CONCURRENT,
  MIN_STARTUP_TIMEOUT,
  MIN_TIMEOUT,
  resolveEffectiveSettings,
  writeUserSettings,
} from '../lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const SERVER_SCRIPT = path.join(REPO_ROOT, 'dsh-mcp.mjs');
const INSTALL_SCRIPT = path.join(REPO_ROOT, 'install.mjs');

const SUITE_TMP_ROOT = mkdtempSync(path.join(tmpdir(), 'agy-dsh-v04-suite-'));
const MOCK_DSH_BIN = path.join(SUITE_TMP_ROOT, 'mock-dsh.mjs');

writeFileSync(
  MOCK_DSH_BIN,
  `import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const getArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

const profile = getArg('--profile') || 'agy-bridge';
const fromTemplate = getArg('--from-default-profile');
const patchFile = getArg('--patch');
const cliSessionId = getArg('--session-id');

if (fromTemplate) {
  const dshHome = process.env.DSH_HOME;
  if (dshHome) {
    const pDir = path.join(dshHome, 'profiles', profile);
    mkdirSync(pDir, { recursive: true });
    writeFileSync(
      path.join(pDir, 'package.json'),
      JSON.stringify(
        {
          name: profile,
          private: true,
          dsh: { profile: { bundles: ['@deepseek-ai/dsh-headless'] } },
        },
        null,
        2
      ) + '\\n',
      'utf8'
    );
  }
  process.stdout.write('mock dsh profile initialized\\n');
  process.exit(0);
}

let stdinData = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) {
  stdinData += chunk;
}

let spec = { answer: 'MOCK_OK' };
const trimmed = stdinData.trim();
if (trimmed.startsWith('MOCK:')) {
  const firstLine = trimmed.split(/\\r?\\n/, 1)[0];
  spec = JSON.parse(firstLine.slice('MOCK:'.length));
}

const emit = (obj) => {
  process.stdout.write(JSON.stringify(obj) + '\\n');
};

if (spec.recordPidFile) {
  writeFileSync(spec.recordPidFile, String(process.pid), 'utf8');
}
if (spec.recordPatchFile) {
  writeFileSync(
    spec.recordPatchFile,
    JSON.stringify({
      patchFile: patchFile || null,
      existedAtStart: Boolean(patchFile && existsSync(patchFile)),
    }),
    'utf8'
  );
}
if (spec.stderrLine) {
  process.stderr.write(String(spec.stderrLine) + '\\n');
}

const sessionId = spec.sessionId || cliSessionId || ('mock-sess-' + process.pid + '-' + Date.now());
if (spec.emitSession !== false) {
  emit({ type: 'session', sessionId, cwd: process.cwd() });
}

if (Array.isArray(spec.progressEvents)) {
  for (const ev of spec.progressEvents) {
    emit(ev);
  }
}

if (spec.gateFile) {
  const deadline = Date.now() + (spec.gateTimeoutMs || 30_000);
  while (!existsSync(spec.gateFile) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
}

if (typeof spec.hangMs === 'number' && spec.hangMs > 0) {
  await new Promise((r) => setTimeout(r, spec.hangMs));
}

if (spec.skipFinal) {
  process.exit(spec.exitCode ?? 0);
}

emit({
  type: 'final',
  sessionId,
  reason: { kind: 'completed' },
  text: spec.answer ?? 'MOCK_OK',
});
`,
  'utf8'
);

after(() => {
  rmSync(SUITE_TMP_ROOT, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
});

// ---------- test helpers ----------

function buildCleanEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('DSH_') || key === 'AGY_CONFIG_DIR' || key === 'DEEPSEEK_API_KEY') {
      delete env[key];
    }
  }
  return { ...env, ...overrides };
}

function createSandbox(label) {
  const root = mkdtempSync(path.join(tmpdir(), `agy-dsh-${label}-`));
  const dshHome = path.join(root, 'dsh-home');
  const agyConfigDir = path.join(root, 'agy-config');
  const workDir = path.join(root, 'workspace');
  const profileDir = path.join(dshHome, 'profiles', 'agy-bridge');
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(agyConfigDir, { recursive: true });
  mkdirSync(workDir, { recursive: true });
  writeFileSync(
    path.join(profileDir, 'package.json'),
    JSON.stringify(
      {
        name: 'agy-bridge',
        private: true,
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-headless'] } },
      },
      null,
      2
    ) + '\n',
    'utf8'
  );
  const cleanup = () => {
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    } catch {
      /* tolerate transient Windows handle release on temp dir cleanup */
    }
  };
  return { root, dshHome, agyConfigDir, workDir, profileDir, cleanup };
}

function mockTask(spec) {
  return `MOCK:${JSON.stringify(spec)}`;
}

function callText(msg) {
  return (msg?.result?.content || []).map((c) => c.text ?? '').join('\n');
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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitUntil(predicate, timeoutMs = 5000, intervalMs = 30) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await sleep(intervalMs);
  }
  return await predicate();
}

async function startMcpClient(sandbox, extraEnv = {}) {
  const env = buildCleanEnv({
    DSH_BIN: MOCK_DSH_BIN,
    DSH_HOME: sandbox.dshHome,
    AGY_CONFIG_DIR: sandbox.agyConfigDir,
    DSH_BRIDGE_PROFILE: 'agy-bridge',
    ...extraEnv,
  });

  const child = spawn(process.execPath, [SERVER_SCRIPT], {
    cwd: sandbox.workDir,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuf = '';
  let nextId = 1;
  const waiting = new Map();
  const progressByToken = new Map();
  const progressWaiters = [];
  const stderrLines = [];

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.trim()) stderrLines.push(line);
    }
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk;
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.method === 'roots/list' && msg.id !== undefined) {
        child.stdin.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: msg.id,
            result: { roots: [{ uri: pathToFileURL(sandbox.workDir).href, name: 'test-workspace' }] },
          }) + '\n'
        );
        continue;
      }
      if (msg.method === 'notifications/progress' && msg.params) {
        const token = msg.params.progressToken;
        if (!progressByToken.has(token)) progressByToken.set(token, []);
        progressByToken.get(token).push(msg.params);
        for (let i = progressWaiters.length - 1; i >= 0; i--) {
          const w = progressWaiters[i];
          if (w.token === token && w.predicate(msg.params)) {
            clearTimeout(w.timer);
            progressWaiters.splice(i, 1);
            w.resolve(msg.params);
          }
        }
        continue;
      }
      if (msg.id !== undefined && waiting.has(msg.id)) {
        const { resolve } = waiting.get(msg.id);
        waiting.delete(msg.id);
        resolve(msg);
      }
    }
  });

  const closedPromise = new Promise((resolve) => {
    child.once('close', (code, signal) => {
      for (const { reject } of waiting.values()) {
        reject(new Error(`MCP server closed prematurely (code=${code}, signal=${signal})`));
      }
      waiting.clear();
      resolve({ code, signal });
    });
  });

  const sendRequest = (method, params = {}) => {
    const id = nextId++;
    const promise = new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    return { id, promise };
  };

  const request = (method, params = {}) => sendRequest(method, params).promise;

  const notify = (method, params = {}) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  };

  const waitForProgress = (token, predicate, timeoutMs = 8000) => {
    const existing = progressByToken.get(token) || [];
    const hit = existing.find(predicate);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const entry = {
        token,
        predicate,
        resolve,
        timer: setTimeout(() => {
          const idx = progressWaiters.indexOf(entry);
          if (idx >= 0) progressWaiters.splice(idx, 1);
          reject(
            new Error(
              `Timed out waiting for progress on id="${String(token)}" after ${timeoutMs}ms; seen=${JSON.stringify(progressByToken.get(token) || [])}`
            )
          );
        }, timeoutMs),
      };
      progressWaiters.push(entry);
    });
  };

  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.stdin.end();
      } catch {
        /* ignore */
      }
      const killFallback = setTimeout(() => {
        try {
          child.kill();
        } catch {
          /* ignore */
        }
      }, 3000);
      await closedPromise;
      clearTimeout(killFallback);
    }
  };

  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: { roots: { listChanged: true } },
    clientInfo: { name: 'v04-guardrails-test', version: '0.4.0' },
  });
  assert.equal(init.error, undefined, `initialize failed: ${JSON.stringify(init.error)}`);
  notify('notifications/initialized');

  return {
    child,
    sendRequest,
    request,
    notify,
    progressByToken,
    waitForProgress,
    stderrLines,
    close,
  };
}

// ============================================================================
// 1. Settings & constants validation (runs sequentially first — mutates process.env)
// ============================================================================

test('1. lib/settings.mjs constants, timeout caps, watchdogs, and concurrency bounds', () => {
  assert.equal(MIN_TIMEOUT, 10);
  assert.equal(DEFAULT_TIMEOUT, 1800);
  assert.equal(MAX_TIMEOUT, 3600);
  assert.equal(HARD_MAX_TIMEOUT, 7200);
  assert.equal(DEFAULT_STARTUP_TIMEOUT, 180);
  assert.equal(MIN_STARTUP_TIMEOUT, 10);
  assert.equal(MAX_STARTUP_TIMEOUT, 600);
  assert.equal(DEFAULT_IDLE_TIMEOUT, 1200);
  assert.equal(MIN_IDLE_TIMEOUT, 60);
  assert.equal(MAX_IDLE_TIMEOUT, 3600);
  assert.equal(HIGH_EFFORT_MIN_IDLE_TIMEOUT, 1800);
  assert.equal(DEFAULT_MAX_CONCURRENT, 3);
  assert.equal(MIN_MAX_CONCURRENT, 1);
  assert.equal(MAX_MAX_CONCURRENT, 5);

  const sandbox = createSandbox('settings');
  const envKeys = [
    'DSH_HOME',
    'DSH_BRIDGE_SETTINGS',
    'DSH_BRIDGE_TIMEOUT',
    'DSH_BRIDGE_MAX_TIMEOUT',
    'DSH_BRIDGE_STARTUP_TIMEOUT',
    'DSH_BRIDGE_IDLE_TIMEOUT',
    'DSH_BRIDGE_MAX_CONCURRENT',
  ];
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

  const setEnv = (patch) => {
    for (const k of envKeys) delete process.env[k];
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) process.env[k] = String(v);
    }
  };

  try {
    // Clean defaults
    setEnv({ DSH_HOME: sandbox.dshHome });
    const def = resolveEffectiveSettings(sandbox.dshHome).effective;
    assert.equal(def.defaultTimeout, 1800);
    assert.equal(def.effectiveMaxTimeout, 3600);
    assert.equal(def.startupTimeout, 180);
    assert.equal(def.idleTimeout, 1200);
    assert.equal(def.maxConcurrent, 3);

    // Regular cap rejects > 3600 and < 10, accepts 3600
    assert.throws(() => writeUserSettings({ defaultTimeout: 9 }, sandbox.dshHome));
    assert.throws(() => writeUserSettings({ defaultTimeout: 3601 }, sandbox.dshHome));
    const saved3600 = writeUserSettings({ defaultTimeout: 3600 }, sandbox.dshHome);
    assert.equal(saved3600.effective.defaultTimeout, 3600);

    // DSH_BRIDGE_MAX_TIMEOUT expands up to 7200 and clamps values > 7200 or < 3600
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_MAX_TIMEOUT: '7200' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.effectiveMaxTimeout, 7200);
    const saved6000 = writeUserSettings({ defaultTimeout: 6000 }, sandbox.dshHome);
    assert.equal(saved6000.effective.defaultTimeout, 6000);

    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_MAX_TIMEOUT: '99999', DSH_BRIDGE_TIMEOUT: '9000' });
    const clampedHigh = resolveEffectiveSettings(sandbox.dshHome);
    assert.equal(clampedHigh.effective.effectiveMaxTimeout, 7200);
    assert.equal(clampedHigh.envDefaults.defaultTimeout, 7200);

    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_MAX_TIMEOUT: '500' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.effectiveMaxTimeout, 3600);

    // Startup watchdog: 0 (off) and clamp 10..600
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_STARTUP_TIMEOUT: '0' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.startupTimeout, 0);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_STARTUP_TIMEOUT: '3' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.startupTimeout, 10);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_STARTUP_TIMEOUT: '999' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.startupTimeout, 600);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_STARTUP_TIMEOUT: '45' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.startupTimeout, 45);

    // Idle watchdog: 0 (off) and clamp 60..3600
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_IDLE_TIMEOUT: '0' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.idleTimeout, 0);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_IDLE_TIMEOUT: '15' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.idleTimeout, 60);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_IDLE_TIMEOUT: '5000' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.idleTimeout, 3600);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_IDLE_TIMEOUT: '900' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.idleTimeout, 900);

    // Max concurrent: clamp 1..5
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_MAX_CONCURRENT: '0' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.maxConcurrent, 1);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_MAX_CONCURRENT: '12' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.maxConcurrent, 5);
    setEnv({ DSH_HOME: sandbox.dshHome, DSH_BRIDGE_MAX_CONCURRENT: '2' });
    assert.equal(resolveEffectiveSettings(sandbox.dshHome).effective.maxConcurrent, 2);
  } finally {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    sandbox.cleanup();
  }
});

// ============================================================================
// 2-12. End-to-end isolated guardrails (concurrent with cap=4 so 10s watchdogs
//       overlap with all fast tests, finishing the full suite in ~12-15s)
// ============================================================================

describe('v0.4.0 end-to-end offline guardrails', { concurrency: 4 }, () => {
  // Schedule the two 10-second watchdog tests first so they run in parallel with all fast tests.

  test('5. total timeout triggers timed_out with idle=off(>=timeout), session_id, and recovery Tip', async () => {
    const sandbox = createSandbox('total-timeout');
    const client = await startMcpClient(sandbox);
    const pidFile = path.join(sandbox.root, 'child.pid');
    try {
      const started = Date.now();
      const res = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({
            sessionId: 'sess-timeout-42',
            recordPidFile: pidFile,
            hangMs: 60_000,
          }),
          cwd: sandbox.workDir,
          timeout_seconds: 10,
        },
      });
      const elapsedMs = Date.now() - started;

      assert.equal(res.error, undefined);
      assert.equal(res.result.isError, true);
      const sc = res.result.structuredContent;
      assert.equal(sc.timed_out, true);
      assert.equal(sc.termination_reason, 'timed_out');
      assert.equal(sc.session_id, 'sess-timeout-42');

      const text = callText(res);
      assert.match(text, /timeout=10s/);
      assert.match(text, /idle=off\(>=timeout\)/);
      assert.match(text, /session_id=sess-timeout-42/);
      assert.match(text, /Tip: continue with session_id=sess-timeout-42/);
      assert.match(text, /TIMED OUT after 10s/);
      assert.ok(elapsedMs >= 9_000 && elapsedMs < 20_000, `unexpected timeout duration: ${elapsedMs}ms`);

      const childPid = Number(readFileSync(pidFile, 'utf8').trim());
      assert.equal(await waitUntil(() => !isPidAlive(childPid), 3000), true, `child pid ${childPid} should be terminated`);
    } finally {
      await client.close();
      sandbox.cleanup();
    }
  });

  test('6. startup watchdog triggers startup_timeout after 10s without session event and kills child', async () => {
    const sandbox = createSandbox('startup-timeout');
    const client = await startMcpClient(sandbox, { DSH_BRIDGE_STARTUP_TIMEOUT: '10' });
    const pidFile = path.join(sandbox.root, 'child.pid');
    try {
      const started = Date.now();
      const res = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({
            emitSession: false,
            stderrLine: 'still starting up...',
            recordPidFile: pidFile,
            hangMs: 60_000,
          }),
          cwd: sandbox.workDir,
          timeout_seconds: 30,
        },
      });
      const elapsedMs = Date.now() - started;

      assert.equal(res.error, undefined);
      assert.equal(res.result.isError, true);
      const sc = res.result.structuredContent;
      assert.equal(sc.termination_reason, 'startup_timeout');
      assert.equal(sc.timed_out, false);
      assert.ok(elapsedMs >= 9_000 && elapsedMs < 20_000, `expected ~10s startup timeout, got ${elapsedMs}ms`);

      const text = callText(res);
      assert.match(text, /startup=10s/);
      assert.match(text, /STARTUP TIMEOUT after 10s/);

      const childPid = Number(readFileSync(pidFile, 'utf8').trim());
      assert.equal(await waitUntil(() => !isPidAlive(childPid), 3000), true, `child pid ${childPid} should be terminated`);
    } finally {
      await client.close();
      sandbox.cleanup();
    }
  });

  test('2. dsh_settings_view mcpConfigStatus & limits contract (v0.4 unlimited vs legacy 900)', async () => {
    const sandbox = createSandbox('settings-view');
    const pluginMcpPath = path.join(sandbox.agyConfigDir, 'plugins', 'agy-dsh-bridge', 'mcp_config.json');
    mkdirSync(path.dirname(pluginMcpPath), { recursive: true });
    writeFileSync(
      pluginMcpPath,
      JSON.stringify(
        {
          mcpServers: {
            'dsh-bridge': {
              command: process.execPath,
              args: [SERVER_SCRIPT],
              timeoutSeconds: -1,
              tools: { dsh_run: { background: 'always' } },
            },
          },
        },
        null,
        2
      ) + '\n',
      'utf8'
    );

    const client = await startMcpClient(sandbox);
    try {
      // Verify tools/list still exposes exactly 2 model-visible tools and 10..3600 timeout schema
      const listRes = await client.request('tools/list');
      const allTools = listRes.result.tools;
      const modelVisible = allTools
        .filter((t) => !(Array.isArray(t?._meta?.ui?.visibility) && !t._meta.ui.visibility.includes('model')))
        .map((t) => t.name);
      assert.deepEqual(modelVisible.sort(), ['dsh_list_models', 'dsh_run']);
      const runSchema = allTools.find((t) => t.name === 'dsh_run').inputSchema.properties.timeout_seconds;
      assert.equal(runSchema.minimum, 10);
      assert.equal(runSchema.maximum, 3600);

      // v0.4 unlimited + background="always"
      const viewV04 = await client.request('tools/call', { name: 'dsh_settings_view', arguments: {} });
      assert.equal(viewV04.result.isError, undefined);
      const sc1 = viewV04.result.structuredContent;
      assert.deepEqual(sc1.limits, {
        minTimeout: 10,
        defaultTimeout: 1800,
        maxTimeout: 3600,
        hardMaxTimeout: 7200,
        startupTimeout: 180,
        idleTimeout: 1200,
        highEffortMinIdleTimeout: 1800,
        maxConcurrent: 3,
      });
      assert.equal(sc1.mcpConfigStatus.found, true);
      assert.equal(sc1.mcpConfigStatus.configuredTimeout, -1);
      assert.equal(sc1.mcpConfigStatus.unlimited, true);
      assert.equal(sc1.mcpConfigStatus.aligned, true);
      assert.equal(sc1.mcpConfigStatus.dshRunBackground, 'always');
      assert.equal(sc1.mcpConfigStatus.backgroundConfigured, true);
      assert.equal(sc1.mcpConfigStatus.warning, null);

      // Legacy timeoutSeconds=900 without tools
      writeFileSync(
        pluginMcpPath,
        JSON.stringify(
          {
            mcpServers: {
              'dsh-bridge': {
                command: process.execPath,
                args: [SERVER_SCRIPT],
                timeoutSeconds: 900,
              },
            },
          },
          null,
          2
        ) + '\n',
        'utf8'
      );
      const viewLegacy = await client.request('tools/call', { name: 'dsh_settings_view', arguments: {} });
      assert.equal(viewLegacy.result.isError, undefined);
      const statusLegacy = viewLegacy.result.structuredContent.mcpConfigStatus;
      assert.equal(statusLegacy.found, true);
      assert.equal(statusLegacy.configuredTimeout, 900);
      assert.equal(statusLegacy.unlimited, false);
      assert.equal(statusLegacy.aligned, false);
      assert.equal(statusLegacy.dshRunBackground, null);
      assert.equal(statusLegacy.backgroundConfigured, false);
      assert.ok(typeof statusLegacy.warning === 'string' && statusLegacy.warning.includes('900'));
    } finally {
      await client.close();
      sandbox.cleanup();
    }
  });

  test('3. install.mjs smooth migration (timeoutSeconds: 900 -> -1, background: always, --keep-timeout)', () => {
    const sandbox = createSandbox('install-migrate');
    const pluginMcpPath = path.join(sandbox.agyConfigDir, 'plugins', 'agy-dsh-bridge', 'mcp_config.json');
    const env = buildCleanEnv({
      AGY_CONFIG_DIR: sandbox.agyConfigDir,
      DSH_HOME: sandbox.dshHome,
      DSH_BIN: MOCK_DSH_BIN,
    });

    try {
      // Pre-seed v0.3.x plugin mcp_config.json with timeoutSeconds: 900 and custom env
      mkdirSync(path.dirname(pluginMcpPath), { recursive: true });
      writeFileSync(
        pluginMcpPath,
        JSON.stringify(
          {
            mcpServers: {
              'dsh-bridge': {
                command: process.execPath,
                args: ['/legacy/dsh-mcp.mjs'],
                timeoutSeconds: 900,
                env: {
                  CUSTOM_KEEP_ENV: 'alpha-123',
                  DSH_BRIDGE_SYNC_MCP: 'my-mcp',
                },
              },
            },
          },
          null,
          2
        ) + '\n',
        'utf8'
      );

      // Default upgrade migrates 900 -> -1 and adds tools.dsh_run.background = "always" while keeping custom env
      const res1 = spawnSync(process.execPath, [INSTALL_SCRIPT], {
        cwd: REPO_ROOT,
        env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(res1.status, 0, `install.mjs failed:\n${res1.stdout}\n${res1.stderr}`);
      const cfg1 = JSON.parse(readFileSync(pluginMcpPath, 'utf8'));
      const entry1 = cfg1.mcpServers['dsh-bridge'];
      assert.equal(entry1.timeoutSeconds, -1);
      assert.equal(entry1.tools?.dsh_run?.background, 'always');
      assert.equal(entry1.env.CUSTOM_KEEP_ENV, 'alpha-123');
      assert.equal(entry1.env.DSH_BRIDGE_SYNC_MCP, 'my-mcp');
      assert.match(res1.stdout, /migrated timeoutSeconds: 900 -> -1/);
      assert.match(res1.stdout, /migrated tools\.dsh_run\.background/);

      // Re-seed positive timeoutSeconds without tools and run with --keep-timeout
      writeFileSync(
        pluginMcpPath,
        JSON.stringify(
          {
            mcpServers: {
              'dsh-bridge': {
                command: process.execPath,
                args: ['/legacy/dsh-mcp.mjs'],
                timeoutSeconds: 1200,
                env: {
                  CUSTOM_KEEP_TIMEOUT_ENV: 'beta-456',
                },
              },
            },
          },
          null,
          2
        ) + '\n',
        'utf8'
      );

      const res2 = spawnSync(process.execPath, [INSTALL_SCRIPT, '--keep-timeout'], {
        cwd: REPO_ROOT,
        env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(res2.status, 0, `install.mjs --keep-timeout failed:\n${res2.stdout}\n${res2.stderr}`);
      const cfg2 = JSON.parse(readFileSync(pluginMcpPath, 'utf8'));
      const entry2 = cfg2.mcpServers['dsh-bridge'];
      assert.equal(entry2.timeoutSeconds, 1200);
      assert.equal(entry2.tools?.dsh_run?.background, 'always');
      assert.equal(entry2.env.CUSTOM_KEEP_TIMEOUT_ENV, 'beta-456');
    } finally {
      sandbox.cleanup();
    }
  });

  test('4. native progress format and fast notifications/cancelled termination', async () => {
    const sandbox = createSandbox('progress-cancel');
    const client = await startMcpClient(sandbox);
    const pidFile = path.join(sandbox.root, 'cancel.pid');
    try {
      const token = ['prog', 'cancel', '1'].join('-');
      const req = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({
            sessionId: 'sess-cancel-99',
            recordPidFile: pidFile,
            progressEvents: [
              { type: 'status', phase: 'turn_start', turn: 1 },
              { type: 'tool_call', callId: 'tc-1', tool: 'read_file' },
            ],
            hangMs: 60_000,
          }),
          cwd: sandbox.workDir,
          timeout_seconds: 120,
        },
        _meta: { progressToken: token },
      });

      await client.waitForProgress(token, (p) => String(p.message).includes('tool: read_file'));
      const cancelSentAt = Date.now();
      client.notify('notifications/cancelled', { requestId: req.id, reason: 'cancelled by unit test' });

      const res = await req.promise;
      const cancelLatencyMs = Date.now() - cancelSentAt;

      const messages = (client.progressByToken.get(token) || []).map((p) => p.message);
      assert.ok(messages.length >= 3, `expected >= 3 progress messages, got ${JSON.stringify(messages)}`);
      for (const m of messages) {
        assert.match(m, /^\[DSH \d+s \| turn \d+ \| tools \d+\] /);
      }
      assert.ok(messages.some((m) => m.includes('turn 1 started')));
      assert.ok(messages.some((m) => m.includes('tools 1] tool: read_file')));

      assert.equal(res.error, undefined);
      assert.equal(res.result.isError, true);
      assert.equal(res.result.structuredContent.cancelled, true);
      assert.equal(res.result.structuredContent.termination_reason, 'cancelled');
      assert.equal(res.result.structuredContent.session_id, 'sess-cancel-99');
      assert.ok(cancelLatencyMs < 5000, `cancel took too long: ${cancelLatencyMs}ms`);

      const childPid = Number(readFileSync(pidFile, 'utf8').trim());
      assert.equal(await waitUntil(() => !isPidAlive(childPid), 3000), true, `child pid ${childPid} should be terminated`);

      const ping = await client.request('ping');
      assert.equal(ping.error, undefined);
    } finally {
      await client.close();
      sandbox.cleanup();
    }
  });

  test('7. xhigh/max effort automatically boosts idle watchdog to 1800s vs 1200s for normal effort', async () => {
    const sandbox = createSandbox('idle-boost');
    // Seed a static provider with xhigh support so we test both max and xhigh alongside normal effort.
    const webDir = path.join(sandbox.dshHome, 'profiles', 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(
      path.join(webDir, 'cordis.patch.yml'),
      JSON.stringify(
        [
          {
            id: 'llm-pi-ai',
            name: '@deepseek-ai/dsh-llm-pi-ai',
            config: {
              providers: {
                anthropic: {
                  displayName: 'Static Test Provider',
                  models: [
                    {
                      id: 'test-xhigh-model',
                      name: 'Test XHigh Model',
                      reasoningEfforts: { low: 'low', high: 'high', xhigh: 'xhigh', max: 'max' },
                    },
                  ],
                },
              },
            },
          },
        ],
        null,
        2
      ) + '\n',
      'utf8'
    );

    const client = await startMcpClient(sandbox, { DSH_BRIDGE_IDLE_TIMEOUT: '1200' });
    try {
      const maxRes = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'sess-max', answer: 'MAX_OK' }),
          cwd: sandbox.workDir,
          model: 'deepseek-official/deepseek-flash',
          reasoning_effort: 'max',
          timeout_seconds: 2000,
        },
      });
      assert.equal(maxRes.result.isError, undefined);
      assert.match(callText(maxRes), /timeout=2000s idle=1800s/);

      const xhighRes = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'sess-xhigh', answer: 'XHIGH_OK' }),
          cwd: sandbox.workDir,
          model: 'anthropic/test-xhigh-model',
          reasoning_effort: 'xhigh',
          timeout_seconds: 2000,
        },
      });
      assert.equal(xhighRes.result.isError, undefined);
      assert.match(callText(xhighRes), /timeout=2000s idle=1800s/);

      const normalRes = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'sess-high', answer: 'HIGH_OK' }),
          cwd: sandbox.workDir,
          model: 'deepseek-official/deepseek-flash',
          reasoning_effort: 'high',
          timeout_seconds: 2000,
        },
      });
      assert.equal(normalRes.result.isError, undefined);
      assert.match(callText(normalRes), /timeout=2000s idle=1200s/);
    } finally {
      await client.close();
      sandbox.cleanup();
    }
  });

  test('8. global concurrency cap (DSH_BRIDGE_MAX_CONCURRENT=2) rejects 3rd task immediately with active list', async () => {
    const sandbox = createSandbox('concurrency');
    const client = await startMcpClient(sandbox, { DSH_BRIDGE_MAX_CONCURRENT: '2' });
    const gate1 = path.join(sandbox.root, 'gate1');
    const gate2 = path.join(sandbox.root, 'gate2');
    try {
      const req1 = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'conc-sess-1', gateFile: gate1, answer: 'ONE' }),
          cwd: sandbox.workDir,
        },
        _meta: { progressToken: 'conc-1' },
      });
      const req2 = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'conc-sess-2', gateFile: gate2, answer: 'TWO' }),
          cwd: sandbox.workDir,
        },
        _meta: { progressToken: 'conc-2' },
      });

      await Promise.all([
        client.waitForProgress('conc-1', (p) => String(p.message).includes('session started')),
        client.waitForProgress('conc-2', (p) => String(p.message).includes('session started')),
      ]);

      const t0 = Date.now();
      const res3 = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'conc-sess-3', answer: 'THREE' }),
          cwd: sandbox.workDir,
        },
      });
      const rejectMs = Date.now() - t0;

      assert.equal(res3.result.isError, true);
      assert.ok(rejectMs < 2000, `expected immediate rejection, took ${rejectMs}ms`);
      const errText = callText(res3);
      assert.match(errText, /Concurrency limit reached \(2\/2 dsh_run tasks running\)/);
      assert.match(errText, /conc-sess-1/);
      assert.match(errText, /conc-sess-2/);
      assert.ok(errText.includes(sandbox.workDir));

      writeFileSync(gate1, 'go', 'utf8');
      writeFileSync(gate2, 'go', 'utf8');
      const [res1, res2] = await Promise.all([req1.promise, req2.promise]);
      assert.equal(res1.result.isError, undefined);
      assert.equal(res2.result.isError, undefined);
    } finally {
      writeFileSync(gate1, 'go', 'utf8');
      writeFileSync(gate2, 'go', 'utf8');
      await client.close();
      sandbox.cleanup();
    }
  });

  test('9. per-session lock blocks concurrent explicit & dynamically-registered sessions and releases after exit', async () => {
    const sandbox = createSandbox('session-lock');
    const client = await startMcpClient(sandbox);
    const gateA = path.join(sandbox.root, 'gateA');
    const gateB = path.join(sandbox.root, 'gateB');
    try {
      // Part A: explicit session_id
      const reqA1 = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ gateFile: gateA, answer: 'A1_OK' }),
          cwd: sandbox.workDir,
          session_id: 'sess-explicit-lock',
        },
        _meta: { progressToken: 'lock-a1' },
      });
      await client.waitForProgress('lock-a1', (p) => String(p.message).includes('session started'));

      const resA2 = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ answer: 'A2_SHOULD_FAIL' }),
          cwd: sandbox.workDir,
          session_id: 'sess-explicit-lock',
        },
      });
      assert.equal(resA2.result.isError, true);
      assert.match(callText(resA2), /Session "sess-explicit-lock" already has an active dsh_run in progress/);

      writeFileSync(gateA, 'go', 'utf8');
      const resA1 = await reqA1.promise;
      assert.equal(resA1.result.isError, undefined);

      // Part B: new session registers session_id upon receiving DSH `session` event
      const reqB1 = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'sess-dynamic-lock', gateFile: gateB, answer: 'B1_OK' }),
          cwd: sandbox.workDir,
        },
        _meta: { progressToken: 'lock-b1' },
      });
      await client.waitForProgress('lock-b1', (p) => String(p.message).includes('session started'));

      const resB2 = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ answer: 'B2_SHOULD_FAIL' }),
          cwd: sandbox.workDir,
          session_id: 'sess-dynamic-lock',
        },
      });
      assert.equal(resB2.result.isError, true);
      assert.match(callText(resB2), /Session "sess-dynamic-lock" already has an active dsh_run in progress/);

      writeFileSync(gateB, 'go', 'utf8');
      const resB1 = await reqB1.promise;
      assert.equal(resB1.result.isError, undefined);
      assert.equal(resB1.result.structuredContent.session_id, 'sess-dynamic-lock');

      // After completion, lock is released and continuation succeeds
      const resB3 = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ answer: 'B3_AFTER_RELEASE_OK' }),
          cwd: sandbox.workDir,
          session_id: 'sess-dynamic-lock',
        },
      });
      assert.equal(resB3.result.isError, undefined);
      assert.equal(resB3.result.structuredContent.answer, 'B3_AFTER_RELEASE_OK');
    } finally {
      writeFileSync(gateA, 'go', 'utf8');
      writeFileSync(gateB, 'go', 'utf8');
      await client.close();
      sandbox.cleanup();
    }
  });

  test('10. duplicate new-session (task, cwd) guard rejects identical task and allows different task', async () => {
    const sandbox = createSandbox('dup-guard');
    const client = await startMcpClient(sandbox);
    const gate = path.join(sandbox.root, 'gate-dup');
    try {
      const sameTask = mockTask({ sessionId: 'sess-dup-1', gateFile: gate, answer: 'DUP_MAIN_OK' });
      const req1 = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: sameTask,
          cwd: sandbox.workDir,
        },
        _meta: { progressToken: 'dup-1' },
      });
      await client.waitForProgress('dup-1', (p) => String(p.message).includes('session started'));

      // Identical (task, cwd) without session_id -> rejected immediately
      const resDup = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: sameTask,
          cwd: sandbox.workDir,
        },
      });
      assert.equal(resDup.result.isError, true);
      assert.match(callText(resDup), /Duplicate dsh_run rejected/);

      // Different task in same cwd -> allowed while req1 is still active
      const resOther = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({ sessionId: 'sess-dup-other', answer: 'OTHER_ALLOWED' }),
          cwd: sandbox.workDir,
        },
      });
      assert.equal(resOther.result.isError, undefined);
      assert.equal(resOther.result.structuredContent.answer, 'OTHER_ALLOWED');

      writeFileSync(gate, 'go', 'utf8');
      const res1 = await req1.promise;
      assert.equal(res1.result.isError, undefined);
      assert.equal(res1.result.structuredContent.answer, 'DUP_MAIN_OK');
    } finally {
      writeFileSync(gate, 'go', 'utf8');
      await client.close();
      sandbox.cleanup();
    }
  });

  test('11. temp patch isolation (.agy-bridge-tmp), startup stale cleanup, early delete, and hot-reload deferred delete (dsh-hmr / patchReload:live / dsh-web-app)', async () => {
    const sandbox = createSandbox('temp-patch');
    const bridgeTmpDir = path.join(sandbox.dshHome, '.agy-bridge-tmp');
    mkdirSync(bridgeTmpDir, { recursive: true });

    // Pre-seed stale patch from dead PID 999999
    const stalePatchPath = path.join(bridgeTmpDir, 'dsh-bridge-patch-999999-stale.yml');
    writeFileSync(stalePatchPath, '# stale patch\n', 'utf8');

    const client = await startMcpClient(sandbox);
    const gateNormal = path.join(sandbox.root, 'gate-normal');
    const gateHmr = path.join(sandbox.root, 'gate-hmr');
    const gateLive = path.join(sandbox.root, 'gate-live');
    const gateWebApp = path.join(sandbox.root, 'gate-webapp');
    const patchInfoNormal = path.join(sandbox.root, 'patch-normal.json');
    const patchInfoHmr = path.join(sandbox.root, 'patch-hmr.json');
    const patchInfoLive = path.join(sandbox.root, 'patch-live.json');
    const patchInfoWebApp = path.join(sandbox.root, 'patch-webapp.json');

    const verifyDeferredCleanup = async ({ label, pkgJson, gateFile, patchInfoFile, token, sessionId }) => {
      writeFileSync(
        path.join(sandbox.profileDir, 'package.json'),
        JSON.stringify(pkgJson, null, 2) + '\n',
        'utf8'
      );
      const req = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({
            sessionId,
            gateFile,
            recordPatchFile: patchInfoFile,
            answer: `${label}_OK`,
          }),
          cwd: sandbox.workDir,
        },
        _meta: { progressToken: token },
      });
      await client.waitForProgress(token, (p) => String(p.message).includes('session started'));

      const info = JSON.parse(readFileSync(patchInfoFile, 'utf8'));
      assert.equal(info.existedAtStart, true, `${label}: patch should exist at child start`);
      assert.equal(path.resolve(path.dirname(info.patchFile)), path.resolve(bridgeTmpDir));
      await sleep(150);
      assert.equal(existsSync(info.patchFile), true, `${label}: patch must remain while task is active`);

      writeFileSync(gateFile, 'go', 'utf8');
      const res = await req.promise;
      assert.equal(res.result.isError, undefined, `${label}: dsh_run should succeed`);
      assert.equal(existsSync(info.patchFile), false, `${label}: patch must be deleted after task exits`);
    };

    try {
      // Startup housekeeping removes stale dead-PID patch
      assert.equal(
        await waitUntil(() => !existsSync(stalePatchPath), 3000),
        true,
        'stale patch dsh-bridge-patch-999999-stale.yml should be removed on startup'
      );

      // Normal profile: patch written inside .agy-bridge-tmp and early-deleted after session event
      const reqNormal = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({
            sessionId: 'sess-patch-normal',
            gateFile: gateNormal,
            recordPatchFile: patchInfoNormal,
            answer: 'NORMAL_PATCH_OK',
          }),
          cwd: sandbox.workDir,
        },
        _meta: { progressToken: ['patch', 'normal'].join('-') },
      });
      await client.waitForProgress('patch-normal', (p) => String(p.message).includes('session started'));

      const normalInfo = JSON.parse(readFileSync(patchInfoNormal, 'utf8'));
      assert.equal(normalInfo.existedAtStart, true);
      assert.equal(path.resolve(path.dirname(normalInfo.patchFile)), path.resolve(bridgeTmpDir));
      assert.equal(
        await waitUntil(() => !existsSync(normalInfo.patchFile), 2000),
        true,
        'normal profile temp patch should be early-deleted after session event'
      );

      writeFileSync(gateNormal, 'go', 'utf8');
      const resNormal = await reqNormal.promise;
      assert.equal(resNormal.result.isError, undefined);

      // Profile with @deepseek-ai/dsh-hmr: deferred cleanup
      await verifyDeferredCleanup({
        label: 'dsh-hmr',
        pkgJson: {
          name: 'agy-bridge',
          private: true,
          dependencies: { '@deepseek-ai/dsh-hmr': '^0.1.0' },
          dsh: { profile: { bundles: ['@deepseek-ai/dsh-headless'] } },
        },
        gateFile: gateHmr,
        patchInfoFile: patchInfoHmr,
        token: ['patch', 'hmr'].join('-'),
        sessionId: 'sess-patch-hmr',
      });

      // Profile with dsh.profile.patchReload === "live": deferred cleanup
      await verifyDeferredCleanup({
        label: 'patchReload-live',
        pkgJson: {
          name: 'agy-bridge',
          private: true,
          dsh: { profile: { bundles: ['@deepseek-ai/dsh-headless'], patchReload: 'live' } },
        },
        gateFile: gateLive,
        patchInfoFile: patchInfoLive,
        token: ['patch', 'live'].join('-'),
        sessionId: 'sess-patch-live',
      });

      // Profile with @deepseek-ai/dsh-web-app in dsh.profile.bundles: deferred cleanup
      await verifyDeferredCleanup({
        label: 'dsh-web-app-bundle',
        pkgJson: {
          name: 'agy-bridge',
          private: true,
          dsh: { profile: { bundles: ['@deepseek-ai/dsh-web-app'] } },
        },
        gateFile: gateWebApp,
        patchInfoFile: patchInfoWebApp,
        token: ['patch', 'webapp'].join('-'),
        sessionId: 'sess-patch-webapp',
      });
    } finally {
      writeFileSync(gateNormal, 'go', 'utf8');
      writeFileSync(gateHmr, 'go', 'utf8');
      writeFileSync(gateLive, 'go', 'utf8');
      writeFileSync(gateWebApp, 'go', 'utf8');
      await client.close();
      sandbox.cleanup();
    }
  });

  test('12. full-chain output redaction (sensitive vs non-sensitive headers) & running-children.json startTime/cleanup', async () => {
    const sandbox = createSandbox('redact-pidfile');
    const bridgeTmpDir = path.join(sandbox.dshHome, '.agy-bridge-tmp');
    mkdirSync(bridgeTmpDir, { recursive: true });

    const credSecret = ['sk', 'cred', 'ref', 'fixture', '884422'].join('-');
    const sensitiveHeaderSecret = ['sk', 'hdr', 'fixture', '777'].join('-');
    const sensitiveBearerToken = ['sk', 'auth', 'hdr', 'fixture', '888'].join('-');
    const syntheticBearerFixture = ['sk', 'fixture', 'test', '9999'].join('-');
    writeFileSync(
      path.join(sandbox.dshHome, '.credentials.yaml'),
      JSON.stringify({ refs: { DEEPSEEK_API_KEY: credSecret } }, null, 2) + '\n',
      'utf8'
    );

    // Configure a provider with both non-sensitive headers (must NOT be redacted from answer)
    // and sensitive headers (MUST be redacted from both text and structuredContent.answer).
    const webDir = path.join(sandbox.dshHome, 'profiles', 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(
      path.join(webDir, 'cordis.patch.yml'),
      JSON.stringify(
        [
          {
            id: 'llm-pi-ai',
            name: '@deepseek-ai/dsh-llm-pi-ai',
            config: {
              providers: {
                anthropic: {
                  displayName: 'Header Redaction Test Provider',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-Title': 'DeepSeek',
                    'X-Api-Key': sensitiveHeaderSecret,
                    Authorization: `Bearer ${sensitiveBearerToken}`,
                  },
                  models: [{ id: 'test-model', name: 'Test Model' }],
                },
              },
            },
          },
        ],
        null,
        2
      ) + '\n',
      'utf8'
    );

    // Spawn an innocent live process and pre-seed a fake dead-owner pidfile record with mismatched startTime
    const innocentProc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    const innocentPid = innocentProc.pid;
    assert.ok(Number.isInteger(innocentPid) && innocentPid > 0);

    // Guarantee a dead ownerPid by picking an unused high PID
    let deadOwnerPid = 999998;
    while (isPidAlive(deadOwnerPid)) deadOwnerPid -= 1;

    const pidfilePath = path.join(bridgeTmpDir, 'running-children.json');
    writeFileSync(
      pidfilePath,
      JSON.stringify(
        [
          {
            pid: innocentPid,
            startTime: '1999-01-01T00:00:00.0000000Z',
            startedAt: '1999-01-01T00:00:00.000Z',
            cwd: sandbox.workDir,
            ownerPid: deadOwnerPid,
          },
        ],
        null,
        2
      ) + '\n',
      'utf8'
    );

    const client = await startMcpClient(sandbox);
    const gate = path.join(sandbox.root, 'gate-redact');
    const childPidFile = path.join(sandbox.root, 'mock-child.pid');

    const readPidfile = () => {
      if (!existsSync(pidfilePath)) return [];
      try {
        return JSON.parse(readFileSync(pidfilePath, 'utf8'));
      } catch {
        return [];
      }
    };

    try {
      const req = client.sendRequest('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: mockTask({
            sessionId: 'sess-redact-1',
            gateFile: gate,
            recordPidFile: childPidFile,
            answer:
              `DeepSeek API expects Content-Type: application/json. ` +
              `Leaked cred=${credSecret}, apiKey=${sensitiveHeaderSecret}, bareAuth=${sensitiveBearerToken}, ` +
              `and header Authorization: Bearer ${syntheticBearerFixture} end.`,
          }),
          cwd: sandbox.workDir,
        },
        _meta: { progressToken: ['redact', '1'].join('-') },
      });
      await client.waitForProgress('redact-1', (p) => String(p.message).includes('session started'));

      const mockChildPid = Number(readFileSync(childPidFile, 'utf8').trim());
      assert.ok(Number.isInteger(mockChildPid) && mockChildPid > 0);

      // Wait for both startup orphan check (stale deadOwnerPid pruned) and running child registration
      const synced = await waitUntil(() => {
        const entries = readPidfile();
        const staleGone = !entries.some((e) => e.ownerPid === deadOwnerPid);
        const childRecorded = entries.some((e) => e.pid === mockChildPid);
        return staleGone && childRecorded;
      }, 8000, 100);
      assert.equal(synced, true, `pidfile did not reach expected active state; current=${JSON.stringify(readPidfile())}`);

      const activeEntry = readPidfile().find((e) => e.pid === mockChildPid);
      assert.ok(activeEntry, 'active running child entry must exist in running-children.json');
      assert.equal(typeof activeEntry.startTime, 'string', `expected string startTime, got ${JSON.stringify(activeEntry.startTime)}`);
      assert.ok(activeEntry.startTime.trim().length > 0, 'running-children.json entry.startTime must be non-empty');

      // Innocent PID with mismatched startTime must NOT be killed
      assert.equal(isPidAlive(innocentPid), true, `innocent process pid=${innocentPid} must not be killed`);
      assert.ok(
        client.stderrLines.some((l) => l.includes(`orphan cleanup: skipping pid=${innocentPid}`)),
        `expected orphan skip log for pid=${innocentPid}; stderr=${client.stderrLines.join('\n')}`
      );

      // Finish the run and verify selective redaction + pidfile cleanup
      writeFileSync(gate, 'go', 'utf8');
      const res = await req.promise;
      assert.equal(res.error, undefined);
      assert.equal(res.result.isError, undefined);

      const text = callText(res);
      const structAnswer = res.result.structuredContent.answer;
      for (const output of [text, structAnswer]) {
        assert.ok(typeof output === 'string' && output.length > 0);
        // Non-sensitive headers must remain intact
        assert.equal(output.includes('application/json'), true, `non-sensitive header value was erroneously redacted: ${output}`);
        assert.equal(output.includes('DeepSeek'), true, `non-sensitive X-Title value was erroneously redacted: ${output}`);
        // Sensitive credentials, sensitive headers, and Bearer tokens must be redacted
        assert.equal(output.includes(credSecret), false, `credential secret leaked in output: ${output}`);
        assert.equal(output.includes(sensitiveHeaderSecret), false, `X-Api-Key secret leaked in output: ${output}`);
        assert.equal(output.includes(sensitiveBearerToken), false, `Authorization bare token leaked in output: ${output}`);
        assert.equal(output.includes(syntheticBearerFixture), false, `Bearer token leaked in output: ${output}`);
        assert.match(output, /\[REDACTED\]/);
        assert.match(output, /Bearer \[REDACTED\]/);
      }

      const afterEntries = readPidfile();
      assert.equal(
        afterEntries.some((e) => e.pid === mockChildPid),
        false,
        `running-children.json still contains finished child pid=${mockChildPid}: ${JSON.stringify(afterEntries)}`
      );
    } finally {
      writeFileSync(gate, 'go', 'utf8');
      try {
        innocentProc.kill();
      } catch {
        /* ignore */
      }
      await client.close();
      sandbox.cleanup();
    }
  });
});
