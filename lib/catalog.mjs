// DSH profile reader, credential resolver, multi-provider model discovery, and --patch builder.

import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveDshBinOptional, resolveExecutableOnPath } from './dsh-bin.mjs';
import { LEVEL_ORDER_CONST, MEDIA_TAGS_CONST, PRESET_TAGS_CONST } from './constants.mjs';

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_LISTING_BYTES = 4 * 1024 * 1024;
const NON_OPENAI_BUILTIN_PROVIDERS = new Set([
  'anthropic',
  'google',
  'google-vertex',
  'amazon-bedrock',
  'azure',
  'minimax',
  'minimax-cn',
  'openai-codex',
]);

const BUILTIN_DEEPSEEK_MODELS = [
  {
    id: 'deepseek-flash',
    rawId: 'deepseek-flash',
    name: 'DeepSeek-V4.1-Flash',
    contextWindow: 1_048_576,
    maxTokens: 256_000,
    input: ['text', 'image'],
    reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
    defaultEffort: 'high',
    isPreset: false,
    inWebConfig: false,
    isBuiltin: true,
  },
  {
    id: 'deepseek-v4-pro',
    rawId: 'deepseek-v4-pro',
    name: 'DeepSeek-V4-Pro',
    contextWindow: 1_048_576,
    maxTokens: 256_000,
    input: ['text'],
    reasoningEfforts: { off: null, low: 'low', high: 'high', max: 'max' },
    defaultEffort: 'high',
    isPreset: false,
    inWebConfig: false,
    isBuiltin: true,
  },
];

const HOT_RELOAD_PACKAGES = [
  '@deepseek-ai/dsh-hmr',
  '@deepseek-ai/dsh-config-editor',
  '@deepseek-ai/dsh-plugin-manager',
  '@deepseek-ai/dsh-web-app',
];

const SENSITIVE_HEADER_RE =
  /^(authorization|proxy-authorization|cookie|set-cookie)$|api[-_]?key|token|secret|auth|pass|cred|sig/i;

function addSensitiveHeaderSecrets(headerMap, targetSet) {
  if (!headerMap || typeof headerMap !== 'object') return;
  for (const [key, rawVal] of Object.entries(headerMap)) {
    if (!SENSITIVE_HEADER_RE.test(String(key).trim())) continue;
    if (typeof rawVal !== 'string') continue;
    const trimmed = rawVal.trim();
    if (trimmed.length >= 4) targetSet.add(trimmed);
    const bearerMatch = /^Bearer\s+(\S+)$/i.exec(trimmed);
    if (bearerMatch && bearerMatch[1].length >= 4) {
      targetSet.add(bearerMatch[1]);
    }
  }
}

let yamlModulePromise = null;
let cachedYamlBin = null;
const providerCache = new Map(); // cacheKey -> { fetchedAt, rawModels }

const JS_EXPR_TAG = {
  tag: 'tag:yaml.org,2002:js',
  identify: (value) => value !== null && typeof value === 'object' && typeof value.__jsExpr === 'string',
  resolve: (source) => ({ __jsExpr: source }),
  stringify: (item) => JSON.stringify(String(item.value.__jsExpr)),
};

export function clearModelCache() {
  providerCache.clear();
}

async function getYaml() {
  const bin = resolveDshBinOptional();
  if (!yamlModulePromise || cachedYamlBin !== bin) {
    cachedYamlBin = bin;
    yamlModulePromise = (async () => {
      if (bin) {
        try {
          const req = createRequire(bin);
          const resolved = req.resolve('yaml');
          return await import(pathToFileURL(resolved).href);
        } catch {
          /* DSH_BIN may be a mock script without sibling node_modules/yaml */
        }
      }
      if (process.env.DSH_BIN) {
        const saved = process.env.DSH_BIN;
        try {
          delete process.env.DSH_BIN;
          const fallbackBin = resolveDshBinOptional();
          if (fallbackBin && fallbackBin !== bin) {
            const req = createRequire(fallbackBin);
            const resolved = req.resolve('yaml');
            return await import(pathToFileURL(resolved).href);
          }
        } catch {
          /* fall through to JSON-compatible YAML 1.2 fallback */
        } finally {
          process.env.DSH_BIN = saved;
        }
      }
      return {
        parse: (text) => JSON.parse(text),
        stringify: (value) => JSON.stringify(value, null, 2) + '\n',
      };
    })();
  }
  return yamlModulePromise;
}

async function parseYamlWithJs(text) {
  const yaml = await getYaml();
  return yaml.parse(text.replace(/^\uFEFF/, ''), {
    schema: 'core',
    customTags: [JS_EXPR_TAG],
  });
}

export function sanitizeError(msg, secrets = []) {
  let out = msg ? String(msg) : 'unknown error';
  const secretList = Array.isArray(secrets) ? secrets : [secrets];
  for (const s of secretList) {
    if (typeof s === 'string' && s.length >= 4) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1[REDACTED]');
  return out;
}

export async function readCredentialRef(refName, dshHome) {
  if (!refName || typeof refName !== 'string') return null;
  const keyName = refName.trim();
  if (!keyName) return null;
  const credPath = path.join(dshHome, '.credentials.yaml');
  if (existsSync(credPath)) {
    try {
      const content = readFileSync(credPath, 'utf8').replace(/^\uFEFF/, '');
      const yaml = await getYaml();
      const doc = yaml.parse(content, { schema: 'core' });
      const val = doc?.refs?.[keyName];
      if (typeof val === 'string' && val.trim()) return val.trim();
      if (val && typeof val === 'object') {
        const nested = val.value || val.secret;
        if (typeof nested === 'string' && nested.trim()) return nested.trim();
      }
    } catch {
      /* fall through to process.env without exposing credentials */
    }
  }
  const envVal = process.env[keyName];
  return typeof envVal === 'string' && envVal.trim() ? envVal.trim() : null;
}

export async function hasCredentialRef(refName, dshHome) {
  return Boolean(await readCredentialRef(refName, dshHome));
}

export async function hasCredentialRecord(recordKey, dshHome) {
  if (!recordKey || typeof recordKey !== 'string') return false;
  const credPath = path.join(dshHome, '.credentials.yaml');
  if (!existsSync(credPath)) return false;
  try {
    const content = readFileSync(credPath, 'utf8').replace(/^\uFEFF/, '');
    const yaml = await getYaml();
    const doc = yaml.parse(content, { schema: 'core' });
    const records = doc?.records;
    return Boolean(records && typeof records === 'object' && Object.hasOwn(records, recordKey) && records[recordKey]);
  } catch {
    return false;
  }
}

export function resolveBuiltInOfficePlugins() {
  const bin = resolveDshBinOptional();
  if (!bin) return null;
  try {
    const req = createRequire(bin);
    return {
      officeKit: req.resolve('@deepseek-ai/dsh-office-kit'),
      toolOffice: req.resolve('@deepseek-ai/dsh-tool-office'),
      skillOffice: req.resolve('@deepseek-ai/dsh-skill-office'),
    };
  } catch {
    return null;
  }
}

export function resolveBuiltInAutoReview() {
  const bin = resolveDshBinOptional();
  if (!bin) return null;
  try {
    const req = createRequire(bin);
    return req.resolve('@deepseek-ai/dsh-experimental-auto-review');
  } catch {
    return null;
  }
}

export function resolveWebPluginEntry(pkgName, dshHome, webProfile) {
  const dirs = [
    path.join(dshHome, 'profiles', webProfile, 'node_modules', pkgName),
    path.join(dshHome, 'profiles', 'node_modules', pkgName),
  ];
  for (const pkgDir of dirs) {
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;
    try {
      const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8').replace(/^\uFEFF/, ''));
      const mainRel = typeof pkg?.main === 'string' && pkg.main.trim() ? pkg.main.trim() : 'index.js';
      const entry = path.resolve(pkgDir, mainRel);
      if (existsSync(entry)) return entry;
    } catch {
      /* try next */
    }
  }
  return null;
}

export function listAvailableProfiles(dshHome, bridgeProfile) {
  const profilesDir = path.join(dshHome, 'profiles');
  if (!existsSync(profilesDir)) return [];
  try {
    return readdirSync(profilesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== 'node_modules' && d.name !== bridgeProfile && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function findRowState(entries, rowId) {
  let state = null;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (Array.isArray(entry.insert)) {
      const inserted = entry.insert.find((item) => item && typeof item === 'object' && item.id === rowId);
      if (inserted) state = structuredClone(inserted);
    }
    if (entry.id === rowId) {
      state = state ? { ...state, ...structuredClone(entry) } : structuredClone(entry);
    }
  }
  return state;
}

function collectMcpEntries(entries) {
  const ids = new Set();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    if (Array.isArray(entry.insert)) {
      for (const item of entry.insert) {
        if (item && typeof item === 'object' && typeof item.id === 'string' && item.name === '@deepseek-ai/dsh-mcp-client') {
          ids.add(item.id);
        }
      }
    }
    if (typeof entry.id === 'string' && entry.name === '@deepseek-ai/dsh-mcp-client') {
      ids.add(entry.id);
    }
  }

  const results = [];
  for (const id of ids) {
    const row = findRowState(entries, id);
    if (!row || !row.config || typeof row.config !== 'object') continue;
    const cfg = row.config;
    const transport =
      typeof cfg.transport === 'string'
        ? cfg.transport
        : typeof cfg.command === 'string'
          ? 'stdio'
          : typeof cfg.url === 'string'
            ? 'streamable-http'
            : 'unknown';
    const serverName = typeof cfg.serverName === 'string' && cfg.serverName.trim() ? cfg.serverName.trim() : id;
    const disabledInWeb = row.disabled === true;
    let binaryAvailable = false;
    if (transport === 'stdio') {
      binaryAvailable = Boolean(resolveExecutableOnPath(cfg.command));
    } else if (transport === 'streamable-http') {
      binaryAvailable = typeof cfg.url === 'string' && /^https?:\/\//i.test(cfg.url.trim());
    }
    results.push({
      id,
      serverName,
      transport,
      disabledInWeb,
      binaryAvailable,
      entry: {
        id,
        name: row.name || '@deepseek-ai/dsh-mcp-client',
        config: structuredClone(cfg),
      },
    });
  }
  return results;
}

export async function readWebProfileConfig({ dshHome, webProfile, bridgeProfile, effective, log = () => {} }) {
  const candidates = [
    path.join(dshHome, 'profiles', webProfile, 'cordis.patch.yml'),
    path.join(dshHome, 'profiles', bridgeProfile, 'cordis.patch.yml'),
  ];
  let patchPath = null;
  for (const p of candidates) {
    if (existsSync(p)) {
      patchPath = p;
      break;
    }
  }
  const fallbackDefault = { provider: 'deepseek-official', model: 'deepseek-flash' };
  const officeInstalled = resolveBuiltInOfficePlugins();
  const autoReviewEntry = resolveBuiltInAutoReview();
  const officeSuite = effective.enableOffice ? officeInstalled : null;
  const freeSearchInstalledPath = resolveWebPluginEntry('dsh-free-search', dshHome, webProfile);

  const emptyResult = (foundPath = null) => ({
    patchPath: foundPath,
    llmEntry: null,
    llmDeepseekEntry: null,
    llmDeepseekAccountEntry: null,
    defaultModel: fallbackDefault,
    freeSearch: null,
    freeSearchInstalled: Boolean(freeSearchInstalledPath),
    freeSearchEnabledInWeb: false,
    webRowEntry: null,
    mcpCatalog: [],
    selectedMcpEntries: [],
    officeSuite,
    officeInstalled: Boolean(officeInstalled),
    autoReviewEntry,
  });

  if (!patchPath) return emptyResult(null);

  let entries;
  try {
    const parsed = await parseYamlWithJs(readFileSync(patchPath, 'utf8'));
    entries = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    log(`warning: failed to parse ${patchPath}: ${err?.message ?? err}`);
    return emptyResult(patchPath);
  }

  const llmEntry = findRowState(entries, 'llm-pi-ai');
  const llmDeepseekEntry = findRowState(entries, 'llm-deepseek');
  const llmDeepseekAccountEntry = findRowState(entries, 'llm-deepseek-account');
  const defEntry = findRowState(entries, 'agent-default-model');
  const defCfg = defEntry?.config && typeof defEntry.config === 'object' ? defEntry.config : {};
  const defaultModel = {
    provider: typeof defCfg.provider === 'string' && defCfg.provider ? defCfg.provider : fallbackDefault.provider,
    model: typeof defCfg.model === 'string' && defCfg.model ? defCfg.model : fallbackDefault.model,
    ...(typeof defCfg.reasoningEffort === 'string' && defCfg.reasoningEffort ? { reasoningEffort: defCfg.reasoningEffort } : {}),
  };

  const freeRow = findRowState(entries, 'web-search-free');
  const freeSearchEnabledInWeb = Boolean(freeSearchInstalledPath) && freeRow?.disabled !== true;
  const freeSearch =
    effective.enableFreeSearch && freeSearchEnabledInWeb && freeSearchInstalledPath
      ? {
          modulePath: freeSearchInstalledPath,
          config: freeRow?.config && typeof freeRow.config === 'object' ? structuredClone(freeRow.config) : undefined,
        }
      : null;

  const webRowEntry = findRowState(entries, 'web');
  const mcpCatalog = collectMcpEntries(entries);
  const syncSpec = effective.syncMcp;
  const selectedMcpEntries = mcpCatalog
    .filter((m) => {
      if (m.disabledInWeb || !m.binaryAvailable) return false;
      if (syncSpec === '*') return true;
      if (Array.isArray(syncSpec)) return syncSpec.includes(m.id) || syncSpec.includes(m.serverName);
      return false;
    })
    .map((m) => m.entry);

  return {
    patchPath,
    llmEntry,
    llmDeepseekEntry,
    llmDeepseekAccountEntry,
    defaultModel,
    freeSearch,
    freeSearchInstalled: Boolean(freeSearchInstalledPath),
    freeSearchEnabledInWeb,
    webRowEntry,
    mcpCatalog,
    selectedMcpEntries,
    officeSuite,
    officeInstalled: Boolean(officeInstalled),
    autoReviewEntry,
  };
}

function isOpenAiCompatibleProvider(providerId, cfg) {
  if (!cfg || typeof cfg !== 'object') return false;
  if (typeof cfg.baseURL !== 'string' || !/^https?:\/\//i.test(cfg.baseURL.trim())) return false;
  if (typeof cfg.api === 'string' && cfg.api.trim()) {
    return cfg.api === 'openai-completions' || cfg.api === 'openai-responses';
  }
  return !NON_OPENAI_BUILTIN_PROVIDERS.has(providerId);
}

function toConfiguredModelItem(m, providerCfg) {
  const defaultCtx = Number(providerCfg?.defaultContextWindow) > 0 ? Number(providerCfg.defaultContextWindow) : 128_000;
  const defaultMax = Number(providerCfg?.defaultMaxTokens) > 0 ? Number(providerCfg.defaultMaxTokens) : 32_768;
  const defaultInput = Array.isArray(providerCfg?.defaultInput) && providerCfg.defaultInput.length ? providerCfg.defaultInput : ['text'];
  return {
    id: m.id,
    rawId: m.id,
    name: m.name || m.id,
    credits: undefined,
    contextWindow: m.contextWindow || defaultCtx,
    maxTokens: m.maxTokens || defaultMax,
    input: Array.isArray(m.input) && m.input.length ? m.input : defaultInput,
    reasoningEfforts: m.reasoningEfforts === undefined ? undefined : m.reasoningEfforts,
    defaultEffort: undefined,
    isPreset: PRESET_TAGS_CONST.has(m.id),
    inWebConfig: true,
  };
}

function deriveReasoningEfforts(m) {
  if (m.supports_reasoning === false) return false;
  const rawEfforts = Array.isArray(m.reasoning_supported_efforts)
    ? m.reasoning_supported_efforts
    : Array.isArray(m.supported_efforts)
      ? m.supported_efforts
      : [];
  const efforts = [...rawEfforts];
  const def = m.reasoning_default_effort || m.default_effort;
  if (!efforts.length && def) efforts.push(def);
  if (!efforts.length) return undefined;

  const canDisable = m.can_disable_thinking === true || m.only_reasoning === false;
  const levels = new Set();
  if (canDisable) levels.add('off');
  for (const e of efforts) {
    const lv = String(e).trim().toLowerCase();
    if (LEVEL_ORDER_CONST.includes(lv)) levels.add(lv);
  }
  if (!levels.size) return undefined;

  const sorted = [...levels].sort((a, b) => LEVEL_ORDER_CONST.indexOf(a) - LEVEL_ORDER_CONST.indexOf(b));
  if (!sorted.some((lv) => lv !== 'off')) return false;

  const map = {};
  for (const lv of sorted) {
    map[lv] = lv === 'off' ? null : lv;
  }
  return map;
}

function isUsableListedChatModel(m) {
  const rawId = typeof m?.id === 'string' ? m.id.trim() : '';
  if (!rawId) return false;
  if (Array.isArray(m.tags) && m.tags.some((t) => MEDIA_TAGS_CONST.has(t))) return false;
  if (Array.isArray(m.modalities?.output) && m.modalities.output.length > 0 && !m.modalities.output.includes('text')) {
    return false;
  }
  if (Array.isArray(m.output_modalities) && m.output_modalities.length > 0 && !m.output_modalities.includes('text')) {
    return false;
  }
  const type = typeof m.type === 'string' ? m.type.toLowerCase() : '';
  if (type === 'embedding' || type === 'embeddings' || type === 'image' || type === 'audio' || type === 'tts') {
    return false;
  }
  const maxOut = m.max_output_tokens ?? m.max_tokens ?? m.maxTokens ?? m.limit?.output;
  if (maxOut !== undefined && maxOut !== null) {
    const n = Number(maxOut);
    if (Number.isFinite(n) && n <= 0) return false;
  }
  return true;
}

function parsePositiveInt(val) {
  let n = Number.NaN;
  if (typeof val === 'number') {
    n = val;
  } else if (typeof val === 'string' && val.trim()) {
    n = Number(val.trim());
  }
  if (!Number.isFinite(n) || n <= 0) return null;
  const rounded = Math.round(n);
  if (rounded < 1 || !Number.isSafeInteger(rounded)) return null;
  return rounded;
}

export function extractContextWindow(m, defaultCtx = 128_000) {
  const objWin =
    (m.contextWindow && typeof m.contextWindow === 'object' ? m.contextWindow : null) ||
    (m.context_window && typeof m.context_window === 'object' ? m.context_window : null);
  const maxSupported =
    objWin && Array.isArray(objWin.supported)
      ? objWin.supported.map(parsePositiveInt).filter(Boolean).reduce((a, b) => Math.max(a, b), 0) || null
      : null;
  const objDefault = objWin ? parsePositiveInt(objWin.max ?? objWin.limit ?? objWin.default) : null;

  for (const n of [
    parsePositiveInt(m.contextWindow),
    parsePositiveInt(m.context_window),
    parsePositiveInt(m.context_length),
    parsePositiveInt(m.limit?.context),
    maxSupported,
    objDefault,
    parsePositiveInt(m.max_allowed_size),
  ]) {
    if (n !== null) return n;
  }
  return defaultCtx;
}

function extractMaxOutputTokens(m, defaultMax) {
  for (const n of [
    parsePositiveInt(m.maxOutputTokens),
    parsePositiveInt(m.max_output_tokens),
    parsePositiveInt(m.maxTokens),
    parsePositiveInt(m.max_tokens),
    parsePositiveInt(m.limit?.output),
  ]) {
    if (n !== null) return n;
  }
  return defaultMax;
}

function normalizeGatewayModels(rawItems, configuredById, providerCfg) {
  const chatItems = rawItems.filter(isUsableListedChatModel);
  const defaultCtx = Number(providerCfg?.defaultContextWindow) > 0 ? Number(providerCfg.defaultContextWindow) : 128_000;
  const defaultMax = Number(providerCfg?.defaultMaxTokens) > 0 ? Number(providerCfg.defaultMaxTokens) : 32_768;
  const defaultInput = Array.isArray(providerCfg?.defaultInput) && providerCfg.defaultInput.length ? providerCfg.defaultInput : ['text'];

  // Map `prefix:model` -> `model` only when static config explicitly uses the unprefixed name uniquely.
  const suffixCounts = new Map();
  for (const m of chatItems) {
    const rawId = String(m.id).trim();
    const colon = rawId.indexOf(':');
    const suffix = colon > 0 ? rawId.slice(colon + 1) : rawId;
    suffixCounts.set(suffix, (suffixCounts.get(suffix) || 0) + 1);
  }

  return chatItems.map((m) => {
    const rawId = String(m.id).trim();
    const colon = rawId.indexOf(':');
    const suffix = colon > 0 ? rawId.slice(colon + 1) : rawId;
    const useSuffix =
      colon > 0 &&
      !configuredById.has(rawId) &&
      configuredById.has(suffix) &&
      suffixCounts.get(suffix) === 1;
    const id = useSuffix ? suffix : rawId;

    const labelName = String(m.name || m.display_name || m.displayName || id).trim();
    const credits = typeof m.credits === 'string' ? m.credits.trim() : '';
    const displayName = credits ? `${labelName} · ${credits}` : labelName;

    const rawInput = Array.isArray(m.modalities?.input)
      ? m.modalities.input.filter((x) => x === 'text' || x === 'image')
      : m.supports_images
        ? ['text', 'image']
        : defaultInput;
    const input = rawInput.length ? rawInput : ['text'];

    const contextWindow = extractContextWindow(m, defaultCtx);
    const maxTokens = extractMaxOutputTokens(m, defaultMax);
    const reasoningEfforts = deriveReasoningEfforts(m);
    const defaultEffort = m.reasoning_default_effort || m.default_effort || undefined;

    return {
      id,
      rawId,
      name: displayName,
      credits: credits || undefined,
      contextWindow,
      maxTokens,
      input,
      reasoningEfforts,
      defaultEffort,
      isPreset: PRESET_TAGS_CONST.has(id) || (Array.isArray(m.tags) && m.tags.includes('preset')),
    };
  });
}

function mergeConfiguredFields(rawModels, configuredById, providerCfg) {
  const out = [];
  const seen = new Set();
  for (const m of rawModels) {
    const cfg = configuredById.get(m.id);
    seen.add(m.id);
    out.push({
      ...m,
      name: cfg?.name || m.name,
      contextWindow: cfg?.contextWindow ?? m.contextWindow,
      maxTokens: cfg?.maxTokens ?? m.maxTokens,
      input: Array.isArray(cfg?.input) && cfg.input.length ? cfg.input : m.input,
      reasoningEfforts: cfg?.reasoningEfforts !== undefined ? cfg.reasoningEfforts : m.reasoningEfforts,
      inWebConfig: Boolean(cfg),
    });
  }
  for (const [id, cfg] of configuredById.entries()) {
    if (seen.has(id)) continue;
    out.push(toConfiguredModelItem(cfg, providerCfg));
  }
  return out;
}

async function readBoundedText(resp, url) {
  const declared = Number(resp.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > MAX_LISTING_BYTES) {
    await resp.body?.cancel();
    throw new Error(`${url} exceeded ${MAX_LISTING_BYTES} byte limit`);
  }
  if (!resp.body) return '';
  const reader = resp.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_LISTING_BYTES) {
        throw new Error(`${url} exceeded ${MAX_LISTING_BYTES} byte limit`);
      }
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

function extractListingRows(json) {
  if (Array.isArray(json?.data)) return json.data;
  if (json?.models && typeof json.models === 'object' && !Array.isArray(json.models)) {
    return Object.entries(json.models)
      .filter(([, raw]) => raw && typeof raw === 'object' && !Array.isArray(raw))
      .map(([key, raw]) => ({ ...raw, id: typeof raw.id === 'string' && raw.id ? raw.id : key }));
  }
  return null;
}

async function resolveOnePiAiProvider(providerId, providerCfg, { dshHome, refresh }) {
  const displayName = typeof providerCfg?.displayName === 'string' && providerCfg.displayName.trim()
    ? providerCfg.displayName.trim()
    : providerId;
  const api = typeof providerCfg?.api === 'string' && providerCfg.api.trim() ? providerCfg.api.trim() : undefined;
  const baseURL = typeof providerCfg?.baseURL === 'string' && providerCfg.baseURL.trim()
    ? providerCfg.baseURL.trim().replace(/\/+$/, '')
    : null;
  const apiKeyEnv = typeof providerCfg?.apiKeyEnv === 'string' && providerCfg.apiKeyEnv.trim()
    ? providerCfg.apiKeyEnv.trim()
    : null;

  const configuredModels = Array.isArray(providerCfg?.models) ? providerCfg.models : [];
  const configuredById = new Map();
  for (const entry of configuredModels) {
    if (entry && typeof entry.id === 'string' && entry.id) configuredById.set(entry.id, entry);
  }
  const staticModels = configuredModels
    .filter((m) => m && typeof m.id === 'string' && m.id)
    .map((m) => toConfiguredModelItem(m, providerCfg));

  const headerMap = providerCfg?.headers && typeof providerCfg.headers === 'object' ? providerCfg.headers : {};
  const hasExplicitAuthHeader = Object.keys(headerMap).some((h) => h.toLowerCase() === 'authorization');
  const hasKey = apiKeyEnv ? await hasCredentialRef(apiKeyEnv, dshHome) : false;
  const hasCredential = Boolean(hasKey || hasExplicitAuthHeader);
  const openAiCompatible = isOpenAiCompatibleProvider(providerId, providerCfg);

  if (!openAiCompatible) {
    return {
      id: providerId,
      displayName,
      api: api || null,
      baseURL,
      apiKeyEnv,
      hasCredential,
      openAiCompatible: false,
      delegatesToCatalog: configuredModels.length === 0,
      source: 'web-profile-static',
      cached: false,
      models: staticModels,
    };
  }

  const cacheKey = `${providerId}|${baseURL}|${apiKeyEnv || ''}`;
  const cachedEntry = providerCache.get(cacheKey);
  if (!refresh && cachedEntry && Date.now() - cachedEntry.fetchedAt < CACHE_TTL_MS) {
    const normalized = normalizeGatewayModels(cachedEntry.rawItems, configuredById, providerCfg);
    return {
      id: providerId,
      displayName,
      api: api || 'openai-completions',
      baseURL,
      apiKeyEnv,
      hasCredential,
      openAiCompatible: true,
      delegatesToCatalog: false,
      source: 'live',
      cached: true,
      models: mergeConfiguredFields(normalized, configuredById, providerCfg),
    };
  }

  const apiKey = apiKeyEnv ? await readCredentialRef(apiKeyEnv, dshHome) : null;
  if (apiKeyEnv && !apiKey && !hasExplicitAuthHeader) {
    return {
      id: providerId,
      displayName,
      api: api || 'openai-completions',
      baseURL,
      apiKeyEnv,
      hasCredential: false,
      openAiCompatible: true,
      delegatesToCatalog: false,
      source: 'web-profile-fallback',
      cached: false,
      fallbackReason: `Missing credential ref "${apiKeyEnv}"`,
      models: staticModels,
    };
  }

  const secretSet = new Set();
  if (typeof apiKey === 'string' && apiKey.length >= 4) secretSet.add(apiKey);
  addSensitiveHeaderSecrets(headerMap, secretSet);
  const secretsToRedact = [...secretSet];
  const url = `${baseURL}/models`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let resp;
    let text;
    try {
      const headers = new Headers();
      for (const [k, v] of Object.entries(headerMap)) {
        if (typeof v === 'string') headers.set(k, v);
      }
      headers.set('accept', 'application/json');
      if (apiKey) headers.set('authorization', `Bearer ${apiKey}`);
      resp = await fetch(url, { headers, signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} ${resp.statusText || ''}`.trim());
      }
      text = await readBoundedText(resp, url);
    } finally {
      clearTimeout(timer);
    }
    const json = JSON.parse(text);
    const rawItems = extractListingRows(json);
    if (!rawItems) throw new Error('unexpected /models response format (missing data array)');
    const normalized = normalizeGatewayModels(rawItems, configuredById, providerCfg);
    if (!normalized.length) throw new Error('/models returned no usable chat models');

    providerCache.set(cacheKey, { fetchedAt: Date.now(), rawItems });
    return {
      id: providerId,
      displayName,
      api: api || 'openai-completions',
      baseURL,
      apiKeyEnv,
      hasCredential: Boolean(apiKey || hasExplicitAuthHeader),
      openAiCompatible: true,
      delegatesToCatalog: false,
      source: 'live',
      cached: false,
      models: mergeConfiguredFields(normalized, configuredById, providerCfg),
    };
  } catch (err) {
    return {
      id: providerId,
      displayName,
      api: api || 'openai-completions',
      baseURL,
      apiKeyEnv,
      hasCredential: Boolean(apiKey || hasExplicitAuthHeader),
      openAiCompatible: true,
      delegatesToCatalog: false,
      source: 'web-profile-fallback',
      cached: false,
      fallbackReason: sanitizeError(err?.message ?? String(err), secretsToRedact),
      models: staticModels,
    };
  }
}

async function buildDeepSeekOfficialProvider(web, dshHome) {
  const cfg = web.llmDeepseekEntry?.config && typeof web.llmDeepseekEntry.config === 'object' ? web.llmDeepseekEntry.config : {};
  const apiKeyEnv = typeof cfg.apiKeyEnv === 'string' && cfg.apiKeyEnv.trim() ? cfg.apiKeyEnv.trim() : 'DEEPSEEK_API_KEY';
  const baseURL = typeof cfg.baseURL === 'string' && cfg.baseURL.trim() ? cfg.baseURL.trim() : 'https://api.deepseek.com/anthropic';
  const thinkingDisabled = cfg.thinking === 'disabled';
  const hasCredential = await hasCredentialRef(apiKeyEnv, dshHome);

  const rawModels = Array.isArray(cfg.models) && cfg.models.length
    ? cfg.models.filter((m) => m && typeof m.id === 'string' && m.id).map((m) => ({
        id: m.id,
        rawId: m.id,
        name: m.name || m.id,
        contextWindow: m.contextWindow || 1_048_576,
        maxTokens: m.maxTokens || cfg.maxTokens || 256_000,
        input: Array.isArray(m.inputModalities) && m.inputModalities.length ? m.inputModalities : ['text'],
        reasoningEfforts: thinkingDisabled ? false : { off: null, low: 'low', high: 'high', max: 'max' },
        defaultEffort: thinkingDisabled ? undefined : (cfg.reasoningEffort || 'high'),
        isPreset: false,
        inWebConfig: true,
        isBuiltin: true,
      }))
    : BUILTIN_DEEPSEEK_MODELS.map((m) => ({
        ...m,
        reasoningEfforts: thinkingDisabled ? false : m.reasoningEfforts,
        defaultEffort: thinkingDisabled ? undefined : (cfg.reasoningEffort || m.defaultEffort),
      }));

  return {
    id: 'deepseek-official',
    displayName: 'DeepSeek API',
    api: 'anthropic-messages',
    baseURL,
    apiKeyEnv,
    hasCredential,
    openAiCompatible: false,
    delegatesToCatalog: false,
    source: 'builtin',
    cached: false,
    models: rawModels,
  };
}

function buildDeepSeekAccountProvider(web, hasAccountGrant = false) {
  const cfg = web.llmDeepseekAccountEntry?.config && typeof web.llmDeepseekAccountEntry.config === 'object'
    ? web.llmDeepseekAccountEntry.config
    : {};
  const thinkingDisabled = cfg.thinking === 'disabled';
  return {
    id: 'deepseek-account',
    displayName: 'DeepSeek Account',
    api: 'anthropic-messages',
    baseURL: null,
    apiKeyEnv: null,
    hasCredential: Boolean(hasAccountGrant || web.defaultModel.provider === 'deepseek-account'),
    openAiCompatible: false,
    delegatesToCatalog: false,
    source: 'builtin',
    cached: false,
    models: BUILTIN_DEEPSEEK_MODELS.map((m) => ({
      ...m,
      reasoningEfforts: thinkingDisabled ? false : m.reasoningEfforts,
      defaultEffort: thinkingDisabled ? undefined : (cfg.reasoningEffort || m.defaultEffort),
    })),
  };
}

export async function resolveCatalog({ dshHome, webProfile, bridgeProfile, effective, refresh = false, log = () => {} }) {
  const web = await readWebProfileConfig({ dshHome, webProfile, bridgeProfile, effective, log });
  const rawProviders = web.llmEntry?.config?.providers && typeof web.llmEntry.config.providers === 'object'
    ? web.llmEntry.config.providers
    : {};

  const piAiEntries = Object.entries(rawProviders).filter(([id]) => id && id !== 'deepseek-official' && id !== 'deepseek-account');
  const resolvedPiAi = await Promise.all(
    piAiEntries.map(([id, cfg]) => resolveOnePiAiProvider(id, cfg, { dshHome, refresh }))
  );

  const providerMap = new Map();
  for (const p of resolvedPiAi) providerMap.set(p.id, p);

  const official = await buildDeepSeekOfficialProvider(web, dshHome);
  providerMap.set('deepseek-official', official);

  const hasAccountGrant = await hasCredentialRecord('deepseek-account-platform/default', dshHome);
  if (
    hasAccountGrant ||
    web.defaultModel.provider === 'deepseek-account' ||
    effective.primaryProvider === 'deepseek-account' ||
    effective.defaultModel?.provider === 'deepseek-account' ||
    web.llmDeepseekAccountEntry
  ) {
    providerMap.set('deepseek-account', buildDeepSeekAccountProvider(web, hasAccountGrant));
  }

  const webDefaultModel = web.defaultModel;
  const effectiveDefaultModel = effective.defaultModel
    ? {
        provider: effective.defaultModel.provider,
        model: effective.defaultModel.model,
        ...(effective.defaultReasoningEffort ? { reasoningEffort: effective.defaultReasoningEffort } : {}),
      }
    : effective.defaultReasoningEffort
      ? { ...webDefaultModel, reasoningEffort: effective.defaultReasoningEffort }
      : webDefaultModel;

  const primaryProvider =
    effective.primaryProvider && providerMap.has(effective.primaryProvider)
      ? effective.primaryProvider
      : providerMap.has(effectiveDefaultModel.provider)
        ? effectiveDefaultModel.provider
        : providerMap.has(webDefaultModel.provider)
          ? webDefaultModel.provider
          : 'deepseek-official';

  // Order: primaryProvider first, then effective default provider, then web default provider, then remaining llm-pi-ai providers, then deepseek-official/account.
  const orderedIds = [];
  const pushId = (id) => {
    if (id && providerMap.has(id) && !orderedIds.includes(id)) orderedIds.push(id);
  };
  pushId(primaryProvider);
  pushId(effectiveDefaultModel.provider);
  pushId(webDefaultModel.provider);
  for (const [id] of piAiEntries) pushId(id);
  pushId('deepseek-official');
  pushId('deepseek-account');

  const providers = orderedIds.map((id) => providerMap.get(id));

  return {
    ...web,
    webDefaultModel,
    defaultModel: effectiveDefaultModel,
    webProfile,
    primaryProvider,
    providers,
    providerMap,
  };
}

export function validateEffortForModel(modelId, requested, reasoningEfforts) {
  const effort = String(requested);
  if (reasoningEfforts === false) {
    throw new Error(`Model "${modelId}" does not support reasoning_effort.`);
  }
  if (reasoningEfforts && typeof reasoningEfforts === 'object') {
    const allowed = Object.keys(reasoningEfforts);
    if (!allowed.includes(effort)) {
      throw new Error(`Unsupported reasoning_effort "${effort}" for model "${modelId}". Supported: ${allowed.join(', ')}`);
    }
  }
  return effort;
}

function defaultEffortForModel(match, defaultModel, providerId) {
  if (match.reasoningEfforts === false) return undefined;
  if (defaultModel.provider === providerId && defaultModel.model === match.id && defaultModel.reasoningEffort) {
    if (
      !match.reasoningEfforts ||
      (typeof match.reasoningEfforts === 'object' && Object.keys(match.reasoningEfforts).includes(defaultModel.reasoningEffort))
    ) {
      return defaultModel.reasoningEffort;
    }
  }
  if (match.reasoningEfforts && typeof match.reasoningEfforts === 'object') {
    const keys = Object.keys(match.reasoningEfforts);
    if (match.defaultEffort && keys.includes(match.defaultEffort)) return match.defaultEffort;
    if (keys.includes('high')) return 'high';
    return keys.find((k) => k !== 'off');
  }
  return undefined;
}

function findModelInProvider(providerObj, query) {
  if (!providerObj) return null;
  return providerObj.models.find((m) => m.id === query || m.rawId === query) || null;
}

export async function resolveSelection(args, initialCatalog, ctx) {
  let catalog = initialCatalog;
  if (args.model === undefined) {
    const def = catalog.defaultModel;
    const providerObj = catalog.providerMap.get(def.provider);
    const configured = findModelInProvider(providerObj, def.model);
    let effort = def.reasoningEffort;
    if (args.reasoning_effort !== undefined) {
      effort = validateEffortForModel(def.model, args.reasoning_effort, configured?.reasoningEfforts);
    } else if (configured) {
      if (configured.reasoningEfforts === false) {
        effort = undefined;
      } else if (effort && configured.reasoningEfforts && typeof configured.reasoningEfforts === 'object') {
        if (!Object.keys(configured.reasoningEfforts).includes(effort)) {
          effort = defaultEffortForModel(configured, def, def.provider);
        }
      } else if (effort === undefined) {
        effort = defaultEffortForModel(configured, def, def.provider);
      }
    }
    return { catalog, provider: def.provider, model: def.model, reasoningEffort: effort };
  }

  const rawQuery = String(args.model).trim();
  const slashIdx = rawQuery.indexOf('/');
  const maybePrefix = slashIdx > 0 ? rawQuery.slice(0, slashIdx) : null;
  const knownProviderIds = new Set(catalog.providerMap.keys());
  if (ctx.effective.primaryProvider) knownProviderIds.add(ctx.effective.primaryProvider);

  // Explicit `provider/model` when prefix names a known provider.
  if (maybePrefix && knownProviderIds.has(maybePrefix)) {
    const providerId = maybePrefix;
    const modelQuery = rawQuery.slice(slashIdx + 1);
    if (!modelQuery) throw new Error(`Missing model name after "${providerId}/".`);

    let providerObj = catalog.providerMap.get(providerId);
    let match = findModelInProvider(providerObj, modelQuery);
    if (!match && providerObj?.openAiCompatible && !providerObj.fallbackReason) {
      catalog = await resolveCatalog({ ...ctx, refresh: true });
      providerObj = catalog.providerMap.get(providerId);
      match = findModelInProvider(providerObj, modelQuery);
    }

    // Catalog-backed pi-ai providers (without explicit `models` list in cordis.patch.yml) pass through directly.
    if (!match && providerObj?.delegatesToCatalog) {
      const effort = args.reasoning_effort !== undefined ? String(args.reasoning_effort) : undefined;
      return { catalog, provider: providerId, model: modelQuery, reasoningEffort: effort };
    }

    if (!match) {
      const available = providerObj?.models.map((m) => m.id).join(', ') || '(none)';
      throw new Error(
        `Unknown model "${modelQuery}" for provider "${providerId}". Available models (${providerObj?.source ?? 'none'}): ${available}`
      );
    }
    const effort =
      args.reasoning_effort !== undefined
        ? validateEffortForModel(match.id, args.reasoning_effort, match.reasoningEfforts)
        : defaultEffortForModel(match, catalog.defaultModel, providerId);
    return { catalog, provider: providerId, model: match.id, reasoningEffort: effort };
  }

  // Bare model id: try primary provider first (refreshing once if live-capable), then search across all providers.
  const primary = catalog.providerMap.get(catalog.primaryProvider);
  let primaryMatch = findModelInProvider(primary, rawQuery);
  if (!primaryMatch && primary?.openAiCompatible && !primary.fallbackReason) {
    catalog = await resolveCatalog({ ...ctx, refresh: true });
    primaryMatch = findModelInProvider(catalog.providerMap.get(catalog.primaryProvider), rawQuery);
  }
  if (primaryMatch) {
    const pid = catalog.primaryProvider;
    const effort =
      args.reasoning_effort !== undefined
        ? validateEffortForModel(primaryMatch.id, args.reasoning_effort, primaryMatch.reasoningEfforts)
        : defaultEffortForModel(primaryMatch, catalog.defaultModel, pid);
    return { catalog, provider: pid, model: primaryMatch.id, reasoningEffort: effort };
  }

  const hits = [];
  for (const p of catalog.providers) {
    if (p.id === catalog.primaryProvider) continue;
    const m = findModelInProvider(p, rawQuery);
    if (m) hits.push({ provider: p, match: m });
  }
  if (hits.length === 1) {
    const { provider: p, match } = hits[0];
    const effort =
      args.reasoning_effort !== undefined
        ? validateEffortForModel(match.id, args.reasoning_effort, match.reasoningEfforts)
        : defaultEffortForModel(match, catalog.defaultModel, p.id);
    return { catalog, provider: p.id, model: match.id, reasoningEffort: effort };
  }
  if (hits.length > 1) {
    const disambig = hits.map((h) => `${h.provider.id}/${h.match.id}`).join(', ');
    throw new Error(`Model "${rawQuery}" exists in multiple providers. Specify one explicitly: ${disambig}`);
  }

  const available = catalog.providers
    .map((p) => `${p.id}: [${p.models.map((m) => m.id).join(', ') || (p.delegatesToCatalog ? 'pi-ai catalog' : 'none')}]`)
    .join('; ');
  throw new Error(`Unknown model "${rawQuery}". Available models: ${available}`);
}

function defaultDshHome(dshHome) {
  return dshHome || process.env.DSH_HOME || path.join(homedir(), '.dsh');
}

export function getBridgeTmpDir(dshHome) {
  return path.join(defaultDshHome(dshHome), '.agy-bridge-tmp');
}

export function ensureBridgeTmpDir(dshHome) {
  const dir = getBridgeTmpDir(dshHome);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    /* ignore EPERM/ENOSYS on Windows or restricted filesystems */
  }
  return dir;
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    if (err?.code === 'ESRCH') return false;
    return true;
  }
}

export function cleanupStaleTempPatches(dshHome, log = () => {}) {
  const dir = getBridgeTmpDir(dshHome);
  if (!existsSync(dir)) return 0;
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    const match = /^dsh-bridge-patch-(\d+)-.+\.yml$/.exec(name);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
    if (!isPidAlive(pid)) {
      try {
        rmSync(path.join(dir, name), { force: true });
        removed += 1;
      } catch {
        /* ignore */
      }
    }
  }
  if (removed > 0) {
    log(`cleaned up ${removed} stale temp patch file(s) in ${dir}`);
  }
  return removed;
}

export function profileAllowsEarlyPatchCleanup(dshHome, bridgeProfile) {
  if (!dshHome || !bridgeProfile) return false;
  const profileDir = path.join(dshHome, 'profiles', bridgeProfile);
  const pkgPath = path.join(profileDir, 'package.json');
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return false;
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return false;
  if (pkg?.dsh?.profile?.patchReload === 'live') return false;

  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const deps = pkg[field];
    if (deps && typeof deps === 'object') {
      for (const hotPkg of HOT_RELOAD_PACKAGES) {
        if (Object.hasOwn(deps, hotPkg)) return false;
      }
    }
  }
  const bundles = pkg?.dsh?.profile?.bundles;
  if (Array.isArray(bundles)) {
    for (const hotPkg of HOT_RELOAD_PACKAGES) {
      if (bundles.includes(hotPkg)) return false;
    }
  }

  const patchPath = path.join(profileDir, 'cordis.patch.yml');
  if (existsSync(patchPath)) {
    try {
      const patchText = readFileSync(patchPath, 'utf8');
      for (const hotPkg of HOT_RELOAD_PACKAGES) {
        if (patchText.includes(hotPkg)) return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export async function writeTempPatch(catalog, options, dshHome) {
  const safeCatalog = catalog && typeof catalog === 'object' ? catalog : {};
  const resolvedDshHome = defaultDshHome(dshHome);
  const patches = [];

  if (safeCatalog.llmEntry) {
    const llmClone = structuredClone(safeCatalog.llmEntry);
    llmClone.config = llmClone.config || {};
    llmClone.config.providers = llmClone.config.providers || {};
    for (const p of safeCatalog.providers || []) {
      if (p.openAiCompatible && p.source === 'live' && llmClone.config.providers[p.id]) {
        llmClone.config.providers[p.id].models = p.models.map((m) => ({
          id: m.id,
          name: m.name,
          contextWindow: m.contextWindow,
          maxTokens: m.maxTokens,
          input: m.input,
          ...(m.reasoningEfforts !== undefined ? { reasoningEfforts: m.reasoningEfforts } : {}),
        }));
      }
    }
    patches.push(llmClone);
  }

  if (safeCatalog.llmDeepseekEntry) {
    patches.push(structuredClone(safeCatalog.llmDeepseekEntry));
  }
  if (safeCatalog.llmDeepseekAccountEntry) {
    patches.push(structuredClone(safeCatalog.llmDeepseekAccountEntry));
  }

  patches.push({
    id: 'agent-default-model',
    name: '@deepseek-ai/dsh-agent-default-model',
    config: {
      provider: options.provider,
      model: options.model,
      ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    },
  });

  const extraInserts = [];
  if (safeCatalog.freeSearch) {
    extraInserts.push({
      id: 'web-search-free',
      name: safeCatalog.freeSearch.modulePath,
      ...(safeCatalog.freeSearch.config ? { config: safeCatalog.freeSearch.config } : {}),
    });
  }
  if (safeCatalog.officeSuite) {
    extraInserts.push(
      {
        id: 'office-kit',
        name: safeCatalog.officeSuite.officeKit,
        config: { outputDirectory: path.join(resolvedDshHome, 'office-kit', 'outputs') },
      },
      {
        id: 'tool-office',
        name: safeCatalog.officeSuite.toolOffice,
      },
      {
        id: 'skill-office',
        name: safeCatalog.officeSuite.skillOffice,
        config: { pythonEnvironment: 'user' },
      }
    );
  }
  for (const mcpEntry of safeCatalog.selectedMcpEntries || []) {
    extraInserts.push(mcpEntry);
  }
  if (safeCatalog.autoReviewEntry) {
    extraInserts.push({
      id: 'auto-review',
      name: safeCatalog.autoReviewEntry,
    });
  }

  if (extraInserts.length) {
    patches.push({ insert: extraInserts });
  }

  if (safeCatalog.freeSearch) {
    const rawWebCfg = safeCatalog.webRowEntry?.config;
    if (rawWebCfg && typeof rawWebCfg === 'object') {
      const webCfg = structuredClone(rawWebCfg);
      if (webCfg.searchProvider === 'searxng') delete webCfg.searchProvider;
      if (Object.keys(webCfg).length) {
        patches.push({
          id: 'web',
          name: '@deepseek-ai/dsh-web',
          config: webCfg,
        });
      }
    }
  }

  const yaml = await getYaml();
  const content = yaml.stringify(patches, {
    schema: 'core',
    customTags: [JS_EXPR_TAG],
    singleQuote: true,
    aliasDuplicateObjects: false,
    lineWidth: 120,
  });

  const tmpDir = ensureBridgeTmpDir(resolvedDshHome);
  const file = path.join(tmpDir, `dsh-bridge-patch-${process.pid}-${randomUUID()}.yml`);
  writeFileSync(file, content, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* ignore EPERM/ENOSYS on Windows or restricted filesystems */
  }
  return file;
}

export async function collectCatalogSecrets(catalog, dshHome) {
  const secrets = new Set();
  for (const p of catalog?.providers || []) {
    if (p.apiKeyEnv) {
      const val = await readCredentialRef(p.apiKeyEnv, dshHome);
      if (val && val.length >= 4) secrets.add(val);
    }
  }
  const rawProviders = catalog?.llmEntry?.config?.providers;
  if (rawProviders && typeof rawProviders === 'object') {
    for (const cfg of Object.values(rawProviders)) {
      addSensitiveHeaderSecrets(cfg?.headers, secrets);
    }
  }
  return [...secrets];
}
