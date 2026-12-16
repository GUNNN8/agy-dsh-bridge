// Live Runs monitor, step-level timeline renderer, and zero-AGY-token follow-up
// controller for agy-dsh-bridge v0.5.0 sidebar MCP App.

import type { App } from '@modelcontextprotocol/ext-apps';
import { renderSafeMarkdown } from './markdown.js';

export type UiLang = 'en' | 'zh';
export type ActiveTab = 'runs' | 'settings';

export interface RunUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  stepsWithUsage?: number;
}

export interface RunSummary {
  runKey: string;
  source: 'agent' | 'panel';
  parentRunKey: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'idle_timeout' | 'startup_timeout';
  terminationReason: string | null;
  cwd: string;
  provider: string;
  model: string;
  reasoningEffort: string | null;
  permissionMode: string;
  sessionId: string | null;
  taskTitle: string;
  startedAt: number;
  endedAt: number | null;
  elapsedSec: number;
  quietSec: number;
  turn: number;
  step: number;
  toolCallsCount: number;
  lastActivity: string;
  finalAnswerPreview: string | null;
  errorMessage: string | null;
  exitCode: number | null;
  totalUsage?: RunUsage;
  eventCount: number;
  droppedCount: number;
  latestSeq: number;
  canCancel: boolean;
}

export interface RunEvent {
  seq: number;
  ts: number;
  type: string;
  source?: string;
  text?: string;
  truncated?: boolean;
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

interface RunsListPayload {
  runs: RunSummary[];
  activeCount: number;
  maxConcurrent: number;
  maxRetainedRuns: number;
  serverPid: number;
}

interface RunEventsPayload {
  run: RunSummary;
  events: RunEvent[];
  nextCursor: number;
  droppedBeforeCursor: number;
  totalEvents: number;
  hasMore: boolean;
  serverPid: number;
}

const RUNS_I18N = {
  en: {
    tabRuns: 'Runs',
    tabSettings: 'Settings',
    runsHeading: 'Tracked Runs',
    refreshRuns: 'Refresh',
    emptyTitle: 'No DSH runs recorded in this bridge session yet.',
    emptyHint: 'Ask Antigravity to run a task with dsh_run, and its live steps will appear here.',
    goSettings: 'Open Settings',
    activeOf: (a: number, max: number) => `${a} / ${max} active`,
    sourceAgent: 'AGY',
    sourcePanel: 'Panel',
    stopBtn: 'Stop',
    stoppingBtn: 'Stopping…',
    copySidBtn: 'Copy session_id',
    copiedSid: 'Copied session_id.',
    sendToChatBtn: 'Send to Chat',
    copySummaryBtn: 'Copy Summary',
    sentToChatOk: 'Attached summary & session_id pill to the main chat input (0 AGY tokens until sent).',
    copiedSummaryOk: 'Copied summary & session_id to clipboard.',
    followLatest: 'Auto-scroll',
    thinkingLabel: 'Thinking',
    toolRunning: 'Running',
    toolOk: 'OK',
    toolErr: 'Error',
    toolInputLabel: 'Input',
    toolResultLabel: 'Output',
    promptAgent: 'Task from Antigravity',
    promptPanel: 'Follow-up from Panel',
    finalAnswerTitle: 'Final Answer',
    replyTitle: 'Assistant',
    errorTitle: 'Error',
    droppedNotice: (n: number) => `${n} earlier events were trimmed by the bounded ring buffer.`,
    quietBanner: (sec: number) => `Thinking · quiet for ${sec}s (DSH emits at step commit points)`,
    followupPlaceholder: 'Ask a follow-up on this DSH session (0 AGY tokens, Ctrl+Enter to send)...',
    followupSend: 'Send Follow-up',
    followupSending: 'Starting…',
    followupNoSession: 'Waiting for DSH session_id before follow-ups can be sent…',
    followupBusy: 'This DSH session is currently running. Wait until it finishes to send a follow-up.',
    followupStarted: 'Follow-up started in background (0 AGY tokens).',
    cancelRequested: 'Cancellation signal sent to DSH process tree.',
    selectRunHint: 'Select a run above to inspect its live step timeline and follow up.',
    chars: (n: number) => `${n} chars`,
    statusLabels: {
      running: 'Running',
      completed: 'Completed',
      failed: 'Failed',
      cancelled: 'Cancelled',
      timed_out: 'Timed out',
      idle_timeout: 'Idle timeout',
      startup_timeout: 'Startup timeout',
    },
  },
  zh: {
    tabRuns: '会话',
    tabSettings: '设置',
    runsHeading: '运行中的与近期会话',
    refreshRuns: '刷新',
    emptyTitle: '当前桥接进程暂无运行记录。',
    emptyHint: '在对话里让 Antigravity 调用 dsh_run，实时步骤时间线会自动出现在这里。',
    goSettings: '前往设置',
    activeOf: (a: number, max: number) => `${a} / ${max} 运行中`,
    sourceAgent: '主代理',
    sourcePanel: '面板追问',
    stopBtn: '停止',
    stoppingBtn: '停止中…',
    copySidBtn: '复制 session_id',
    copiedSid: '已复制 session_id。',
    sendToChatBtn: '带回主对话',
    copySummaryBtn: '复制摘要',
    sentToChatOk: '已将摘要与 session_id 挂到主对话输入框（发送前 0 AGY token）。',
    copiedSummaryOk: '已复制摘要与 session_id 到剪贴板。',
    followLatest: '跟随最新',
    thinkingLabel: '思考过程',
    toolRunning: '执行中',
    toolOk: '完成',
    toolErr: '出错',
    toolInputLabel: '调用参数',
    toolResultLabel: '返回结果',
    promptAgent: '主代理下发任务',
    promptPanel: '面板轻追问',
    finalAnswerTitle: '最终回复',
    replyTitle: 'DSH 回复',
    errorTitle: '错误',
    droppedNotice: (n: number) => `较早的 ${n} 条事件已由有界环形缓冲自动淘汰。`,
    quietBanner: (sec: number) => `思考中 · 已静默 ${sec}s（DSH 按步骤提交点输出，深度思考期间静默属正常现象）`,
    followupPlaceholder: '直接对该 DSH 会话追问（0 AGY 额度，Ctrl+Enter 发送）…',
    followupSend: '发送追问',
    followupSending: '提交中…',
    followupNoSession: '等待 DSH 建立 session_id 后即可追问…',
    followupBusy: '该 DSH 会话正在运行中，完成后可继续追问。',
    followupStarted: '已在后台发起轻追问（0 AGY token 消耗）。',
    cancelRequested: '已向 DSH 子进程树发送终止信号。',
    selectRunHint: '点击上方任一运行记录即可查看步骤时间线与追问。',
    chars: (n: number) => `${n} 字符`,
    statusLabels: {
      running: '运行中',
      completed: '已完成',
      failed: '失败',
      cancelled: '已取消',
      timed_out: '已超时',
      idle_timeout: '空闲超时',
      startup_timeout: '启动超时',
    },
  },
};

function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m${rem < 10 ? '0' : ''}${rem}s`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return `${h}h${rm < 10 ? '0' : ''}${rm}m`;
}

function fmtTokens(n: number): string {
  if (n >= 100000) return `${(n / 1000).toFixed(0)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function fmtClock(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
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

function statusTone(status: RunSummary['status']): 'ok' | 'warn' | 'err' | 'running' {
  if (status === 'running') return 'running';
  if (status === 'completed') return 'ok';
  if (status === 'cancelled') return 'warn';
  return 'err';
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

export interface RunsControllerOptions {
  app: App;
  getLang: () => UiLang;
  showBanner: (msg: string, kind: 'ok' | 'err' | null) => void;
  onActiveTabChange: (tab: ActiveTab) => void;
}

export class RunsController {
  private app: App;
  private getLang: () => UiLang;
  private showBanner: (msg: string, kind: 'ok' | 'err' | null) => void;
  private onActiveTabChange: (tab: ActiveTab) => void;

  private activeTab: ActiveTab = 'settings';
  private userPickedTab = false;
  private runs: RunSummary[] = [];
  private activeCount = 0;
  private maxConcurrent = 3;
  private serverPid: number | null = null;
  private selectedRunKey: string | null = null;

  // Incremental timeline state for selectedRunKey
  private renderedRunKey: string | null = null;
  private cursor = 0;
  private lastTextRendered = '';
  private lastFinalText = '';
  private droppedBannerShown = 0;
  private toolCards = new Map<string, { details: HTMLDetailsElement; badge: HTMLElement; body: HTMLElement }>();
  private autoScroll = true;

  // Polling state
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private pollInFlight = false;
  private lastSnapshotTime = Date.now();
  private sendingFollowup = false;

  constructor(opts: RunsControllerOptions) {
    this.app = opts.app;
    this.getLang = opts.getLang;
    this.showBanner = opts.showBanner;
    this.onActiveTabChange = opts.onActiveTabChange;
    this.bindEvents();
  }

  private el<T extends HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
  }

  private t() {
    return RUNS_I18N[this.getLang()];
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

  private bindEvents() {
    this.el('tab-runs').addEventListener('click', () => {
      this.userPickedTab = true;
      this.setActiveTab('runs');
      void this.pollNow();
    });
    this.el('tab-settings').addEventListener('click', () => {
      this.userPickedTab = true;
      this.setActiveTab('settings');
    });
    this.el('runs-go-settings').addEventListener('click', () => {
      this.userPickedTab = true;
      this.setActiveTab('settings');
    });
    this.el('runs-refresh-btn').addEventListener('click', () => {
      void this.pollNow(true);
    });
    this.el('run-stop-btn').addEventListener('click', () => {
      if (this.selectedRunKey) void this.cancelRun(this.selectedRunKey);
    });
    this.el('run-copy-sid-btn').addEventListener('click', () => {
      void this.copySelectedSessionId();
    });
    this.el('run-send-chat-btn').addEventListener('click', () => {
      void this.bringBackToMainChat();
    });
    this.el<HTMLInputElement>('run-autoscroll').addEventListener('change', (e) => {
      this.autoScroll = (e.target as HTMLInputElement).checked;
    });
    this.el('run-timeline').addEventListener('scroll', () => {
      const box = this.el('run-timeline');
      const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
      if (!nearBottom && this.autoScroll) {
        this.autoScroll = false;
        this.el<HTMLInputElement>('run-autoscroll').checked = false;
      } else if (nearBottom && !this.autoScroll) {
        this.autoScroll = true;
        this.el<HTMLInputElement>('run-autoscroll').checked = true;
      }
    });

    const form = this.el<HTMLFormElement>('followup-form');
    const input = this.el<HTMLTextAreaElement>('followup-input');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.submitFollowup();
    });
    input.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void this.submitFollowup();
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

    this.onActiveTabChange(tab);
    this.scheduleNextPoll();
  }

  public applyTranslations() {
    const t = this.t();
    this.el('tab-runs-label').textContent = t.tabRuns;
    this.el('tab-settings-label').textContent = t.tabSettings;
    this.el('runs-heading').textContent = t.runsHeading;
    this.el('runs-refresh-btn').textContent = t.refreshRuns;
    this.el('runs-empty-title').textContent = t.emptyTitle;
    this.el('runs-empty-hint').textContent = t.emptyHint;
    this.el('runs-go-settings').textContent = t.goSettings;
    this.el('run-stop-btn').textContent = t.stopBtn;
    this.el('run-copy-sid-btn').textContent = t.copySidBtn;
    this.el('run-send-chat-btn').textContent = this.canUpdateModelContext() ? t.sendToChatBtn : t.copySummaryBtn;
    this.el('lbl-run-autoscroll').textContent = t.followLatest;
    this.el<HTMLTextAreaElement>('followup-input').placeholder = t.followupPlaceholder;
    this.el('followup-send-btn').textContent = this.sendingFollowup ? t.followupSending : t.followupSend;
    this.renderRunsList();
    this.renderSelectedHeader();
    this.updateFollowupState();
    this.tickLiveCounters();
  }

  private scheduleNextPoll() {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    const fast = !document.hidden && this.activeTab === 'runs';
    const intervalMs = fast ? 1000 : 5000;
    this.pollTimer = setTimeout(() => {
      void this.pollNow();
    }, intervalMs);
  }

  public async pollNow(forceFetchEvents = false) {
    if (this.pollInFlight) return;
    this.pollInFlight = true;
    try {
      const listRes = await this.app.callServerTool({
        name: 'dsh_runs_list',
        arguments: {},
      });
      if (!listRes.isError && listRes.structuredContent) {
        const payload = listRes.structuredContent as unknown as RunsListPayload;
        this.runs = Array.isArray(payload.runs) ? payload.runs : [];
        this.activeCount = typeof payload.activeCount === 'number' ? payload.activeCount : 0;
        this.maxConcurrent = typeof payload.maxConcurrent === 'number' ? payload.maxConcurrent : 3;
        this.serverPid = typeof payload.serverPid === 'number' ? payload.serverPid : this.serverPid;
        this.lastSnapshotTime = Date.now();

        // Auto-select Runs tab on initial load if there are tracked runs (unless user explicitly switched)
        if (!this.userPickedTab && this.runs.length > 0 && this.activeTab !== 'runs') {
          this.setActiveTab('runs');
        }

        // Maintain or pick default selectedRunKey
        if (!this.selectedRunKey || !this.runs.some((r) => r.runKey === this.selectedRunKey)) {
          this.selectedRunKey = this.runs[0]?.runKey ?? null;
        }

        this.renderTabBadge();
        this.renderRunsList();
        this.renderSelectedHeader();
        this.updateFollowupState();
      }

      if (this.activeTab === 'runs' && this.selectedRunKey) {
        const selected = this.getSelectedRun();
        const needsReset = this.renderedRunKey !== this.selectedRunKey;
        const hasNewEvents =
          needsReset ||
          forceFetchEvents ||
          (selected && (selected.latestSeq > this.cursor || selected.status === 'running'));
        if (hasNewEvents) {
          await this.fetchEventsForSelected(needsReset);
        }
      }
    } catch {
      /* tolerate transient poll failures */
    } finally {
      this.pollInFlight = false;
      this.scheduleNextPoll();
    }
  }

  private getSelectedRun(): RunSummary | null {
    if (!this.selectedRunKey) return null;
    return this.runs.find((r) => r.runKey === this.selectedRunKey) ?? null;
  }

  private renderTabBadge() {
    const badge = this.el('tab-runs-badge');
    if (this.activeCount > 0) {
      badge.hidden = false;
      badge.textContent = String(this.activeCount);
      badge.className = 'tab-badge is-running';
    } else if (this.runs.length > 0) {
      badge.hidden = false;
      badge.textContent = String(this.runs.length);
      badge.className = 'tab-badge';
    } else {
      badge.hidden = true;
      badge.textContent = '';
    }
  }

  private renderRunsList() {
    const t = this.t();
    const meta = this.el('runs-meta');
    const pidPart = this.serverPid ? ` · PID ${this.serverPid}` : '';
    meta.textContent = `${t.activeOf(this.activeCount, this.maxConcurrent)}${pidPart}`;

    const emptyBox = this.el('runs-empty');
    const listBox = this.el('runs-list');
    const detailCard = this.el('run-detail-card');

    if (!this.runs.length) {
      emptyBox.hidden = false;
      listBox.hidden = true;
      listBox.replaceChildren();
      detailCard.hidden = true;
      return;
    }

    emptyBox.hidden = true;
    listBox.hidden = false;
    detailCard.hidden = !this.selectedRunKey;

    listBox.replaceChildren();
    const driftSec = Math.max(0, Math.floor((Date.now() - this.lastSnapshotTime) / 1000));

    for (const r of this.runs) {
      const item = document.createElement('div');
      item.className = `run-item${r.runKey === this.selectedRunKey ? ' is-selected' : ''}`;
      item.setAttribute('role', 'button');
      item.tabIndex = 0;

      const selectThis = () => {
        if (this.selectedRunKey !== r.runKey) {
          this.selectedRunKey = r.runKey;
          this.renderRunsList();
          this.renderSelectedHeader();
          this.updateFollowupState();
          void this.fetchEventsForSelected(true);
        }
      };
      item.addEventListener('click', selectThis);
      item.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectThis();
        }
      });

      const topRow = document.createElement('div');
      topRow.className = 'run-item-top';

      const leftGroup = document.createElement('div');
      leftGroup.className = 'run-item-badges';

      const stBadge = document.createElement('span');
      const tone = statusTone(r.status);
      stBadge.className =
        tone === 'running'
          ? 'badge badge-running'
          : tone === 'ok'
            ? 'badge badge-ok'
            : tone === 'warn'
              ? 'badge badge-warn'
              : 'badge badge-err';
      stBadge.textContent = t.statusLabels[r.status] || r.status;
      leftGroup.appendChild(stBadge);

      const srcBadge = document.createElement('span');
      srcBadge.className = 'badge badge-subtle';
      srcBadge.textContent = r.source === 'panel' ? t.sourcePanel : t.sourceAgent;
      leftGroup.appendChild(srcBadge);

      const modelSpan = document.createElement('span');
      modelSpan.className = 'run-model-chip';
      modelSpan.textContent = `${r.provider}/${r.model}`;
      leftGroup.appendChild(modelSpan);

      topRow.appendChild(leftGroup);

      if (r.canCancel) {
        const stopBtn = document.createElement('button');
        stopBtn.type = 'button';
        stopBtn.className = 'btn btn-danger btn-xs';
        stopBtn.textContent = t.stopBtn;
        stopBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          void this.cancelRun(r.runKey);
        });
        topRow.appendChild(stopBtn);
      }

      const title = document.createElement('div');
      title.className = 'run-item-title';
      title.textContent = r.taskTitle || r.runKey;

      const stats = document.createElement('div');
      stats.className = 'run-item-stats';
      const elapsed = r.status === 'running' ? r.elapsedSec + driftSec : r.elapsedSec;
      stats.dataset.runKey = r.runKey;
      stats.textContent = `turn ${r.turn || 1} · ${r.toolCallsCount} tools · ${fmtDuration(elapsed)} · ${r.lastActivity}`;

      item.append(topRow, title, stats);
      listBox.appendChild(item);
    }
  }

  private renderSelectedHeader() {
    const run = this.getSelectedRun();
    const detailCard = this.el('run-detail-card');
    if (!run) {
      detailCard.hidden = true;
      return;
    }
    detailCard.hidden = false;
    const t = this.t();

    this.el('run-detail-title').textContent = run.taskTitle || run.runKey;

    const statusBadge = this.el('run-detail-status');
    const tone = statusTone(run.status);
    statusBadge.className =
      tone === 'running'
        ? 'badge badge-running'
        : tone === 'ok'
          ? 'badge badge-ok'
          : tone === 'warn'
            ? 'badge badge-warn'
            : 'badge badge-err';
    statusBadge.textContent = t.statusLabels[run.status] || run.status;

    const metaParts = [
      `${run.provider}/${run.model}${run.reasoningEffort ? ` (${run.reasoningEffort})` : ''}`,
      run.permissionMode,
      run.cwd,
    ];
    const usageStr = fmtUsageLine(run.totalUsage);
    if (usageStr) metaParts.push(usageStr);
    const metaEl = this.el('run-detail-meta');
    metaEl.textContent = metaParts.join(' · ');
    metaEl.title = metaParts.join(' · ');

    this.el<HTMLButtonElement>('run-stop-btn').hidden = !run.canCancel;
    this.el<HTMLButtonElement>('run-copy-sid-btn').hidden = !run.sessionId;
    const sendChatBtn = this.el<HTMLButtonElement>('run-send-chat-btn');
    sendChatBtn.hidden = !run.sessionId && !run.finalAnswerPreview;
    sendChatBtn.textContent = this.canUpdateModelContext() ? t.sendToChatBtn : t.copySummaryBtn;
  }

  private resetTimelineView(runKey: string) {
    this.renderedRunKey = runKey;
    this.cursor = 0;
    this.lastTextRendered = '';
    this.lastFinalText = '';
    this.droppedBannerShown = 0;
    this.toolCards.clear();
    this.el('run-timeline').replaceChildren();
    const dropNotice = this.el('run-dropped-notice');
    dropNotice.hidden = true;
    dropNotice.textContent = '';
    this.autoScroll = true;
    this.el<HTMLInputElement>('run-autoscroll').checked = true;
  }

  private async fetchEventsForSelected(reset: boolean) {
    const runKey = this.selectedRunKey;
    if (!runKey) return;
    if (reset || this.renderedRunKey !== runKey) {
      this.resetTimelineView(runKey);
    }

    // Pull pages incrementally (up to 3 batches per poll tick to catch up fast without hogging)
    let loops = 0;
    while (loops < 3 && this.selectedRunKey === runKey) {
      loops += 1;
      const res = await this.app.callServerTool({
        name: 'dsh_run_events',
        arguments: { runKey, cursor: this.cursor, limit: 200 },
      });
      if (res.isError || !res.structuredContent) break;
      const payload = res.structuredContent as unknown as RunEventsPayload;
      if (this.selectedRunKey !== runKey) break;

      // Refresh selected run summary in place
      const idx = this.runs.findIndex((r) => r.runKey === runKey);
      if (idx >= 0 && payload.run) {
        this.runs[idx] = payload.run;
        this.lastSnapshotTime = Date.now();
        this.renderSelectedHeader();
        this.updateFollowupState();
      }

      if (payload.droppedBeforeCursor > 0 && payload.droppedBeforeCursor !== this.droppedBannerShown) {
        this.droppedBannerShown = payload.droppedBeforeCursor;
        const dropEl = this.el('run-dropped-notice');
        dropEl.hidden = false;
        dropEl.textContent = this.t().droppedNotice(payload.droppedBeforeCursor);
      }

      if (Array.isArray(payload.events) && payload.events.length > 0) {
        this.appendTimelineEvents(payload.events);
      }
      this.cursor = Math.max(this.cursor, payload.nextCursor || 0);
      if (!payload.hasMore) break;
    }

    this.tickLiveCounters();
  }

  private appendTimelineEvents(events: RunEvent[]) {
    const box = this.el('run-timeline');
    const t = this.t();
    const frag = document.createDocumentFragment();
    let appended = false;

    for (const ev of events) {
      switch (ev.type) {
        case 'prompt': {
          const card = document.createElement('div');
          card.className = 'tl-card tl-prompt';
          const hdr = document.createElement('div');
          hdr.className = 'tl-head';
          const lbl = document.createElement('span');
          lbl.className = 'tl-label';
          lbl.textContent = ev.source === 'panel' ? t.promptPanel : t.promptAgent;
          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          hdr.append(lbl, time);

          const body = document.createElement('div');
          body.className = 'tl-prompt-body';
          body.textContent = ev.text || '';
          card.append(hdr, body);
          frag.appendChild(card);
          appended = true;
          break;
        }

        case 'thinking': {
          const raw = (ev.text || '').trim();
          if (!raw) break;
          const details = document.createElement('details');
          details.className = 'tl-card tl-thinking';
          const summary = document.createElement('summary');
          summary.className = 'tl-summary';
          const preview = raw.replace(/\s+/g, ' ').slice(0, 88);
          const lbl = document.createElement('span');
          lbl.className = 'tl-thinking-title';
          lbl.textContent = `${t.thinkingLabel} · ${preview}${raw.length > 88 ? '…' : ''}`;
          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          summary.append(lbl, time);

          const pre = document.createElement('div');
          pre.className = 'tl-thinking-body';
          pre.textContent = raw;
          details.append(summary, pre);
          frag.appendChild(details);
          appended = true;
          break;
        }

        case 'tool_call': {
          const details = document.createElement('details');
          details.className = 'tl-card tl-tool';
          const summary = document.createElement('summary');
          summary.className = 'tl-summary';

          const left = document.createElement('span');
          left.className = 'tl-tool-title';
          const toolName = ev.tool || 'tool';
          left.textContent = ev.inputSummary ? `${toolName}(${ev.inputSummary})` : toolName;

          const right = document.createElement('span');
          right.className = 'tl-summary-right';
          const badge = document.createElement('span');
          badge.className = 'badge badge-subtle';
          badge.textContent = t.toolRunning;
          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          right.append(badge, time);
          summary.append(left, right);

          const body = document.createElement('div');
          body.className = 'tl-tool-body';
          if (ev.inputPreview) {
            const inLbl = document.createElement('div');
            inLbl.className = 'tl-sublabel';
            inLbl.textContent = t.toolInputLabel;
            const pre = document.createElement('pre');
            pre.className = 'md-pre tl-code';
            pre.textContent = ev.inputPreview;
            body.append(inLbl, pre);
          }

          details.append(summary, body);
          if (ev.callId) {
            this.toolCards.set(ev.callId, { details, badge, body });
          }
          frag.appendChild(details);
          appended = true;
          break;
        }

        case 'tool_result': {
          const isErr = ev.status === 'error';
          const lenStr = typeof ev.length === 'number' ? ` · ${t.chars(ev.length)}` : '';
          const existing = ev.callId ? this.toolCards.get(ev.callId) : undefined;
          if (existing) {
            existing.badge.className = isErr ? 'badge badge-err' : 'badge badge-ok';
            existing.badge.textContent = `${isErr ? t.toolErr : t.toolOk}${lenStr}`;
            const outLbl = document.createElement('div');
            outLbl.className = 'tl-sublabel';
            outLbl.textContent = t.toolResultLabel;
            const pre = document.createElement('pre');
            pre.className = 'md-pre tl-code';
            pre.textContent = ev.error ? `${ev.error}${ev.preview ? `\n\n${ev.preview}` : ''}` : ev.preview || '(empty)';
            existing.body.append(outLbl, pre);
          } else {
            const details = document.createElement('details');
            details.className = 'tl-card tl-tool';
            const summary = document.createElement('summary');
            summary.className = 'tl-summary';
            const left = document.createElement('span');
            left.className = 'tl-tool-title';
            left.textContent = `${ev.tool || 'tool'} result`;
            const badge = document.createElement('span');
            badge.className = isErr ? 'badge badge-err' : 'badge badge-ok';
            badge.textContent = `${isErr ? t.toolErr : t.toolOk}${lenStr}`;
            summary.append(left, badge);
            const body = document.createElement('div');
            body.className = 'tl-tool-body';
            const pre = document.createElement('pre');
            pre.className = 'md-pre tl-code';
            pre.textContent = ev.error || ev.preview || '(empty)';
            body.appendChild(pre);
            details.append(summary, body);
            frag.appendChild(details);
            appended = true;
          }
          break;
        }

        case 'status': {
          if (ev.phase === 'step_end' && ev.usage) {
            const usageStr = fmtUsageLine(ev.usage);
            if (usageStr) {
              const row = document.createElement('div');
              row.className = 'tl-usage-pill';
              const stepLabel = typeof ev.step === 'number' ? `Step ${ev.step} · ` : '';
              row.textContent = `${stepLabel}${usageStr}`;
              frag.appendChild(row);
              appended = true;
            }
          }
          break;
        }

        case 'text': {
          const content = (ev.text || '').trim();
          if (!content) break;
          this.lastTextRendered = content;
          const card = document.createElement('div');
          card.className = 'tl-card tl-text';
          const hdr = document.createElement('div');
          hdr.className = 'tl-head';
          const lbl = document.createElement('span');
          lbl.className = 'tl-label';
          lbl.textContent = t.replyTitle;
          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          hdr.append(lbl, time);

          const body = document.createElement('div');
          body.className = 'md-body';
          body.appendChild(renderSafeMarkdown(content, { onOpenLink: (u) => this.openExternalLink(u) }));
          card.append(hdr, body);
          frag.appendChild(card);
          appended = true;
          break;
        }

        case 'final': {
          const content = (ev.text || '').trim();
          if (content) this.lastFinalText = content;
          // Deduplicate when final text matches the last committed assistant text block
          if (!content || content === this.lastTextRendered) break;
          const card = document.createElement('div');
          card.className = 'tl-card tl-final';
          const hdr = document.createElement('div');
          hdr.className = 'tl-head';
          const lbl = document.createElement('span');
          lbl.className = 'tl-label';
          lbl.textContent = t.finalAnswerTitle;
          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          hdr.append(lbl, time);

          const body = document.createElement('div');
          body.className = 'md-body';
          body.appendChild(renderSafeMarkdown(content, { onOpenLink: (u) => this.openExternalLink(u) }));
          card.append(hdr, body);
          frag.appendChild(card);
          appended = true;
          break;
        }

        case 'error': {
          const card = document.createElement('div');
          card.className = 'tl-card tl-error';
          const hdr = document.createElement('div');
          hdr.className = 'tl-head';
          const lbl = document.createElement('span');
          lbl.className = 'tl-label';
          lbl.textContent = t.errorTitle;
          const time = document.createElement('span');
          time.className = 'tl-time';
          time.textContent = fmtClock(ev.ts);
          hdr.append(lbl, time);
          const body = document.createElement('pre');
          body.className = 'md-pre tl-code';
          body.textContent = ev.message || 'Unknown error';
          card.append(hdr, body);
          frag.appendChild(card);
          appended = true;
          break;
        }

        case 'terminated': {
          if (ev.status === 'completed') break;
          const card = document.createElement('div');
          card.className = ev.status === 'cancelled' ? 'tl-card tl-warn' : 'tl-card tl-error';
          const label = t.statusLabels[(ev.status as RunSummary['status']) || 'failed'] || ev.status || 'Ended';
          const details: string[] = [label];
          if (ev.cancelReason) details.push(ev.cancelReason);
          if (ev.error) details.push(ev.error);
          if (typeof ev.lastEventAgeSec === 'number' && ev.terminationReason === 'idle_timeout') {
            details.push(`last event ${ev.lastEventAgeSec}s ago`);
          }
          card.textContent = details.join(' · ');
          frag.appendChild(card);
          appended = true;
          break;
        }

        default:
          break;
      }
    }

    if (appended) {
      box.appendChild(frag);
      if (this.autoScroll) {
        box.scrollTop = box.scrollHeight;
      }
    }
  }

  private tickLiveCounters() {
    const driftSec = Math.max(0, Math.floor((Date.now() - this.lastSnapshotTime) / 1000));
    // Refresh live elapsed counters in run list items without rebuilding DOM
    const statNodes = document.querySelectorAll<HTMLElement>('.run-item-stats[data-run-key]');
    for (const node of statNodes) {
      const r = this.runs.find((x) => x.runKey === node.dataset.runKey);
      if (!r || r.status !== 'running') continue;
      const elapsed = r.elapsedSec + driftSec;
      node.textContent = `turn ${r.turn || 1} · ${r.toolCallsCount} tools · ${fmtDuration(elapsed)} · ${r.lastActivity}`;
    }

    // Quiet banner for selected active run
    const selected = this.getSelectedRun();
    const quietEl = this.el('run-quiet-bar');
    if (selected && selected.status === 'running') {
      quietEl.hidden = false;
      const quietSec = selected.quietSec + driftSec;
      quietEl.textContent = this.t().quietBanner(quietSec);
    } else {
      quietEl.hidden = true;
      quietEl.textContent = '';
    }
  }

  private updateFollowupState() {
    const run = this.getSelectedRun();
    const input = this.el<HTMLTextAreaElement>('followup-input');
    const sendBtn = this.el<HTMLButtonElement>('followup-send-btn');
    const note = this.el('followup-note');
    const t = this.t();

    if (!run) {
      input.disabled = true;
      sendBtn.disabled = true;
      note.textContent = t.selectRunHint;
      return;
    }

    if (!run.sessionId) {
      input.disabled = true;
      sendBtn.disabled = true;
      note.textContent = t.followupNoSession;
      return;
    }

    const sessionBusy = this.runs.some((r) => r.status === 'running' && r.sessionId === run.sessionId);
    if (sessionBusy || this.sendingFollowup) {
      input.disabled = true;
      sendBtn.disabled = true;
      note.textContent = this.sendingFollowup ? t.followupSending : t.followupBusy;
      return;
    }

    input.disabled = false;
    sendBtn.disabled = false;
    note.textContent = `session_id: ${run.sessionId}`;
  }

  private async submitFollowup() {
    const run = this.getSelectedRun();
    if (!run || !run.sessionId || this.sendingFollowup) return;
    const input = this.el<HTMLTextAreaElement>('followup-input');
    const prompt = input.value.trim();
    if (!prompt) return;

    this.sendingFollowup = true;
    this.el('followup-send-btn').textContent = this.t().followupSending;
    this.updateFollowupState();
    this.showBanner('', null);

    try {
      const res = await this.app.callServerTool({
        name: 'dsh_session_continue',
        arguments: {
          session_id: run.sessionId,
          prompt,
          runKey: run.runKey,
        },
      });
      if (res.isError) {
        const msg = res.content?.map((c) => ('text' in c && c.text ? c.text : '')).join('\n') || 'Follow-up failed.';
        this.showBanner(msg, 'err');
      } else {
        input.value = '';
        const sc = res.structuredContent as { runKey?: string } | undefined;
        if (sc?.runKey) {
          this.selectedRunKey = sc.runKey;
        }
        this.showBanner(this.t().followupStarted, 'ok');
        await this.pollNow(true);
      }
    } catch (err) {
      this.showBanner(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      this.sendingFollowup = false;
      this.el('followup-send-btn').textContent = this.t().followupSend;
      this.updateFollowupState();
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

  private async copySelectedSessionId() {
    const run = this.getSelectedRun();
    if (!run?.sessionId) return;
    const ok = await copyTextSafe(run.sessionId);
    if (ok) this.showBanner(this.t().copiedSid, 'ok');
  }

  private async bringBackToMainChat() {
    const run = this.getSelectedRun();
    if (!run) return;
    const t = this.t();
    const answerSnippet = (this.lastFinalText || this.lastTextRendered || run.finalAnswerPreview || '').trim();
    const boundedAnswer = answerSnippet.length > 2000 ? `${answerSnippet.slice(0, 2000)}…` : answerSnippet;

    const lines = [
      `[DSH Bridge Run Context]`,
      `model: ${run.provider}/${run.model}${run.reasoningEffort ? ` (effort=${run.reasoningEffort})` : ''}`,
      `cwd: ${run.cwd}`,
      `status: ${run.status}`,
      ...(run.sessionId ? [`session_id: ${run.sessionId}`] : []),
      `task: ${run.taskTitle}`,
      ...(boundedAnswer ? ['', 'summary / answer:', boundedAnswer] : []),
    ];
    const contextText = lines.join('\n');

    if (this.canUpdateModelContext() && typeof this.app.updateModelContext === 'function') {
      try {
        const shortModel = run.model.slice(0, 24);
        const label = `DSH · ${shortModel}${run.sessionId ? ` (${run.sessionId.slice(0, 14)})` : ''}`;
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
        this.showBanner(t.sentToChatOk, 'ok');
        return;
      } catch {
        /* fallback to clipboard below */
      }
    }

    const ok = await copyTextSafe(contextText);
    if (ok) this.showBanner(t.copiedSummaryOk, 'ok');
  }
}
