// Offline unit & end-to-end integration tests for agy-dsh-bridge v0.5.0:
//   - lib/runs.mjs bounded ring buffer (count & byte caps), run eviction (never evicting active runs),
//     ProgressCoalescer rate limiting, and tool input summary/redaction
//   - Full dsh --json event capture (thinking, text, tool_call input, tool_result, step_end usage) + redaction
//   - C1 rich notifications/progress streaming
//   - App-only tools isolation (dsh_runs_list, dsh_run_events, dsh_session_continue, dsh_run_cancel)
//   - Panel follow-up fire-and-forget decoupling (survives panel request cancellation)
//   - Shared concurrency cap, per-session lock, danger-full-access rejection, and dsh_run_cancel process termination
//   - Built ui/settings.html bundle integrity & module syntax verification
//
// Zero external dependencies, zero LLM calls, isolated temporary directories cleaned up in finally.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RunRegistry,
  createProgressCoalescer,
  summarizeToolInput,
} from '../lib/runs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const SERVER_PATH = path.join(REPO_ROOT, 'dsh-mcp.mjs');
const UI_BUNDLE_PATH = path.join(REPO_ROOT, 'ui', 'settings.html');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function cleanupTempDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch {
    /* tolerate transient Windows handle release on temp dir cleanup */
  }
}

function createTempDir(prefix = 'agy-dsh-v05-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function createMockDshEnv(rootDir) {
  const dshHome = path.join(rootDir, 'dsh-home');
  const agyConfig = path.join(rootDir, 'agy-config');
  const workDir = path.join(rootDir, 'workspace');
  const mockDshRoot = path.join(rootDir, 'mock-dsh-pkg');
  const mockDshBin = path.join(mockDshRoot, 'lib', 'bin.js');

  mkdirSync(path.join(dshHome, 'profiles', 'web'), { recursive: true });
  mkdirSync(path.join(dshHome, 'profiles', 'agy-bridge'), { recursive: true });
  mkdirSync(path.join(agyConfig, 'plugins', 'agy-dsh-bridge'), { recursive: true });
  mkdirSync(workDir, { recursive: true });
  mkdirSync(path.join(mockDshRoot, 'lib'), { recursive: true });

  // Fake minimal yaml parser inside mock DSH package (falls back to JSON/simple key-value if needed,
  // or reuse real @deepseek-ai/dsh yaml if present, otherwise simple JSON-compatible yaml!)
  // Actually JSON is valid YAML 1.2, and we can provide a tiny JS yaml module supporting parse + stringify!
  const yamlDir = path.join(mockDshRoot, 'node_modules', 'yaml');
  mkdirSync(yamlDir, { recursive: true });
  writeFileSync(
    path.join(yamlDir, 'package.json'),
    JSON.stringify({ name: 'yaml', version: '2.0.0', type: 'module', main: 'index.js' }),
    'utf8'
  );
  writeFileSync(
    path.join(yamlDir, 'index.js'),
    `
export function parse(src) {
  return JSON.parse(String(src || '{}'));
}
export function stringify(obj) {
  return JSON.stringify(obj, null, 2);
}
export default { parse, stringify };
`,
    'utf8'
  );

  writeFileSync(
    path.join(dshHome, '.credentials.yaml'),
    JSON.stringify({ refs: { MOCK_SECRET_KEY: 'sk-v05-live-secret-987654' } }),
    'utf8'
  );

  writeFileSync(
    path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'),
    JSON.stringify([
      {
        id: 'llm-pi-ai',
        name: '@deepseek-ai/dsh-llm-pi-ai',
        config: {
          providers: {
            'mock-gw': {
              displayName: 'Mock Gateway',
              api: 'openai-completions',
              apiKeyEnv: 'MOCK_SECRET_KEY',
              headers: {
                'Content-Type': 'application/json',
                'X-Api-Key': 'sk-hdr-v05-secret-555',
              },
              models: [
                {
                  id: 'mock-m4',
                  name: 'Mock M4',
                  contextWindow: 128000,
                  maxTokens: 16384,
                  reasoningEfforts: { low: {}, high: {}, max: {} },
                  defaultEffort: 'high',
                },
              ],
            },
          },
        },
      },
      {
        id: 'agent-defaults',
        config: {
          defaultModel: 'mock-gw/mock-m4',
          defaultEffort: 'high',
        },
      },
    ]),
    'utf8'
  );

  writeFileSync(
    path.join(dshHome, 'profiles', 'agy-bridge', 'package.json'),
    JSON.stringify({ name: 'agy-bridge-profile', dependencies: { '@deepseek-ai/dsh-headless': '^0.2.0' } }),
    'utf8'
  );
  writeFileSync(path.join(dshHome, 'profiles', 'agy-bridge', 'cordis.patch.yml'), '[]\n', 'utf8');

  writeFileSync(
    path.join(agyConfig, 'plugins', 'agy-dsh-bridge', 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        'dsh-bridge': {
          command: 'node',
          args: [SERVER_PATH],
          timeoutSeconds: -1,
          tools: { dsh_run: { background: 'always' } },
        },
      },
    }),
    'utf8'
  );

  // Mock headless DSH script driven by task directives
  writeFileSync(
    mockDshBin,
    `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
const args = process.argv.slice(2);
const sidIdx = args.indexOf('--session-id');
const passedSid = sidIdx >= 0 ? args[sidIdx + 1] : null;
const task = readFileSync(0, 'utf8').trim();
const sessionId = passedSid || ('sess-v05-' + Math.random().toString(36).slice(2, 8));
const emit = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  emit({ type: 'session', sessionId, cwd: process.cwd() });
  emit({ type: 'status', phase: 'turn_start', turn: 1 });
  emit({ type: 'status', phase: 'step_start', turn: 1, step: 1 });

  if (task.includes('[RICH_STREAM]')) {
    emit({ type: 'thinking', text: 'Inspecting src/App.tsx with leaked key sk-v05-live-secret-987654 and header sk-hdr-v05-secret-555.' });
    emit({
      type: 'tool_call',
      callId: 'call_read_1',
      tool: 'read',
      input: { path: 'src/App.tsx', token: 'sk-v05-live-secret-987654' },
    });
    await sleep(40);
    emit({
      type: 'tool_result',
      callId: 'call_read_1',
      status: 'completed',
      result: 'export function App() {} // secret=sk-hdr-v05-secret-555 Content-Type application/json',
    });
    emit({
      type: 'status',
      phase: 'step_end',
      turn: 1,
      step: 1,
      usage: { inputTokens: 1200, outputTokens: 340, reasoningTokens: 510, cacheReadTokens: 800 },
    });
    emit({ type: 'text', text: 'Reviewed **src/App.tsx** with application/json and token sk-v05-live-secret-987654.' });
    emit({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } });
    emit({
      type: 'final',
      sessionId,
      reason: { kind: 'completed' },
      text: 'Reviewed **src/App.tsx** with application/json and token sk-v05-live-secret-987654.',
    });
    return;
  }

  if (task.includes('[FOLLOWUP_SLOW]')) {
    emit({ type: 'thinking', text: 'Running decoupled panel follow-up...' });
    await sleep(900);
    emit({
      type: 'status',
      phase: 'step_end',
      turn: 1,
      step: 1,
      usage: { inputTokens: 400, outputTokens: 120 },
    });
    emit({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } });
    emit({
      type: 'final',
      sessionId,
      reason: { kind: 'completed' },
      text: 'Follow-up complete for ' + sessionId + ': ' + task,
    });
    return;
  }

  if (task.includes('[HOLD_OPEN]')) {
    emit({ type: 'thinking', text: 'Holding open for cancel/lock test...' });
    await sleep(30000);
    emit({ type: 'final', sessionId, reason: { kind: 'completed' }, text: 'Done after wait' });
    return;
  }

  emit({ type: 'status', phase: 'turn_end', turn: 1, reason: { kind: 'completed' } });
  emit({ type: 'final', sessionId, reason: { kind: 'completed' }, text: 'OK:' + task });
}

main().catch((err) => {
  process.stderr.write(String(err) + '\\n');
  process.exit(1);
});
`,
    'utf8'
  );

  return { dshHome, agyConfig, workDir, mockDshBin };
}

function startBridgeClient({ dshHome, agyConfig, mockDshBin, extraEnv = {} }) {
  const child = spawn(process.execPath, [SERVER_PATH], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      DSH_HOME: dshHome,
      DSH_BIN: mockDshBin,
      AGY_CONFIG_DIR: agyConfig,
      DSH_BRIDGE_PROFILE: 'agy-bridge',
      DSH_BRIDGE_WEB_PROFILE: 'web',
      DSH_BRIDGE_OFFICE: '0',
      DSH_BRIDGE_FREE_SEARCH: '0',
      ...extraEnv,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let buf = '';
  let nextId = 1;
  const waiting = new Map();
  const progress = [];
  let stderr = '';

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => {
    stderr += d;
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === 'notifications/progress' && msg.params) {
        progress.push(msg.params);
        continue;
      }
      if (msg.id !== undefined && waiting.has(msg.id)) {
        const { resolve } = waiting.get(msg.id);
        waiting.delete(msg.id);
        resolve(msg);
      }
    }
  });

  function send(msg) {
    child.stdin.write(JSON.stringify(msg) + '\n');
  }

  function requestWithId(method, params = {}) {
    const id = nextId++;
    const promise = new Promise((resolve) => {
      waiting.set(id, { resolve });
      send({ jsonrpc: '2.0', id, method, params });
    });
    return { id, promise };
  }

  async function request(method, params = {}) {
    return requestWithId(method, params).promise;
  }

  async function close() {
    if (!child.killed) {
      try {
        child.stdin.end();
      } catch {
        /* ignore */
      }
      await Promise.race([
        new Promise((r) => child.once('exit', r)),
        sleep(1500).then(() => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
        }),
      ]);
    }
  }

  return { child, send, request, requestWithId, progress, getStderr: () => stderr, close };
}

describe('v0.5.0 lib/runs.mjs unit tests', () => {
  test('1. bounded ring buffer trims by count & bytes and tracks droppedBeforeCursor accurately', () => {
    const reg = new RunRegistry({ maxRetainedRuns: 5, maxEventsPerRun: 5, maxEventBytesPerRun: 4096 });
    const rec = reg.createRun({
      runKey: 'run_ring',
      cwd: '/tmp/proj',
      provider: 'p',
      model: 'm',
      task: 'initial prompt',
    });
    // Event #1 is prompt; append 7 more -> total 8, buffer keeps last 5 (seq 4..8), droppedCount = 3
    for (let i = 1; i <= 7; i += 1) {
      reg.appendEvent(rec.runKey, { type: 'thinking', text: `step-${i}` });
    }
    assert.equal(rec.events.length, 5);
    assert.equal(rec.droppedCount, 3);

    const fromZero = reg.getEvents(rec.runKey, 0, 100);
    assert.equal(fromZero.droppedBeforeCursor, 3);
    assert.deepEqual(
      fromZero.events.map((e) => e.seq),
      [4, 5, 6, 7, 8]
    );
    assert.equal(fromZero.nextCursor, 8);

    // Lagging cursor=1 missed seq 2 and 3 (firstAvailableSeq=4 -> 4 - 2 = 2)
    const lagging = reg.getEvents(rec.runKey, 1, 100);
    assert.equal(lagging.droppedBeforeCursor, 2);

    // Caught-up cursor=8 reports 0 newly dropped
    const caughtUp = reg.getEvents(rec.runKey, 8, 100);
    assert.equal(caughtUp.droppedBeforeCursor, 0);
    assert.equal(caughtUp.events.length, 0);

    // Byte cap eviction test
    const byteReg = new RunRegistry({ maxEventsPerRun: 100, maxEventBytesPerRun: 600 });
    const bRec = byteReg.createRun({ runKey: 'run_bytes', cwd: '/tmp', provider: 'p', model: 'm', task: '' });
    for (let i = 0; i < 6; i += 1) {
      byteReg.appendEvent(bRec.runKey, { type: 'text', text: 'x'.repeat(200) });
    }
    assert.ok(bRec.eventBytes <= 600 || bRec.events.length === 1);
    assert.ok(bRec.droppedCount >= 3);
  });

  test('2. run retention evicts oldest finished runs and never evicts active running runs', () => {
    const reg = new RunRegistry({ maxRetainedRuns: 3 });
    reg.createRun({ runKey: 'r1', cwd: '/a', provider: 'p', model: 'm', startedAt: 100 });
    reg.createRun({ runKey: 'r2', cwd: '/a', provider: 'p', model: 'm', startedAt: 200 });
    reg.finishRun('r1', { terminationReason: 'completed', exitCode: 0 });
    reg.createRun({ runKey: 'r3', cwd: '/a', provider: 'p', model: 'm', startedAt: 300 });
    reg.finishRun('r3', { terminationReason: 'completed', exitCode: 0 });
    // r2 is still running; adding r4 should evict r1 (oldest finished), keeping r2, r3, r4
    reg.createRun({ runKey: 'r4', cwd: '/a', provider: 'p', model: 'm', startedAt: 400 });
    assert.equal(reg.get('r1'), null);
    assert.ok(reg.get('r2'));
    assert.equal(reg.get('r2').status, 'running');
    assert.ok(reg.get('r3'));
    assert.ok(reg.get('r4'));
  });

  test('3. ProgressCoalescer rate-limits bursts and tool input summary redacts secrets', async () => {
    const emitted = [];
    const c = createProgressCoalescer({ emitRaw: (m) => emitted.push(m), intervalMs: 120 });
    c.push('session started', true);
    c.push('tool: read(a.ts)');
    c.push('tool: read(b.ts)');
    c.push('tool: read(b.ts)'); // consecutive duplicate collapsed
    c.push('result: read ok (42 chars)');
    assert.equal(emitted.length, 1);
    await sleep(180);
    c.stop(false);
    assert.equal(emitted.length, 2);
    assert.match(emitted[1], /tool: read\(a\.ts\)/);
    assert.match(emitted[1], /result: read ok/);

    const sum = summarizeToolInput('read', { path: 'dir/sk-top-secret-123.txt' }, ['sk-top-secret-123']);
    assert.ok(!sum.includes('sk-top-secret-123'));
    assert.ok(sum.includes('[REDACTED]'));
  });
});

describe('v0.5.0 end-to-end event bus, C1 progress, and panel follow-up integration tests', () => {
  test('4. tools/list keeps 2 model-visible tools, hides 4 new app-only run tools, sets hideFloatingComposer', async () => {
    const tmp = createTempDir();
    const env = createMockDshEnv(tmp);
    const client = startBridgeClient(env);
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'v05-test', version: '1.0' },
      });
      assert.equal(init.result.serverInfo.version, '0.5.0');

      const listRes = await client.request('tools/list');
      const allTools = listRes.result.tools;
      const modelVisible = allTools
        .filter((t) => !(Array.isArray(t?._meta?.ui?.visibility) && !t._meta.ui.visibility.includes('model')))
        .map((t) => t.name)
        .sort();
      assert.deepEqual(modelVisible, ['dsh_list_models', 'dsh_run']);

      for (const appToolName of ['dsh_runs_list', 'dsh_run_events', 'dsh_session_continue', 'dsh_run_cancel']) {
        const tool = allTools.find((t) => t.name === appToolName);
        assert.ok(tool, `missing app-only tool ${appToolName}`);
        assert.deepEqual(tool._meta?.ui?.visibility, ['app']);
      }

      const viewTool = allTools.find((t) => t.name === 'dsh_settings_view');
      const auxEp = viewTool?._meta?.['com.google.antigravity/ui']?.entrypoints?.find((e) => e.type === 'aux_pane');
      assert.equal(auxEp?.hideFloatingComposer, true);

      const viewRes = await client.request('tools/call', { name: 'dsh_settings_view', arguments: {} });
      assert.equal(viewRes.result.isError, undefined);
      assert.equal(typeof viewRes.result.structuredContent.serverPid, 'number');
    } finally {
      await client.close();
      cleanupTempDir(tmp);
    }
  });

  test('5. full event capture, real-time redaction, C1 rich progress, and incremental dsh_run_events cursor', async () => {
    const tmp = createTempDir();
    const env = createMockDshEnv(tmp);
    const client = startBridgeClient(env);
    try {
      await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });
      const runRes = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: '[RICH_STREAM] review frontend',
          cwd: env.workDir,
          model: 'mock-gw/mock-m4',
        },
        _meta: { progressToken: 'tok-rich-1' },
      });
      assert.equal(runRes.result.isError, undefined);
      const sc = runRes.result.structuredContent;
      assert.ok(sc.run_key);
      assert.ok(sc.session_id);
      assert.ok(sc.answer.includes('application/json'));
      assert.ok(!sc.answer.includes('sk-v05-live-secret-987654'));

      // Check C1 progress messages contain rich details and zero leaked secrets
      const progJoined = client.progress.map((p) => p.message).join('\n');
      assert.ok(progJoined.includes('session started'));
      assert.ok(!progJoined.includes('sk-v05-live-secret-987654'));
      assert.ok(!progJoined.includes('sk-hdr-v05-secret-555'));

      // Check dsh_runs_list
      const listRes = await client.request('tools/call', { name: 'dsh_runs_list', arguments: {} });
      assert.equal(listRes.result.isError, undefined);
      const listSc = listRes.result.structuredContent;
      assert.equal(listSc.runs.length, 1);
      assert.equal(listSc.runs[0].runKey, sc.run_key);
      assert.equal(listSc.runs[0].status, 'completed');
      assert.equal(listSc.runs[0].source, 'agent');
      assert.equal(listSc.runs[0].toolCallsCount, 1);
      assert.equal(listSc.runs[0].totalUsage.inputTokens, 1200);
      assert.equal(listSc.runs[0].totalUsage.reasoningTokens, 510);
      assert.equal(typeof listSc.serverPid, 'number');

      // Check dsh_run_events full capture & redaction
      const evRes = await client.request('tools/call', {
        name: 'dsh_run_events',
        arguments: { runKey: sc.run_key, cursor: 0, limit: 200 },
      });
      assert.equal(evRes.result.isError, undefined);
      const evSc = evRes.result.structuredContent;
      const types = evSc.events.map((e) => e.type);
      for (const expectedType of ['prompt', 'session', 'thinking', 'tool_call', 'tool_result', 'status', 'text', 'final', 'terminated']) {
        assert.ok(types.includes(expectedType), `expected event type ${expectedType} in ${types.join(',')}`);
      }
      const evJson = JSON.stringify(evSc.events);
      assert.ok(!evJson.includes('sk-v05-live-secret-987654'), 'leaked credential ref in events');
      assert.ok(!evJson.includes('sk-hdr-v05-secret-555'), 'leaked sensitive header in events');
      assert.ok(evJson.includes('application/json'), 'non-sensitive header falsely redacted in events');

      const tcEv = evSc.events.find((e) => e.type === 'tool_call');
      assert.equal(tcEv.tool, 'read');
      assert.equal(tcEv.inputSummary, 'src/App.tsx');

      const trEv = evSc.events.find((e) => e.type === 'tool_result');
      assert.equal(trEv.tool, 'read');
      assert.equal(trEv.status, 'completed');

      // Incremental cursor catches up cleanly with 0 events
      const evRes2 = await client.request('tools/call', {
        name: 'dsh_run_events',
        arguments: { runKey: sc.run_key, cursor: evSc.nextCursor },
      });
      assert.equal(evRes2.result.structuredContent.events.length, 0);
    } finally {
      await client.close();
      cleanupTempDir(tmp);
    }
  });

  test('6. dsh_session_continue runs fire-and-forget decoupled from panel request cancellation and inherits context', async () => {
    const tmp = createTempDir();
    const env = createMockDshEnv(tmp);
    const client = startBridgeClient(env);
    try {
      await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });

      // Seed an initial agent run
      const initial = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: {
          task: 'initial seed task',
          cwd: env.workDir,
          model: 'mock-gw/mock-m4',
          reasoning_effort: 'high',
        },
      });
      const initialSc = initial.result.structuredContent;
      assert.ok(initialSc.session_id);

      // Reject danger-full-access from panel
      const deniedPerm = await client.request('tools/call', {
        name: 'dsh_session_continue',
        arguments: {
          session_id: initialSc.session_id,
          prompt: 'bad perm',
          permission_mode: 'danger-full-access',
        },
      });
      assert.equal(deniedPerm.result.isError, true);

      // Fire-and-forget panel follow-up
      const contReq = client.requestWithId('tools/call', {
        name: 'dsh_session_continue',
        arguments: {
          session_id: initialSc.session_id,
          prompt: '[FOLLOWUP_SLOW] expand point 3',
          runKey: initialSc.run_key,
        },
      });
      const contRes = await contReq.promise;
      assert.equal(contRes.result.isError, undefined);
      const contSc = contRes.result.structuredContent;
      assert.ok(contSc.runKey);
      assert.equal(contSc.run.source, 'panel');
      assert.equal(contSc.run.parentRunKey, initialSc.run_key);
      assert.equal(contSc.run.status, 'running');
      assert.equal(contSc.run.cwd, env.workDir);
      assert.equal(contSc.run.model, 'mock-m4');
      assert.equal(contSc.run.reasoningEffort, 'high');
      assert.equal(contSc.run.permissionMode, 'read-only');

      // Simulate panel close/reload cancelling the panel RPC requestId — MUST NOT kill the decoupled DSH run!
      client.send({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: contReq.id, reason: 'panel reloaded' },
      });

      // Poll dsh_run_events until completed
      let finalRun = null;
      for (let i = 0; i < 40; i += 1) {
        await sleep(100);
        const ev = await client.request('tools/call', {
          name: 'dsh_run_events',
          arguments: { runKey: contSc.runKey, cursor: 0 },
        });
        if (ev.result.structuredContent.run.status !== 'running') {
          finalRun = ev.result.structuredContent;
          break;
        }
      }
      assert.ok(finalRun, 'decoupled panel follow-up did not finish in time');
      assert.equal(finalRun.run.status, 'completed');
      const finalEv = finalRun.events.find((e) => e.type === 'final');
      assert.ok(finalEv?.text?.includes(`Follow-up complete for ${initialSc.session_id}`));
    } finally {
      await client.close();
      cleanupTempDir(tmp);
    }
  });

  test('7. panel follow-ups share per-session lock & concurrency cap, and dsh_run_cancel kills active child cleanly', async () => {
    const tmp = createTempDir();
    const env = createMockDshEnv(tmp);
    const client = startBridgeClient({ ...env, extraEnv: { DSH_BRIDGE_MAX_CONCURRENT: '2' } });
    try {
      await client.request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } });

      const seed = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: { task: 'seed session', cwd: env.workDir, model: 'mock-gw/mock-m4' },
      });
      const sid = seed.result.structuredContent.session_id;

      // Launch a long-running panel follow-up
      const cont = await client.request('tools/call', {
        name: 'dsh_session_continue',
        arguments: { session_id: sid, prompt: '[HOLD_OPEN] wait forever' },
      });
      assert.equal(cont.result.isError, undefined);
      const runKey = cont.result.structuredContent.runKey;

      // Wait briefly for child spawn
      await sleep(200);

      // 1) Per-session lock blocks concurrent follow-up on same session_id even when concurrency slots remain (1/2)
      const sessionLocked = await client.request('tools/call', {
        name: 'dsh_session_continue',
        arguments: { session_id: sid, prompt: 'concurrent on same session' },
      });
      assert.equal(sessionLocked.result.isError, true);
      assert.match(sessionLocked.result.content[0].text, /already has an active dsh_run/);

      // 2) Fill second slot with an agent run, then 3rd call hits shared concurrency cap (2/2)
      const secondRun = client.requestWithId('tools/call', {
        name: 'dsh_run',
        arguments: { task: '[HOLD_OPEN] second slot', cwd: env.workDir, model: 'mock-gw/mock-m4' },
      });
      await sleep(200);
      const capBlocked = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: { task: 'blocked by concurrency', cwd: env.workDir, model: 'mock-gw/mock-m4' },
      });
      assert.equal(capBlocked.result.isError, true);
      assert.match(capBlocked.result.content[0].text, /Concurrency limit reached \(2\/2/);

      // Cancel the 2nd agent run via notifications/cancelled
      client.send({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: secondRun.id, reason: 'cleanup second slot' },
      });
      await secondRun.promise;

      // 3) Cancel panel run via dsh_run_cancel
      const cancelRes = await client.request('tools/call', {
        name: 'dsh_run_cancel',
        arguments: { runKey, reason: 'stopped by user test' },
      });
      assert.equal(cancelRes.result.isError, undefined);
      assert.equal(cancelRes.result.structuredContent.cancelled, true);

      // Wait until status reflects cancelled and lock is released
      let status = 'running';
      for (let i = 0; i < 30; i += 1) {
        await sleep(100);
        const ev = await client.request('tools/call', {
          name: 'dsh_run_events',
          arguments: { runKey, cursor: 0 },
        });
        status = ev.result.structuredContent.run.status;
        if (status !== 'running') break;
      }
      assert.equal(status, 'cancelled');

      // 4) After cancel, the same session can run again (lock & concurrency cap released)
      const afterCancel = await client.request('tools/call', {
        name: 'dsh_run',
        arguments: { task: 'after cancel ok', cwd: env.workDir, session_id: sid, model: 'mock-gw/mock-m4' },
      });
      assert.equal(afterCancel.result.isError, undefined);
      assert.match(afterCancel.result.structuredContent.answer, /OK:after cancel ok/);
    } finally {
      await client.close();
      cleanupTempDir(tmp);
    }
  });

  test('8. bundled ui/settings.html has valid ES module syntax and v0.5.0 markers', () => {
    const html = readFileSync(UI_BUNDLE_PATH, 'utf8');
    assert.ok(!html.includes('/*__INLINE_CSS__*/'));
    assert.ok(!html.includes('/*__INLINE_JS__*/'));
    const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(match && match[1].length > 1000);
    const chk = spawnSync(process.execPath, ['--input-type=module', '--check'], {
      input: match[1],
      encoding: 'utf8',
    });
    assert.equal(chk.status, 0, chk.stderr || 'module syntax check failed');
    for (const marker of ['dsh_runs_list', 'dsh_run_events', 'dsh_session_continue', 'dsh_run_cancel', 'updateModelContext']) {
      assert.ok(html.includes(marker), `missing marker ${marker} in ui/settings.html`);
    }
  });
});
