import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { SessionsController, type SettingsCatalogBridge } from './sessions.js';

type Lang = 'en' | 'zh';

interface ModelSelection {
  provider: string;
  model: string;
}

interface ModelInfo {
  id: string;
  displayName?: string;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
  isDefault?: boolean;
  isWebDefault?: boolean;
  reasoningEfforts?: string[] | null;
  defaultEffort?: string | null;
}

interface ProviderInfo {
  id: string;
  displayName: string;
  api: string | null;
  hasBaseUrl: boolean;
  hasCredential: boolean;
  apiKeyEnv: string | null;
  source: string;
  fallbackReason?: string;
  models: ModelInfo[];
}

interface McpItem {
  id: string;
  serverName: string;
  transport: string;
  disabledInWeb: boolean;
  binaryAvailable: boolean;
}

interface SnapshotLimits {
  minTimeout?: number;
  defaultTimeout?: number;
  maxTimeout?: number;
  hardMaxTimeout?: number;
  startupTimeout?: number;
  idleTimeout?: number;
  highEffortMinIdleTimeout?: number;
  maxConcurrent?: number;
}

interface ResolvedLimits {
  minTimeout: number;
  defaultTimeout: number;
  maxTimeout: number;
  hardMaxTimeout: number;
  startupTimeout: number;
  idleTimeout: number;
  highEffortMinIdleTimeout: number;
  maxConcurrent: number;
}

interface McpConfigStatus {
  found?: boolean;
  path?: string | null;
  location?: string | null;
  serverKey?: string | null;
  configuredTimeout?: number | null;
  agyTimeout?: number | null;
  requiredTimeout?: number | null;
  aligned?: boolean;
  unlimited?: boolean;
  backgroundConfigured?: boolean;
  dshRunBackground?: string | null;
  warning?: string | null;
}

interface NormalizedMcpStatus {
  found: boolean;
  path: string | null;
  serverKey: string | null;
  configuredTimeout: number | null;
  requiredTimeout: number | null;
  aligned: boolean;
  unlimited: boolean;
  backgroundConfigured: boolean;
  dshRunBackground: string | null;
  warning: string | null;
}

interface Snapshot {
  serverVersion: string;
  serverPid?: number;
  activeRunCount?: number;
  defaultCwd?: string;
  dshBinFound: boolean;
  dshBinPath: string | null;
  bridgeProfileReady: boolean;
  bridgeProfileName: string;
  webProfile: string;
  availableProfiles: string[];
  webPatchFound: boolean;
  settingsPath: string;
  effective: {
    webProfile: string;
    primaryProvider: string | null;
    defaultModel: ModelSelection | null;
    defaultReasoningEffort: string | null;
    defaultTimeout: number;
    effectiveMaxTimeout?: number;
    startupTimeout?: number;
    idleTimeout?: number;
    maxConcurrent?: number;
    defaultPermissionMode: 'read-only' | 'workspace-write' | 'auto' | 'danger-full-access';
    syncMcp: string[] | '*';
    enableOffice: boolean;
    enableFreeSearch: boolean;
  };
  limits?: SnapshotLimits;
  webDefaultModel: {
    provider: string;
    model: string;
    reasoningEffort?: string;
  };
  defaultModel: {
    provider: string;
    model: string;
    reasoningEffort?: string;
  };
  providers: ProviderInfo[];
  capabilities: {
    officeInstalled: boolean;
    freeSearchInstalled: boolean;
    freeSearchEnabledInWeb: boolean;
    autoReviewInstalled: boolean;
  };
  mcpServers: McpItem[];
  mcpConfigStatus?: McpConfigStatus;
}

const ALL_EFFORT_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const DEFAULT_LIMITS: ResolvedLimits = {
  minTimeout: 10,
  defaultTimeout: 1800,
  maxTimeout: 3600,
  hardMaxTimeout: 7200,
  startupTimeout: 180,
  idleTimeout: 1200,
  highEffortMinIdleTimeout: 1800,
  maxConcurrent: 3,
};

const I18N = {
  en: {
    subtitle: 'Configure how Antigravity runs DeepSeek Harness (DSH) and discovers models.',
    refresh: 'Refresh',
    refreshTitle: 'Test & refresh model catalog and environment status',
    langBtn: '中文',
    healthHeading: 'Environment Status',
    modelHeading: 'Model & Provider',
    defaultModelLabel: 'Default model for dsh_run',
    defaultModelHint: 'Used when dsh_run omits model. Does not change your DSH web profile settings.',
    autoModelTitle: 'Auto — Follow DSH source profile default',
    searchPlaceholder: 'Search models or providers...',
    noModelMatches: 'No matching models found.',
    effortLabel: 'Default reasoning effort',
    effortHint: 'Applied when dsh_run omits reasoning_effort.',
    effortAuto: 'Auto (follow model / DSH default)',
    effortUnsupported: 'Reasoning effort not supported by this model',
    advancedSummary: 'Advanced: Source profile, bare-name provider & diagnostics',
    webProfileLabel: 'Source DSH profile',
    webProfileHint: 'Reads providers, default model, and MCP servers from this DSH profile (default: web).',
    webProfileErr: 'Enter a valid profile folder name without slashes or "..".',
    primaryLabel: 'Primary query provider (bare names)',
    primaryHint: 'Searched first when a task passes a bare model name without provider/.',
    primaryAuto: 'Auto (follow active default model provider)',
    modelsCaption: 'Configured and built-in model providers available to DSH',
    colProvider: 'Provider',
    colSource: 'Source',
    colCred: 'Credential',
    colCount: 'Models',
    permHeading: 'Execution & Permission Defaults',
    timeoutLabel: 'Default run timeout (seconds)',
    permLegend: 'Permission level used when dsh_run omits permission_mode',
    capHeading: 'Capabilities & MCP Sync',
    capEmpty: 'No optional DSH extensions or MCP servers detected in the source profile.',
    officeLabel: 'Mount built-in Office suite',
    freeSearchLabel: 'Mount dsh-free-search',
    syncAllLabel: 'Sync all enabled MCP servers from source profile',
    syncAllHint: 'When off, choose individual MCP servers below.',
    mcpLegend: 'Select MCP servers to forward into headless DSH runs',
    saveBtn: 'Save Settings',
    savingBtn: 'Saving…',
    resetBtn: 'Reset to Defaults',
    savedOk: 'Settings saved. Changes take effect on the next dsh_list_models or dsh_run call.',
    resetOk: 'Settings reset to environment defaults.',
    refreshedOk: 'Model catalog and environment status refreshed.',
    dshCli: 'DSH Launcher',
    bridgeProfile: 'Bridge Profile',
    sourceProfile: 'Source Profile',
    defaultModelStat: 'Active Default Model',
    hostTimeoutStat: 'Host MCP Timeout',
    hostTimeoutUnlimited: 'Unlimited (-1)',
    hostTimeoutUnset: 'Host default',
    hostTimeoutCappedSub: 'timeoutSeconds (capped)',
    hostBackgroundStat: 'dsh_run Background',
    hostBackgroundAlways: 'Always (Native)',
    hostBackgroundOff: 'Not enabled',
    notDetected: 'Not detected',
    guardrailsTitle: 'Guardrails:',
    guardrailsAria: 'Active runtime guardrails',
    guardrailStartup: 'Startup',
    guardrailIdle: 'Idle',
    guardrailConcurrent: 'Max concurrent',
    off: 'Off',
    found: 'Ready',
    missing: 'Missing',
    credOk: 'Configured',
    credMissing: 'Missing',
    credOptional: 'Not required / ambient',
    disabledInWeb: 'Disabled in source profile',
    binMissing: 'Binary or URL missing',
    readyInWeb: 'Enabled',
    installed: 'Installed',
    notInstalled: 'Not installed in DSH',
    enabledInWeb: 'Installed & enabled',
    notInWeb: 'Installed in source profile (currently disabled)',
    permOptions: {
      'read-only': { title: 'read-only (Recommended default)', desc: 'Read files under cwd only; cannot modify files.' },
      'workspace-write': { title: 'workspace-write', desc: 'Can edit files under cwd inside the sandbox.' },
      auto: { title: 'auto (Caution: AI-reviewed full access)', desc: 'LLM Auto Review checks each tool call before unsandboxed execution.' },
      'danger-full-access': { title: 'danger-full-access (High risk)', desc: 'Unfiltered full host access without sandbox or Auto Review.' },
    },
  },
  zh: {
    subtitle: '可视化调整 Antigravity 调用 DeepSeek Harness (DSH) 的默认模型、权限与同步插件。',
    refresh: '刷新',
    refreshTitle: '刷新检测模型与运行环境状态',
    langBtn: 'EN',
    healthHeading: '运行环境状态',
    modelHeading: '默认模型与渠道',
    defaultModelLabel: 'dsh_run 默认模型',
    defaultModelHint: '当调用 dsh_run 未指定模型时使用；仅保存于桥接器配置，不会改动你的 DSH 网页端设置。',
    autoModelTitle: '自动 — 跟随 DSH 源配置默认模型',
    searchPlaceholder: '搜索模型或渠道...',
    noModelMatches: '没有找到匹配的模型。',
    effortLabel: '默认思考深度（reasoning_effort）',
    effortHint: '当调用 dsh_run 未指定思考深度时使用。',
    effortAuto: '自动（跟随模型或 DSH 默认）',
    effortUnsupported: '当前模型不支持调整思考深度',
    advancedSummary: '高级设置：源 Profile、裸模型名优先渠道与连接详情',
    webProfileLabel: '读取哪份 DSH 配置（Profile）',
    webProfileHint: '桥接器会从这份配置里读取你的模型渠道、默认模型和 MCP 插件列表（默认为 web）。',
    webProfileErr: '请输入有效的配置名，不能包含斜杠或 ".."。',
    primaryLabel: '首选查询渠道（仅限裸模型名）',
    primaryHint: '当任务只传模型名（不带 渠道名/ 前缀）时，优先在这个渠道里查找。',
    primaryAuto: '自动（跟随当前默认模型所在渠道）',
    modelsCaption: '当前可用于 DSH 的已配置渠道与官方内置渠道',
    colProvider: '渠道',
    colSource: '来源',
    colCred: '凭据状态',
    colCount: '模型数',
    permHeading: '运行超时与默认权限',
    timeoutLabel: '默认单次任务超时（秒）',
    permLegend: '当调用 dsh_run 未指定 permission_mode 时使用的默认权限',
    capHeading: '扩展能力与 MCP 同步',
    capEmpty: '当前源配置中没有检测到可选扩展或 MCP 插件。',
    officeLabel: '挂载 DSH 内置 Office 文档套件',
    freeSearchLabel: '挂载 dsh-free-search 免费联网搜索',
    syncAllLabel: '同步源配置中所有已启用的 MCP 插件',
    syncAllHint: '关闭此开关后，可在下方按需单独勾选要同步的 MCP。',
    mcpLegend: '勾选要同步到 DSH 无头运行中的 MCP 插件',
    saveBtn: '保存设置',
    savingBtn: '保存中…',
    resetBtn: '恢复默认',
    savedOk: '设置已保存，下次调用 dsh_list_models 或 dsh_run 时立即生效。',
    resetOk: '已恢复为环境变量默认配置。',
    refreshedOk: '已重新拉取模型列表并刷新环境状态。',
    dshCli: 'DSH 启动程序',
    bridgeProfile: '桥接 Profile',
    sourceProfile: '源 Profile',
    defaultModelStat: '当前默认模型',
    hostTimeoutStat: '宿主超时限制',
    hostTimeoutUnlimited: '已解除限制 (-1)',
    hostTimeoutUnset: '使用宿主默认',
    hostTimeoutCappedSub: 'timeoutSeconds（有限制）',
    hostBackgroundStat: 'dsh_run 原生后台',
    hostBackgroundAlways: '已启用 (always)',
    hostBackgroundOff: '未启用',
    notDetected: '未检测到',
    guardrailsTitle: '运行护栏：',
    guardrailsAria: '当前生效的只读运行护栏',
    guardrailStartup: '启动看门狗',
    guardrailIdle: '空闲看门狗',
    guardrailConcurrent: '全局并发上限',
    off: '关闭',
    found: '已就绪',
    missing: '未找到',
    credOk: '已配置',
    credMissing: '未配置',
    credOptional: '可选 / 环境变量',
    disabledInWeb: '已在源配置中禁用',
    binMissing: '缺少本地程序或 URL',
    readyInWeb: '可挂载',
    installed: '已安装',
    notInstalled: '当前 DSH 未安装',
    enabledInWeb: '已安装且启用',
    notInWeb: '已在源配置安装（目前禁用）',
    permOptions: {
      'read-only': { title: 'read-only（推荐默认）', desc: '仅允许读取工作区文件，不能修改文件。' },
      'workspace-write': { title: 'workspace-write', desc: '允许在沙箱内修改当前工作区文件。' },
      auto: { title: 'auto（注意：AI 审查后全权限）', desc: '每条操作先经 Auto Review 审查，再以无沙箱权限执行。' },
      'danger-full-access': { title: 'danger-full-access（高风险）', desc: '无沙箱、无审查的完全主机权限，仅在明确需要时使用。' },
    },
  },
};

let lang: Lang = navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
let currentSnapshot: Snapshot | null = null;
let selectedDefaultModel: ModelSelection | null = null;
let selectedEffortValue: string | null = null;
let initialResultReceived = false;

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const app = new App({ name: 'agy-dsh-bridge-settings', version: '0.5.1' }, {});
let sessionsController: SessionsController | null = null;
let statusFadeTimer: ReturnType<typeof setTimeout> | null = null;

function numOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function getLimits(snap: Snapshot | null): ResolvedLimits {
  const lim = snap?.limits;
  const eff = snap?.effective;
  const minTimeout = Math.max(1, Math.round(numOr(lim?.minTimeout, DEFAULT_LIMITS.minTimeout)));
  const maxTimeout = Math.max(
    minTimeout,
    Math.round(numOr(lim?.maxTimeout ?? eff?.effectiveMaxTimeout, DEFAULT_LIMITS.maxTimeout)),
  );
  const hardMaxTimeout = Math.max(
    maxTimeout,
    Math.round(numOr(lim?.hardMaxTimeout, DEFAULT_LIMITS.hardMaxTimeout)),
  );
  const defaultTimeout = Math.min(
    maxTimeout,
    Math.max(minTimeout, Math.round(numOr(lim?.defaultTimeout, DEFAULT_LIMITS.defaultTimeout))),
  );
  const startupTimeout = Math.max(0, Math.round(numOr(lim?.startupTimeout ?? eff?.startupTimeout, DEFAULT_LIMITS.startupTimeout)));
  const idleTimeout = Math.max(0, Math.round(numOr(lim?.idleTimeout ?? eff?.idleTimeout, DEFAULT_LIMITS.idleTimeout)));
  const highEffortMinIdleTimeout = Math.max(
    0,
    Math.round(numOr(lim?.highEffortMinIdleTimeout, DEFAULT_LIMITS.highEffortMinIdleTimeout)),
  );
  const maxConcurrent = Math.max(1, Math.round(numOr(lim?.maxConcurrent ?? eff?.maxConcurrent, DEFAULT_LIMITS.maxConcurrent)));
  return {
    minTimeout,
    defaultTimeout,
    maxTimeout,
    hardMaxTimeout,
    startupTimeout,
    idleTimeout,
    highEffortMinIdleTimeout,
    maxConcurrent,
  };
}

function normalizeMcpStatus(raw: McpConfigStatus | null | undefined): NormalizedMcpStatus {
  const configuredTimeout =
    typeof raw?.configuredTimeout === 'number' && Number.isFinite(raw.configuredTimeout)
      ? raw.configuredTimeout
      : typeof raw?.agyTimeout === 'number' && Number.isFinite(raw.agyTimeout)
        ? raw.agyTimeout
        : null;
  const unlimited = raw?.unlimited === true || (configuredTimeout !== null && configuredTimeout < 0);
  const dshRunBackground =
    typeof raw?.dshRunBackground === 'string' && raw.dshRunBackground.trim()
      ? raw.dshRunBackground.trim()
      : null;
  const backgroundConfigured = raw?.backgroundConfigured === true || dshRunBackground === 'always';
  const cfgPath = raw?.path ?? raw?.location ?? null;
  const found =
    typeof raw?.found === 'boolean'
      ? raw.found
      : Boolean(cfgPath || configuredTimeout !== null || dshRunBackground !== null);
  const aligned = unlimited ? true : raw?.aligned !== false;
  const requiredTimeout =
    typeof raw?.requiredTimeout === 'number' && Number.isFinite(raw.requiredTimeout)
      ? raw.requiredTimeout
      : null;
  const warning = typeof raw?.warning === 'string' && raw.warning.trim() ? raw.warning.trim() : null;
  return {
    found,
    path: cfgPath,
    serverKey: raw?.serverKey ?? null,
    configuredTimeout,
    requiredTimeout,
    aligned,
    unlimited,
    backgroundConfigured,
    dshRunBackground,
    warning,
  };
}

function formatTimeoutHint(limits: ResolvedLimits): string {
  const defaultMins = Math.round(limits.defaultTimeout / 60);
  const stdMax = DEFAULT_LIMITS.maxTimeout;
  const hasCustomCap = limits.maxTimeout !== stdMax;
  if (lang === 'zh') {
    const capPart = hasCustomCap
      ? `，当前上限 ${limits.maxTimeout}s`
      : '';
    return `默认 ${limits.defaultTimeout}s（${defaultMins} 分钟），常规范围 ${limits.minTimeout}–${stdMax}s${capPart}（原生后台执行不阻塞主代理，可通过 DSH_BRIDGE_MAX_TIMEOUT 最高放宽至 ${limits.hardMaxTimeout}s）。`;
  }
  const capPart = hasCustomCap ? `; active cap: ${limits.maxTimeout}s` : '';
  return `Default: ${limits.defaultTimeout}s (${defaultMins} min). Standard range: ${limits.minTimeout}–${stdMax}s${capPart} (native background runs do not block the main agent; raise up to ${limits.hardMaxTimeout}s via DSH_BRIDGE_MAX_TIMEOUT).`;
}

function formatTimeoutErr(min: number, max: number): string {
  return lang === 'zh'
    ? `请输入 ${min} 到 ${max} 之间的整数。`
    : `Enter a whole number between ${min} and ${max}.`;
}

function syncTimeoutControls(limits: ResolvedLimits) {
  const input = el<HTMLInputElement>('default-timeout');
  input.min = String(limits.minTimeout);
  input.max = String(limits.maxTimeout);
  input.placeholder = String(limits.defaultTimeout);
  el('hint-default-timeout').textContent = formatTimeoutHint(limits);
}

function applyThemeFromContext(ctx: ReturnType<App['getHostContext']>) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

function setLoading(busy: boolean) {
  el('loading-bar').hidden = !busy;
  el<HTMLButtonElement>('refresh-btn').disabled = busy;
  el<HTMLButtonElement>('save-btn').disabled = busy;
  el<HTMLButtonElement>('reset-btn').disabled = busy;
}

function showStatus(text: string, kind: 'ok' | 'err' | null) {
  if (statusFadeTimer) {
    clearTimeout(statusFadeTimer);
    statusFadeTimer = null;
  }
  const banner = el('status-banner');
  const textEl = el('status-banner-text');
  if (!text) {
    banner.hidden = true;
    textEl.textContent = '';
    banner.className = 'status-banner';
    return;
  }
  banner.hidden = false;
  textEl.textContent = text;
  banner.className = `status-banner ${kind === 'ok' ? 'is-ok' : kind === 'err' ? 'is-err' : ''}`;
  if (kind === 'ok') {
    statusFadeTimer = setTimeout(() => {
      statusFadeTimer = null;
      banner.hidden = true;
      textEl.textContent = '';
      banner.className = 'status-banner';
    }, 3500);
  }
}

function textFor(key: keyof (typeof I18N)['en']): string {
  return String(I18N[lang][key]);
}

function applyStaticTranslations() {
  const t = I18N[lang];
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  el('page-subtitle').textContent = t.subtitle;
  const refreshBtn = el('refresh-btn');
  refreshBtn.textContent = t.refresh;
  refreshBtn.title = t.refreshTitle;
  el('lang-toggle').textContent = t.langBtn;
  el('health-heading').textContent = t.healthHeading;
  el('model-heading').textContent = t.modelHeading;
  el('lbl-default-model').textContent = t.defaultModelLabel;
  el('hint-default-model').textContent = t.defaultModelHint;
  el<HTMLInputElement>('model-search').placeholder = t.searchPlaceholder;
  el('lbl-default-effort').textContent = t.effortLabel;
  el('hint-default-effort').textContent = t.effortHint;
  el('summary-advanced').textContent = t.advancedSummary;
  el('lbl-web-profile').textContent = t.webProfileLabel;
  el('hint-web-profile').textContent = t.webProfileHint;
  el('lbl-primary-provider').textContent = t.primaryLabel;
  el('hint-primary-provider').textContent = t.primaryHint;
  el('models-caption').textContent = t.modelsCaption;
  el('col-provider').textContent = t.colProvider;
  el('col-source').textContent = t.colSource;
  el('col-cred').textContent = t.colCred;
  el('col-count').textContent = t.colCount;
  el('perm-heading').textContent = t.permHeading;
  el('lbl-default-timeout').textContent = t.timeoutLabel;
  syncTimeoutControls(getLimits(currentSnapshot));
  el('legend-perm').textContent = t.permLegend;
  el('cap-heading').textContent = t.capHeading;
  el('lbl-enable-office').textContent = t.officeLabel;
  el('lbl-enable-free-search').textContent = t.freeSearchLabel;
  el('lbl-sync-all-mcp').textContent = t.syncAllLabel;
  el('hint-sync-all-mcp').textContent = t.syncAllHint;
  el('legend-mcp').textContent = t.mcpLegend;
  el('save-btn').textContent = t.saveBtn;
  el('reset-btn').textContent = t.resetBtn;
}

function addHealthItem(
  parent: HTMLElement,
  label: string,
  badgeText: string,
  tone: 'ok' | 'warn' | 'neutral',
  sub?: string | null,
) {
  const wrap = document.createElement('div');
  wrap.className = 'health-item';
  const dt = document.createElement('dt');
  dt.textContent = label;
  const dd = document.createElement('dd');
  const badge = document.createElement('span');
  badge.className = tone === 'ok' ? 'badge badge-ok' : tone === 'warn' ? 'badge badge-warn' : 'badge';
  badge.textContent = badgeText;
  badge.title = badgeText;
  dd.appendChild(badge);
  if (sub) {
    const subSpan = document.createElement('span');
    subSpan.className = 'health-sub';
    subSpan.textContent = sub;
    subSpan.title = sub;
    dd.appendChild(subSpan);
  }
  wrap.append(dt, dd);
  parent.appendChild(wrap);
}

function renderGuardrailsStrip(limits: ResolvedLimits) {
  const t = I18N[lang];
  const strip = el('guardrails-strip');
  strip.replaceChildren();
  strip.setAttribute('aria-label', t.guardrailsAria);

  const title = document.createElement('span');
  title.className = 'guardrails-title';
  title.textContent = t.guardrailsTitle;
  strip.appendChild(title);

  const addKv = (label: string, value: string, meta?: string) => {
    const item = document.createElement('span');
    item.className = 'guardrail-kv';
    const lbl = document.createElement('span');
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'guardrail-val';
    val.textContent = value;
    item.append(lbl, val);
    if (meta) {
      const m = document.createElement('span');
      m.className = 'guardrail-meta';
      m.textContent = meta;
      item.appendChild(m);
    }
    strip.appendChild(item);
  };

  addKv(t.guardrailStartup, limits.startupTimeout > 0 ? `${limits.startupTimeout}s` : t.off);
  if (limits.idleTimeout > 0) {
    const highMeta =
      limits.idleTimeout < limits.highEffortMinIdleTimeout
        ? lang === 'zh'
          ? `（xhigh/max 自动 >=${limits.highEffortMinIdleTimeout}s）`
          : `(xhigh/max >=${limits.highEffortMinIdleTimeout}s)`
        : undefined;
    addKv(t.guardrailIdle, `${limits.idleTimeout}s`, highMeta);
  } else {
    addKv(t.guardrailIdle, t.off);
  }
  addKv(t.guardrailConcurrent, String(limits.maxConcurrent));
}

function getActiveReasoningEffort(snap: Snapshot | null): string | null {
  const select = el<HTMLSelectElement>('default-effort');
  if (select && !select.disabled && select.value.trim()) {
    return select.value.trim();
  }
  if (!snap) return null;
  if (!selectedDefaultModel) {
    return snap.webDefaultModel?.reasoningEffort ?? snap.defaultModel?.reasoningEffort ?? null;
  }
  const { model } = findModelInfo(snap, selectedDefaultModel);
  return model?.defaultEffort ?? null;
}

function updateIdleWatchdogNote() {
  const noteEl = el('note-timeout-idle');
  if (!currentSnapshot) {
    noteEl.hidden = true;
    noteEl.textContent = '';
    return;
  }
  const limits = getLimits(currentSnapshot);
  if (limits.idleTimeout <= 0) {
    noteEl.hidden = false;
    noteEl.textContent =
      lang === 'zh'
        ? '提示：当前空闲看门狗已关闭（DSH_BRIDGE_IDLE_TIMEOUT=0），任务仅受单次总超时约束。'
        : 'Note: Idle watchdog is off (DSH_BRIDGE_IDLE_TIMEOUT=0); runs are bounded by the total timeout.';
    return;
  }

  const input = el<HTMLInputElement>('default-timeout');
  const raw = input.value.trim();
  const n = Number(raw);
  if (raw === '' || !Number.isFinite(n) || n < limits.minTimeout || n > limits.maxTimeout) {
    noteEl.hidden = true;
    noteEl.textContent = '';
    return;
  }

  const effort = getActiveReasoningEffort(currentSnapshot);
  const isHighEffort = effort === 'xhigh' || effort === 'max';
  const effectiveIdle = isHighEffort
    ? Math.max(limits.idleTimeout, limits.highEffortMinIdleTimeout)
    : limits.idleTimeout;

  if (n <= effectiveIdle) {
    noteEl.hidden = false;
    if (isHighEffort && effectiveIdle > limits.idleTimeout) {
      noteEl.textContent =
        lang === 'zh'
          ? `提示：${effort} 思考深度下空闲看门狗为 ${effectiveIdle}s，在当前任务时长（${Math.round(n)}s）下空闲看门狗自然关闭。`
          : `Note: Idle watchdog (${effectiveIdle}s for ${effort}) is >= ${Math.round(n)}s, so it stays naturally off at this duration.`;
    } else {
      noteEl.textContent =
        lang === 'zh'
          ? `提示：空闲看门狗为 ${effectiveIdle}s，在当前任务时长（${Math.round(n)}s）下空闲看门狗自然关闭。`
          : `Note: Idle watchdog (${effectiveIdle}s) is >= ${Math.round(n)}s, so it stays naturally off at this duration.`;
    }
  } else {
    noteEl.hidden = true;
    noteEl.textContent = '';
  }
}

function formatHostAlerts(mcp: NormalizedMcpStatus, defaultTimeout: number): { warning: string | null; upgradeHint: string | null } {
  if (!mcp.unlimited && !mcp.aligned) {
    if (mcp.configuredTimeout !== null) {
      const below = mcp.configuredTimeout < defaultTimeout;
      const warning =
        lang === 'zh'
          ? below
            ? `宿主 mcp_config.json 中的 timeoutSeconds（${mcp.configuredTimeout}s）低于当前默认超时（${defaultTimeout}s），Antigravity 可能提前中断任务。建议重跑 node install.mjs 以迁移至 timeoutSeconds: -1 + background: "always"。`
            : `宿主 mcp_config.json 中的 timeoutSeconds（${mcp.configuredTimeout}s）相对当前默认超时（${defaultTimeout}s）余量不足，Antigravity 可能提前中断任务。建议重跑 node install.mjs 以迁移至 timeoutSeconds: -1 + background: "always"。`
          : below
            ? `Host mcp_config.json timeoutSeconds (${mcp.configuredTimeout}s) is below the current default timeout (${defaultTimeout}s); Antigravity may abort runs early. Re-run node install.mjs to migrate to timeoutSeconds: -1 + background: "always".`
            : `Host mcp_config.json timeoutSeconds (${mcp.configuredTimeout}s) leaves insufficient headroom for the current default timeout (${defaultTimeout}s); Antigravity may abort runs early. Re-run node install.mjs to migrate to timeoutSeconds: -1 + background: "always".`;
      return { warning, upgradeHint: null };
    }
    const warning =
      mcp.warning ||
      (lang === 'zh'
        ? '宿主 mcp_config.json 超时配置与当前默认超时未对齐。建议重跑 node install.mjs 以迁移至 timeoutSeconds: -1 + background: "always"。'
        : 'Host mcp_config.json timeout is not aligned with the current default timeout. Re-run node install.mjs to migrate to timeoutSeconds: -1 + background: "always".');
    return { warning, upgradeHint: null };
  }

  if (mcp.found && (!mcp.backgroundConfigured || !mcp.unlimited)) {
    let upgradeHint: string;
    if (mcp.unlimited && !mcp.backgroundConfigured) {
      upgradeHint =
        lang === 'zh'
          ? '升级提示：宿主超时已解除限制（-1），但 dsh_run 原生后台模式尚未配置为 "always"。建议重跑 node install.mjs 以迁移至 timeoutSeconds: -1 + background: "always"。'
          : 'Upgrade tip: Host timeout is unlimited (-1), but dsh_run native background mode is not set to "always". Re-run node install.mjs to migrate to timeoutSeconds: -1 + background: "always".';
    } else if (!mcp.unlimited && mcp.backgroundConfigured) {
      const cur = mcp.configuredTimeout !== null ? `${mcp.configuredTimeout}s` : lang === 'zh' ? '未设置' : 'unset';
      upgradeHint =
        lang === 'zh'
          ? `升级提示：dsh_run 原生后台模式已启用，但宿主 timeoutSeconds 仍受限（${cur}）。建议重跑 node install.mjs 以迁移至 timeoutSeconds: -1 + background: "always"。`
          : `Upgrade tip: Native background mode is active, while host timeoutSeconds is still limited (${cur}). Re-run node install.mjs to migrate to timeoutSeconds: -1 + background: "always".`;
    } else {
      upgradeHint =
        lang === 'zh'
          ? '升级提示：宿主 mcp_config.json 尚未迁移至 v0.4.0 原生后台配置。建议重跑 node install.mjs 以迁移至 timeoutSeconds: -1 + background: "always"。'
          : 'Upgrade tip: Host mcp_config.json has not migrated to v0.4.0 native background settings yet. Re-run node install.mjs to migrate to timeoutSeconds: -1 + background: "always".';
    }
    return { warning: null, upgradeHint };
  }

  return { warning: null, upgradeHint: null };
}

function findModelInfo(snap: Snapshot, sel: ModelSelection): { provider: ProviderInfo | null; model: ModelInfo | null } {
  const provider = snap.providers.find((p) => p.id === sel.provider) ?? null;
  const model = provider?.models.find((m) => m.id === sel.model) ?? null;
  return { provider, model };
}

function updatePickerSummary(snap: Snapshot) {
  const t = I18N[lang];
  const titleEl = el('model-picker-title');
  const subEl = el('model-picker-sub');
  if (!selectedDefaultModel) {
    const webDef = snap.webDefaultModel;
    const { provider, model } = findModelInfo(snap, webDef);
    const label = model?.displayName || webDef.model;
    titleEl.textContent = `${t.autoModelTitle} (${label})`;
    subEl.textContent = `${provider?.displayName || webDef.provider} · ${webDef.provider}/${webDef.model}`;
  } else {
    const { provider, model } = findModelInfo(snap, selectedDefaultModel);
    titleEl.textContent = model?.displayName || selectedDefaultModel.model;
    subEl.textContent = `${provider?.displayName || selectedDefaultModel.provider} · ${selectedDefaultModel.provider}/${selectedDefaultModel.model}`;
  }
}

function renderEffortSelect(snap: Snapshot) {
  const t = I18N[lang];
  const select = el<HTMLSelectElement>('default-effort');
  select.replaceChildren();

  const target = selectedDefaultModel ?? {
    provider: snap.webDefaultModel.provider,
    model: snap.webDefaultModel.model,
  };
  const { model } = findModelInfo(snap, target);
  const efforts = model?.reasoningEfforts;

  if (Array.isArray(efforts) && efforts.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = t.effortUnsupported;
    select.appendChild(opt);
    select.value = '';
    select.disabled = true;
    return;
  }

  select.disabled = false;
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  const fallbackEff = !selectedDefaultModel ? snap.webDefaultModel.reasoningEffort : model?.defaultEffort;
  autoOpt.textContent = fallbackEff ? `${t.effortAuto} (${fallbackEff})` : t.effortAuto;
  select.appendChild(autoOpt);

  const levels = Array.isArray(efforts) && efforts.length > 0 ? efforts : ALL_EFFORT_LEVELS;
  for (const lv of levels) {
    const opt = document.createElement('option');
    opt.value = lv;
    opt.textContent = lv;
    select.appendChild(opt);
  }
  const wanted = selectedEffortValue ?? '';
  select.value = wanted && levels.includes(wanted) ? wanted : '';
}

function renderModelPickerList(snap: Snapshot) {
  const t = I18N[lang];
  const list = el('model-picker-list');
  list.replaceChildren();
  const query = el<HTMLInputElement>('model-search').value.trim().toLowerCase();

  const makeOption = (title: string, sub: string, isSelected: boolean, onSelect: () => void) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'picker-option';
    btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');

    const main = document.createElement('span');
    main.className = 'picker-opt-main';
    const nameSpan = document.createElement('span');
    nameSpan.className = 'picker-opt-name';
    nameSpan.textContent = title;
    main.appendChild(nameSpan);
    if (sub) {
      const idSpan = document.createElement('span');
      idSpan.className = 'picker-opt-id';
      idSpan.textContent = sub;
      main.appendChild(idSpan);
    }

    const mark = document.createElement('span');
    mark.className = 'picker-opt-mark';
    mark.setAttribute('aria-hidden', 'true');
    mark.textContent = isSelected ? '✓' : '';

    btn.append(main, mark);
    btn.addEventListener('click', onSelect);
    return btn;
  };

  if (!query || t.autoModelTitle.toLowerCase().includes(query) || snap.webDefaultModel.model.toLowerCase().includes(query)) {
    const webDef = snap.webDefaultModel;
    list.appendChild(
      makeOption(
        t.autoModelTitle,
        `${webDef.provider}/${webDef.model}`,
        selectedDefaultModel === null,
        () => chooseModel(null),
      ),
    );
  }

  let matchCount = 0;
  for (const p of snap.providers) {
    const provMatch =
      !query ||
      p.id.toLowerCase().includes(query) ||
      p.displayName.toLowerCase().includes(query);

    const matchedModels = p.models.filter((m) => {
      if (provMatch) return true;
      const hay = `${m.id} ${m.displayName || ''}`.toLowerCase();
      return hay.includes(query);
    });
    if (!matchedModels.length) continue;
    matchCount += matchedModels.length;

    const header = document.createElement('div');
    header.className = 'picker-group-header';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = p.displayName && p.displayName !== p.id ? `${p.displayName} (${p.id})` : p.id;
    const statusSpan = document.createElement('span');
    statusSpan.textContent = p.hasCredential ? t.credOk : p.apiKeyEnv ? t.credMissing : p.source;
    header.append(titleSpan, statusSpan);
    list.appendChild(header);

    for (const m of matchedModels) {
      const isSelected =
        selectedDefaultModel !== null &&
        selectedDefaultModel.provider === p.id &&
        selectedDefaultModel.model === m.id;
      const label = m.displayName || m.id;
      const sub = m.displayName && m.displayName !== m.id ? `${p.id}/${m.id}` : p.id;
      list.appendChild(
        makeOption(label, sub, isSelected, () => chooseModel({ provider: p.id, model: m.id })),
      );
    }
  }

  if (query && matchCount === 0 && !t.autoModelTitle.toLowerCase().includes(query)) {
    const empty = document.createElement('p');
    empty.className = 'hint';
    empty.style.padding = '0.6rem';
    empty.textContent = t.noModelMatches;
    list.appendChild(empty);
  }
}

function setPickerOpen(open: boolean) {
  const trigger = el<HTMLButtonElement>('model-picker-trigger');
  const panel = el('model-picker-panel');
  trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  panel.hidden = !open;
  if (open && currentSnapshot) {
    renderModelPickerList(currentSnapshot);
    el<HTMLInputElement>('model-search').focus();
  }
}

function chooseModel(sel: ModelSelection | null) {
  selectedDefaultModel = sel;
  if (!currentSnapshot) return;
  updatePickerSummary(currentSnapshot);
  renderEffortSelect(currentSnapshot);
  renderModelPickerList(currentSnapshot);
  updateIdleWatchdogNote();
  setPickerOpen(false);
  el<HTMLButtonElement>('model-picker-trigger').focus();
}

function renderSnapshot(snap: Snapshot, preserveDraftSelection = false) {
  currentSnapshot = snap;
  if (!preserveDraftSelection) {
    selectedDefaultModel = snap.effective.defaultModel ? { ...snap.effective.defaultModel } : null;
    selectedEffortValue = snap.effective.defaultReasoningEffort ?? null;
  }

  const t = I18N[lang];
  const limits = getLimits(snap);
  const mcp = normalizeMcpStatus(snap.mcpConfigStatus);
  applyStaticTranslations();

  const health = el('health-grid');
  health.replaceChildren();
  addHealthItem(health, t.dshCli, snap.dshBinFound ? t.found : t.missing, snap.dshBinFound ? 'ok' : 'warn', snap.dshBinPath);
  addHealthItem(health, t.bridgeProfile, snap.bridgeProfileReady ? t.found : t.missing, snap.bridgeProfileReady ? 'ok' : 'warn', snap.bridgeProfileName);
  addHealthItem(health, t.sourceProfile, snap.webPatchFound ? t.found : t.missing, snap.webPatchFound ? 'ok' : 'warn', snap.webProfile);
  addHealthItem(
    health,
    t.defaultModelStat,
    `${snap.defaultModel.provider}/${snap.defaultModel.model}`,
    'ok',
    snap.defaultModel.reasoningEffort ? `effort=${snap.defaultModel.reasoningEffort}` : null,
  );

  // Host MCP timeout status
  if (mcp.unlimited) {
    addHealthItem(health, t.hostTimeoutStat, t.hostTimeoutUnlimited, 'ok', 'timeoutSeconds: -1');
  } else if (mcp.found) {
    if (mcp.configuredTimeout !== null) {
      const req = mcp.requiredTimeout ?? snap.effective.defaultTimeout;
      const sub = mcp.aligned
        ? t.hostTimeoutCappedSub
        : lang === 'zh'
          ? `需 >= ${req}s 或 -1`
          : `Needs >= ${req}s or -1`;
      addHealthItem(
        health,
        t.hostTimeoutStat,
        `${mcp.configuredTimeout}s`,
        mcp.aligned ? 'ok' : 'warn',
        sub,
      );
    } else {
      addHealthItem(health, t.hostTimeoutStat, t.hostTimeoutUnset, 'warn', 'timeoutSeconds');
    }
  } else {
    addHealthItem(health, t.hostTimeoutStat, t.notDetected, 'neutral', 'mcp_config.json');
  }

  // Host dsh_run native background status
  if (mcp.backgroundConfigured) {
    addHealthItem(health, t.hostBackgroundStat, t.hostBackgroundAlways, 'ok', 'tools.dsh_run.background');
  } else if (mcp.found) {
    addHealthItem(
      health,
      t.hostBackgroundStat,
      mcp.dshRunBackground || t.hostBackgroundOff,
      'warn',
      'tools.dsh_run.background',
    );
  } else {
    addHealthItem(health, t.hostBackgroundStat, t.notDetected, 'neutral', 'tools.dsh_run.background');
  }

  renderGuardrailsStrip(limits);

  const alerts = formatHostAlerts(mcp, snap.effective.defaultTimeout);
  const warnBox = el('timeout-warning');
  if (alerts.warning) {
    warnBox.hidden = false;
    warnBox.textContent = alerts.warning;
  } else {
    warnBox.hidden = true;
    warnBox.textContent = '';
  }

  const upgradeBox = el('host-upgrade-hint');
  if (alerts.upgradeHint) {
    upgradeBox.hidden = false;
    upgradeBox.textContent = alerts.upgradeHint;
  } else {
    upgradeBox.hidden = true;
    upgradeBox.textContent = '';
  }

  updatePickerSummary(snap);
  renderEffortSelect(snap);
  renderModelPickerList(snap);

  // Source profile input & suggestions
  const webInput = el<HTMLInputElement>('web-profile');
  webInput.value = snap.effective.webProfile;
  const datalist = el('profile-suggestions');
  datalist.replaceChildren();
  for (const prof of snap.availableProfiles) {
    const opt = document.createElement('option');
    opt.value = prof;
    datalist.appendChild(opt);
  }

  // Primary provider select (advanced)
  const provSelect = el<HTMLSelectElement>('primary-provider');
  provSelect.replaceChildren();
  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = t.primaryAuto;
  provSelect.appendChild(autoOpt);
  for (const p of snap.providers) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = `${p.id} (${p.displayName})`;
    provSelect.appendChild(opt);
  }
  const wantedProvider = snap.effective.primaryProvider ?? '';
  if (wantedProvider && !snap.providers.some((p) => p.id === wantedProvider)) {
    const staleOpt = document.createElement('option');
    staleOpt.value = wantedProvider;
    staleOpt.textContent = wantedProvider;
    provSelect.appendChild(staleOpt);
  }
  provSelect.value = wantedProvider;

  // Compact provider diagnostics table inside Advanced details
  const tbody = el('providers-tbody');
  tbody.replaceChildren();
  for (const p of snap.providers) {
    const tr = document.createElement('tr');
    const tdName = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = p.id;
    tdName.appendChild(strong);
    if (p.displayName && p.displayName !== p.id) {
      const sub = document.createElement('div');
      sub.className = 'hint';
      sub.textContent = p.displayName;
      tdName.appendChild(sub);
    }

    const tdSource = document.createElement('td');
    tdSource.textContent = p.source + (p.api ? ` (${p.api})` : '');
    if (p.fallbackReason) {
      const errNote = document.createElement('div');
      errNote.className = 'hint';
      errNote.textContent = p.fallbackReason;
      tdSource.appendChild(errNote);
    }

    const tdCred = document.createElement('td');
    const credBadge = document.createElement('span');
    if (p.hasCredential) {
      credBadge.className = 'badge badge-ok';
      credBadge.textContent = p.apiKeyEnv ? `${t.credOk} (${p.apiKeyEnv})` : t.credOk;
    } else if (p.apiKeyEnv) {
      credBadge.className = 'badge badge-warn';
      credBadge.textContent = `${t.credMissing} (${p.apiKeyEnv})`;
    } else {
      credBadge.className = 'badge';
      credBadge.textContent = t.credOptional;
    }
    tdCred.appendChild(credBadge);

    const tdCount = document.createElement('td');
    tdCount.textContent = p.models.length ? String(p.models.length) : p.hasBaseUrl ? '0' : 'catalog';

    tr.append(tdName, tdSource, tdCred, tdCount);
    tbody.appendChild(tr);
  }

  // Timeout & Permission radio options
  syncTimeoutControls(limits);
  el<HTMLInputElement>('default-timeout').value = String(snap.effective.defaultTimeout);
  updateIdleWatchdogNote();
  const permRoot = el('perm-options');
  permRoot.replaceChildren();
  const modes: Array<Snapshot['effective']['defaultPermissionMode']> = [
    'read-only',
    'workspace-write',
    'auto',
    'danger-full-access',
  ];
  for (const mode of modes) {
    const meta = t.permOptions[mode];
    const row = document.createElement('div');
    row.className = mode === 'danger-full-access' ? 'radio-row is-danger-opt' : 'radio-row';

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'defaultPermissionMode';
    radio.id = `perm-${mode}`;
    radio.value = mode;
    radio.checked = snap.effective.defaultPermissionMode === mode;

    const copy = document.createElement('div');
    copy.className = 'option-copy';
    const lbl = document.createElement('label');
    lbl.htmlFor = radio.id;
    lbl.textContent = meta.title;
    const desc = document.createElement('span');
    desc.className = 'hint';
    desc.textContent = meta.desc;
    copy.append(lbl, desc);

    row.append(radio, copy);
    permRoot.appendChild(row);
  }

  // Conditional capability rows (hidden when not installed in DSH / source profile)
  const hasOffice = snap.capabilities.officeInstalled;
  const hasFreeSearch = snap.capabilities.freeSearchInstalled;
  const hasMcp = snap.mcpServers.length > 0;

  el('row-office').hidden = !hasOffice;
  el<HTMLInputElement>('enable-office').checked = snap.effective.enableOffice;
  el('status-office').textContent = hasOffice ? t.installed : t.notInstalled;

  el('row-free-search').hidden = !hasFreeSearch;
  el<HTMLInputElement>('enable-free-search').checked = snap.effective.enableFreeSearch;
  el('status-free-search').textContent = snap.capabilities.freeSearchEnabledInWeb ? t.enabledInWeb : t.notInWeb;

  const syncAll = snap.effective.syncMcp === '*';
  el('row-sync-all-mcp').hidden = !hasMcp;
  el<HTMLInputElement>('sync-all-mcp').checked = syncAll;

  const mcpFieldset = el('mcp-fieldset');
  const mcpList = el('mcp-list');
  mcpList.replaceChildren();
  mcpFieldset.hidden = !hasMcp;

  if (hasMcp) {
    const selectedIds = Array.isArray(snap.effective.syncMcp) ? snap.effective.syncMcp : [];
    for (const item of snap.mcpServers) {
      const row = document.createElement('div');
      row.className = 'mcp-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.name = 'mcpItem';
      cb.value = item.id;
      cb.id = `mcp-${item.id}`;
      cb.checked = syncAll || selectedIds.includes(item.id) || selectedIds.includes(item.serverName);
      cb.disabled = syncAll || item.disabledInWeb || !item.binaryAvailable;

      const copy = document.createElement('div');
      copy.className = 'option-copy';
      const lbl = document.createElement('label');
      lbl.htmlFor = cb.id;
      lbl.textContent = `${item.id} (${item.serverName} · ${item.transport})`;
      const status = document.createElement('span');
      status.className = 'hint';
      status.textContent = item.disabledInWeb
        ? t.disabledInWeb
        : !item.binaryAvailable
          ? t.binMissing
          : t.readyInWeb;
      copy.append(lbl, status);

      row.append(cb, copy);
      mcpList.appendChild(row);
    }
  }

  const anyCapVisible = hasOffice || hasFreeSearch || hasMcp;
  el('cap-toggle-list').hidden = !anyCapVisible;
  el('cap-empty-note').hidden = anyCapVisible;
  el('cap-empty-note').textContent = t.capEmpty;

  el('footer-info').textContent = `agy-dsh-bridge v${snap.serverVersion}${snap.serverPid ? ` · PID ${snap.serverPid}` : ''} · ${snap.settingsPath}`;
  sessionsController?.onSettingsUpdated(snap as unknown as SettingsCatalogBridge);
}

function validateProfileInput(): boolean {
  const input = el<HTMLInputElement>('web-profile');
  const errEl = el('err-web-profile');
  const val = input.value.trim();
  const ok = val.length > 0 && val !== '.' && val !== '..' && !val.includes('/') && !val.includes('\\');
  input.setAttribute('aria-invalid', ok ? 'false' : 'true');
  errEl.hidden = ok;
  errEl.textContent = ok ? '' : textFor('webProfileErr');
  return ok;
}

function validateTimeoutInput(): boolean {
  const input = el<HTMLInputElement>('default-timeout');
  const errEl = el('err-default-timeout');
  const limits = getLimits(currentSnapshot);
  const raw = input.value.trim();
  const n = Number(raw);
  const ok = raw !== '' && Number.isInteger(n) && n >= limits.minTimeout && n <= limits.maxTimeout;
  input.setAttribute('aria-invalid', ok ? 'false' : 'true');
  errEl.hidden = ok;
  errEl.textContent = ok ? '' : formatTimeoutErr(limits.minTimeout, limits.maxTimeout);
  return ok;
}

function collectPayload() {
  const syncAll = el<HTMLInputElement>('sync-all-mcp').checked;
  const checkedMcp = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="mcpItem"]:checked'))
    .map((node) => node.value);
  const permRadio = document.querySelector<HTMLInputElement>('input[name="defaultPermissionMode"]:checked');
  const primaryRaw = el<HTMLSelectElement>('primary-provider').value.trim();
  const effortSelect = el<HTMLSelectElement>('default-effort');
  const effortRaw = effortSelect.disabled ? '' : effortSelect.value.trim();

  const payload: Record<string, unknown> = {
    webProfile: el<HTMLInputElement>('web-profile').value.trim(),
    primaryProvider: primaryRaw ? primaryRaw : null,
    defaultModel: selectedDefaultModel,
    defaultReasoningEffort: effortRaw ? effortRaw : null,
    defaultTimeout: Number(el<HTMLInputElement>('default-timeout').value),
    defaultPermissionMode: permRadio ? permRadio.value : 'read-only',
    syncMcp: syncAll ? '*' : checkedMcp,
  };
  if (currentSnapshot?.capabilities.officeInstalled) {
    payload.enableOffice = el<HTMLInputElement>('enable-office').checked;
  }
  if (currentSnapshot?.capabilities.freeSearchInstalled) {
    payload.enableFreeSearch = el<HTMLInputElement>('enable-free-search').checked;
  }
  return payload;
}

function extractSnapshot(res: { isError?: boolean; structuredContent?: unknown; content?: Array<{ text?: string }> }): Snapshot | null {
  if (res.isError) {
    const msg = res.content?.map((c) => c.text || '').join('\n') || 'Operation failed.';
    showStatus(msg, 'err');
    return null;
  }
  return (res.structuredContent as Snapshot | undefined) ?? null;
}

async function callView(refresh: boolean, successMsg?: string) {
  setLoading(true);
  try {
    const res = await app.callServerTool({
      name: 'dsh_settings_view',
      arguments: { refresh },
    });
    const snap = extractSnapshot(res);
    if (snap) {
      renderSnapshot(snap);
      if (successMsg) showStatus(successMsg, 'ok');
    }
  } catch (err) {
    showStatus(err instanceof Error ? err.message : String(err), 'err');
  } finally {
    setLoading(false);
  }
}

el<HTMLButtonElement>('model-picker-trigger').addEventListener('click', () => {
  const isOpen = el('model-picker-panel').hidden === false;
  setPickerOpen(!isOpen);
});

el<HTMLInputElement>('model-search').addEventListener('input', () => {
  if (currentSnapshot) renderModelPickerList(currentSnapshot);
});

el('model-picker-panel').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    setPickerOpen(false);
    el<HTMLButtonElement>('model-picker-trigger').focus();
  }
});

document.addEventListener('click', (e) => {
  const picker = el('model-picker');
  if (!el('model-picker-panel').hidden && !picker.contains(e.target as Node)) {
    setPickerOpen(false);
  }
});

el<HTMLSelectElement>('default-effort').addEventListener('change', () => {
  const v = el<HTMLSelectElement>('default-effort').value.trim();
  selectedEffortValue = v || null;
  updateIdleWatchdogNote();
});

el<HTMLInputElement>('web-profile').addEventListener('blur', validateProfileInput);
el<HTMLInputElement>('web-profile').addEventListener('input', () => {
  el('web-profile').setAttribute('aria-invalid', 'false');
  el('err-web-profile').hidden = true;
});

el<HTMLInputElement>('default-timeout').addEventListener('blur', () => {
  validateTimeoutInput();
  updateIdleWatchdogNote();
});
el<HTMLInputElement>('default-timeout').addEventListener('input', () => {
  el('default-timeout').setAttribute('aria-invalid', 'false');
  el('err-default-timeout').hidden = true;
  updateIdleWatchdogNote();
});

el<HTMLInputElement>('sync-all-mcp').addEventListener('change', () => {
  if (!currentSnapshot) return;
  const syncAll = el<HTMLInputElement>('sync-all-mcp').checked;
  for (const item of currentSnapshot.mcpServers) {
    const cb = document.getElementById(`mcp-${item.id}`) as HTMLInputElement | null;
    if (cb) {
      cb.disabled = syncAll || item.disabledInWeb || !item.binaryAvailable;
    }
  }
});

el('lang-toggle').addEventListener('click', () => {
  const draft = currentSnapshot ? collectPayload() : null;
  const timeoutRaw = el<HTMLInputElement>('default-timeout').value.trim();
  const hadTimeoutErr = !el('err-default-timeout').hidden;
  const hadProfileErr = !el('err-web-profile').hidden;
  lang = lang === 'zh' ? 'en' : 'zh';
  if (currentSnapshot && draft) {
    const parsedTimeout = timeoutRaw !== '' ? Number(timeoutRaw) : Number.NaN;
    const nextSnap: Snapshot = {
      ...currentSnapshot,
      effective: {
        ...currentSnapshot.effective,
        webProfile: String(draft.webProfile ?? currentSnapshot.effective.webProfile),
        primaryProvider: (draft.primaryProvider as string | null) ?? null,
        defaultModel: selectedDefaultModel,
        defaultReasoningEffort: selectedEffortValue,
        defaultTimeout: Number.isFinite(parsedTimeout)
          ? parsedTimeout
          : currentSnapshot.effective.defaultTimeout,
        defaultPermissionMode: draft.defaultPermissionMode as Snapshot['effective']['defaultPermissionMode'],
        enableOffice: typeof draft.enableOffice === 'boolean' ? draft.enableOffice : currentSnapshot.effective.enableOffice,
        enableFreeSearch:
          typeof draft.enableFreeSearch === 'boolean' ? draft.enableFreeSearch : currentSnapshot.effective.enableFreeSearch,
        syncMcp: draft.syncMcp as Snapshot['effective']['syncMcp'],
      },
    };
    renderSnapshot(nextSnap, true);
    if (hadTimeoutErr) validateTimeoutInput();
    if (hadProfileErr) validateProfileInput();
  } else {
    applyStaticTranslations();
  }
  sessionsController?.applyTranslations();
});

el('status-banner-close').addEventListener('click', () => {
  showStatus('', null);
});

el('refresh-btn').addEventListener('click', () => {
  showStatus('', null);
  void callView(true, textFor('refreshedOk'));
});

el('reset-btn').addEventListener('click', async () => {
  showStatus('', null);
  setLoading(true);
  try {
    const res = await app.callServerTool({ name: 'dsh_settings_reset', arguments: {} });
    const snap = extractSnapshot(res);
    if (snap) {
      renderSnapshot(snap);
      showStatus(textFor('resetOk'), 'ok');
    }
  } catch (err) {
    showStatus(err instanceof Error ? err.message : String(err), 'err');
  } finally {
    setLoading(false);
  }
});

el<HTMLFormElement>('settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  showStatus('', null);
  const okProfile = validateProfileInput();
  const okTimeout = validateTimeoutInput();
  if (!okProfile || !okTimeout) {
    const details = document.querySelector<HTMLDetailsElement>('.details-box');
    if (!okProfile && details) details.open = true;
    (okProfile ? el('default-timeout') : el('web-profile')).focus();
    return;
  }

  const saveBtn = el<HTMLButtonElement>('save-btn');
  const prevText = saveBtn.textContent;
  saveBtn.textContent = textFor('savingBtn');
  setLoading(true);
  try {
    const res = await app.callServerTool({
      name: 'dsh_settings_save',
      arguments: collectPayload(),
    });
    const snap = extractSnapshot(res);
    if (snap) {
      renderSnapshot(snap);
      showStatus(textFor('savedOk'), 'ok');
    }
  } catch (err) {
    showStatus(err instanceof Error ? err.message : String(err), 'err');
  } finally {
    setLoading(false);
    saveBtn.textContent = prevText || textFor('saveBtn');
  }
});

// Register MCP App lifecycle handlers BEFORE app.connect().
app.ontoolinput = () => {
  setLoading(true);
};

app.ontoolresult = (result) => {
  initialResultReceived = true;
  setLoading(false);
  const snap = extractSnapshot(result);
  if (snap) renderSnapshot(snap);
};

app.ontoolcancelled = () => {
  setLoading(false);
};

app.onhostcontextchanged = (ctx) => {
  applyThemeFromContext(ctx);
};

applyStaticTranslations();

sessionsController = new SessionsController({
  app,
  getLang: () => lang,
  getSettings: () => (currentSnapshot as unknown as SettingsCatalogBridge | null),
  showBanner: showStatus,
  onActiveTabChange: (tab) => {
    el<HTMLButtonElement>('refresh-btn').hidden = tab !== 'settings';
    el('page-subtitle').hidden = tab !== 'settings';
  },
});

await app.connect();
const hostCtx = app.getHostContext();
if (hostCtx?.locale && hostCtx.locale.toLowerCase().startsWith('zh')) {
  lang = 'zh';
}
applyThemeFromContext(hostCtx);
applyStaticTranslations();
sessionsController.start();

setTimeout(() => {
  if (!initialResultReceived && !currentSnapshot) {
    void callView(false);
  }
}, 400);
