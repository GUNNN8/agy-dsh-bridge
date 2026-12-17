#!/usr/bin/env node
// uninstall.mjs — roll back install.mjs.
//   1. Removes the installed plugin (~/.gemini/config/plugins/agy-dsh-bridge) when created by install.mjs.
//   2. Removes any standalone bridge entry from ~/.gemini/config/mcp_config.json (backup kept).
//   3. With --remove-profile, deletes ~/.dsh/profiles/agy-bridge.
//   4. With --remove-settings, deletes ~/.dsh/agy-bridge.json.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getBridgeTmpDir } from './lib/catalog.mjs';
import {
  DEFAULT_MCP_SERVER_KEY,
  PLUGIN_DIR_NAME,
  STANDALONE_RUNTIME_MARKER,
  getPluginInstallDir,
  getStandaloneMcpConfigPath,
  getStandaloneRuntimeDir,
  isPackagedInstallPath,
} from './lib/constants.mjs';
import { SERVER_VERSION, getBridgeProfileName, getDshHome, getMcpServerName, getSettingsPath } from './lib/settings.mjs';

if (process.argv.includes('-h') || process.argv.includes('--help')) {
  console.log(`agy-dsh-bridge uninstaller (v${SERVER_VERSION})

Usage:
  agy-dsh-bridge uninstall [options]
  node uninstall.mjs [options]

Options:
  --remove-profile   Also delete ~/.dsh/profiles/agy-bridge
  --remove-settings  Also delete ~/.dsh/agy-bridge.json
  -h, --help         Show this help
`);
  process.exit(0);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROFILE = getBridgeProfileName();
const SERVER_NAME = getMcpServerName();

const dshHome = getDshHome();
const profileDir = path.join(dshHome, 'profiles', PROFILE);
const settingsPath = getSettingsPath(dshHome);
const pluginDir = getPluginInstallDir();
const mcpConfig = getStandaloneMcpConfigPath();
const standaloneRuntimeDir = getStandaloneRuntimeDir(dshHome);

const removeProfile = process.argv.includes('--remove-profile');
const removeSettings = process.argv.includes('--remove-settings');

const say = (line = '') => console.log(line);
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');

// 1. Antigravity plugin directory
say(`[1/4] ${pluginDir}`);
if (!existsSync(pluginDir)) {
  say('  does not exist — nothing to remove.');
} else if (path.resolve(pluginDir) === path.resolve(HERE)) {
  say('  skipped (plugin folder is the current source checkout; remove it manually if desired).');
} else {
  let manifestName = null;
  try {
    manifestName = JSON.parse(readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8'))?.name ?? null;
  } catch {
    /* fallthrough */
  }
  if (manifestName !== PLUGIN_DIR_NAME) {
    console.error(`✗ ${pluginDir} is not owned by ${PLUGIN_DIR_NAME}; refusing to delete it.`);
    process.exit(1);
  }
  rmSync(pluginDir, { recursive: true, force: true });
  say('  deleted plugin directory.');
}

// 2. Standalone Antigravity MCP entry (if any)
say(`\n[2/4] ${mcpConfig}`);
if (!existsSync(mcpConfig)) {
  say('  file does not exist — nothing to remove.');
} else {
  let config;
  try {
    config = JSON.parse(readFileSync(mcpConfig, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    console.error(`✗ ${mcpConfig} is not valid JSON; remove any bridge entry by hand.`);
    process.exit(1);
  }
  const keys = [SERVER_NAME, DEFAULT_MCP_SERVER_KEY].filter((k, i, arr) => arr.indexOf(k) === i && config.mcpServers && k in config.mcpServers);
  if (keys.length) {
    const backup = `${mcpConfig}.bak-${stamp()}`;
    copyFileSync(mcpConfig, backup);
    for (const k of keys) delete config.mcpServers[k];
    writeFileSync(mcpConfig, JSON.stringify(config, null, 2) + '\n', 'utf8');
    const others = Object.keys(config.mcpServers || {});
    say(`  removed ${keys.join(', ')} (backup: ${backup}); remaining servers: ${others.join(', ') || '(none)'}`);
  } else {
    say('  no standalone bridge entry registered — nothing to remove.');
  }
}
if (existsSync(standaloneRuntimeDir) && path.resolve(standaloneRuntimeDir) !== path.resolve(HERE)) {
  let managedName = null;
  try {
    managedName =
      JSON.parse(readFileSync(path.join(standaloneRuntimeDir, STANDALONE_RUNTIME_MARKER), 'utf8'))?.name ?? null;
  } catch {
    /* ignore */
  }
  if (managedName === PLUGIN_DIR_NAME) {
    rmSync(standaloneRuntimeDir, { recursive: true, force: true });
    say(`  deleted standalone runtime directory (${standaloneRuntimeDir}).`);
  }
}

// 3. DSH profile (optional)
say(`\n[3/4] ${profileDir}`);
if (!removeProfile) {
  say('  kept (pass --remove-profile to delete it).');
} else if (!existsSync(profileDir)) {
  say('  does not exist — nothing to delete.');
} else {
  const manifestPath = path.join(profileDir, 'package.json');
  let bundles = [];
  try {
    bundles = JSON.parse(readFileSync(manifestPath, 'utf8'))?.dsh?.profile?.bundles ?? [];
  } catch {
    /* fallthrough */
  }
  if (!bundles.includes('@deepseek-ai/dsh-headless')) {
    console.error(`✗ ${profileDir} is not a headless-based profile; refusing to delete it.`);
    process.exit(1);
  }
  let removed = false;
  for (let attempt = 0; attempt < 5 && !removed; attempt++) {
    try {
      rmSync(profileDir, { recursive: true, force: true });
      removed = true;
    } catch {
      spawnSync(process.execPath, ['-e', 'setTimeout(()=>{}, 500)']);
    }
  }
  if (!removed) {
    console.error(`✗ could not delete ${profileDir} (a process may still be using it). Delete it by hand.`);
    process.exit(1);
  }
  say('  deleted (profile created by install.mjs from the headless template).');
}

// 4. Bridge UI settings file (optional)
say(`\n[4/4] ${settingsPath}`);
if (!removeSettings) {
  say('  kept (pass --remove-settings to delete it).');
} else if (!existsSync(settingsPath)) {
  say('  does not exist — nothing to delete.');
} else {
  rmSync(settingsPath, { force: true });
  say('  deleted saved bridge UI settings.');
}

if (removeProfile || removeSettings) {
  const tmpDir = getBridgeTmpDir(dshHome);
  if (existsSync(tmpDir)) {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
      say(`\nCleaned up bridge temp directory: ${tmpDir}`);
    } catch (err) {
      say(`\n! Could not remove ${tmpDir}: ${err?.message ?? err}`);
    }
  }
}

say('');
if (isPackagedInstallPath(HERE)) {
  say('Rollback done.');
} else {
  say(`Rollback done. If you no longer need the source checkout, delete ${HERE}.`);
}
say(`Kept on purpose: DSH sessions under ${path.join(dshHome, 'sessions')}, and mcp_config backups.`);
