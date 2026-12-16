// Two-level persistent Sessions List + Full-Height Streaming Chat + Rich Composer
// controller for agy-dsh-bridge v0.5.0 sidebar MCP App.

import type { App } from '@modelcontextprotocol/ext-apps';
import { renderSafeMarkdown } from './markdown.js';

export type UiLang = 'en' | 'zh';
export type ActiveTab = 'runs' | 'settings';
export type PermissionMode = 'read-only' | 'workspace-write' | 'auto' | 'danger-full-access';

export interface RunUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  stepsWithUsage?: number;
}

export interface CatalogModelItem {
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

export interface CatalogProviderItem {
  id: string;
  displayName: string;
  hasCredential: boolean;
  source: string;
  models: CatalogModelItem[];
}

export interface SettingsCatalogBridge {
  defaultCwd?: string;
  defaultModel: {
    provider: string;
    model: string;
    reasoningEffort?: string;
  };
  effective: {
    defaultPermissionMode: PermissionMode;
    defaultReasoningEffort: string | null;
  };
  capabilities: {
    autoReviewInstalled: boolean;
  };
  providers: CatalogProviderItem[];
}

export interface ChatAttachment {
  id?: string;
  kind: 'workspace' | 'staged';
  name: string;
  relPath?: string;
  path?: string;
  size?: number;
  mimeType?: string | null;
  isImage?: boolean;
}

export interface SessionSummary {
  sessionKey: string;
  sessionId: string | null;
  title: string;
  cwd: string;
  provider: string;
  model: string;
  reasoningEffort: string | null;
  permissionMode: PermissionMode;
  archived: boolean;
  archivedAt: number | null;
  createdAt: number;
  updatedAt: number;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'idle_timeout' | 'startup_timeout';
  lastActivity: string;
  lastAnswerPreview: string | null;
  lastErrorMessage: string | null;
  turnCount: number;
  toolCallsCount: number;
  activeRunKey: string | null;
  latestRunKey: string | null;
  latestSeq: number;
  canCancel: boolean;
  elapsedSec: number;
  quietSec: number;
  lastContextTokens: number;
  contextWindow: number | null;
  totalUsage?: RunUsage;
}

export interface TimelineEvent {
  seq: number;
  ts: number;
  type: string;
  source?: string;
  text?: string;
  truncated?: boolean;
  attachments?: ChatAttachment[];
  sessionId?: string | null;
  cwd?: string;
  phase?: string;
  turn?: number;
  step?: number;
  reason?: unknown;
  usage?: RunUsage;
  callId?: string | null;
  tool?: string | null;
  inputSummary?: string;
  inputPreview?: string;
  inputTruncated?: boolean;
  status?: string;
  length?: number;
  preview?: string;
  error?: string;
  message?: string;
  terminationReason?: string;
  exitCode?: number | null;
  cancelReason?: string;
  lastEventAgeSec?: number | null;
}

export interface TimelineTurn {
  runKey: string;
  turnIndex: number;
  source: 'agent' | 'panel';
  status: string;
  terminationReason: string | null;
  startedAt: number;
  endedAt: number | null;
  provider: string;
  model: string;
  reasoningEffort: string | null;
  permissionMode: PermissionMode;
  prompt: string;
  attachments: ChatAttachment[];
  answer: string;
  errorMessage: string | null;
  toolCallsCount: number;
  lastContextTokens: number;
  usage?: RunUsage;
  droppedCount?: number;
  events: TimelineEvent[];
}

interface SessionsListPayload {
  sessions: SessionSummary[];
  activeSessionsCount: number;
  archivedSessionsCount: number;
  activeCount: number;
  maxConcurrent: number;
  defaultCwd?: string;
  serverPid: number;
}

interface SessionTimelinePayload {
  mode: 'full' | 'delta';
  session: SessionSummary;
  turns?: TimelineTurn[];
  activeCursor?: {
    runKey: string | null;
    nextCursor: number;
    droppedBeforeCursor: number;
    hasMore: boolean;
  };
  delta?: {
    runKey: string;
    turnIndex: number;
    status: string;
    events: TimelineEvent[];
    nextCursor: number;
    droppedBeforeCursor: number;
    hasMore: boolean;
  };
  serverPid: number;
}

interface WorkspaceFileRow {
  relPath: string;
  name: string;
  size: number;
  ext: string;
  isImage: boolean;
}

interface PickableReply {
  replyId: string;
  runKey: string;
  turnIndex: number;
  seq: number;
  prompt: string;
  model: string;
  ts: number;
  text: string;
}

interface TraceGroupState {
  runKey: string;
  details: HTMLDetailsElement;
  summaryTextEl: HTMLElement;
  summaryErrEl: HTMLElement;
  summaryDurEl: HTMLElement;
  pulseEl: HTMLElement;
  railEl: HTMLElement;
  thinkingCount: number;
  firstThinkingPreview: string;
  firstThinkingItem: HTMLDetailsElement | null;
  toolCounts: Map<string, number>;
  totalTools: number;
  runningTools: number;
  errorTools: number;
  lastRunningToolLabel: string;
  firstTs: number;
  lastTs: number;
  stepUsage: RunUsage;
  isLive: boolean;
  userToggled: boolean;
}

interface ToolTraceEntry {
  details: HTMLDetailsElement;
  statusEl: HTMLElement;
  body: HTMLElement;
  toolName: string;
  target: string;
  state: 'running' | 'ok' | 'err' | 'ended';
  group: TraceGroupState;
}

const MAX_BRINGBACK_CHARS = 16000;
const MAX_LOCAL_FILE_BYTES = 4 * 1024 * 1024;
const RING_CIRCUMFERENCE = 2 * Math.PI * 9; // ~56.55
const ALL_EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

const UI_STRINGS = {
  en: {
    tabSessions: 'Sessions',
    tabSettings: 'Settings',
    filterActive: 'Active',
    filterArchived: 'Archived',
    newBtn: '+ New',
    newSessionFull: '+ New Session',
    goSettings: 'Open Settings',
    activeOf: (a: number, max: number) => `Slots ${a}/${max}`,
    emptyActiveTitle: 'No active DSH sessions yet.',
    emptyActiveHint: 'Start a 0-AGY-token session right here, or ask Antigravity to run a task with dsh_run.',
    emptyArchivedTitle: 'No archived sessions.',
    emptyArchivedHint: 'Use the ⋯ menu on any session to archive it here.',
    staleServerErr: 'Bridge MCP server is still running an older process. Refresh "agy-dsh-bridge_dsh-bridge" in Antigravity MCP Servers settings.',
    newDraftTitle: 'New Session',
    draftCwdLabel: 'Workspace',
    draftWelcomeTitle: 'Start a direct DSH session (0 AGY tokens)',
    draftWelcomeHint: 'Choose model, reasoning effort, permissions, or attach workspace/local files below.',
    backLabel: 'Back to sessions',
    stopBtn: 'Stop',
    copySid: 'Copy session_id',
    copiedSid: 'Copied session_id.',
    archiveAction: 'Archive session',
    unarchiveAction: 'Restore to active',
    deleteAction: 'Delete…',
    archivedOk: 'Session archived.',
    unarchivedOk: 'Session restored to active list.',
    deletedOk: 'Session deleted from bridge.',
    deletedWithDiskOk: 'Session deleted from bridge and ~/.dsh/sessions.',
    deleteRunningErr: 'Stop the running session before deleting it.',
    deleteTitle: 'Delete Session',
    deleteDesc: (title: string, sid: string | null) =>
      sid
        ? `Remove "${title}" (${sid}) from DSH Bridge?`
        : `Remove "${title}" from DSH Bridge?`,
    deleteDiskLabel: 'Also delete raw DSH session folder in ~/.dsh/sessions/',
    deleteDiskWarn: 'Irreversible. Do not check if DSH Web currently has this session open.',
    cancelBtn: 'Cancel',
    confirmDeleteBtn: 'Delete',
    pickHintBtn: 'Quote to Chat',
    sendPickedBtn: (n: number) => `Quote ${n} to Chat`,
    copyPickedBtn: (n: number) => `Copy ${n} Quoted`,
    clearPicks: 'Clear',
    pickReply: 'Quote',
    pickedReply: 'Quoted',
    copyReply: 'Copy',
    copiedReply: 'Copied reply.',
    sentToChatOk: (n: number) => `Quoted ${n} reply(ies) + session_id to main chat (0 AGY tokens until sent).`,
    copiedSummaryOk: (n: number) => `Copied ${n} quoted reply(ies) + session_id to clipboard.`,
    scrollBottom: 'Latest',
    thinkingLabel: 'Thinking',
    toolRunning: 'Running',
    toolOk: 'OK',
    toolErr: 'Error',
    toolEnded: 'Ended',
    toolInputLabel: 'Input',
    toolResultLabel: 'Output',
    traceThinkingLive: 'Thinking…',
    traceRunningTool: (label: string) => `Running ${label}…`,
    traceLiveToolsSuffix: (n: number) => ` · ${n} tool${n === 1 ? '' : 's'}`,
    traceThoughtAndTools: (n: number, breakdown: string) =>
      `Thought · ${n} tool${n === 1 ? '' : 's'}${breakdown ? ` (${breakdown})` : ''}`,
    traceToolsOnly: (n: number, breakdown: string) =>
      `${n} tool${n === 1 ? '' : 's'}${breakdown ? ` (${breakdown})` : ''}`,
    traceThinkingCount: (n: number) => `Thought process (${n})`,
    traceThoughtSingle: 'Thought process',
    traceErrCount: (n: number) => `${n} err`,
    toolsShort: (n: number) => `${n} tool${n === 1 ? '' : 's'}`,
    interimTag: 'Update',
    sourceAgent: 'AGY',
    sourcePanel: 'Sidebar',
    replyTitle: 'DSH',
    finalAnswerTitle: 'DSH',
    errorTitle: 'Error',
    turnsCount: (n: number) => `${n} turn${n === 1 ? '' : 's'}`,
    pendingSid: 'initializing…',
    droppedNotice: (n: number) => `${n} earlier events were trimmed by the bounded ring buffer.`,
    quietBanner: (sec: number) => `Thinking · quiet ${sec}s (step-commit output)`,
    quietBannerTip: 'DSH emits progress at step commit points; pauses during deep reasoning are normal.',
    composerPlaceholder: 'Message DSH (Enter to send, Shift+Enter newline, Ctrl+V paste image)…',
    composerBusyPlaceholder: 'This session is running… click Stop or wait for completion.',
    sendBtn: 'Send',
    sendingBtn: 'Sending…',
    startedOk: 'Session started in background (0 AGY tokens).',
    followupOk: 'Message sent (0 AGY tokens).',
    cancelRequested: 'Cancellation signal sent to DSH process tree.',
    attachTabWs: 'Workspace',
    attachTabLocal: 'Local / Image',
    wsSearchPlaceholder: 'Search files in workspace…',
    wsEmpty: 'No matching files found in workspace.',
    wsLoading: 'Searching workspace…',
    attachLocalHint: 'Choose local files or images (≤ 4 MiB each), or press Ctrl+V in the composer to paste a screenshot.',
    attachPickLocal: 'Choose Local File(s)…',
    stagingFile: (name: string) => `Staging ${name}…`,
    stagedOk: (name: string) => `Attached ${name}.`,
    fileTooLarge: (name: string) => `"${name}" exceeds the 4 MiB limit.`,
    visionWarn: 'Selected model may not support images; consider switching to a vision-capable model.',
    modelSearchPlaceholder: 'Search models or providers…',
    noModels: 'No matching models.',
    reasoningLabel: 'Reasoning',
    effortAuto: 'Auto',
    effortNone: 'Not adjustable',
    ctxTitle: 'Context Window Occupancy',
    ctxNoData: 'No token usage recorded yet. Occupancy appears after the first completed step.',
    ctxUsedOf: (used: string, win: string, pct: string) => `${used} / ${win} (${pct})`,
    ctxUsedOnly: (used: string) => `${used} tokens (window unknown)`,
    ctxCumulative: 'Session cumulative usage',
    ctxFormulaNote: 'Measured from DSH latest step prompt pressure (input + cacheRead + cacheWrite).',
    permShort: {
      'read-only': 'Read-only',
      'workspace-write': 'Workspace',
      auto: 'Auto Review',
      'danger-full-access': '⚠ Full Access',
    },
    permDesc: {
      'read-only': 'Read files under workspace only; cannot edit.',
      'workspace-write': 'Edit files under workspace inside sandbox.',
      auto: 'LLM Auto Review checks each tool call before unsandboxed execution.',
      'danger-full-access': 'High risk: unfiltered host access without sandbox or Auto Review.',
    },
    autoReviewMissing: 'Requires @deepseek-ai/dsh-experimental-auto-review',
    statusLabels: {
      running: 'Running',
      completed: 'Done',
      failed: 'Failed',
      cancelled: 'Cancelled',
      timed_out: 'Timed out',
      idle_timeout: 'Idle timeout',
      startup_timeout: 'Start timeout',
    },
    chars: (n: number) => `${n} chars`,
    justNow: 'just now',
    minsAgo: (m: number) => `${m}m ago`,
    hoursAgo: (h: number) => `${h}h ago`,
    daysAgo: (d: number) => `${d}d ago`,
  },
  zh: {
    tabSessions: '会话',
    tabSettings: '设置',
    filterActive: '活跃',
    filterArchived: '已归档',
    newBtn: '+ 新会话',
    newSessionFull: '+ 新建会话',
    goSettings: '前往设置',
    activeOf: (a: number, max: number) => `并发 ${a}/${max}`,
    emptyActiveTitle: '暂无活跃会话',
    emptyActiveHint: '点击「+ 新建会话」直接与 DSH 零 AGY 额度对话，或在主对话让 Antigravity 调用 dsh_run。',
    emptyArchivedTitle: '暂无已归档会话',
    emptyArchivedHint: '在活跃列表点击会话右侧「⋯」即可归档过期会话。',
    staleServerErr: '检测到桥接器后端仍是旧进程，请在 Antigravity 的 MCP Servers 设置中刷新「agy-dsh-bridge_dsh-bridge」后再试。',
    newDraftTitle: '新会话',
    draftCwdLabel: '工作区目录',
    draftWelcomeTitle: '直接与 DSH 对话（0 AGY token 消耗）',
    draftWelcomeHint: '可在下方自由切换模型、思考深度、四档权限，或通过「+」添加工作区文件与本机图片。',
    backLabel: '返回会话列表',
    stopBtn: '停止',
    copySid: '复制 session_id',
    copiedSid: '已复制 session_id。',
    archiveAction: '归档会话',
    unarchiveAction: '取消归档',
    deleteAction: '删除会话…',
    archivedOk: '会话已归档。',
    unarchivedOk: '已恢复到活跃会话列表。',
    deletedOk: '已从桥接器移除该会话。',
    deletedWithDiskOk: '已删除桥接器记录并清理 ~/.dsh/sessions 原始目录。',
    deleteRunningErr: '请先停止正在运行的会话再删除。',
    deleteTitle: '删除会话',
    deleteDesc: (title: string, sid: string | null) =>
      sid
        ? `确定要从 DSH Bridge 中删除「${title}」（${sid}）吗？`
        : `确定要从 DSH Bridge 中删除「${title}」吗？`,
    deleteDiskLabel: '同时清理 ~/.dsh/sessions/ 下的原始会话目录',
    deleteDiskWarn: '不可恢复；若 DSH Web 当前正打开此会话，请勿勾选。',
    cancelBtn: '取消',
    confirmDeleteBtn: '确认删除',
    pickHintBtn: '引用到主对话',
    sendPickedBtn: (n: number) => `引用到对话 (${n})`,
    copyPickedBtn: (n: number) => `复制引用 (${n})`,
    clearPicks: '清空',
    pickReply: '引用',
    pickedReply: '已引用',
    copyReply: '复制',
    copiedReply: '已复制该条回复。',
    sentToChatOk: (n: number) => `已将 ${n} 条引用回复与 session_id 附到主对话输入框（发送前 0 AGY token）。`,
    copiedSummaryOk: (n: number) => `已复制 ${n} 条引用回复与 session_id 到剪贴板。`,
    scrollBottom: '回到底部',
    thinkingLabel: '思考',
    toolRunning: '执行中',
    toolOk: '完成',
    toolErr: '出错',
    toolEnded: '已结束',
    toolInputLabel: '调用参数',
    toolResultLabel: '返回结果',
    traceThinkingLive: '思考中…',
    traceRunningTool: (label: string) => `执行 ${label}…`,
    traceLiveToolsSuffix: (n: number) => ` · 已调用 ${n} 次工具`,
    traceThoughtAndTools: (n: number, breakdown: string) =>
      `已思考 · 调用 ${n} 次工具${breakdown ? `（${breakdown}）` : ''}`,
    traceToolsOnly: (n: number, breakdown: string) =>
      `调用 ${n} 次工具${breakdown ? `（${breakdown}）` : ''}`,
    traceThinkingCount: (n: number) => `思考过程（${n} 段）`,
    traceThoughtSingle: '思考过程',
    traceErrCount: (n: number) => `${n} 项出错`,
    toolsShort: (n: number) => `${n} 次工具`,
    interimTag: '过程',
    sourceAgent: '主代理',
    sourcePanel: '侧边栏',
    replyTitle: 'DSH',
    finalAnswerTitle: 'DSH',
    errorTitle: '错误',
    turnsCount: (n: number) => `${n} 轮`,
    pendingSid: '建立会话中…',
    droppedNotice: (n: number) => `较早的 ${n} 条事件已由有界环形缓冲自动淘汰。`,
    quietBanner: (sec: number) => `思考中 · 已静默 ${sec}s（DSH 按步提交输出）`,
    quietBannerTip: 'DSH 按步骤提交点输出，深度思考期间出现静默属正常现象。',
    composerPlaceholder: '向 DSH 发送消息（Enter 发送，Shift+Enter 换行，Ctrl+V 粘贴截图）…',
    composerBusyPlaceholder: '该会话正在运行中，可点击右侧「停止」或等待完成…',
    sendBtn: '发送',
    sendingBtn: '发送中…',
    startedOk: '已发起新 DSH 会话（0 AGY token）。',
    followupOk: '消息已发送（0 AGY token）。',
    cancelRequested: '已向 DSH 子进程树发送终止信号。',
    attachTabWs: '工作区文件',
    attachTabLocal: '本机 / 截图',
    wsSearchPlaceholder: '搜索工作区文件…',
    wsEmpty: '工作区中没有找到匹配文件。',
    wsLoading: '正在搜索工作区…',
    attachLocalHint: '可选择本机文件或图片（单文件 ≤ 4 MiB），也可在输入框直接 Ctrl+V 粘贴截图。',
    attachPickLocal: '选择本机文件…',
    stagingFile: (name: string) => `正在暂存 ${name}…`,
    stagedOk: (name: string) => `已添加附件 ${name}。`,
    fileTooLarge: (name: string) => `「${name}」超过单文件 4 MiB 上限。`,
    visionWarn: '当前所选模型可能不支持识图，建议切换支持图像的模型。',
    modelSearchPlaceholder: '搜索模型或渠道…',
    noModels: '没有找到匹配的模型。',
    reasoningLabel: '思考深度',
    effortAuto: '自动',
    effortNone: '不支持调整',
    ctxTitle: '上下文窗口占用',
    ctxNoData: '暂无 token 用量记录，完成首个推理步骤后将自动更新占用圆环。',
    ctxUsedOf: (used: string, win: string, pct: string) => `${used} / ${win}（${pct}）`,
    ctxUsedOnly: (used: string) => `${used} tokens（窗口上限未知）`,
    ctxCumulative: '本会话累计消耗',
    ctxFormulaNote: '按 DSH 最近一步请求上下文压力（input + cacheRead + cacheWrite）实时计算。',
    permShort: {
      'read-only': '只读',
      'workspace-write': '工作区写入',
      auto: 'AI 审查',
      'danger-full-access': '⚠ 全权限',
    },
    permDesc: {
      'read-only': '仅读取工作区文件，不能修改文件。',
      'workspace-write': '允许在沙箱内修改当前工作区文件。',
      auto: '每条操作先经 Auto Review 审查，再以无沙箱权限执行。',
      'danger-full-access': '高风险：无沙箱、无审查的完全主机权限，请谨慎使用。',
    },
    autoReviewMissing: '需要安装 @deepseek-ai/dsh-experimental-auto-review',
    statusLabels: {
      running: '运行中',
      completed: '已完成',
      failed: '失败',
      cancelled: '已取消',
      timed_out: '已超时',
      idle_timeout: '空闲超时',
      startup_timeout: '启动超时',
    },
    chars: (n: number) => `${n} 字符`,
    justNow: '刚刚',
    minsAgo: (m: number) => `${m} 分钟前`,
    hoursAgo: (h: number) => `${h} 小时前`,
    daysAgo: (d: number) => `${d} 天前`,
  },
};

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.max(0, Math.round(n)));
}

function fmtSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fmtClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

function fmtRelTime(ts: number, lang: UiLang): string {
  const t = UI_STRINGS[lang];
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return t.justNow;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return t.minsAgo(mins);
  const hours = Math.floor(mins / 60);
  if (hours < 24) return t.hoursAgo(hours);
  const days = Math.floor(hours / 24);
  if (days < 14) return t.daysAgo(days);
  try {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  } catch {
    return '';
  }
}

function fmtDurationShort(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return '';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

function fmtCompactChars(n: number, lang: UiLang): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return lang === 'zh' ? `${n}字` : `${n}ch`;
}

function formatToolBreakdown(counts: Map<string, number>): string {
  const entries = [...counts.entries()];
  if (!entries.length) return '';
  const shown = entries.slice(0, 3).map(([name, cnt]) => (cnt > 1 ? `${name} ×${cnt}` : name));
  const extra = entries.length - shown.length;
  if (extra > 0) shown.push(`+${extra}`);
  return shown.join(' · ');
}

function mergeUsageInto(target: RunUsage, src: RunUsage | undefined) {
  if (!src) return;
  if (typeof src.inputTokens === 'number') target.inputTokens = (target.inputTokens || 0) + src.inputTokens;
  if (typeof src.outputTokens === 'number') target.outputTokens = (target.outputTokens || 0) + src.outputTokens;
  if (typeof src.reasoningTokens === 'number') {
    target.reasoningTokens = (target.reasoningTokens || 0) + src.reasoningTokens;
  }
  if (typeof src.cacheReadTokens === 'number') {
    target.cacheReadTokens = (target.cacheReadTokens || 0) + src.cacheReadTokens;
  }
}

function fmtUsageLine(usage: RunUsage | undefined): string {
  if (!usage) return '';
  const parts: string[] = [];
  if (typeof usage.inputTokens === 'number' && usage.inputTokens > 0) parts.push(`in ${fmtTokens(usage.inputTokens)}`);
  if (typeof usage.outputTokens === 'number' && usage.outputTokens > 0) parts.push(`out ${fmtTokens(usage.outputTokens)}`);
  if (typeof usage.reasoningTokens === 'number' && usage.reasoningTokens > 0) {
    parts.push(`reason ${fmtTokens(usage.reasoningTokens)}`);
  }
  if (typeof usage.cacheReadTokens === 'number' && usage.cacheReadTokens > 0) {
    parts.push(`cache ${fmtTokens(usage.cacheReadTokens)}`);
  }
  return parts.join(' · ');
}

function baseNameOf(p: string): string {
  if (!p) return '';
  const norm = p.replace(/[\\/]+$/, '');
  const idx = Math.max(norm.lastIndexOf('/'), norm.lastIndexOf('\\'));
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function statusTone(status: SessionSummary['status']): 'ok' | 'warn' | 'err' | 'running' {
  if (status === 'running') return 'running';
  if (status === 'completed') return 'ok';
  if (status === 'cancelled') return 'warn';
  return 'err';
}

function shortSid(sid: string | null): string {
  if (!sid) return '';
  return sid.length > 20 ? `${sid.slice(0, 18)}…` : sid;
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fallback below */
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const comma = res.indexOf(',');
      resolve(comma >= 0 ? res.slice(comma + 1) : res);
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

function hidePopoverSafe(el: HTMLElement | null) {
  if (!el) return;
  try {
    if (typeof (el as HTMLElement & { hidePopover?: () => void }).hidePopover === 'function') {
      if (el.matches(':popover-open')) {
        (el as HTMLElement & { hidePopover: () => void }).hidePopover();
      }
    }
  } catch {
    /* ignore */
  }
}

function showPopoverSafe(el: HTMLElement | null) {
  if (!el) return;
  try {
    if (typeof (el as HTMLElement & { showPopover?: () => void }).showPopover === 'function') {
      (el as HTMLElement & { showPopover: () => void }).showPopover();
    }
  } catch {
    /* ignore */
  }
}

export interface SessionsControllerOptions {
  app: App;
  getLang: () => UiLang;
  getSettings: () => SettingsCatalogBridge | null;
  showBanner: (msg: string, kind: 'ok' | 'err' | null) => void;
  onActiveTabChange: (tab: ActiveTab) => void;
}

export class SessionsController {
  private app: App;
  private getLang: () => UiLang;
  private getSettings: () => SettingsCatalogBridge | null;
  private showBanner: (msg: string, kind: 'ok' | 'err' | null) => void;
  private onActiveTabChange: (tab: ActiveTab) => void;

  private activeTab: ActiveTab = 'settings';
  private userPickedTab = false;
  private viewMode: 'list' | 'chat' = 'list';
  private filterMode: 'active' | 'archived' = 'active';
  private isDraftMode = false;

  // Session list state
  private sessions: SessionSummary[] = [];
  private activeSessionsCount = 0;
  private archivedSessionsCount = 0;
  private activeCount = 0;
  private maxConcurrent = 3;
  private defaultCwd = '';
  private serverPid: number | null = null;
  private lastSnapshotTime = Date.now();

  // Active chat state
  private activeSessionKey: string | null = null;
  private activeSession: SessionSummary | null = null;
  private renderedSessionKey: string | null = null;
  private cursorRunKey: string | null = null;
  private cursorSeq = 0;
  private lastRenderedTextByRun = new Map<string, string>();
  private lastAssistantByRun = new Map<string, { card: HTMLElement; interimBadge: HTMLElement | null; text: string }>();
  private activeTraceByRun = new Map<string, TraceGroupState>();
  private tracesByRun = new Map<string, TraceGroupState[]>();
  private toolEntries = new Map<string, ToolTraceEntry>();
  private turnPrompts = new Map<string, { prompt: string; model: string; turnIndex: number }>();
  private replyRegistry = new Map<string, PickableReply>();
  private pickedReplyIds = new Set<string>();
  private autoScroll = true;

  // Composer state
  private composerModel: { provider: string; model: string } | null = null;
  private composerEffort: string | null = null;
  private composerPermission: PermissionMode = 'read-only';
  private composerDirtyModel = false;
  private composerDirtyPerm = false;
  private composerAttachments: ChatAttachment[] = [];
  private sendingMessage = false;
  private stagingCount = 0;

  // Workspace file search state
  private wsSearchTimer: ReturnType<typeof setTimeout> | null = null;
  private wsFiles: WorkspaceFileRow[] = [];
  private wsLoading = false;
  private attachTab: 'ws' | 'local' = 'ws';

  // Popover / dialog target state
  private menuTargetKey: string | null = null;
  private deleteTargetSession: SessionSummary | null = null;

  // Polling state
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private pollInFlight = false;

  constructor(opts: SessionsControllerOptions) {
    this.app = opts.app;
    this.getLang = opts.getLang;
    this.getSettings = opts.getSettings;
    this.showBanner = opts.showBanner;
    this.onActiveTabChange = opts.onActiveTabChange;
    this.bindEvents();
  }

  private el<T extends HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
  }

  private t() {
    return UI_STRINGS[this.getLang()];
  }

  private canUpdateModelContext(): boolean {
    const caps = this.app.getHostCapabilities();
    return Boolean(caps && (caps as Record<string, unknown>).updateModelContext);
  }

  private openExternalLink(url: string) {
    const caps = this.app.getHostCapabilities();
    if (caps && (caps as Record<string, unknown>).openLinks && typeof this.app.openLink === 'function') {
      void this.app.openLink({ url }).catch(() => {
        window.open(url, '_blank', 'noopener,noreferrer');
      });
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  private getCurrentCwd(): string {
    if (this.isDraftMode) {
      const val = this.el<HTMLInputElement>('draft-cwd-input').value.trim();
      return val || this.defaultCwd || this.getSettings()?.defaultCwd || '';
    }
    return this.activeSession?.cwd || this.defaultCwd || this.getSettings()?.defaultCwd || '';
  }

  private findModelMeta(sel: { provider: string; model: string } | null): {
    provider: CatalogProviderItem | null;
    model: CatalogModelItem | null;
  } {
    const snap = this.getSettings();
    if (!snap) return { provider: null, model: null };
    const target = sel || { provider: snap.defaultModel.provider, model: snap.defaultModel.model };
    const provider = snap.providers.find((p) => p.id === target.provider) ?? null;
    const model = provider?.models.find((m) => m.id === target.model) ?? null;
    return { provider, model };
  }

  private bindEvents() {
    this.el('tab-runs').addEventListener('click', () => {
      this.userPickedTab = true;
      this.setActiveTab('runs');
      void this.pollNow(true);
    });
    this.el('tab-settings').addEventListener('click', () => {
      this.userPickedTab = true;
      this.setActiveTab('settings');
    });
    this.el('runs-go-settings').addEventListener('click', () => {
      this.userPickedTab = true;
      this.setActiveTab('settings');
    });

    // Session list filters & actions
    this.el('filter-active-btn').addEventListener('click', () => {
      if (this.filterMode !== 'active') {
        this.filterMode = 'active';
        this.renderSessionsList();
      }
    });
    this.el('filter-archived-btn').addEventListener('click', () => {
      if (this.filterMode !== 'archived') {
        this.filterMode = 'archived';
        this.renderSessionsList();
      }
    });
    this.el('runs-refresh-btn').addEventListener('click', () => {
      void this.pollNow(true);
    });
    this.el('new-session-btn').addEventListener('click', () => {
      this.openNewSessionDraft();
    });
    this.el('empty-new-session-btn').addEventListener('click', () => {
      this.openNewSessionDraft();
    });

    // Chat header actions
    this.el('chat-back-btn').addEventListener('click', () => {
      this.openSessionsList();
    });
    this.el('chat-stop-btn').addEventListener('click', () => {
      if (this.activeSession?.activeRunKey) {
        void this.cancelRun(this.activeSession.activeRunKey);
      }
    });
    this.el('chat-more-btn').addEventListener('click', (e) => {
      if (!this.activeSession) return;
      this.openActionMenuFor(this.activeSession, e.currentTarget as HTMLElement);
    });
    this.el('chat-sid-chip').addEventListener('click', () => {
      if (this.activeSession?.sessionId) {
        void this.copySid(this.activeSession.sessionId);
      }
    });
    this.el('chat-clear-picks-btn').addEventListener('click', () => {
      this.clearPickedReplies();
    });
    this.el('chat-send-picked-btn').addEventListener('click', () => {
      void this.bringSelectedRepliesToMainChat();
    });

    // Smart auto-scroll & floating scroll-to-bottom button
    const streamEl = this.el('chat-stream');
    streamEl.addEventListener('scroll', () => {
      const nearBottom = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 64;
      this.autoScroll = nearBottom;
      this.el('chat-scroll-bottom-btn').hidden = nearBottom;
    });
    this.el('chat-scroll-bottom-btn').addEventListener('click', () => {
      this.autoScroll = true;
      this.el('chat-scroll-bottom-btn').hidden = true;
      streamEl.scrollTo({ top: streamEl.scrollHeight, behavior: 'smooth' });
    });

    // Composer form, IME-safe Enter, and image paste
    const composerForm = this.el<HTMLFormElement>('chat-composer');
    const composerInput = this.el<HTMLTextAreaElement>('composer-input');
    composerForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!this.isDraftMode && this.activeSession?.status === 'running' && this.activeSession.canCancel && this.activeSession.activeRunKey) {
        void this.cancelRun(this.activeSession.activeRunKey);
        return;
      }
      void this.submitMessage();
    });
    composerInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        // IME safety check (Modern Web Guidance: isComposing + keyCode 229 fallback)
        if (e.isComposing || e.keyCode === 229) return;
        composerForm.requestSubmit();
      }
    });
    composerInput.addEventListener('paste', (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void this.stageLocalFiles(imageFiles, true);
      }
    });

    // Popover: Attachment picker
    this.el('attach-tab-ws').addEventListener('click', () => {
      this.setAttachTab('ws');
    });
    this.el('attach-tab-local').addEventListener('click', () => {
      this.setAttachTab('local');
    });
    this.el('composer-attach-popover').addEventListener('toggle', (e) => {
      const ev = e as ToggleEvent;
      if (ev.newState === 'open') {
        if (this.attachTab === 'ws') {
          void this.fetchWorkspaceFiles(this.el<HTMLInputElement>('ws-file-search').value);
          this.el<HTMLInputElement>('ws-file-search').focus();
        }
      }
    });
    this.el<HTMLInputElement>('ws-file-search').addEventListener('input', () => {
      if (this.wsSearchTimer) clearTimeout(this.wsSearchTimer);
      this.wsSearchTimer = setTimeout(() => {
        void this.fetchWorkspaceFiles(this.el<HTMLInputElement>('ws-file-search').value);
      }, 180);
    });
    this.el('attach-pick-local-btn').addEventListener('click', () => {
      this.el<HTMLInputElement>('local-file-input').click();
    });
    this.el<HTMLInputElement>('local-file-input').addEventListener('change', (e) => {
      const input = e.target as HTMLInputElement;
      const files = input.files ? Array.from(input.files) : [];
      input.value = '';
      if (files.length > 0) {
        void this.stageLocalFiles(files, false);
      }
    });

    // Popover: Model & reasoning effort picker
    this.el('composer-model-popover').addEventListener('toggle', (e) => {
      const ev = e as ToggleEvent;
      if (ev.newState === 'open') {
        this.renderModelPopover();
        this.el<HTMLInputElement>('composer-model-search').focus();
      }
    });
    this.el<HTMLInputElement>('composer-model-search').addEventListener('input', () => {
      this.renderModelPopover();
    });

    // Popover: Permission picker
    this.el('composer-perm-popover').addEventListener('toggle', (e) => {
      const ev = e as ToggleEvent;
      if (ev.newState === 'open') {
        this.renderPermissionPopover();
      }
    });

    // Popover: Context occupancy details
    this.el('composer-ctx-popover').addEventListener('toggle', (e) => {
      const ev = e as ToggleEvent;
      if (ev.newState === 'open') {
        this.renderContextPopover();
      }
    });

    // Shared Session Action Menu items
    this.el('menu-copy-sid').addEventListener('click', () => {
      const s = this.getMenuTargetSession();
      hidePopoverSafe(this.el('session-action-menu'));
      if (s?.sessionId) void this.copySid(s.sessionId);
    });
    this.el('menu-archive').addEventListener('click', () => {
      const s = this.getMenuTargetSession();
      hidePopoverSafe(this.el('session-action-menu'));
      if (s) void this.toggleArchiveSession(s);
    });
    this.el('menu-delete').addEventListener('click', () => {
      const s = this.getMenuTargetSession();
      hidePopoverSafe(this.el('session-action-menu'));
      if (s) this.openDeleteDialog(s);
    });

    // Native <dialog> delete confirmation close handler (Modern Web Guidance)
    const deleteDialog = this.el<HTMLDialogElement>('delete-session-dialog');
    deleteDialog.addEventListener('close', () => {
      const action = deleteDialog.returnValue;
      deleteDialog.returnValue = '';
      const target = this.deleteTargetSession;
      this.deleteTargetSession = null;
      if (action === 'delete' && target) {
        const deleteDisk = this.el<HTMLInputElement>('delete-disk-checkbox').checked;
        void this.executeDeleteSession(target, deleteDisk);
      }
    });

    document.addEventListener('visibilitychange', () => {
      this.scheduleNextPoll();
      if (!document.hidden && this.activeTab === 'runs') {
        void this.pollNow();
      }
    });
  }

  public start() {
    this.applyTranslations();
    void this.pollNow(true);
    if (!this.tickTimer) {
      this.tickTimer = setInterval(() => this.tickLiveCounters(), 1000);
    }
  }

  public onSettingsUpdated(snap: SettingsCatalogBridge) {
    if (snap.defaultCwd && !this.defaultCwd) {
      this.defaultCwd = snap.defaultCwd;
    }
    if (this.isDraftMode && !this.el<HTMLInputElement>('draft-cwd-input').value.trim() && this.defaultCwd) {
      this.el<HTMLInputElement>('draft-cwd-input').value = this.defaultCwd;
    }
    if (this.isDraftMode && !this.composerDirtyModel) {
      this.composerModel = { provider: snap.defaultModel.provider, model: snap.defaultModel.model };
      this.composerEffort = snap.effective.defaultReasoningEffort ?? snap.defaultModel.reasoningEffort ?? null;
    }
    if (this.isDraftMode && !this.composerDirtyPerm) {
      this.composerPermission = snap.effective.defaultPermissionMode || 'read-only';
    }
    this.renderComposerControls();
    this.renderContextRing();
  }

  public setActiveTab(tab: ActiveTab) {
    this.activeTab = tab;
    const runsTab = this.el('tab-runs');
    const settingsTab = this.el('tab-settings');
    const runsPanel = this.el('panel-runs');
    const settingsPanel = this.el('panel-settings');

    runsTab.setAttribute('aria-selected', tab === 'runs' ? 'true' : 'false');
    settingsTab.setAttribute('aria-selected', tab === 'settings' ? 'true' : 'false');
    runsPanel.hidden = tab !== 'runs';
    settingsPanel.hidden = tab !== 'settings';
    document.body.classList.toggle('is-sessions-view', tab === 'runs');
    this.el('page-footer').hidden = tab === 'runs';

    this.onActiveTabChange(tab);
    this.scheduleNextPoll();
  }

  public applyTranslations() {
    const t = this.t();
    this.el('tab-runs-label').textContent = t.tabSessions;
    this.el('tab-settings-label').textContent = t.tabSettings;
    this.el('filter-active-label').textContent = t.filterActive;
    this.el('filter-archived-label').textContent = t.filterArchived;
    this.el('new-session-btn').textContent = t.newBtn;
    this.el('empty-new-session-btn').textContent = t.newSessionFull;
    this.el('runs-go-settings').textContent = t.goSettings;
    this.el('chat-back-btn').title = t.backLabel;
    this.el('chat-back-btn').setAttribute('aria-label', t.backLabel);
    this.el('chat-stop-btn').textContent = t.stopBtn;
    this.el('lbl-draft-cwd').textContent = t.draftCwdLabel;
    this.el('chat-clear-picks-btn').textContent = t.clearPicks;
    this.el('lbl-scroll-bottom').textContent = t.scrollBottom;
    this.el('attach-tab-ws').textContent = t.attachTabWs;
    this.el('attach-tab-local').textContent = t.attachTabLocal;
    this.el<HTMLInputElement>('ws-file-search').placeholder = t.wsSearchPlaceholder;
    this.el('attach-local-hint').textContent = t.attachLocalHint;
    this.el('attach-pick-local-btn').textContent = t.attachPickLocal;
    this.el<HTMLInputElement>('composer-model-search').placeholder = t.modelSearchPlaceholder;
    this.el('lbl-composer-effort').textContent = t.reasoningLabel;
    this.el('delete-dialog-title').textContent = t.deleteTitle;
    this.el('delete-disk-label').textContent = t.deleteDiskLabel;
    this.el('delete-disk-warn').textContent = t.deleteDiskWarn;
    this.el('delete-cancel-btn').textContent = t.cancelBtn;
    this.el('delete-confirm-btn').textContent = t.confirmDeleteBtn;

    this.renderSessionsList();
    this.renderChatHeader();
    this.renderComposerControls();
    this.renderContextRing();
    this.renderAttachmentsTray();
    this.refreshAllTraceSummaries();
    this.tickLiveCounters();
  }

  private scheduleNextPoll() {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    const hasRunning = this.activeCount > 0 || this.activeSession?.status === 'running';
    const fast = !document.hidden && this.activeTab === 'runs' && (this.viewMode === 'chat' || hasRunning);
    const intervalMs = fast ? 1000 : !document.hidden && this.activeTab === 'runs' ? 2500 : 5000;
    this.pollTimer = setTimeout(() => {
      void this.pollNow();
    }, intervalMs);
  }

  public async pollNow(forceFullChat = false) {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const listRes = await this.app.callServerTool({
        name: 'dsh_sessions_list',
        arguments: { includeArchived: true },
      });
      if (listRes.isError) {
        const errText = listRes.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || '';
        if (errText.includes('Unknown tool')) {
          this.showBanner(this.t().staleServerErr, 'err');
        }
      } else if (listRes.structuredContent) {
        const payload = listRes.structuredContent as unknown as SessionsListPayload;
        this.sessions = Array.isArray(payload.sessions) ? payload.sessions : [];
        this.activeSessionsCount = typeof payload.activeSessionsCount === 'number' ? payload.activeSessionsCount : 0;
        this.archivedSessionsCount = typeof payload.archivedSessionsCount === 'number' ? payload.archivedSessionsCount : 0;
        this.activeCount = typeof payload.activeCount === 'number' ? payload.activeCount : 0;
        this.maxConcurrent = typeof payload.maxConcurrent === 'number' ? payload.maxConcurrent : 3;
        if (payload.defaultCwd) this.defaultCwd = payload.defaultCwd;
        this.serverPid = typeof payload.serverPid === 'number' ? payload.serverPid : this.serverPid;
        this.lastSnapshotTime = Date.now();

        if (!this.userPickedTab && this.sessions.length > 0 && this.activeTab !== 'runs') {
          this.setActiveTab('runs');
        }

        this.renderTabBadge();
        this.renderSessionsList();
      }

      if (this.activeTab === 'runs' && this.viewMode === 'chat' && !this.isDraftMode && this.activeSessionKey) {
        await this.fetchActiveTimeline(forceFullChat || this.renderedSessionKey !== this.activeSessionKey);
      }
    } catch {
      /* tolerate transient poll failures */
    } finally {
      this.pollInFlight = false;
      this.scheduleNextPoll();
    }
  }

  private renderTabBadge() {
    const badge = this.el('tab-runs-badge');
    if (this.activeCount > 0) {
      badge.hidden = false;
      badge.textContent = String(this.activeCount);
      badge.className = 'tab-badge is-running';
    } else if (this.activeSessionsCount > 0) {
      badge.hidden = false;
      badge.textContent = String(this.activeSessionsCount);
      badge.className = 'tab-badge';
    } else {
      badge.hidden = true;
      badge.textContent = '';
    }
  }

  private renderSessionsList() {
    const t = this.t();
    this.el('filter-active-btn').setAttribute('aria-pressed', this.filterMode === 'active' ? 'true' : 'false');
    this.el('filter-archived-btn').setAttribute('aria-pressed', this.filterMode === 'archived' ? 'true' : 'false');
    this.el('filter-active-count').textContent = String(this.activeSessionsCount);
    this.el('filter-archived-count').textContent = String(this.archivedSessionsCount);

    const pidPart = this.serverPid ? ` · PID ${this.serverPid}` : '';
    this.el('runs-meta').textContent = `${t.activeOf(this.activeCount, this.maxConcurrent)}${pidPart}`;

    const visible = this.sessions.filter((s) => (this.filterMode === 'archived' ? s.archived : !s.archived));
    const emptyBox = this.el('runs-empty');
    const listBox = this.el('sessions-list');

    if (visible.length === 0) {
      emptyBox.hidden = false;
      listBox.hidden = true;
      listBox.replaceChildren();
      this.el('runs-empty-title').textContent =
        this.filterMode === 'archived' ? t.emptyArchivedTitle : t.emptyActiveTitle;
      this.el('runs-empty-hint').textContent =
        this.filterMode === 'archived' ? t.emptyArchivedHint : t.emptyActiveHint;
      this.el('empty-new-session-btn').hidden = this.filterMode === 'archived';
      this.el('runs-go-settings').hidden = this.filterMode === 'archived';
      return;
    }

    emptyBox.hidden = true;
    listBox.hidden = false;
    listBox.replaceChildren();

    for (const s of visible) {
      const row = document.createElement('div');
      row.className = `session-row${s.status === 'running' ? ' is-running' : ''}`;
      row.setAttribute('role', 'button');
      row.tabIndex = 0;

      const openThis = () => {
        this.openSessionChat(s);
      };
      row.addEventListener('click', openThis);
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openThis();
        }
      });

      const body = document.createElement('div');
      body.className = 'session-row-main';

      const line1 = document.createElement('div');
      line1.className = 'session-row-top';

      const dot = document.createElement('span');
      const tone = statusTone(s.status);
      dot.className = `status-dot is-${tone}`;
      dot.title = t.statusLabels[s.status] || s.status;

      const title = document.createElement('span');
      title.className = 'session-row-title';
      title.textContent = s.title || s.sessionKey;

      const time = document.createElement('span');
      time.className = 'session-row-time';
      time.textContent = s.status === 'running' ? t.statusLabels.running : fmtRelTime(s.updatedAt, this.getLang());

      line1.append(dot, title, time);

      const line2 = document.createElement('div');
      line2.className = 'session-row-meta';

      const metaParts: Array<{ text: string; mono?: boolean; title?: string }> = [];
      if (s.model || s.provider) {
        metaParts.push({ text: s.model || s.provider });
      }
      metaParts.push({ text: t.turnsCount(s.turnCount || 1) });
      if (s.toolCallsCount > 0) {
        metaParts.push({ text: t.toolsShort(s.toolCallsCount) });
      }
      if (s.lastContextTokens > 0 && s.contextWindow) {
        const pct = Math.min(100, Math.round((s.lastContextTokens / s.contextWindow) * 100));
        metaParts.push({ text: `${pct}%`, mono: true });
      }
      if (!s.sessionId) {
        metaParts.push({ text: t.pendingSid, mono: true });
      }
      if (s.sessionId) {
        row.title = `${s.title || s.sessionKey}\n${s.sessionId}`;
      }

      metaParts.forEach((part, idx) => {
        if (idx > 0) {
          const sep = document.createElement('span');
          sep.className = 'session-meta-sep';
          sep.setAttribute('aria-hidden', 'true');
          sep.textContent = '·';
          line2.appendChild(sep);
        }
        const span = document.createElement('span');
        span.className = part.mono ? 'session-meta-item is-mono' : 'session-meta-item';
        span.textContent = part.text;
        if (part.title) span.title = part.title;
        line2.appendChild(span);
      });

      body.append(line1, line2);

      if (s.status === 'running' && s.lastActivity) {
        const liveLine = document.createElement('div');
        liveLine.className = 'session-row-live';
        liveLine.textContent = s.lastActivity;
        body.appendChild(liveLine);
      }

      const actions = document.createElement('div');
      actions.className = 'session-row-actions';

      if (s.canCancel && s.activeRunKey) {
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'btn btn-danger btn-xs';
        stopBtn.textContent = t.stopBtn;
        stopBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (s.activeRunKey) void this.cancelRun(s.activeRunKey);
        });
        actions.appendChild(stopBtn);
      }

      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'icon-btn icon-btn-ghost icon-btn-sm session-more-btn';
      moreBtn.textContent = '⋯';
      moreBtn.setAttribute('aria-label', `${s.title} actions`);
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openActionMenuFor(s, moreBtn);
      });
      actions.appendChild(moreBtn);

      row.append(body, actions);
      listBox.appendChild(row);
    }
  }

  private openSessionsList() {
    this.viewMode = 'list';
    this.isDraftMode = false;
    this.el('sessions-list-view').hidden = false;
    this.el('session-chat-view').hidden = true;
    this.hideAllPopovers();
    void this.pollNow();
  }

  private openNewSessionDraft() {
    this.viewMode = 'chat';
    this.isDraftMode = true;
    this.activeSessionKey = null;
    this.activeSession = null;
    this.renderedSessionKey = null;
    this.cursorRunKey = null;
    this.cursorSeq = 0;
    this.pickedReplyIds.clear();
    this.replyRegistry.clear();
    this.composerAttachments = [];
    this.composerDirtyModel = false;
    this.composerDirtyPerm = false;

    const snap = this.getSettings();
    if (snap) {
      this.composerModel = { provider: snap.defaultModel.provider, model: snap.defaultModel.model };
      this.composerEffort = snap.effective.defaultReasoningEffort ?? snap.defaultModel.reasoningEffort ?? null;
      this.composerPermission = snap.effective.defaultPermissionMode || 'read-only';
    } else {
      this.composerModel = null;
      this.composerEffort = null;
      this.composerPermission = 'read-only';
    }

    this.el('sessions-list-view').hidden = true;
    this.el('session-chat-view').hidden = false;
    this.el<HTMLInputElement>('draft-cwd-input').value = this.defaultCwd || snap?.defaultCwd || '';
    this.renderDraftWelcome();
    this.renderChatHeader();
    this.renderComposerControls();
    this.renderContextRing();
    this.renderAttachmentsTray();
    this.el<HTMLTextAreaElement>('composer-input').focus();
  }

  private openSessionChat(session: SessionSummary) {
    this.viewMode = 'chat';
    this.isDraftMode = false;
    this.activeSessionKey = session.sessionKey;
    this.activeSession = session;
    this.pickedReplyIds.clear();
    this.replyRegistry.clear();
    this.composerAttachments = [];
    this.composerDirtyModel = false;
    this.composerDirtyPerm = false;
    this.syncComposerFromSession(session);

    this.el('sessions-list-view').hidden = true;
    this.el('session-chat-view').hidden = false;
    this.resetChatStream(session.sessionKey);
    this.renderChatHeader();
    this.renderComposerControls();
    this.renderContextRing();
    this.renderAttachmentsTray();
    void this.fetchActiveTimeline(true);
  }

  private syncComposerFromSession(session: SessionSummary) {
    if (!this.composerDirtyModel && session.provider && session.model) {
      this.composerModel = { provider: session.provider, model: session.model };
      this.composerEffort = session.reasoningEffort ?? null;
    }
    if (!this.composerDirtyPerm && session.permissionMode) {
      this.composerPermission = session.permissionMode;
    }
  }

  private renderDraftWelcome() {
    const t = this.t();
    const stream = this.el('chat-stream');
    stream.replaceChildren();
    const card = document.createElement('div');
    card.className = 'draft-welcome';
    const h = document.createElement('p');
    h.className = 'draft-welcome-title';
    h.textContent = t.draftWelcomeTitle;
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = t.draftWelcomeHint;
    card.append(h, p);
    stream.appendChild(card);
    this.el('chat-dropped-notice').hidden = true;
    this.el('chat-quiet-bar').hidden = true;
    this.el('chat-scroll-bottom-btn').hidden = true;
  }

  private resetChatStream(sessionKey: string) {
    this.renderedSessionKey = sessionKey;
    this.cursorRunKey = null;
    this.cursorSeq = 0;
    this.lastRenderedTextByRun.clear();
    this.lastAssistantByRun.clear();
    this.activeTraceByRun.clear();
    this.tracesByRun.clear();
    this.toolEntries.clear();
    this.turnPrompts.clear();
    this.replyRegistry.clear();
    this.autoScroll = true;
    this.el('chat-stream').replaceChildren();
    this.el('chat-dropped-notice').hidden = true;
    this.el('chat-scroll-bottom-btn').hidden = true;
  }

  private renderChatHeader() {
    const t = this.t();
    const titleEl = this.el('chat-title');
    const statusBadge = this.el('chat-status-badge');
    const stopBtn = this.el<HTMLButtonElement>('chat-stop-btn');
    const moreBtn = this.el<HTMLButtonElement>('chat-more-btn');
    const draftBar = this.el('draft-cwd-bar');
    const ctxBar = this.el('chat-context-bar');

    if (this.isDraftMode) {
      titleEl.textContent = t.newDraftTitle;
      statusBadge.hidden = true;
      stopBtn.hidden = true;
      moreBtn.hidden = true;
      draftBar.hidden = false;
      ctxBar.hidden = true;
      return;
    }

    const s = this.activeSession;
    draftBar.hidden = true;
    if (!s) {
      ctxBar.hidden = true;
      return;
    }

    ctxBar.hidden = false;
    titleEl.textContent = s.title || s.sessionKey;
    titleEl.title = s.title || s.sessionKey;

    const tone = statusTone(s.status);
    statusBadge.hidden = false;
    statusBadge.className = `chat-status-pill is-${tone}`;
    statusBadge.textContent = t.statusLabels[s.status] || s.status;

    stopBtn.hidden = !s.canCancel;
    moreBtn.hidden = false;

    const cwdChip = this.el('chat-cwd-chip');
    const cwdName = baseNameOf(s.cwd);
    cwdChip.textContent = cwdName;
    cwdChip.title = s.cwd;

    const sidChip = this.el<HTMLButtonElement>('chat-sid-chip');
    const metaSep = this.el('chat-meta-sep');
    if (s.sessionId) {
      sidChip.hidden = false;
      sidChip.textContent = shortSid(s.sessionId);
      sidChip.title = `${t.copySid}: ${s.sessionId}`;
      metaSep.hidden = !cwdName;
    } else {
      sidChip.hidden = true;
      metaSep.hidden = true;
    }

    this.renderBringBackControls();
  }

  private renderBringBackControls() {
    const t = this.t();
    const count = this.pickedReplyIds.size;
    const sendBtn = this.el<HTMLButtonElement>('chat-send-picked-btn');
    const clearBtn = this.el<HTMLButtonElement>('chat-clear-picks-btn');

    if (count === 0) {
      clearBtn.hidden = true;
      sendBtn.disabled = true;
      sendBtn.className = 'btn btn-ghost btn-xs chat-bringback-btn';
      sendBtn.textContent = t.pickHintBtn;
    } else {
      clearBtn.hidden = false;
      sendBtn.disabled = false;
      sendBtn.className = 'btn btn-primary btn-xs chat-bringback-btn';
      sendBtn.textContent = this.canUpdateModelContext() ? t.sendPickedBtn(count) : t.copyPickedBtn(count);
    }
  }

  private clearPickedReplies() {
    this.pickedReplyIds.clear();
    const boxes = document.querySelectorAll<HTMLInputElement>('.reply-select-cb');
    const pickText = this.t().pickReply;
    for (const cb of boxes) {
      cb.checked = false;
      cb.closest('.chat-msg-assistant')?.classList.remove('is-picked');
      const labelSpan = cb.closest('.reply-select-pill')?.querySelector('span');
      if (labelSpan) labelSpan.textContent = pickText;
    }
    this.renderBringBackControls();
  }

  private async fetchActiveTimeline(fullReset: boolean) {
    const key = this.activeSessionKey;
    if (!key || this.isDraftMode) return;

    let loops = 0;
    let wantFull = fullReset || this.renderedSessionKey !== key;
    while (loops < 3 && this.activeSessionKey === key && !this.isDraftMode) {
      loops += 1;
      const args: Record<string, unknown> = { sessionKey: key };
      if (!wantFull && this.cursorRunKey) {
        args.cursorRunKey = this.cursorRunKey;
        args.cursorSeq = this.cursorSeq;
      }

      const res = await this.app.callServerTool({
        name: 'dsh_session_timeline',
        arguments: args,
      });
      if (res.isError || !res.structuredContent) break;
      const payload = res.structuredContent as unknown as SessionTimelinePayload;
      if (this.activeSessionKey !== key && this.activeSessionKey !== payload.session?.sessionKey) break;

      // Seamless pending:<runKey> -> real sessionId promotion without wiping DOM
      const canonicalKey = payload.session.sessionKey;
      if (canonicalKey !== this.activeSessionKey) {
        this.activeSessionKey = canonicalKey;
        this.renderedSessionKey = canonicalKey;
      }

      this.activeSession = payload.session;
      this.lastSnapshotTime = Date.now();
      this.syncComposerFromSession(payload.session);
      this.renderChatHeader();
      this.renderComposerControls();
      this.renderContextRing();

      if (payload.mode === 'full' && Array.isArray(payload.turns)) {
        const preservedPicks = new Set(this.pickedReplyIds);
        this.resetChatStream(canonicalKey);
        this.pickedReplyIds = preservedPicks;
        let totalDropped = 0;
        for (const turn of payload.turns) {
          this.turnPrompts.set(turn.runKey, {
            prompt: turn.prompt,
            model: turn.model,
            turnIndex: turn.turnIndex,
          });
          if (turn.droppedCount) totalDropped += turn.droppedCount;
          const isTurnRunning = turn.status === 'running';
          this.appendTurnEvents(turn.runKey, turn.turnIndex, turn.model, turn.events, isTurnRunning);
          if (!isTurnRunning) {
            this.finalizeTurnTraces(turn.runKey, turn.endedAt || undefined);
          }
        }
        // Drop any stale picked IDs no longer in DOM
        for (const id of [...this.pickedReplyIds]) {
          if (!this.replyRegistry.has(id)) this.pickedReplyIds.delete(id);
        }
        this.renderBringBackControls();

        if (totalDropped > 0) {
          const dropEl = this.el('chat-dropped-notice');
          dropEl.hidden = false;
          dropEl.textContent = this.t().droppedNotice(totalDropped);
        }
        if (payload.activeCursor) {
          this.cursorRunKey = payload.activeCursor.runKey;
          this.cursorSeq = payload.activeCursor.nextCursor;
          if (!payload.activeCursor.hasMore) break;
        } else {
          break;
        }
        wantFull = false;
      } else if (payload.mode === 'delta' && payload.delta) {
        const d = payload.delta;
        const isTurnRunning = d.status === 'running' && payload.session.status === 'running';
        if (d.droppedBeforeCursor > 0) {
          const dropEl = this.el('chat-dropped-notice');
          dropEl.hidden = false;
          dropEl.textContent = this.t().droppedNotice(d.droppedBeforeCursor);
        }
        if (Array.isArray(d.events) && d.events.length > 0) {
          const turnInfo = this.turnPrompts.get(d.runKey);
          this.appendTurnEvents(d.runKey, d.turnIndex, turnInfo?.model || payload.session.model, d.events, isTurnRunning);
        }
        if (!isTurnRunning) {
          this.finalizeTurnTraces(d.runKey);
        }
        this.cursorRunKey = d.runKey;
        this.cursorSeq = Math.max(this.cursorSeq, d.nextCursor || 0);
        if (!d.hasMore) break;
      } else {
        break;
      }
    }

    this.tickLiveCounters();
  }

  private getOrCreateTraceGroup(
    runKey: string,
    ts: number,
    isLiveTurn: boolean,
    container: DocumentFragment,
  ): TraceGroupState {
    const existing = this.activeTraceByRun.get(runKey);
    if (existing) {
      if (isLiveTurn && !existing.isLive) {
        existing.isLive = true;
        existing.details.classList.add('is-live');
        existing.pulseEl.hidden = false;
      }
      if (ts > existing.lastTs) existing.lastTs = ts;
      return existing;
    }

    const details = document.createElement('details');
    details.className = `trace-group${isLiveTurn ? ' is-live' : ''}`;
    details.open = isLiveTurn;

    const summary = document.createElement('summary');
    summary.className = 'trace-summary';

    const pulseEl = document.createElement('span');
    pulseEl.className = 'trace-pulse';
    pulseEl.setAttribute('aria-hidden', 'true');
    pulseEl.hidden = !isLiveTurn;

    const summaryTextEl = document.createElement('span');
    summaryTextEl.className = 'trace-summary-text';

    const summaryErrEl = document.createElement('span');
    summaryErrEl.className = 'trace-summary-err';
    summaryErrEl.hidden = true;

    const summaryDurEl = document.createElement('span');
    summaryDurEl.className = 'trace-summary-dur';

    summary.append(pulseEl, summaryTextEl, summaryErrEl, summaryDurEl);

    const railEl = document.createElement('div');
    railEl.className = 'trace-rail';

    details.append(summary, railEl);

    const group: TraceGroupState = {
      runKey,
      details,
      summaryTextEl,
      summaryErrEl,
      summaryDurEl,
      pulseEl,
      railEl,
      thinkingCount: 0,
      firstThinkingPreview: '',
      firstThinkingItem: null,
      toolCounts: new Map(),
      totalTools: 0,
      runningTools: 0,
      errorTools: 0,
      lastRunningToolLabel: '',
      firstTs: ts || Date.now(),
      lastTs: ts || Date.now(),
      stepUsage: {},
      isLive: isLiveTurn,
      userToggled: false,
    };

    // Only user interaction on <summary> marks userToggled (immune to programmatic details.open changes).
    summary.addEventListener('click', () => {
      group.userToggled = true;
    });

    this.activeTraceByRun.set(runKey, group);
    let list = this.tracesByRun.get(runKey);
    if (!list) {
      list = [];
      this.tracesByRun.set(runKey, list);
    }
    list.push(group);
    container.appendChild(details);
    return group;
  }

  private updateTraceGroupSummary(group: TraceGroupState) {
    const t = this.t();
    const breakdown = formatToolBreakdown(group.toolCounts);
    const isSingleThinking = group.totalTools === 0 && group.thinkingCount === 1;
    const wasSingleThinking = group.details.classList.contains('is-single-thinking');
    group.details.classList.toggle('is-single-thinking', isSingleThinking);

    if (group.firstThinkingItem) {
      if (isSingleThinking) {
        group.firstThinkingItem.open = true;
      } else if (wasSingleThinking && group.firstThinkingItem.dataset.userToggled !== '1') {
        group.firstThinkingItem.open = false;
      }
    }

    if (group.isLive) {
      if (group.runningTools > 0 && group.lastRunningToolLabel) {
        const suffix = group.totalTools > 1 ? t.traceLiveToolsSuffix(group.totalTools) : '';
        group.summaryTextEl.textContent = `${t.traceRunningTool(group.lastRunningToolLabel)}${suffix}`;
      } else if (group.totalTools > 0) {
        group.summaryTextEl.textContent = `${t.traceThinkingLive}${t.traceLiveToolsSuffix(group.totalTools)}`;
      } else {
        group.summaryTextEl.textContent = t.traceThinkingLive;
      }
    } else if (group.totalTools > 0) {
      group.summaryTextEl.textContent =
        group.thinkingCount > 0
          ? t.traceThoughtAndTools(group.totalTools, breakdown)
          : t.traceToolsOnly(group.totalTools, breakdown);
    } else if (isSingleThinking) {
      group.summaryTextEl.textContent = t.traceThoughtSingle;
    } else {
      group.summaryTextEl.textContent = t.traceThinkingCount(Math.max(1, group.thinkingCount));
    }

    if (group.errorTools > 0) {
      group.summaryErrEl.hidden = false;
      group.summaryErrEl.textContent = t.traceErrCount(group.errorTools);
    } else {
      group.summaryErrEl.hidden = true;
      group.summaryErrEl.textContent = '';
    }

    const dur = fmtDurationShort(group.lastTs - group.firstTs);
    group.summaryDurEl.textContent = dur;
    const usageLine = fmtUsageLine(group.stepUsage);
    group.summaryDurEl.title = usageLine || '';
    group.summaryTextEl.title = usageLine ? `${group.summaryTextEl.textContent} · ${usageLine}` : group.summaryTextEl.textContent || '';
  }

  private closeActiveTrace(runKey: string, collapseIfIdle: boolean) {
    const group = this.activeTraceByRun.get(runKey);
    if (!group) return;
    this.activeTraceByRun.delete(runKey);
    if (collapseIfIdle && group.runningTools === 0) {
      group.isLive = false;
      group.details.classList.remove('is-live');
      group.pulseEl.hidden = true;
      if (!group.userToggled) {
        group.details.open = false;
      }
      this.updateTraceGroupSummary(group);
    }
  }

  private finalizeTurnTraces(runKey: string, endedAt?: number) {
    this.activeTraceByRun.delete(runKey);
    const groups = this.tracesByRun.get(runKey);
    if (!groups || groups.length === 0) return;

    const t = this.t();
    for (const [key, entry] of this.toolEntries.entries()) {
      if (key.startsWith(`${runKey}:`) && entry.state === 'running') {
        entry.state = 'ended';
        entry.details.classList.remove('is-running');
        entry.statusEl.className = 'trace-tool-state is-muted';
        entry.statusEl.textContent = t.toolEnded;
      }
    }

    for (const group of groups) {
      if (endedAt && endedAt > group.lastTs && group.isLive) {
        group.lastTs = endedAt;
      }
      group.isLive = false;
      group.runningTools = 0;
      group.details.classList.remove('is-live');
      group.pulseEl.hidden = true;
      if (!group.userToggled) {
        group.details.open = false;
      }
      this.updateTraceGroupSummary(group);
    }
  }

  private refreshAllTraceSummaries() {
    for (const groups of this.tracesByRun.values()) {
      for (const group of groups) {
        this.updateTraceGroupSummary(group);
      }
    }
  }

  private appendTurnEvents(
    runKey: string,
    turnIndex: number,
    modelName: string,
    events: TimelineEvent[],
    isLiveTurn: boolean,
  ) {
    const stream = this.el('chat-stream');
    const t = this.t();
    const frag = document.createDocumentFragment();
    let appended = false;

    for (const ev of events) {
      switch (ev.type) {
        case 'prompt': {
          this.closeActiveTrace(runKey, true);
          const promptText = ev.text || '';
          const existingMeta = this.turnPrompts.get(runKey);
          if (!existingMeta) {
            this.turnPrompts.set(runKey, { prompt: promptText, model: modelName, turnIndex });
          }

          const wrap = document.createElement('div');
          wrap.className = 'chat-turn-user';

          const metaRow = document.createElement('div');
          metaRow.className = 'chat-user-meta';
          const srcLabel = ev.source === 'panel' ? t.sourcePanel : t.sourceAgent;
          metaRow.textContent = `${srcLabel} · ${fmtClock(ev.ts)}`;
          wrap.appendChild(metaRow);

          const bubble = document.createElement('article');
          bubble.className = 'chat-msg chat-msg-user';

          if (promptText) {
            const body = document.createElement('div');
            body.className = 'tl-prompt-body';
            body.textContent = promptText;
            bubble.appendChild(body);
          }

          if (Array.isArray(ev.attachments) && ev.attachments.length > 0) {
            const chips = document.createElement('div');
            chips.className = 'msg-attachments';
            for (const att of ev.attachments) {
              const chip = document.createElement('span');
              chip.className = 'msg-att-chip';
              chip.textContent = `${att.isImage ? '🖼' : '📄'} ${att.relPath || att.name}`;
              chips.appendChild(chip);
            }
            bubble.appendChild(chips);
          }

          wrap.appendChild(bubble);
          frag.appendChild(wrap);
          appended = true;
          break;
        }

        case 'thinking': {
          const raw = (ev.text || '').trim();
          if (!raw) break;
          const group = this.getOrCreateTraceGroup(runKey, ev.ts, isLiveTurn, frag);
          const preview = raw.replace(/\s+/g, ' ').slice(0, 72);
          const previewEllipsis = `${preview}${raw.length > 72 ? '…' : ''}`;

          const item = document.createElement('details');
          item.className = 'trace-item is-thinking';
          const summary = document.createElement('summary');
          summary.className = 'trace-item-summary';
          summary.addEventListener('click', () => {
            item.dataset.userToggled = '1';
          });

          const tag = document.createElement('span');
          tag.className = 'trace-item-tag';
          tag.textContent = t.thinkingLabel;

          const text = document.createElement('span');
          text.className = 'trace-thinking-preview';
          text.textContent = previewEllipsis;

          const lenSpan = document.createElement('span');
          lenSpan.className = 'trace-thinking-len';
          lenSpan.textContent = fmtCompactChars(raw.length, this.getLang());

          summary.append(tag, text, lenSpan);

          const body = document.createElement('div');
          body.className = 'trace-thinking-body';
          body.textContent = raw;

          item.append(summary, body);
          group.railEl.appendChild(item);

          group.thinkingCount += 1;
          if (!group.firstThinkingItem) group.firstThinkingItem = item;
          if (!group.firstThinkingPreview) {
            group.firstThinkingPreview = raw.replace(/\s+/g, ' ').slice(0, 42) + (raw.length > 42 ? '…' : '');
          }
          if (ev.ts > group.lastTs) group.lastTs = ev.ts;
          this.updateTraceGroupSummary(group);
          appended = true;
          break;
        }

        case 'tool_call': {
          const group = this.getOrCreateTraceGroup(runKey, ev.ts, isLiveTurn, frag);
          const toolName = ev.tool || 'tool';
          const target = ev.inputSummary || '';

          const item = document.createElement('details');
          item.className = 'trace-item is-tool is-running';
          const summary = document.createElement('summary');
          summary.className = 'trace-item-summary';

          const nameSpan = document.createElement('span');
          nameSpan.className = 'trace-tool-name';
          nameSpan.textContent = toolName;

          summary.appendChild(nameSpan);

          if (target) {
            const argSpan = document.createElement('span');
            argSpan.className = 'trace-tool-arg';
            argSpan.textContent = target;
            argSpan.title = `${toolName}(${target})`;
            summary.appendChild(argSpan);
          }

          const statusEl = document.createElement('span');
          statusEl.className = 'trace-tool-state is-running';
          statusEl.textContent = t.toolRunning;
          summary.appendChild(statusEl);

          const body = document.createElement('div');
          body.className = 'trace-tool-body';
          if (ev.inputPreview) {
            const inLbl = document.createElement('div');
            inLbl.className = 'tl-sublabel';
            inLbl.textContent = t.toolInputLabel;
            const pre = document.createElement('pre');
            pre.className = 'md-pre tl-code';
            pre.textContent = ev.inputPreview;
            body.append(inLbl, pre);
          }

          item.append(summary, body);
          group.railEl.appendChild(item);

          group.totalTools += 1;
          group.runningTools += 1;
          group.toolCounts.set(toolName, (group.toolCounts.get(toolName) || 0) + 1);
          group.lastRunningToolLabel = target ? `${toolName}(${target.slice(0, 28)}${target.length > 28 ? '…' : ''})` : toolName;
          if (ev.ts > group.lastTs) group.lastTs = ev.ts;

          if (ev.callId) {
            this.toolEntries.set(`${runKey}:${ev.callId}`, {
              details: item,
              statusEl,
              body,
              toolName,
              target,
              state: 'running',
              group,
            });
          }
          this.updateTraceGroupSummary(group);
          appended = true;
          break;
        }

        case 'tool_result': {
          const isErr = ev.status === 'error';
          const mapKey = ev.callId ? `${runKey}:${ev.callId}` : '';
          const existing = mapKey ? this.toolEntries.get(mapKey) : undefined;
          const compactLen = typeof ev.length === 'number' && ev.length > 0 ? ` ${fmtCompactChars(ev.length, this.getLang())}` : '';

          if (existing) {
            existing.state = isErr ? 'err' : 'ok';
            existing.details.classList.remove('is-running');
            existing.details.classList.add(isErr ? 'is-err' : 'is-ok');
            existing.statusEl.className = isErr ? 'trace-tool-state is-err' : 'trace-tool-state is-ok';
            existing.statusEl.textContent = isErr ? `✕ ${t.toolErr}` : `✓${compactLen}`;

            const outLbl = document.createElement('div');
            outLbl.className = 'tl-sublabel';
            outLbl.textContent = t.toolResultLabel;
            const pre = document.createElement('pre');
            pre.className = 'md-pre tl-code';
            pre.textContent = ev.error
              ? `${ev.error}${ev.preview ? `\n\n${ev.preview}` : ''}`
              : ev.preview || '(empty)';
            existing.body.append(outLbl, pre);

            const grp = existing.group;
            grp.runningTools = Math.max(0, grp.runningTools - 1);
            if (isErr) grp.errorTools += 1;
            if (ev.ts > grp.lastTs) grp.lastTs = ev.ts;
            this.updateTraceGroupSummary(grp);
            appended = true;
          } else {
            const group = this.getOrCreateTraceGroup(runKey, ev.ts, isLiveTurn, frag);
            const toolName = ev.tool || 'tool';
            const item = document.createElement('details');
            item.className = `trace-item is-tool ${isErr ? 'is-err' : 'is-ok'}`;
            const summary = document.createElement('summary');
            summary.className = 'trace-item-summary';
            const nameSpan = document.createElement('span');
            nameSpan.className = 'trace-tool-name';
            nameSpan.textContent = toolName;
            const statusEl = document.createElement('span');
            statusEl.className = isErr ? 'trace-tool-state is-err' : 'trace-tool-state is-ok';
            statusEl.textContent = isErr ? `✕ ${t.toolErr}` : `✓${compactLen}`;
            summary.append(nameSpan, statusEl);
            const body = document.createElement('div');
            body.className = 'trace-tool-body';
            const pre = document.createElement('pre');
            pre.className = 'md-pre tl-code';
            pre.textContent = ev.error || ev.preview || '(empty)';
            body.appendChild(pre);
            item.append(summary, body);
            group.railEl.appendChild(item);

            group.totalTools += 1;
            if (isErr) group.errorTools += 1;
            group.toolCounts.set(toolName, (group.toolCounts.get(toolName) || 0) + 1);
            if (ev.ts > group.lastTs) group.lastTs = ev.ts;
            this.updateTraceGroupSummary(group);
            appended = true;
          }
          break;
        }

        case 'status': {
          if (ev.phase === 'step_end' && ev.usage) {
            const group = this.activeTraceByRun.get(runKey);
            if (group) {
              mergeUsageInto(group.stepUsage, ev.usage);
              if (ev.ts > group.lastTs) group.lastTs = ev.ts;
              this.updateTraceGroupSummary(group);
            }
          }
          break;
        }

        case 'text':
        case 'final': {
          const content = (ev.text || '').trim();
          if (!content) break;

          if (ev.type === 'final') {
            this.finalizeTurnTraces(runKey, ev.ts);
          } else {
            this.closeActiveTrace(runKey, true);
          }

          const prevText = this.lastRenderedTextByRun.get(runKey) || '';
          if (ev.type === 'final' && content === prevText) {
            const prevCard = this.lastAssistantByRun.get(runKey);
            if (prevCard) {
              prevCard.card.classList.remove('is-interim');
              prevCard.card.classList.add('is-final');
              if (prevCard.interimBadge) prevCard.interimBadge.hidden = true;
            }
            break;
          }
          this.lastRenderedTextByRun.set(runKey, content);

          const replyId = `${runKey}:${ev.seq}`;
          const meta = this.turnPrompts.get(runKey);
          this.replyRegistry.set(replyId, {
            replyId,
            runKey,
            turnIndex,
            seq: ev.seq,
            prompt: meta?.prompt || '',
            model: modelName,
            ts: ev.ts,
            text: content,
          });

          const isPicked = this.pickedReplyIds.has(replyId);
          const isFinal = ev.type === 'final';
          const card = document.createElement('article');
          card.className = `chat-msg chat-msg-assistant${isFinal ? ' is-final' : ' is-interim'}${isPicked ? ' is-picked' : ''}`;

          const hdr = document.createElement('div');
          hdr.className = 'assistant-meta';
          const leftWrap = document.createElement('span');
          leftWrap.className = 'assistant-meta-left';

          const brandDot = document.createElement('span');
          brandDot.className = 'assistant-dot';
          brandDot.setAttribute('aria-hidden', 'true');

          const lbl = document.createElement('span');
          lbl.className = 'assistant-model';
          lbl.textContent = modelName || t.replyTitle;

          const interimBadge = document.createElement('span');
          interimBadge.className = 'assistant-interim-tag';
          interimBadge.textContent = t.interimTag;
          interimBadge.hidden = isFinal;

          leftWrap.append(brandDot, lbl, interimBadge);

          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          hdr.append(leftWrap, time);

          const body = document.createElement('div');
          body.className = 'md-body';
          body.appendChild(renderSafeMarkdown(content, { onOpenLink: (u) => this.openExternalLink(u) }));

          const footer = document.createElement('div');
          footer.className = 'reply-footer';

          const copyBtn = document.createElement('button');
          copyBtn.type = 'button';
          copyBtn.className = 'reply-action-btn';
          copyBtn.textContent = t.copyReply;
          copyBtn.addEventListener('click', () => {
            void copyTextSafe(content).then((ok) => {
              if (ok) this.showBanner(this.t().copiedReply, 'ok');
            });
          });

          const pickLabel = document.createElement('label');
          pickLabel.className = 'reply-select-pill';
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'reply-select-cb';
          cb.checked = isPicked;
          const pickText = document.createElement('span');
          pickText.textContent = isPicked ? t.pickedReply : t.pickReply;
          cb.addEventListener('change', () => {
            if (cb.checked) {
              this.pickedReplyIds.add(replyId);
              card.classList.add('is-picked');
              pickText.textContent = this.t().pickedReply;
            } else {
              this.pickedReplyIds.delete(replyId);
              card.classList.remove('is-picked');
              pickText.textContent = this.t().pickReply;
            }
            this.renderBringBackControls();
          });
          pickLabel.append(cb, pickText);

          footer.append(copyBtn, pickLabel);
          card.append(hdr, body, footer);
          this.lastAssistantByRun.set(runKey, { card, interimBadge, text: content });
          frag.appendChild(card);
          appended = true;
          break;
        }

        case 'error': {
          this.closeActiveTrace(runKey, true);
          const notice = document.createElement('div');
          notice.className = 'tl-notice is-err';
          const hdr = document.createElement('div');
          hdr.className = 'tl-head';
          const lbl = document.createElement('span');
          lbl.className = 'tl-label';
          lbl.textContent = t.errorTitle;
          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          hdr.append(lbl, time);
          const pre = document.createElement('pre');
          pre.className = 'md-pre tl-code';
          pre.textContent = ev.message || 'Unknown error';
          notice.append(hdr, pre);
          frag.appendChild(notice);
          appended = true;
          break;
        }

        case 'terminated': {
          this.finalizeTurnTraces(runKey, ev.ts);
          if (ev.status === 'completed') break;
          const notice = document.createElement('div');
          notice.className = ev.status === 'cancelled' ? 'tl-notice is-warn' : 'tl-notice is-err';
          const label = t.statusLabels[(ev.status as SessionSummary['status']) || 'failed'] || ev.status || 'Ended';
          const parts = [label];
          if (ev.cancelReason) parts.push(ev.cancelReason);
          if (ev.error) parts.push(ev.error);
          if (typeof ev.lastEventAgeSec === 'number' && ev.terminationReason === 'idle_timeout') {
            parts.push(`last event ${ev.lastEventAgeSec}s ago`);
          }
          notice.textContent = parts.join(' · ');
          frag.appendChild(notice);
          appended = true;
          break;
        }

        default:
          break;
      }
    }

    if (frag.childNodes.length > 0) {
      stream.appendChild(frag);
    }
    if (appended && this.autoScroll) {
      stream.scrollTop = stream.scrollHeight;
      requestAnimationFrame(() => {
        if (this.autoScroll) stream.scrollTop = stream.scrollHeight;
      });
    }
  }

  private tickLiveCounters() {
    const quietEl = this.el('chat-quiet-bar');
    const wasHidden = quietEl.hidden;
    if (this.viewMode === 'chat' && !this.isDraftMode && this.activeSession?.status === 'running') {
      const driftSec = Math.max(0, Math.floor((Date.now() - this.lastSnapshotTime) / 1000));
      const quietSec = this.activeSession.quietSec + driftSec;
      const t = this.t();
      quietEl.hidden = false;
      quietEl.textContent = t.quietBanner(quietSec);
      quietEl.title = t.quietBannerTip;
      if (wasHidden && this.autoScroll) {
        const stream = this.el('chat-stream');
        stream.scrollTop = stream.scrollHeight;
      }
    } else {
      quietEl.hidden = true;
      quietEl.textContent = '';
      quietEl.title = '';
    }
  }

  // ---------- Composer Controls: Model, Permission, Context Ring, Attachments ----------

  private renderComposerControls() {
    const t = this.t();
    const isRunning = !this.isDraftMode && this.activeSession?.status === 'running';
    const waitingSid = !this.isDraftMode && this.activeSession && !this.activeSession.sessionId;

    const input = this.el<HTMLTextAreaElement>('composer-input');
    const submitBtn = this.el<HTMLButtonElement>('composer-submit-btn');

    input.disabled = Boolean(isRunning || waitingSid || this.sendingMessage);
    input.placeholder = isRunning ? t.composerBusyPlaceholder : t.composerPlaceholder;

    if (isRunning && this.activeSession?.canCancel) {
      submitBtn.disabled = false;
      submitBtn.className = 'btn btn-danger btn-sm composer-send-btn';
      submitBtn.textContent = t.stopBtn;
    } else {
      submitBtn.disabled = Boolean(isRunning || waitingSid || this.sendingMessage || this.stagingCount > 0);
      submitBtn.className = 'btn btn-primary btn-sm composer-send-btn';
      submitBtn.textContent = this.sendingMessage ? t.sendingBtn : t.sendBtn;
    }

    // Model + effort label
    const modelName = this.composerModel?.model || this.getSettings()?.defaultModel?.model || 'Auto';
    const effPart = this.composerEffort ? ` · ${this.composerEffort}` : '';
    const modelLabelEl = this.el('composer-model-label');
    modelLabelEl.textContent = `${modelName}${effPart}`;
    this.el('composer-model-btn').title = this.composerModel
      ? `${this.composerModel.provider}/${this.composerModel.model}${effPart}`
      : modelName;

    // Permission badge
    const permBtn = this.el('composer-perm-btn');
    this.el('composer-perm-label').textContent = t.permShort[this.composerPermission] || this.composerPermission;
    permBtn.classList.toggle('is-danger-pill', this.composerPermission === 'danger-full-access');
    permBtn.classList.toggle('is-warn-pill', this.composerPermission === 'auto');

    this.updateVisionWarning();
  }

  private renderModelPopover() {
    const t = this.t();
    const snap = this.getSettings();
    const list = this.el('composer-model-list');
    list.replaceChildren();

    if (!snap || !snap.providers.length) {
      const empty = document.createElement('p');
      empty.className = 'hint popover-empty';
      empty.textContent = t.noModels;
      list.appendChild(empty);
      return;
    }

    const q = this.el<HTMLInputElement>('composer-model-search').value.trim().toLowerCase();
    let count = 0;

    for (const p of snap.providers) {
      const provMatch = !q || p.id.toLowerCase().includes(q) || p.displayName.toLowerCase().includes(q);
      const matched = p.models.filter((m) => {
        if (provMatch) return true;
        return `${m.id} ${m.displayName || ''}`.toLowerCase().includes(q);
      });
      if (!matched.length) continue;
      count += matched.length;

      const hdr = document.createElement('div');
      hdr.className = 'picker-group-header';
      hdr.textContent = p.displayName && p.displayName !== p.id ? `${p.displayName} (${p.id})` : p.id;
      list.appendChild(hdr);

      for (const m of matched) {
        const selected = this.composerModel?.provider === p.id && this.composerModel?.model === m.id;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'picker-option picker-option-compact';
        btn.setAttribute('aria-pressed', selected ? 'true' : 'false');

        const main = document.createElement('span');
        main.className = 'picker-opt-main';
        const nameSpan = document.createElement('span');
        nameSpan.className = 'picker-opt-name';
        nameSpan.textContent = m.displayName || m.id;
        main.appendChild(nameSpan);

        const subParts: string[] = [];
        if (m.contextWindow) subParts.push(fmtTokens(m.contextWindow));
        if (Array.isArray(m.input) && m.input.includes('image')) subParts.push('🖼');
        if (subParts.length) {
          const subSpan = document.createElement('span');
          subSpan.className = 'picker-opt-id';
          subSpan.textContent = subParts.join(' · ');
          main.appendChild(subSpan);
        }

        const mark = document.createElement('span');
        mark.className = 'picker-opt-mark';
        mark.textContent = selected ? '✓' : '';

        btn.append(main, mark);
        btn.addEventListener('click', () => {
          this.composerModel = { provider: p.id, model: m.id };
          this.composerDirtyModel = true;
          // Validate current effort against the newly picked model
          if (Array.isArray(m.reasoningEfforts)) {
            if (m.reasoningEfforts.length === 0) {
              this.composerEffort = null;
            } else if (this.composerEffort && !m.reasoningEfforts.includes(this.composerEffort)) {
              this.composerEffort = m.defaultEffort ?? null;
            }
          }
          this.renderModelPopover();
          this.renderComposerControls();
          this.renderContextRing();
        });
        list.appendChild(btn);
      }
    }

    if (count === 0) {
      const empty = document.createElement('p');
      empty.className = 'hint popover-empty';
      empty.textContent = t.noModels;
      list.appendChild(empty);
    }

    this.renderEffortPills();
  }

  private renderEffortPills() {
    const t = this.t();
    const wrap = this.el('composer-effort-pills');
    wrap.replaceChildren();

    const { model } = this.findModelMeta(this.composerModel);
    const efforts = model?.reasoningEfforts;

    if (Array.isArray(efforts) && efforts.length === 0) {
      const span = document.createElement('span');
      span.className = 'hint';
      span.textContent = t.effortNone;
      wrap.appendChild(span);
      return;
    }

    const levels = Array.isArray(efforts) && efforts.length > 0 ? efforts : ALL_EFFORTS;
    const makePill = (val: string | null, label: string) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'effort-pill';
      btn.setAttribute('aria-pressed', (this.composerEffort ?? null) === val ? 'true' : 'false');
      btn.textContent = label;
      btn.addEventListener('click', () => {
        this.composerEffort = val;
        this.composerDirtyModel = true;
        this.renderEffortPills();
        this.renderComposerControls();
      });
      wrap.appendChild(btn);
    };

    makePill(null, t.effortAuto);
    for (const lv of levels) {
      makePill(lv, lv);
    }
  }

  private renderPermissionPopover() {
    const t = this.t();
    const list = this.el('composer-perm-list');
    list.replaceChildren();
    const autoAvailable = this.getSettings()?.capabilities?.autoReviewInstalled !== false;
    const modes: PermissionMode[] = ['read-only', 'workspace-write', 'auto', 'danger-full-access'];

    for (const mode of modes) {
      const disabled = mode === 'auto' && !autoAvailable;
      const selected = this.composerPermission === mode;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `perm-option${mode === 'danger-full-access' ? ' is-danger' : ''}`;
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
      btn.disabled = disabled;

      const top = document.createElement('div');
      top.className = 'perm-option-top';
      const title = document.createElement('span');
      title.className = 'perm-option-title';
      title.textContent = `${t.permShort[mode]} (${mode})`;
      const mark = document.createElement('span');
      mark.className = 'picker-opt-mark';
      mark.textContent = selected ? '✓' : '';
      top.append(title, mark);

      const desc = document.createElement('span');
      desc.className = 'hint';
      desc.textContent = disabled ? t.autoReviewMissing : t.permDesc[mode];

      btn.append(top, desc);
      btn.addEventListener('click', () => {
        this.composerPermission = mode;
        this.composerDirtyPerm = true;
        this.renderComposerControls();
        hidePopoverSafe(this.el('composer-perm-popover'));
      });
      list.appendChild(btn);
    }
  }

  private getEffectiveContextStats(): {
    usedTokens: number;
    contextWindow: number | null;
    percent: number | null;
    totalUsage: RunUsage | undefined;
  } {
    const usedTokens = this.isDraftMode ? 0 : (this.activeSession?.lastContextTokens || 0);
    const { model } = this.findModelMeta(this.composerModel);
    const contextWindow =
      (typeof model?.contextWindow === 'number' && model.contextWindow > 0 ? model.contextWindow : null) ||
      this.activeSession?.contextWindow ||
      null;
    const percent = usedTokens > 0 && contextWindow ? Math.min(100, (usedTokens / contextWindow) * 100) : null;
    return {
      usedTokens,
      contextWindow,
      percent,
      totalUsage: this.isDraftMode ? undefined : this.activeSession?.totalUsage,
    };
  }

  private renderContextRing() {
    const { usedTokens, contextWindow, percent } = this.getEffectiveContextStats();
    const arc = document.getElementById('ctx-ring-arc') as SVGCircleElement | null;
    const pctEl = this.el('composer-ctx-pct');
    const btn = this.el('composer-ctx-btn');

    btn.classList.remove('ctx-ok', 'ctx-warn', 'ctx-danger');

    if (percent === null || usedTokens <= 0) {
      if (arc) arc.setAttribute('stroke-dashoffset', RING_CIRCUMFERENCE.toFixed(2));
      pctEl.textContent = usedTokens > 0 ? fmtTokens(usedTokens) : '—';
      btn.title = this.t().ctxTitle;
      return;
    }

    const offset = RING_CIRCUMFERENCE * (1 - Math.min(1, percent / 100));
    if (arc) arc.setAttribute('stroke-dashoffset', offset.toFixed(2));
    pctEl.textContent = percent < 1 ? '<1%' : `${Math.round(percent)}%`;
    if (percent >= 85) btn.classList.add('ctx-danger');
    else if (percent >= 60) btn.classList.add('ctx-warn');
    else btn.classList.add('ctx-ok');
    btn.title = `${fmtTokens(usedTokens)} / ${contextWindow ? fmtTokens(contextWindow) : '?'} (${percent.toFixed(1)}%)`;
  }

  private renderContextPopover() {
    const t = this.t();
    const body = this.el('composer-ctx-details');
    body.replaceChildren();

    const { usedTokens, contextWindow, percent, totalUsage } = this.getEffectiveContextStats();

    const heading = document.createElement('div');
    heading.className = 'ctx-pop-title';
    heading.textContent = t.ctxTitle;
    body.appendChild(heading);

    if (usedTokens <= 0) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = t.ctxNoData;
      body.appendChild(p);
      return;
    }

    const stat = document.createElement('div');
    stat.className = 'ctx-pop-stat';
    stat.textContent =
      contextWindow && percent !== null
        ? t.ctxUsedOf(fmtTokens(usedTokens), fmtTokens(contextWindow), `${percent.toFixed(1)}%`)
        : t.ctxUsedOnly(fmtTokens(usedTokens));
    body.appendChild(stat);

    if (percent !== null) {
      const bar = document.createElement('div');
      bar.className = 'ctx-bar-track';
      const fill = document.createElement('div');
      fill.className = `ctx-bar-fill${percent >= 85 ? ' is-danger' : percent >= 60 ? ' is-warn' : ''}`;
      fill.style.width = `${Math.max(2, Math.min(100, percent)).toFixed(1)}%`;
      bar.appendChild(fill);
      body.appendChild(bar);
    }

    const usageStr = fmtUsageLine(totalUsage);
    if (usageStr) {
      const cum = document.createElement('div');
      cum.className = 'ctx-pop-cum';
      const lbl = document.createElement('span');
      lbl.className = 'hint';
      lbl.textContent = t.ctxCumulative;
      const val = document.createElement('span');
      val.className = 'ctx-pop-mono';
      val.textContent = usageStr;
      cum.append(lbl, val);
      body.appendChild(cum);
    }

    const note = document.createElement('p');
    note.className = 'hint ctx-pop-note';
    note.textContent = t.ctxFormulaNote;
    body.appendChild(note);
  }

  // ---------- Dual-Track Attachment Picker ----------

  private setAttachTab(tab: 'ws' | 'local') {
    this.attachTab = tab;
    this.el('attach-tab-ws').setAttribute('aria-selected', tab === 'ws' ? 'true' : 'false');
    this.el('attach-tab-local').setAttribute('aria-selected', tab === 'local' ? 'true' : 'false');
    this.el('attach-pane-ws').hidden = tab !== 'ws';
    this.el('attach-pane-local').hidden = tab !== 'local';
    if (tab === 'ws') {
      void this.fetchWorkspaceFiles(this.el<HTMLInputElement>('ws-file-search').value);
    }
  }

  private async fetchWorkspaceFiles(query: string) {
    const cwd = this.getCurrentCwd();
    const listEl = this.el('ws-file-list');
    if (!cwd) {
      listEl.replaceChildren();
      return;
    }
    this.wsLoading = true;
    listEl.replaceChildren();
    const loading = document.createElement('p');
    loading.className = 'hint popover-empty';
    loading.textContent = this.t().wsLoading;
    listEl.appendChild(loading);

    try {
      const res = await this.app.callServerTool({
        name: 'dsh_workspace_files',
        arguments: { cwd, query: query.trim(), limit: 40 },
      });
      if (!res.isError && res.structuredContent) {
        const sc = res.structuredContent as { files?: WorkspaceFileRow[] };
        this.wsFiles = Array.isArray(sc.files) ? sc.files : [];
      } else {
        this.wsFiles = [];
      }
    } catch {
      this.wsFiles = [];
    } finally {
      this.wsLoading = false;
      this.renderWorkspaceFilesList();
    }
  }

  private renderWorkspaceFilesList() {
    if (this.wsLoading) return;
    const listEl = this.el('ws-file-list');
    listEl.replaceChildren();
    if (!this.wsFiles.length) {
      const p = document.createElement('p');
      p.className = 'hint popover-empty';
      p.textContent = this.t().wsEmpty;
      listEl.appendChild(p);
      return;
    }

    for (const f of this.wsFiles) {
      const attachedIdx = this.composerAttachments.findIndex(
        (a) => a.kind === 'workspace' && a.relPath === f.relPath,
      );
      const isAttached = attachedIdx >= 0;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'picker-option picker-option-compact';
      btn.setAttribute('aria-pressed', isAttached ? 'true' : 'false');

      const main = document.createElement('span');
      main.className = 'picker-opt-main';
      const nameSpan = document.createElement('span');
      nameSpan.className = 'picker-opt-name';
      nameSpan.textContent = `${f.isImage ? '🖼' : '📄'} ${f.relPath}`;
      const sizeSpan = document.createElement('span');
      sizeSpan.className = 'picker-opt-id';
      sizeSpan.textContent = fmtSize(f.size);
      main.append(nameSpan, sizeSpan);

      const mark = document.createElement('span');
      mark.className = 'picker-opt-mark';
      mark.textContent = isAttached ? '✓' : '+';

      btn.append(main, mark);
      btn.addEventListener('click', () => {
        if (isAttached) {
          this.composerAttachments.splice(attachedIdx, 1);
        } else {
          this.composerAttachments.push({
            kind: 'workspace',
            name: f.name,
            relPath: f.relPath,
            size: f.size,
            isImage: f.isImage,
          });
        }
        this.renderWorkspaceFilesList();
        this.renderAttachmentsTray();
      });
      listEl.appendChild(btn);
    }
  }

  private async stageLocalFiles(files: File[], fromPaste: boolean) {
    const t = this.t();
    const statusEl = this.el('attach-local-status');
    for (const file of files) {
      const name = file.name || (fromPaste ? `screenshot-${Date.now().toString().slice(-6)}.png` : 'attachment');
      if (file.size > MAX_LOCAL_FILE_BYTES) {
        this.showBanner(t.fileTooLarge(name), 'err');
        continue;
      }
      this.stagingCount += 1;
      statusEl.hidden = false;
      statusEl.textContent = t.stagingFile(name);
      this.renderComposerControls();
      try {
        const base64 = await readFileAsBase64(file);
        const res = await this.app.callServerTool({
          name: 'dsh_attachment_stage',
          arguments: {
            sessionKey: this.activeSessionKey || 'draft',
            name,
            mimeType: file.type || '',
            base64,
          },
        });
        if (res.isError || !res.structuredContent) {
          const msg = res.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || 'Failed to stage file.';
          this.showBanner(msg, 'err');
        } else {
          const staged = res.structuredContent as unknown as ChatAttachment;
          this.composerAttachments.push(staged);
          this.renderAttachmentsTray();
          this.showBanner(t.stagedOk(staged.name), 'ok');
        }
      } catch (err) {
        this.showBanner(err instanceof Error ? err.message : String(err), 'err');
      } finally {
        this.stagingCount = Math.max(0, this.stagingCount - 1);
        if (this.stagingCount === 0) statusEl.hidden = true;
        this.renderComposerControls();
      }
    }
    if (!fromPaste) {
      hidePopoverSafe(this.el('composer-attach-popover'));
    }
  }

  private renderAttachmentsTray() {
    const tray = this.el('composer-attachments');
    tray.replaceChildren();
    if (!this.composerAttachments.length) {
      tray.hidden = true;
      this.updateVisionWarning();
      return;
    }

    tray.hidden = false;
    this.composerAttachments.forEach((att, idx) => {
      const chip = document.createElement('span');
      chip.className = 'att-chip';

      const text = document.createElement('span');
      text.className = 'att-chip-label';
      text.textContent = `${att.isImage ? '🖼' : '📄'} ${att.relPath || att.name}`;
      text.title = att.relPath || att.path || att.name;

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'att-chip-rm';
      rm.textContent = '×';
      rm.setAttribute('aria-label', `Remove ${att.name}`);
      rm.addEventListener('click', () => {
        this.composerAttachments.splice(idx, 1);
        this.renderAttachmentsTray();
        if (this.attachTab === 'ws') this.renderWorkspaceFilesList();
      });

      chip.append(text, rm);
      tray.appendChild(chip);
    });
    this.updateVisionWarning();
  }

  private updateVisionWarning() {
    const warnEl = this.el('composer-vision-warn');
    const hasImg = this.composerAttachments.some((a) => a.isImage);
    if (!hasImg) {
      warnEl.hidden = true;
      return;
    }
    const { model } = this.findModelMeta(this.composerModel);
    const supportsVision = !model?.input || model.input.includes('image');
    if (!supportsVision) {
      warnEl.hidden = false;
      warnEl.textContent = this.t().visionWarn;
    } else {
      warnEl.hidden = true;
    }
  }

  // ---------- Session Actions: Submit, Cancel, Archive, Delete, Bring-Back ----------

  private async submitMessage() {
    if (this.sendingMessage || this.stagingCount > 0) return;
    const input = this.el<HTMLTextAreaElement>('composer-input');
    const prompt = input.value.trim();
    if (!prompt && this.composerAttachments.length === 0) return;

    this.sendingMessage = true;
    this.renderComposerControls();
    this.hideAllPopovers();
    this.showBanner('', null);

    const attachmentsPayload = this.composerAttachments.map((a) => ({
      kind: a.kind,
      name: a.name,
      ...(a.relPath ? { relPath: a.relPath } : {}),
      ...(a.path ? { path: a.path } : {}),
      ...(a.isImage ? { isImage: true } : {}),
    }));
    const modelArg = this.composerModel ? `${this.composerModel.provider}/${this.composerModel.model}` : undefined;
    const effortArg = this.composerEffort || undefined;

    try {
      if (this.isDraftMode) {
        const cwd = this.getCurrentCwd();
        const res = await this.app.callServerTool({
          name: 'dsh_session_start',
          arguments: {
            prompt,
            ...(cwd ? { cwd } : {}),
            ...(modelArg ? { model: modelArg } : {}),
            ...(effortArg ? { reasoning_effort: effortArg } : {}),
            permission_mode: this.composerPermission,
            ...(attachmentsPayload.length ? { attachments: attachmentsPayload } : {}),
          },
        });
        if (res.isError) {
          const msg = res.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || 'Failed to start session.';
          this.showBanner(msg, 'err');
        } else {
          const sc = res.structuredContent as { sessionKey?: string; session?: SessionSummary } | undefined;
          input.value = '';
          this.composerAttachments = [];
          this.composerDirtyModel = false;
          this.composerDirtyPerm = false;
          this.isDraftMode = false;
          this.activeSessionKey = sc?.sessionKey ?? null;
          this.activeSession = sc?.session ?? null;
          this.resetChatStream(this.activeSessionKey || '');
          this.renderChatHeader();
          this.renderAttachmentsTray();
          this.showBanner(this.t().startedOk, 'ok');
          await this.pollNow(true);
        }
      } else {
        const s = this.activeSession;
        if (!s || !s.sessionId) return;
        const res = await this.app.callServerTool({
          name: 'dsh_session_continue',
          arguments: {
            sessionKey: s.sessionKey,
            session_id: s.sessionId,
            prompt,
            ...(modelArg ? { model: modelArg } : {}),
            ...(effortArg ? { reasoning_effort: effortArg } : {}),
            permission_mode: this.composerPermission,
            ...(attachmentsPayload.length ? { attachments: attachmentsPayload } : {}),
          },
        });
        if (res.isError) {
          const msg = res.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || 'Failed to send message.';
          this.showBanner(msg, 'err');
        } else {
          input.value = '';
          this.composerAttachments = [];
          this.composerDirtyModel = false;
          this.composerDirtyPerm = false;
          this.autoScroll = true;
          this.renderAttachmentsTray();
          this.showBanner(this.t().followupOk, 'ok');
          await this.pollNow(true);
        }
      }
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      this.sendingMessage = false;
      this.renderComposerControls();
    }
  }

  private async cancelRun(runKey: string) {
    this.showBanner('', null);
    try {
      const res = await this.app.callServerTool({
        name: 'dsh_run_cancel',
        arguments: { runKey, reason: 'cancelled from DSH Bridge panel' },
      });
      if (res.isError) {
        const msg = res.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || 'Cancel failed.';
        this.showBanner(msg, 'err');
      } else {
        this.showBanner(this.t().cancelRequested, 'ok');
        await this.pollNow(true);
      }
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : String(err), 'err');
    }
  }

  private getMenuTargetSession(): SessionSummary | null {
    if (!this.menuTargetKey) return null;
    if (this.activeSession?.sessionKey === this.menuTargetKey) return this.activeSession;
    return this.sessions.find((s) => s.sessionKey === this.menuTargetKey) ?? null;
  }

  private openActionMenuFor(session: SessionSummary, anchor: HTMLElement) {
    const t = this.t();
    this.menuTargetKey = session.sessionKey;
    const menu = this.el('session-action-menu');

    const copyBtn = this.el<HTMLButtonElement>('menu-copy-sid');
    copyBtn.textContent = t.copySid;
    copyBtn.disabled = !session.sessionId;

    const archBtn = this.el<HTMLButtonElement>('menu-archive');
    archBtn.textContent = session.archived ? t.unarchiveAction : t.archiveAction;

    const delBtn = this.el<HTMLButtonElement>('menu-delete');
    delBtn.textContent = t.deleteAction;
    delBtn.disabled = session.status === 'running';
    delBtn.title = session.status === 'running' ? t.deleteRunningErr : '';

    // Position tethered near the trigger button, clamped inside the viewport
    showPopoverSafe(menu);
    const rect = anchor.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(window.innerWidth - menuRect.width - pad, rect.right - menuRect.width));
    const spaceBelow = window.innerHeight - rect.bottom;
    const top =
      spaceBelow >= menuRect.height + pad
        ? rect.bottom + 4
        : Math.max(pad, rect.top - menuRect.height - 4);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }

  private async toggleArchiveSession(session: SessionSummary) {
    const nextArchived = !session.archived;
    try {
      const res = await this.app.callServerTool({
        name: 'dsh_session_archive',
        arguments: { sessionKey: session.sessionKey, archived: nextArchived },
      });
      if (res.isError) {
        const msg = res.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || 'Archive failed.';
        this.showBanner(msg, 'err');
      } else {
        this.showBanner(nextArchived ? this.t().archivedOk : this.t().unarchivedOk, 'ok');
        await this.pollNow();
      }
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : String(err), 'err');
    }
  }

  private openDeleteDialog(session: SessionSummary) {
    const t = this.t();
    if (session.status === 'running') {
      this.showBanner(t.deleteRunningErr, 'err');
      return;
    }
    this.deleteTargetSession = session;
    this.el('delete-dialog-desc').textContent = t.deleteDesc(session.title || session.sessionKey, session.sessionId);
    const diskRow = this.el('delete-disk-row');
    const diskCb = this.el<HTMLInputElement>('delete-disk-checkbox');
    diskCb.checked = false;
    diskRow.hidden = !session.sessionId;
    this.el<HTMLDialogElement>('delete-session-dialog').showModal();
  }

  private async executeDeleteSession(session: SessionSummary, deleteDiskSession: boolean) {
    try {
      const res = await this.app.callServerTool({
        name: 'dsh_session_delete',
        arguments: { sessionKey: session.sessionKey, deleteDiskSession },
      });
      if (res.isError) {
        const msg = res.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || 'Delete failed.';
        this.showBanner(msg, 'err');
      } else {
        const sc = res.structuredContent as { deletedDiskSession?: boolean } | undefined;
        this.showBanner(sc?.deletedDiskSession ? this.t().deletedWithDiskOk : this.t().deletedOk, 'ok');
        if (this.viewMode === 'chat' && this.activeSessionKey === session.sessionKey) {
          this.openSessionsList();
        }
        await this.pollNow();
      }
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : String(err), 'err');
    }
  }

  private async copySid(sid: string) {
    const ok = await copyTextSafe(sid);
    if (ok) this.showBanner(this.t().copiedSid, 'ok');
  }

  private async bringSelectedRepliesToMainChat() {
    const s = this.activeSession;
    if (!s || this.pickedReplyIds.size === 0) return;

    const picked = [...this.pickedReplyIds]
      .map((id) => this.replyRegistry.get(id))
      .filter((x): x is PickableReply => Boolean(x))
      .sort((a, b) => (a.turnIndex !== b.turnIndex ? a.turnIndex - b.turnIndex : a.seq - b.seq));
    if (!picked.length) return;

    const headerLines = [
      '[DSH Bridge Selected Replies]',
      `model: ${s.provider}/${s.model}${s.reasoningEffort ? ` (effort=${s.reasoningEffort})` : ''}`,
      `cwd: ${s.cwd}`,
      ...(s.sessionId ? [`session_id: ${s.sessionId}`] : []),
      `selected_replies: ${picked.length}`,
    ];

    const headerText = headerLines.join('\n');
    const bodyBudget = Math.max(2000, MAX_BRINGBACK_CHARS - headerText.length - 120);
    const perItemBudget = Math.floor(bodyBudget / picked.length);

    const blocks: string[] = [headerText];
    let remaining = bodyBudget;

    for (let i = 0; i < picked.length; i += 1) {
      const item = picked[i];
      const promptOneLine = item.prompt.replace(/\s+/g, ' ').trim();
      const promptShort = promptOneLine.length > 160 ? `${promptOneLine.slice(0, 160)}…` : promptOneLine;
      const prefix = [
        '',
        `--- Turn #${item.turnIndex}${item.model ? ` (${item.model})` : ''} ---`,
        ...(promptShort ? [`Prompt: ${promptShort}`] : []),
        'Answer:',
      ].join('\n');

      const itemsLeft = picked.length - i;
      const capForThis = Math.max(400, Math.min(remaining, Math.max(perItemBudget, Math.floor(remaining / itemsLeft))));
      const answerText =
        item.text.length > capForThis
          ? `${item.text.slice(0, capForThis)}…\n[truncated at ${MAX_BRINGBACK_CHARS} char context cap]`
          : item.text;
      blocks.push(`${prefix}\n${answerText}`);
      remaining = Math.max(0, remaining - answerText.length);
    }

    const contextText = blocks.join('\n');
    const t = this.t();

    if (this.canUpdateModelContext() && typeof this.app.updateModelContext === 'function') {
      try {
        const shortM = (s.model || 'DSH').slice(0, 20);
        const sidPart = s.sessionId ? ` (${s.sessionId.slice(0, 12)})` : '';
        const label =
          this.getLang() === 'zh'
            ? `DSH · ${picked.length} 条引用 · ${shortM}${sidPart}`
            : `DSH · ${picked.length} quote${picked.length === 1 ? '' : 's'} · ${shortM}${sidPart}`;
        await this.app.updateModelContext({
          content: [
            {
              type: 'text',
              text: contextText,
              _meta: {
                'com.google.antigravity/ui': { label },
              },
            } as unknown as { type: 'text'; text: string },
          ],
        });
        this.showBanner(t.sentToChatOk(picked.length), 'ok');
        return;
      } catch {
        /* fallback to clipboard below */
      }
    }

    const ok = await copyTextSafe(contextText);
    if (ok) this.showBanner(t.copiedSummaryOk(picked.length), 'ok');
  }

  private hideAllPopovers() {
    hidePopoverSafe(this.el('session-action-menu'));
    hidePopoverSafe(this.el('composer-attach-popover'));
    hidePopoverSafe(this.el('composer-model-popover'));
    hidePopoverSafe(this.el('composer-perm-popover'));
    hidePopoverSafe(this.el('composer-ctx-popover'));
  }
}
