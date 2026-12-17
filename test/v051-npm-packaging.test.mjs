// Offline unit & end-to-end tests for agy-dsh-bridge v0.5.1 npm packaging & CLI installer:
//   - Version synchronization across package.json, plugin.json, lib/settings.mjs, and ui/settings.html
//   - package.json files whitelist, bin entrypoint, metadata, zero runtime dependencies, LF & shebang hygiene
//   - isPackagedInstallPath() detection for npm/npx/pnpm/bunx paths vs local source checkouts
//   - cli.mjs subcommands (--version, --help, unknown command, install/uninstall --help, default/serve MCP stdio)
//   - install.mjs self-contained runtime copy mode (auto-detected under _npx/node_modules and explicit --copy)
//   - Post-cache-deletion resilience: copied plugin runs initialize, tools/list, and resources/read after source dir is removed
//   - Standalone --mode standalone --copy installs to <DSH_HOME>/agy-bridge-runtime and uninstall.mjs cleans it up cleanly

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_DIR_NAME,
  STANDALONE_RUNTIME_MARKER,
  getStandaloneRuntimeDir,
  isPackagedInstallPath,
} from '../lib/constants.mjs';
import { SERVER_VERSION } from '../lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const CLI_PATH = path.join(REPO_ROOT, 'cli.mjs');
const INSTALL_PATH = path.join(REPO_ROOT, 'install.mjs');
const UNINSTALL_PATH = path.join(REPO_ROOT, 'uninstall.mjs');

function createSandbox(prefix) {
  const root = mkdtempSync(path.join(tmpdir(), `agy-dsh-v051-${prefix}-`));
  const dshHome = path.join(root, '.dsh');
  const agyConfigDir = path.join(root, '.gemini-config');
  const mockDshBin = path.join(root, 'mock-dsh-bin.cjs');

  mkdirSync(path.join(dshHome, 'profiles', 'agy-bridge'), { recursive: true });
  writeFileSync(
    path.join(dshHome, 'profiles', 'agy-bridge', 'package.json'),
    JSON.stringify({ dsh: { profile: { bundles: ['@deepseek-ai/dsh-headless'] } } }, null, 2),
    'utf8'
  );
  mkdirSync(path.join(dshHome, 'profiles', 'web'), { recursive: true });
  writeFileSync(path.join(dshHome, 'profiles', 'web', 'cordis.patch.yml'), '[]\n', 'utf8');
  writeFileSync(mockDshBin, 'process.exit(0);\n', 'utf8');

  const env = {
    ...process.env,
    AGY_CONFIG_DIR: agyConfigDir,
    DSH_HOME: dshHome,
    DSH_BIN: mockDshBin,
  };
  delete env.DSH_BRIDGE_PROFILE;
  delete env.DSH_BRIDGE_MCP_NAME;

  return {
    root,
    dshHome,
    agyConfigDir,
    mockDshBin,
    env,
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function startMcpProcess(scriptPath, args, env) {
  const child = spawn(process.execPath, [scriptPath, ...args], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  let nextId = 1;
  const pending = new Map();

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
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve } = pending.get(msg.id);
        pending.delete(msg.id);
        resolve(msg);
      }
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk;
  });

  function request(method, params = {}) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method}\nstderr:\n${stderrBuf}`));
      }, 10_000);
      pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  function close() {
    return new Promise((resolve) => {
      if (child.exitCode !== null) return resolve();
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
        resolve();
      }, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.stdin.end();
      } catch {
        /* ignore */
      }
    });
  }

  return { request, close, getStderr: () => stderrBuf };
}

function stagePackageCopy(destDir) {
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  mkdirSync(destDir, { recursive: true });
  for (const rel of pkg.files) {
    const cleanRel = rel.replace(/\/+$/, '');
    const src = path.join(REPO_ROOT, cleanRel);
    const dst = path.join(destDir, cleanRel);
    mkdirSync(path.dirname(dst), { recursive: true });
    cpSync(src, dst, { recursive: true, force: true });
  }
  cpSync(path.join(REPO_ROOT, 'package.json'), path.join(destDir, 'package.json'));
}

describe('v0.5.1 npm packaging, CLI entrypoint, and self-contained installer', () => {
  test('1. version strings and package manifest metadata stay synchronized and clean', () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const plugin = JSON.parse(readFileSync(path.join(REPO_ROOT, 'plugin.json'), 'utf8'));
    const uiHtml = readFileSync(path.join(REPO_ROOT, 'ui', 'settings.html'), 'utf8');

    assert.equal(pkg.name, PLUGIN_DIR_NAME);
    assert.equal(pkg.version, SERVER_VERSION);
    assert.equal(plugin.version, SERVER_VERSION);
    assert.ok(uiHtml.includes(SERVER_VERSION), `ui/settings.html should embed version ${SERVER_VERSION}`);

    assert.equal(pkg.bin?.['agy-dsh-bridge'], './cli.mjs');
    assert.equal(pkg.dependencies, undefined, 'bridge must keep zero runtime npm dependencies');
    assert.ok(Array.isArray(pkg.files) && pkg.files.length > 0, 'package.json must declare an explicit files whitelist');
    assert.ok(pkg.repository?.url?.includes('GUNNN8/agy-dsh-bridge'));
    assert.ok(pkg.homepage?.includes('GUNNN8/agy-dsh-bridge'));
    assert.ok(pkg.bugs?.url?.includes('GUNNN8/agy-dsh-bridge'));
    assert.equal(pkg.publishConfig?.access, 'public');
    assert.ok(typeof pkg.scripts?.prepublishOnly === 'string' && pkg.scripts.prepublishOnly.includes('npm test'));

    // Every whitelisted path exists, and dev-only files are excluded
    for (const rel of pkg.files) {
      const target = path.join(REPO_ROOT, rel.replace(/\/+$/, ''));
      assert.ok(existsSync(target), `whitelisted package file missing: ${rel}`);
      assert.ok(!rel.startsWith('test'), `tests should not be published: ${rel}`);
      assert.ok(!rel.startsWith('ui-src'), `ui-src should not be published: ${rel}`);
      assert.ok(!rel.startsWith('.local-docs'), `private docs must not be published: ${rel}`);
    }

    // All Node entry scripts must be LF-only and have #!/usr/bin/env node shebang
    for (const entry of ['cli.mjs', 'dsh-mcp.mjs', 'install.mjs', 'uninstall.mjs', 'selftest.mjs']) {
      const raw = readFileSync(path.join(REPO_ROOT, entry));
      assert.equal(raw.includes(Buffer.from('\r\n')), false, `${entry} must use LF line endings (no CRLF)`);
      const firstLine = raw.toString('utf8').split('\n')[0];
      assert.equal(firstLine, '#!/usr/bin/env node', `${entry} must start with node shebang`);
    }
  });

  test('2. isPackagedInstallPath detects npm/npx paths and excludes local source checkouts', () => {
    assert.equal(isPackagedInstallPath('C:\\Users\\alice\\AppData\\Local\\npm-cache\\_npx\\abc123\\node_modules\\agy-dsh-bridge'), true);
    assert.equal(isPackagedInstallPath('/usr/local/lib/node_modules/agy-dsh-bridge'), true);
    assert.equal(isPackagedInstallPath('/tmp/_npx/1234/agy-dsh-bridge'), true);
    assert.equal(isPackagedInstallPath('D:\\agy-dsh-bridge'), false);
    assert.equal(isPackagedInstallPath('/home/alice/src/agy-dsh-bridge'), false);
  });

  test('3. cli.mjs handles --version, --help, unknown commands, and default/serve MCP startup', async () => {
    const ver = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8', windowsHide: true });
    assert.equal(ver.status, 0);
    assert.equal(ver.stdout.trim(), `agy-dsh-bridge v${SERVER_VERSION}`);

    const help = spawnSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8', windowsHide: true });
    assert.equal(help.status, 0);
    assert.match(help.stdout, /agy-dsh-bridge install/);
    assert.match(help.stdout, /npx -y agy-dsh-bridge install/);

    const installHelp = spawnSync(process.execPath, [CLI_PATH, 'install', '--help'], { encoding: 'utf8', windowsHide: true });
    assert.equal(installHelp.status, 0);
    assert.match(installHelp.stdout, /--copy/);
    assert.match(installHelp.stdout, /--link/);

    const uninstallHelp = spawnSync(process.execPath, [CLI_PATH, 'uninstall', '--help'], { encoding: 'utf8', windowsHide: true });
    assert.equal(uninstallHelp.status, 0);
    assert.match(uninstallHelp.stdout, /--remove-profile/);

    const unknown = spawnSync(process.execPath, [CLI_PATH, 'nonexistent-cmd'], { encoding: 'utf8', windowsHide: true });
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown command/);

    const conflict = spawnSync(process.execPath, [INSTALL_PATH, '--copy', '--link'], { encoding: 'utf8', windowsHide: true });
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /Cannot combine --copy and --link/);

    // Default (no args) starts MCP stdio server cleanly
    const sandbox = createSandbox('cli-mcp');
    const client = startMcpProcess(CLI_PATH, [], sandbox.env);
    try {
      const init = await client.request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'v051-cli-test', version: '1.0' },
      });
      assert.equal(init.result.serverInfo.name, 'agy-dsh-bridge');
      assert.equal(init.result.serverInfo.version, SERVER_VERSION);

      const tools = await client.request('tools/list');
      const modelTools = tools.result.tools
        .filter((t) => !(Array.isArray(t?._meta?.ui?.visibility) && !t._meta.ui.visibility.includes('model')))
        .map((t) => t.name)
        .sort();
      assert.deepEqual(modelTools, ['dsh_list_models', 'dsh_run']);
    } finally {
      await client.close();
      sandbox.cleanup();
    }
  });

  test('4. packaged _npx install auto-copies self-contained plugin that survives cache deletion', async () => {
    const sandbox = createSandbox('npx-plugin-copy');
    const fakeNpxPkgDir = path.join(sandbox.root, '_npx', 'deadbeef', 'node_modules', 'agy-dsh-bridge');
    const pluginDir = path.join(sandbox.agyConfigDir, 'plugins', PLUGIN_DIR_NAME);
    const pluginMcpPath = path.join(pluginDir, 'mcp_config.json');

    try {
      stagePackageCopy(fakeNpxPkgDir);

      // Seed a stale file in pluginDir/lib to verify clean refresh
      mkdirSync(path.join(pluginDir, 'lib'), { recursive: true });
      writeFileSync(path.join(pluginDir, 'lib', 'stale-removed-module.mjs'), '// stale\n', 'utf8');

      // Run via staged cli.mjs inside simulated _npx cache
      const installRes = spawnSync(process.execPath, [path.join(fakeNpxPkgDir, 'cli.mjs'), 'install'], {
        cwd: sandbox.root,
        env: sandbox.env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(installRes.status, 0, `staged cli install failed:\n${installRes.stdout}\n${installRes.stderr}`);
      assert.match(installRes.stdout, /copied self-contained zero-dependency runtime/);
      assert.match(installRes.stdout, /runtime=self-contained/);

      // Stale lib file was cleaned up, and runtime files exist inside pluginDir
      assert.equal(existsSync(path.join(pluginDir, 'lib', 'stale-removed-module.mjs')), false);
      for (const rel of ['plugin.json', 'dsh-mcp.mjs', 'assets/logo.svg', 'ui/settings.html', 'lib/settings.mjs', 'lib/sessions.mjs']) {
        assert.ok(existsSync(path.join(pluginDir, rel)), `copied plugin missing ${rel}`);
      }

      const cfg = JSON.parse(readFileSync(pluginMcpPath, 'utf8'));
      const entry = cfg.mcpServers['dsh-bridge'];
      assert.deepEqual(entry.args, ['${PLUGIN_ROOT}/dsh-mcp.mjs']);
      assert.equal(entry.cwd, '${PLUGIN_ROOT}');
      assert.equal(entry.timeoutSeconds, -1);
      assert.equal(entry.tools?.dsh_run?.background, 'always');

      // Delete the simulated _npx package cache completely!
      rmSync(path.join(sandbox.root, '_npx'), { recursive: true, force: true });
      assert.equal(existsSync(fakeNpxPkgDir), false);

      // The copied plugin must still boot and serve MCP + UI resource cleanly
      const client = startMcpProcess(path.join(pluginDir, 'dsh-mcp.mjs'), [], sandbox.env);
      try {
        const init = await client.request('initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'v051-copied-plugin', version: '1.0' },
        });
        assert.equal(init.result.serverInfo.version, SERVER_VERSION);

        const uiRes = await client.request('resources/read', { uri: 'ui://agy-dsh-bridge/settings.html' });
        const html = uiRes.result?.contents?.[0]?.text || '';
        assert.ok(html.toLowerCase().includes('<!doctype html>'), 'UI resource should contain html doctype');
        assert.ok(html.includes(SERVER_VERSION), `UI resource should embed ${SERVER_VERSION}`);
      } finally {
        await client.close();
      }

      // Rollback via uninstall.mjs removes copied pluginDir cleanly
      const unRes = spawnSync(process.execPath, [UNINSTALL_PATH], {
        cwd: sandbox.root,
        env: sandbox.env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(unRes.status, 0, `uninstall failed:\n${unRes.stdout}\n${unRes.stderr}`);
      assert.equal(existsSync(pluginDir), false);
    } finally {
      sandbox.cleanup();
    }
  });

  test('5. standalone --copy installs self-contained runtime to <DSH_HOME>/agy-bridge-runtime and uninstall cleans it', async () => {
    const sandbox = createSandbox('standalone-copy');
    const standaloneMcpPath = path.join(sandbox.agyConfigDir, 'mcp_config.json');
    const runtimeDir = getStandaloneRuntimeDir(sandbox.dshHome);

    try {
      const res = spawnSync(process.execPath, [INSTALL_PATH, '--mode', 'standalone', '--copy'], {
        cwd: REPO_ROOT,
        env: sandbox.env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(res.status, 0, `standalone --copy failed:\n${res.stdout}\n${res.stderr}`);
      assert.ok(existsSync(path.join(runtimeDir, 'dsh-mcp.mjs')));
      assert.ok(existsSync(path.join(runtimeDir, 'ui', 'settings.html')));
      assert.ok(existsSync(path.join(runtimeDir, 'lib', 'settings.mjs')));

      const marker = JSON.parse(readFileSync(path.join(runtimeDir, STANDALONE_RUNTIME_MARKER), 'utf8'));
      assert.equal(marker.name, PLUGIN_DIR_NAME);
      assert.equal(marker.version, SERVER_VERSION);

      const cfg = JSON.parse(readFileSync(standaloneMcpPath, 'utf8'));
      const entry = cfg.mcpServers['dsh-bridge'];
      assert.deepEqual(entry.args, [path.join(runtimeDir, 'dsh-mcp.mjs')]);
      assert.equal(entry.cwd, runtimeDir);
      assert.equal(entry.timeoutSeconds, -1);

      // Copied standalone runtime boots cleanly
      const client = startMcpProcess(path.join(runtimeDir, 'dsh-mcp.mjs'), [], sandbox.env);
      try {
        const init = await client.request('initialize', {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'v051-standalone', version: '1.0' },
        });
        assert.equal(init.result.serverInfo.version, SERVER_VERSION);
      } finally {
        await client.close();
      }

      // Uninstall removes both standalone mcp_config entry and copied runtime dir
      const unRes = spawnSync(process.execPath, [UNINSTALL_PATH], {
        cwd: REPO_ROOT,
        env: sandbox.env,
        encoding: 'utf8',
        windowsHide: true,
      });
      assert.equal(unRes.status, 0, `uninstall standalone failed:\n${unRes.stdout}\n${unRes.stderr}`);
      assert.equal(existsSync(runtimeDir), false);
      const afterCfg = JSON.parse(readFileSync(standaloneMcpPath, 'utf8'));
      assert.equal(afterCfg.mcpServers['dsh-bridge'], undefined);
    } finally {
      sandbox.cleanup();
    }
  });
});
