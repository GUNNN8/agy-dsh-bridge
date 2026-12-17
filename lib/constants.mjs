// Shared constants across dsh-mcp, install, uninstall, selftest, and catalog modules.

import { homedir } from 'node:os';
import path from 'node:path';

export const PLUGIN_DIR_NAME = 'agy-dsh-bridge';
export const DEFAULT_MCP_SERVER_KEY = 'dsh-bridge';
export const DEFAULT_AGY_TIMEOUT = -1;
export const STANDALONE_RUNTIME_DIR_NAME = 'agy-bridge-runtime';
export const STANDALONE_RUNTIME_MARKER = '.agy-dsh-bridge-managed.json';
export const LEVEL_ORDER_CONST = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const MEDIA_TAGS_CONST = new Set(['text-to-image', 'image-to-image', 'text-to-video', 'image-to-video']);
export const PRESET_TAGS_CONST = new Set(['fast-model', 'balanced-model', 'deep-model']);

export function getGeminiConfigDir() {
  return process.env.AGY_CONFIG_DIR || path.join(homedir(), '.gemini', 'config');
}

export function getPluginInstallDir() {
  return path.join(getGeminiConfigDir(), 'plugins', PLUGIN_DIR_NAME);
}

export function getPluginMcpConfigPath() {
  return path.join(getPluginInstallDir(), 'mcp_config.json');
}

export function getStandaloneMcpConfigPath() {
  return path.join(getGeminiConfigDir(), 'mcp_config.json');
}

export function getStandaloneRuntimeDir(dshHome) {
  return path.join(dshHome, STANDALONE_RUNTIME_DIR_NAME);
}

export function isPackagedInstallPath(dirPath) {
  const resolved = path.resolve(String(dirPath || ''));
  const segments = resolved.split(/[\\/]+/).map((s) => s.toLowerCase());
  return segments.includes('node_modules') || segments.includes('_npx');
}
