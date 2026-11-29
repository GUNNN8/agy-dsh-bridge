// Persistent bridge settings (~/.dsh/agy-bridge.json) merged with environment defaults.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { LEVEL_ORDER_CONST } from './constants.mjs';

export const SERVER_VERSION = '0.3.0';
export const MAX_TIMEOUT = 840;
export const MIN_TIMEOUT = 10;
export const DEFAULT_TIMEOUT_FALLBACK = 600;
export const PERMISSION_MODES = ['read-only', 'workspace-write', 'auto', 'danger-full-access'];

export function getDshHome() {
  return process.env.DSH_HOME || path.join(homedir(), '.dsh');
}

export function getBridgeProfileName() {
  return process.env.DSH_BRIDGE_PROFILE || 'agy-bridge';
}

export function getMcpServerName() {
  return process.env.DSH_BRIDGE_MCP_NAME || 'dsh-bridge';
}

export function getSettingsPath(dshHome = getDshHome()) {
  if (process.env.DSH_BRIDGE_SETTINGS && process.env.DSH_BRIDGE_SETTINGS.trim()) {
    return path.resolve(process.env.DSH_BRIDGE_SETTINGS.trim());
  }
  return path.join(dshHome, 'agy-bridge.json');
}

export function envNumber(value, fallback) {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) ? n : fallback;
}

export function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function parseBoolEnv(value, fallback) {
  if (value === undefined || value === '') return fallback;
  const v = String(value).trim().toLowerCase();
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  return fallback;
}

export function parseSyncMcpSpec(raw) {
  if (raw === undefined || raw === null) return [];
  if (raw === '*') return '*';
  if (Array.isArray(raw)) {
    const items = raw.map((x) => String(x).trim()).filter(Boolean);
    return items.includes('*') ? '*' : [...new Set(items)];
  }
  const str = String(raw).trim();
  if (!str) return [];
  if (str === '*') return '*';
  const items = str.split(',').map((s) => s.trim()).filter(Boolean);
  return items.includes('*') ? '*' : [...new Set(items)];
}

export function isValidProfileName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
  return true;
}

function normalizeDefaultModelSelection(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : '';
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!provider || !model) return null;
  return { provider, model };
}

function parseEnvDefaultModel(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const slash = trimmed.indexOf('/');
  if (slash <= 0 || slash === trimmed.length - 1) return null;
  return {
    provider: trimmed.slice(0, slash).trim(),
    model: trimmed.slice(slash + 1).trim(),
  };
}

export function getEnvDefaults() {
  const rawTimeout = envNumber(process.env.DSH_BRIDGE_TIMEOUT, undefined);
  const rawProfile = process.env.DSH_BRIDGE_WEB_PROFILE;
  const webProfile = isValidProfileName(rawProfile) ? rawProfile.trim() : 'web';
  const rawProvider = process.env.DSH_BRIDGE_PROVIDER;
  const primaryProvider = typeof rawProvider === 'string' && rawProvider.trim() ? rawProvider.trim() : null;
  const rawPerm = process.env.DSH_BRIDGE_PERMISSION_MODE;
  const defaultPermissionMode = PERMISSION_MODES.includes(rawPerm) ? rawPerm : 'read-only';
  const defaultModel = parseEnvDefaultModel(process.env.DSH_BRIDGE_MODEL);
  const rawEffort = process.env.DSH_BRIDGE_EFFORT?.trim();
  const defaultReasoningEffort = rawEffort && LEVEL_ORDER_CONST.includes(rawEffort) ? rawEffort : null;

  return {
    webProfile,
    primaryProvider,
    defaultModel,
    defaultReasoningEffort,
    rawEnvTimeout: rawTimeout,
    defaultTimeout: clampInt(rawTimeout, DEFAULT_TIMEOUT_FALLBACK, MIN_TIMEOUT, MAX_TIMEOUT),
    defaultPermissionMode,
    syncMcp: parseSyncMcpSpec(process.env.DSH_BRIDGE_SYNC_MCP),
    enableOffice: parseBoolEnv(process.env.DSH_BRIDGE_OFFICE, true),
    enableFreeSearch: parseBoolEnv(process.env.DSH_BRIDGE_FREE_SEARCH, true),
  };
}

export function readUserSettings(settingsPath = getSettingsPath()) {
  if (!existsSync(settingsPath)) return {};
  try {
    const raw = JSON.parse(readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    if (isValidProfileName(raw.webProfile)) out.webProfile = raw.webProfile.trim();
    if (typeof raw.primaryProvider === 'string' && raw.primaryProvider.trim()) {
      out.primaryProvider = raw.primaryProvider.trim();
    }
    const dm = normalizeDefaultModelSelection(raw.defaultModel);
    if (dm) out.defaultModel = dm;
    if (typeof raw.defaultReasoningEffort === 'string' && LEVEL_ORDER_CONST.includes(raw.defaultReasoningEffort.trim())) {
      out.defaultReasoningEffort = raw.defaultReasoningEffort.trim();
    }
    if (typeof raw.defaultTimeout === 'number' && Number.isFinite(raw.defaultTimeout)) {
      out.defaultTimeout = clampInt(raw.defaultTimeout, DEFAULT_TIMEOUT_FALLBACK, MIN_TIMEOUT, MAX_TIMEOUT);
    }
    if (PERMISSION_MODES.includes(raw.defaultPermissionMode)) {
      out.defaultPermissionMode = raw.defaultPermissionMode;
    }
    if (raw.syncMcp === '*' || Array.isArray(raw.syncMcp) || typeof raw.syncMcp === 'string') {
      out.syncMcp = parseSyncMcpSpec(raw.syncMcp);
    }
    if (typeof raw.enableOffice === 'boolean') out.enableOffice = raw.enableOffice;
    if (typeof raw.enableFreeSearch === 'boolean') out.enableFreeSearch = raw.enableFreeSearch;
    return out;
  } catch {
    return {};
  }
}

export function resolveEffectiveSettings(dshHome = getDshHome()) {
  const settingsPath = getSettingsPath(dshHome);
  const envDefaults = getEnvDefaults();
  const overrides = readUserSettings(settingsPath);
  const effective = {
    webProfile: overrides.webProfile ?? envDefaults.webProfile,
    primaryProvider: overrides.primaryProvider !== undefined ? overrides.primaryProvider : envDefaults.primaryProvider,
    defaultModel: overrides.defaultModel !== undefined ? overrides.defaultModel : envDefaults.defaultModel,
    defaultReasoningEffort:
      overrides.defaultReasoningEffort !== undefined ? overrides.defaultReasoningEffort : envDefaults.defaultReasoningEffort,
    defaultTimeout: overrides.defaultTimeout ?? envDefaults.defaultTimeout,
    defaultPermissionMode: overrides.defaultPermissionMode ?? envDefaults.defaultPermissionMode,
    syncMcp: overrides.syncMcp !== undefined ? overrides.syncMcp : envDefaults.syncMcp,
    enableOffice: overrides.enableOffice !== undefined ? overrides.enableOffice : envDefaults.enableOffice,
    enableFreeSearch: overrides.enableFreeSearch !== undefined ? overrides.enableFreeSearch : envDefaults.enableFreeSearch,
  };
  return { settingsPath, overrides, effective, envDefaults };
}

export function writeUserSettings(patch, dshHome = getDshHome()) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Settings payload must be an object.');
  }
  const settingsPath = getSettingsPath(dshHome);
  const current = readUserSettings(settingsPath);
  const next = { ...current };

  if ('webProfile' in patch) {
    if (patch.webProfile === null || patch.webProfile === '') {
      delete next.webProfile;
    } else if (!isValidProfileName(patch.webProfile)) {
      throw new Error('Invalid webProfile name.');
    } else {
      next.webProfile = patch.webProfile.trim();
    }
  }

  if ('primaryProvider' in patch) {
    if (patch.primaryProvider === null || patch.primaryProvider === '') {
      delete next.primaryProvider;
    } else if (typeof patch.primaryProvider !== 'string') {
      throw new Error('primaryProvider must be a string or null.');
    } else {
      next.primaryProvider = patch.primaryProvider.trim();
    }
  }

  if ('defaultModel' in patch) {
    if (patch.defaultModel === null) {
      delete next.defaultModel;
    } else {
      const dm = normalizeDefaultModelSelection(patch.defaultModel);
      if (!dm) throw new Error('defaultModel must be null or { provider, model }.');
      next.defaultModel = dm;
    }
  }

  if ('defaultReasoningEffort' in patch) {
    if (patch.defaultReasoningEffort === null || patch.defaultReasoningEffort === '') {
      delete next.defaultReasoningEffort;
    } else if (
      typeof patch.defaultReasoningEffort !== 'string' ||
      !LEVEL_ORDER_CONST.includes(patch.defaultReasoningEffort.trim())
    ) {
      throw new Error(`defaultReasoningEffort must be one of: ${LEVEL_ORDER_CONST.join(', ')}`);
    } else {
      next.defaultReasoningEffort = patch.defaultReasoningEffort.trim();
    }
  }

  if ('defaultTimeout' in patch) {
    if (patch.defaultTimeout === null || patch.defaultTimeout === '') {
      delete next.defaultTimeout;
    } else {
      const n = Number(patch.defaultTimeout);
      if (!Number.isFinite(n) || n < MIN_TIMEOUT || n > MAX_TIMEOUT) {
        throw new Error(`defaultTimeout must be between ${MIN_TIMEOUT} and ${MAX_TIMEOUT} seconds.`);
      }
      next.defaultTimeout = Math.round(n);
    }
  }

  if ('defaultPermissionMode' in patch) {
    if (patch.defaultPermissionMode === null || patch.defaultPermissionMode === '') {
      delete next.defaultPermissionMode;
    } else if (!PERMISSION_MODES.includes(patch.defaultPermissionMode)) {
      throw new Error(`defaultPermissionMode must be one of: ${PERMISSION_MODES.join(', ')}`);
    } else {
      next.defaultPermissionMode = patch.defaultPermissionMode;
    }
  }

  if ('syncMcp' in patch) {
    if (patch.syncMcp === null) {
      delete next.syncMcp;
    } else {
      next.syncMcp = parseSyncMcpSpec(patch.syncMcp);
    }
  }

  if ('enableOffice' in patch) {
    if (patch.enableOffice === null) delete next.enableOffice;
    else if (typeof patch.enableOffice !== 'boolean') throw new Error('enableOffice must be a boolean.');
    else next.enableOffice = patch.enableOffice;
  }

  if ('enableFreeSearch' in patch) {
    if (patch.enableFreeSearch === null) delete next.enableFreeSearch;
    else if (typeof patch.enableFreeSearch !== 'boolean') throw new Error('enableFreeSearch must be a boolean.');
    else next.enableFreeSearch = patch.enableFreeSearch;
  }

  mkdirSync(path.dirname(settingsPath), { recursive: true });
  const serialized = JSON.stringify({ ...next, updatedAt: new Date().toISOString() }, null, 2) + '\n';
  writeFileSync(settingsPath, serialized, { encoding: 'utf8', mode: 0o600 });
  return resolveEffectiveSettings(dshHome);
}

export function resetUserSettings(dshHome = getDshHome()) {
  const settingsPath = getSettingsPath(dshHome);
  try {
    rmSync(settingsPath, { force: true });
  } catch {
    /* ignore */
  }
  return resolveEffectiveSettings(dshHome);
}
