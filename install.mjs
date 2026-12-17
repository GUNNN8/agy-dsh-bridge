#!/usr/bin/env node
// install.mjs — cross-platform installer/upgrader for agy-dsh-bridge. Idempotent.
//
// Usage:
//   node install.mjs                 Install as an Antigravity plugin (~/.gemini/config/plugins/agy-dsh-bridge)
//   node install.mjs --mode plugin   Same as default (migrates any legacy standalone dsh-bridge entry)
//   node install.mjs --mode standalone  Register directly in ~/.gemini/config/mcp_config.json without plugin UI
//   node install.mjs --copy          Copy self-contained runtime into plugin/runtime dir (auto for npm/npx)
//   node install.mjs --link          Reference current source checkout directly (default for git checkouts)
//   node install.mjs --keep-timeout  Keep an existing positive timeoutSeconds instead of migrating to -1
//
// Rollback: node uninstall.mjs [--remove-profile] [--remove-settings]

import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_AGY_TIMEOUT,
  DEFAULT_MCP_SERVER_KEY,
  PLUGIN_DIR_NAME,
  STANDALONE_RUNTIME_MARKER,
  getGeminiConfigDir,
  getPluginInstallDir,
  getPluginMcpConfigPath,
  getStandaloneMcpConfigPath,
  getStandaloneRuntimeDir,
  isPackagedInstallPath,
} from './lib/constants.mjs';
import { resolveDshBin } from './lib/dsh-bin.mjs';
import {
  DEFAULT_TIMEOUT,
  HARD_MAX_TIMEOUT,
  MAX_TIMEOUT,
  MIN_TIMEOUT,
  SERVER_VERSION,
  clampInt,
  envNumber,
  getBridgeProfileName,
  getDshHome,
  getMcpServerName,
  resolveEffectiveSettings,
} from './lib/settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILE = getBridgeProfileName();
const TEMPLATE = 'headless';
const SERVER_NAME = getMcpServerName();
const MARK_START = '# >>> agy-dsh-bridge';
const MARK_END = '# <<< agy-dsh-bridge';

if (process.argv.includes('-h') || process.argv.includes('--help')) {
  console.log(`agy-dsh-bridge installer (v${SERVER_VERSION})

Usage:
  agy-dsh-bridge install [options]
  node install.mjs [options]

Options:
  --mode plugin|standalone  Install as Antigravity plugin (default) or standalone MCP server
  --standalone              Shorthand for --mode standalone
  --copy                    Copy self-contained runtime into target dir (default for npm/npx)
  --link                    Reference current checkout directly (default for local source repos)
  --keep-timeout            Keep an existing positive timeoutSeconds instead of migrating to -1
  -h, --help                Show this help
`);
  process.exit(0);
}

const modeFlagIdx = process.argv.indexOf('--mode');
const rawMode = modeFlagIdx >= 0 ? process.argv[modeFlagIdx + 1] : 'plugin';
const INSTALL_MODE = process.argv.includes('--standalone') ? 'standalone' : rawMode;
const KEEP_TIMEOUT = process.argv.includes('--keep-timeout');
const FORCE_COPY = process.argv.includes('--copy');
const FORCE_LINK = process.argv.includes('--link');
if (FORCE_COPY && FORCE_LINK) {
  console.error('✗ Cannot combine --copy and --link.');
  process.exit(1);
}
if (INSTALL_MODE !== 'plugin' && INSTALL_MODE !== 'standalone') {
  console.error(`✗ Unsupported --mode "${INSTALL_MODE}". Use "plugin" or "standalone".`);
  process.exit(1);
}
const PACKAGED_INSTALL = isPackagedInstallPath(HERE);
const COPY_RUNTIME = FORCE_COPY ? true : FORCE_LINK ? false : PACKAGED_INSTALL;

const dshHome = getDshHome();
const profileDir = path.join(dshHome, 'profiles', PROFILE);
const profilePatch = path.join(profileDir, 'cordis.patch.yml');
const geminiConfigDir = getGeminiConfigDir();
const standaloneMcpConfig = getStandaloneMcpConfigPath();
const pluginDir = getPluginInstallDir();
const pluginMcpConfig = getPluginMcpConfigPath();

const say = (line = '') => console.log(line);
const step = (n, title) => say(`\n[${n}/3] ${title}`);
const die = (message) => {
  console.error(`\n✗ ${message}`);
  process.exit(1);
};
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');

// ---------- 1. DSH profile ----------

step(1, `DSH profile "${PROFILE}"  ->  ${profileDir}`);

let dshBin;
try {
  dshBin = resolveDshBin();
} catch (err) {
  die(err.message);
}
say(`dsh launcher: ${dshBin}`);

if (!existsSync(path.join(profileDir, 'package.json'))) {
  if (existsSync(profileDir)) {
    die(
      `${profileDir} exists but has no package.json — it is not a complete profile.\n` +
        `Delete it by hand (after checking it is not yours) and re-run this installer.`
    );
  }
  say('not found — creating it from the shipped "headless" template …');
  run(dshBin, ['--profile', PROFILE, '--from-default-profile', TEMPLATE, '--help'], 'help (profile initialisation)');
  if (!existsSync(path.join(profileDir, 'package.json'))) {
    say('  --help did not initialise the profile; running a one-line task to force initialisation …');
    run(
      dshBin,
      ['--profile', PROFILE, '--from-default-profile', TEMPLATE, '--json', '--approval-policy', 'never', 'Reply with the single word OK.'],
      'initialisation task',
      { allowFailure: true }
    );
  }
  if (!existsSync(path.join(profileDir, 'package.json'))) {
    die(`could not create the profile at ${profileDir}; see the launcher output above.`);
  }
} else {
  say('already exists — keeping its package.json and other files.');
}

const manifest = JSON.parse(readText(path.join(profileDir, 'package.json')));
const bundles = manifest?.dsh?.profile?.bundles ?? [];
say(`bundles: ${bundles.join(', ') || '(none)'}`);
if (!bundles.includes('@deepseek-ai/dsh-headless')) {
  die(`profile "${PROFILE}" is not based on the headless bundle; refusing to patch it.`);
}

// ---------- 2. profile patch ----------

step(2, `Profile patch  ->  ${profilePatch}`);

const block =
  [
    `${MARK_START} — managed by install.mjs; re-run it instead of editing by hand.`,
    '# Headless disables the interactive credential store by default. Re-enable it so the keys',
    '# and logins saved in the DSH GUI (settings -> models) are usable from this profile.',
    '# Providers, models, and default model are read dynamically from the configured source profile',
    '# and passed via a temporary --patch at runtime so GUI/gateway updates take effect immediately.',
    '- id: credentials',
    '  disabled: false',
    '- id: authorization',
    '  disabled: false',
    '- id: deepseek-account',
    '  disabled: false',
    MARK_END,
  ].join('\n') + '\n';

const existing = existsSync(profilePatch) ? readText(profilePatch) : '';
const withoutOld = existing.replace(new RegExp(`\\n?${escapeRegExp(MARK_START)}[\\s\\S]*?${escapeRegExp(MARK_END)}\\n?`, 'g'), '');
const kept = keepTemplateShell(withoutOld.split(/\r?\n/));
const next = (kept.length ? kept.join('\n').replace(/\n{3,}$/, '\n\n') + '\n' : '') + block;
mkdirSync(profileDir, { recursive: true });
writeFileSync(profilePatch, next, 'utf8');
say(`${existing.includes(MARK_START) ? 'replaced' : 'appended'} the agy-dsh-bridge block (${block.split('\n').length} lines);`);
say(`preserved ${kept.length ? kept.length + ' lines of' : 'no'} template content before it.`);

// ---------- 3. Antigravity plugin or standalone MCP config ----------

if (INSTALL_MODE === 'plugin') {
  step(3, `Antigravity plugin  ->  ${pluginDir}`);

  const migratedLegacy = removeLegacyStandaloneEntry();
  mkdirSync(path.join(pluginDir, 'assets'), { recursive: true });

  const isInPlacePlugin = path.resolve(HERE) === path.resolve(pluginDir);
  copyFileIfExternal(pluginDir, 'plugin.json');
  copyFileIfExternal(pluginDir, path.join('assets', 'logo.svg'));
  copyFileIfExternal(pluginDir, 'README.md');

  if (COPY_RUNTIME && !isInPlacePlugin) {
    copyRuntimeBundle(pluginDir);
    say(`copied self-contained zero-dependency runtime into ${pluginDir}`);
  }

  const pluginCfg = readOrCreateJson(pluginMcpConfig, { mcpServers: {} });
  pluginCfg.mcpServers = pluginCfg.mcpServers && typeof pluginCfg.mcpServers === 'object' ? pluginCfg.mcpServers : {};

  const pluginKey = DEFAULT_MCP_SERVER_KEY;
  const prevEntry =
    pluginCfg.mcpServers[pluginKey] && typeof pluginCfg.mcpServers[pluginKey] === 'object'
      ? pluginCfg.mcpServers[pluginKey]
      : {};
  const legacyEnv = migratedLegacy?.env && typeof migratedLegacy.env === 'object' ? migratedLegacy.env : {};
  const prevEnv = prevEntry.env && typeof prevEntry.env === 'object' ? prevEntry.env : {};
  const mergedEnv = {
    ...legacyEnv,
    ...prevEnv,
    DSH_BIN: dshBin,
    DSH_BRIDGE_PROFILE: PROFILE,
    DSH_BRIDGE_MCP_NAME: `${PLUGIN_DIR_NAME}_${pluginKey}`,
  };
  if (process.env.DSH_HOME && !mergedEnv.DSH_HOME) mergedEnv.DSH_HOME = process.env.DSH_HOME;

  const keptTimeout = resolveTimeoutSeconds(prevEntry, migratedLegacy);
  const mergedTools = mergeToolsConfig(prevEntry, migratedLegacy);
  const usePluginRoot = isInPlacePlugin || COPY_RUNTIME;

  pluginCfg.mcpServers[pluginKey] = {
    ...prevEntry,
    command: process.execPath,
    args: [usePluginRoot ? '${PLUGIN_ROOT}/dsh-mcp.mjs' : path.join(HERE, 'dsh-mcp.mjs')],
    cwd: usePluginRoot ? '${PLUGIN_ROOT}' : HERE,
    env: mergedEnv,
    timeoutSeconds: keptTimeout,
    tools: mergedTools,
  };

  writeFileSync(pluginMcpConfig, JSON.stringify(pluginCfg, null, 2) + '\n', 'utf8');
  say(
    `plugin installed (${pluginMcpConfig}); server="${PLUGIN_DIR_NAME}_${pluginKey}" ` +
      `runtime=${usePluginRoot ? 'self-contained' : 'linked'} ` +
      `timeoutSeconds=${keptTimeout} dsh_run.background="always"`
  );
  if (migratedLegacy) {
    say(`migrated settings from legacy standalone entry in ${standaloneMcpConfig} (backup kept).`);
  }
  warnOnTimeout(mergedEnv, keptTimeout);

  say('');
  say('Install finished. What changed:');
  say(`  • DSH profile     ${profileDir}`);
  say(`  • profile patch   ${profilePatch}`);
  say(`  • Antigravity     ${pluginDir}`);
  say('');
  say('! Warning: Re-running install updates mcp_config.json, which triggers an Antigravity Hub hot-reload');
  say('  and terminates any currently running background DSH tasks (saved sessions remain resumable via session_id).');
  say('');
  say('Next:');
  say('  1. Open or restart Antigravity (or refresh MCP servers) so it loads plugin "agy-dsh-bridge".');
  say('  2. Look for "DSH Bridge" in the left sidebar or side pane "+" menu to adjust settings visually.');
  if (PACKAGED_INSTALL) {
    say('  3. Run `npx -y agy-dsh-bridge selftest` (or `agy-dsh-bridge selftest`) to verify everything works.');
    say('  4. Rollback anytime: `npx -y agy-dsh-bridge uninstall` (or `agy-dsh-bridge uninstall`).');
  } else {
    say('  3. Run `npm test` (offline guardrails) or `node selftest.mjs` to verify everything works.');
    say('  4. Rollback anytime: `node uninstall.mjs` (or `uninstall.cmd` on Windows).');
  }
  say('');
} else {
  step(3, `Antigravity standalone MCP config  ->  ${standaloneMcpConfig}`);

  const standaloneRuntimeDir = getStandaloneRuntimeDir(dshHome);
  let targetRuntimeRoot = HERE;
  if (COPY_RUNTIME && path.resolve(HERE) !== path.resolve(standaloneRuntimeDir)) {
    copyRuntimeBundle(standaloneRuntimeDir);
    writeFileSync(
      path.join(standaloneRuntimeDir, STANDALONE_RUNTIME_MARKER),
      JSON.stringify({ name: PLUGIN_DIR_NAME, version: SERVER_VERSION }, null, 2) + '\n',
      'utf8'
    );
    targetRuntimeRoot = standaloneRuntimeDir;
    say(`copied self-contained zero-dependency runtime into ${standaloneRuntimeDir}`);
  }

  const config = readOrCreateJson(standaloneMcpConfig, { mcpServers: {} }, true);
  config.mcpServers = config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers : {};

  const prevEntry =
    config.mcpServers[SERVER_NAME] && typeof config.mcpServers[SERVER_NAME] === 'object'
      ? config.mcpServers[SERVER_NAME]
      : {};
  const prevEnv = prevEntry.env && typeof prevEntry.env === 'object' ? prevEntry.env : {};
  const keptTimeout = resolveTimeoutSeconds(prevEntry, null);
  const mergedTools = mergeToolsConfig(prevEntry, null);
  const mergedEnv = {
    ...prevEnv,
    DSH_BIN: dshBin,
    DSH_BRIDGE_PROFILE: PROFILE,
    DSH_BRIDGE_MCP_NAME: SERVER_NAME,
  };
  if (process.env.DSH_HOME && !mergedEnv.DSH_HOME) mergedEnv.DSH_HOME = process.env.DSH_HOME;

  config.mcpServers[SERVER_NAME] = {
    ...prevEntry,
    command: process.execPath,
    args: [path.join(targetRuntimeRoot, 'dsh-mcp.mjs')],
    cwd: targetRuntimeRoot,
    env: mergedEnv,
    timeoutSeconds: keptTimeout,
    tools: mergedTools,
  };
  writeFileSync(standaloneMcpConfig, JSON.stringify(config, null, 2) + '\n', 'utf8');
  const others = Object.keys(config.mcpServers).filter((k) => k !== SERVER_NAME);
  say(
    `server "${SERVER_NAME}" merge-updated (node: ${process.execPath}, runtime: ${COPY_RUNTIME ? 'self-contained' : 'linked'}, ` +
      `timeoutSeconds: ${keptTimeout}, dsh_run.background: "always"); ` +
      `other servers kept: ${others.join(', ') || '(none)'}`
  );
  warnOnTimeout(mergedEnv, keptTimeout);

  say('');
  say('! Warning: Re-running install updates mcp_config.json, which triggers an Antigravity Hub hot-reload');
  say('  and terminates any currently running background DSH tasks (saved sessions remain resumable via session_id).');
  say('');
  say('Install finished (standalone mode). Next:');
  say(`  1. Restart Antigravity so it picks up "${SERVER_NAME}".`);
  if (PACKAGED_INSTALL) {
    say('  2. Run `npx -y agy-dsh-bridge selftest` (or `agy-dsh-bridge selftest`) to verify everything works.');
  } else {
    say('  2. Run `npm test` (offline guardrails) or `node selftest.mjs` to verify everything works.');
  }
  say('');
}

// ---------- helpers ----------

function copyFileIfExternal(destRoot, relPath) {
  const src = path.join(HERE, relPath);
  const dest = path.join(destRoot, relPath);
  if (!existsSync(src)) return;
  if (path.resolve(src) === path.resolve(dest)) return;
  mkdirSync(path.dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}

function copyDirClean(srcDir, destDir) {
  if (!existsSync(srcDir)) die(`missing required directory: ${srcDir}`);
  if (path.resolve(srcDir) === path.resolve(destDir)) return;
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(path.dirname(destDir), { recursive: true });
  cpSync(srcDir, destDir, { recursive: true, force: true });
}

function copyRuntimeBundle(destRoot) {
  const requiredFiles = ['dsh-mcp.mjs', path.join('ui', 'settings.html')];
  for (const rel of requiredFiles) {
    const src = path.join(HERE, rel);
    if (!existsSync(src)) die(`missing required runtime file: ${src}`);
    copyFileIfExternal(destRoot, rel);
  }
  copyDirClean(path.join(HERE, 'lib'), path.join(destRoot, 'lib'));
}

function removeLegacyStandaloneEntry() {
  if (!existsSync(standaloneMcpConfig)) return null;
  const raw = readText(standaloneMcpConfig).trim();
  if (!raw) return null;
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch {
    die(`${standaloneMcpConfig} is not valid JSON — fix or move it aside, then re-run.`);
  }
  const servers = cfg?.mcpServers;
  if (!servers || typeof servers !== 'object') return null;
  const legacyKey = SERVER_NAME in servers ? SERVER_NAME : DEFAULT_MCP_SERVER_KEY in servers ? DEFAULT_MCP_SERVER_KEY : null;
  if (!legacyKey) return null;
  const legacy = structuredClone(servers[legacyKey]);
  const backup = `${standaloneMcpConfig}.bak-${stamp()}`;
  copyFileSync(standaloneMcpConfig, backup);
  delete servers[legacyKey];
  writeFileSync(standaloneMcpConfig, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  say(`backup of standalone mcp_config: ${backup}`);
  return legacy;
}

function readOrCreateJson(filePath, fallback, backupIfExists = false) {
  if (existsSync(filePath)) {
    const raw = readText(filePath).trim();
    if (backupIfExists) {
      const backup = `${filePath}.bak-${stamp()}`;
      copyFileSync(filePath, backup);
      say(`backup: ${backup}`);
    }
    if (raw) {
      try {
        return JSON.parse(raw);
      } catch {
        die(`${filePath} is not valid JSON — fix or move it aside, then re-run.`);
      }
    }
    return structuredClone(fallback);
  }
  mkdirSync(path.dirname(filePath), { recursive: true });
  return structuredClone(fallback);
}

function resolveTimeoutSeconds(prevEntry, legacyEntry) {
  const hasPrevEntry =
    (prevEntry && Object.keys(prevEntry).length > 0) ||
    (legacyEntry && Object.keys(legacyEntry).length > 0);
  const prevRaw =
    typeof prevEntry?.timeoutSeconds === 'number' && Number.isFinite(prevEntry.timeoutSeconds)
      ? prevEntry.timeoutSeconds
      : typeof legacyEntry?.timeoutSeconds === 'number' && Number.isFinite(legacyEntry.timeoutSeconds)
        ? legacyEntry.timeoutSeconds
        : undefined;

  if (KEEP_TIMEOUT && prevRaw !== undefined && prevRaw > 0) {
    say(`kept existing timeoutSeconds=${prevRaw} (--keep-timeout).`);
    return prevRaw;
  }
  if (prevRaw !== undefined && prevRaw < 0) {
    return prevRaw;
  }
  if (prevRaw !== undefined && prevRaw >= 0) {
    say(`migrated timeoutSeconds: ${prevRaw} -> ${DEFAULT_AGY_TIMEOUT}`);
  } else if (hasPrevEntry) {
    say(`migrated timeoutSeconds: (unset) -> ${DEFAULT_AGY_TIMEOUT}`);
  }
  return DEFAULT_AGY_TIMEOUT;
}

function mergeToolsConfig(prevEntry, legacyEntry) {
  const hasPrevEntry =
    (prevEntry && Object.keys(prevEntry).length > 0) ||
    (legacyEntry && Object.keys(legacyEntry).length > 0);
  const legacyTools = legacyEntry?.tools && typeof legacyEntry.tools === 'object' ? legacyEntry.tools : {};
  const prevTools = prevEntry?.tools && typeof prevEntry.tools === 'object' ? prevEntry.tools : {};
  const mergedBase = { ...legacyTools, ...prevTools };
  const prevDshRun =
    mergedBase.dsh_run && typeof mergedBase.dsh_run === 'object' ? mergedBase.dsh_run : {};
  const prevBg = prevDshRun.background;
  const nextTools = {
    ...mergedBase,
    dsh_run: {
      ...prevDshRun,
      background: 'always',
    },
  };
  if (hasPrevEntry && prevBg !== 'always') {
    say(`migrated tools.dsh_run.background: ${prevBg ?? '(unset)'} -> "always"`);
  }
  return nextTools;
}

function warnOnTimeout(envObj, keptTimeout) {
  const settings = resolveEffectiveSettings(dshHome);
  const rawEnvMax = envNumber(envObj.DSH_BRIDGE_MAX_TIMEOUT, undefined);
  const effectiveMax =
    rawEnvMax !== undefined
      ? clampInt(rawEnvMax, settings.effective.effectiveMaxTimeout, MAX_TIMEOUT, HARD_MAX_TIMEOUT)
      : settings.effective.effectiveMaxTimeout;

  const rawEnvTimeout = envNumber(envObj.DSH_BRIDGE_TIMEOUT, undefined);
  if (rawEnvTimeout !== undefined && rawEnvTimeout > effectiveMax) {
    say(`! Note: DSH_BRIDGE_TIMEOUT=${rawEnvTimeout}s exceeds the bridge cap of ${effectiveMax}s and will be clamped.`);
  }

  const currentEffectiveTimeout =
    settings.overrides.defaultTimeout !== undefined
      ? Math.min(settings.overrides.defaultTimeout, effectiveMax)
      : rawEnvTimeout !== undefined
        ? clampInt(rawEnvTimeout, DEFAULT_TIMEOUT, MIN_TIMEOUT, effectiveMax)
        : settings.effective.defaultTimeout;

  const requiredHostTimeout = currentEffectiveTimeout + 60;
  const hostTimeout = Number(keptTimeout);
  if (!Number.isFinite(hostTimeout)) {
    if (requiredHostTimeout > 180) {
      say(
        `! Warning: mcp_config omits timeoutSeconds (host defaults to 180s), below required ${requiredHostTimeout}s ` +
          `(${currentEffectiveTimeout}s + 60s headroom). Re-run \`node install.mjs\` to migrate to timeoutSeconds: -1.`
      );
    }
    return;
  }
  if (hostTimeout < 0) return;
  if (hostTimeout < requiredHostTimeout) {
    say(
      `! Warning: mcp_config timeoutSeconds=${hostTimeout}s is below required ${requiredHostTimeout}s ` +
        `(effective bridge timeout ${currentEffectiveTimeout}s + 60s headroom). ` +
        'Re-run `node install.mjs` without --keep-timeout to migrate to timeoutSeconds: -1.'
    );
  }
}

function run(bin, args, label, { allowFailure = false } = {}) {
  const result = spawnSync(process.execPath, [bin, ...args], {
    encoding: 'utf8',
    cwd: HERE,
    env: process.env,
    windowsHide: true,
  });
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
  if (output) {
    const tail = output.split(/\r?\n/).slice(-12).join('\n');
    say(`  [launcher · ${label} · exit ${result.status}]`);
    for (const line of tail.split('\n')) say(`    ${line}`);
  }
  if (!allowFailure && result.status !== 0) die(`launcher ${label} failed with exit code ${result.status}.`);
  return result;
}

function readText(file) {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

function keepTemplateShell(lines) {
  const isPlaceholder = (t) => t === '' || t.startsWith('#') || t === '[]' || t === '{}' || t === '---';
  const significant = lines.filter((l) => !isPlaceholder(l.trim()));
  if (significant.length) {
    const copy = [...lines];
    while (copy.length && copy[copy.length - 1].trim() === '') copy.pop();
    return copy;
  }
  return lines.filter((l) => {
    const t = l.trim();
    return t === '' || t.startsWith('#');
  });
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
