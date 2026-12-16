// In-process run registry, bounded event ring buffer, secret-safe event normalization,
// and rate-limited progress coalescer for agy-dsh-bridge v0.5.0.

import { randomUUID } from 'node:crypto';
import { sanitizeError } from './catalog.mjs';

export const MAX_RETAINED_RUNS = 10;
export const MAX_EVENTS_PER_RUN = 2000;
export const MAX_EVENT_BYTES_PER_RUN = 2 * 1024 * 1024; // 2 MiB
export const PROGRESS_COALESCE_MS = 2000;
export const MAX_THINKING_PROGRESS_CHARS = 160;
export const MAX_EVENT_TEXT_CHARS = 32 * 1024;
export const MAX_PROMPT_EVENT_CHARS = 16 * 1024;
export const MAX_TOOL_INPUT_CHARS = 16 * 1024;
export const MAX_TOOL_RESULT_PREVIEW_CHARS = 12 * 1024;
export const MAX_EVENTS_RESPONSE_BYTES = 512 * 1024; // keep well below MCP App 1 MiB cap

export function truncateText(str, maxChars) {
  const s = String(str ?? '');
  if (s.length <= maxChars) return { text: s, truncated: false };
  return { text: s.slice(0, maxChars) + '…', truncated: true };
}

export function collapseOneLine(str, maxChars) {
  const collapsed = String(str ?? '').replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) return collapsed;
  return collapsed.slice(0, Math.max(1, maxChars - 1)) + '…';
}

export function sanitizeString(str, secrets) {
  if (str === undefined || str === null) return '';
  const s = String(str);
  if (!s) return '';
  return sanitizeError(s, secrets);
}

export function redactValue(value, secrets, depth = 0) {
  if (depth > 8) return '[truncated]';
  if (typeof value === 'string') return sanitizeString(value, secrets);
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => redactValue(item, secrets, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    let count = 0;
    for (const [k, v] of Object.entries(value)) {
      if (count >= 50) {
        out._truncated = true;
        break;
      }
      out[k] = redactValue(v, secrets, depth + 1);
      count += 1;
    }
    return out;
  }
  return value;
}

export function summarizeToolInput(toolName, input, secrets = []) {
  if (input === undefined || input === null) return '';
  if (typeof input === 'string') {
    return collapseOneLine(sanitizeString(input, secrets), 100);
  }
  if (typeof input !== 'object') {
    return collapseOneLine(String(input), 100);
  }
  const obj = input;
  const preferredKeys = [
    'path',
    'file_path',
    'filePath',
    'file',
    'pattern',
    'query',
    'command',
    'cmd',
    'script',
    'url',
    'uri',
    'target',
    'glob',
    'directory',
    'dir',
    'cwd',
    'name',
  ];
  for (const key of preferredKeys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return collapseOneLine(sanitizeString(val, secrets), 100);
    }
  }
  // Fallback to first primitive field
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.trim()) {
      return `${k}=${collapseOneLine(sanitizeString(v, secrets), 80)}`;
    }
    if (typeof v === 'number' || typeof v === 'boolean') {
      return `${k}=${String(v)}`;
    }
  }
  try {
    const serialized = sanitizeString(JSON.stringify(obj), secrets);
    return serialized === '{}' ? '' : collapseOneLine(serialized, 90);
  } catch {
    return '';
  }
}

export function serializeBoundedInput(input, secrets = []) {
  if (input === undefined || input === null) return null;
  const redacted = redactValue(input, secrets);
  let json;
  try {
    json = typeof redacted === 'string' ? redacted : JSON.stringify(redacted, null, 2);
  } catch {
    json = String(redacted);
  }
  const { text, truncated } = truncateText(json, MAX_TOOL_INPUT_CHARS);
  return { preview: text, truncated };
}

export function formatUsageCompact(usage) {
  if (!usage || typeof usage !== 'object') return '';
  const parts = [];
  if (typeof usage.inputTokens === 'number') parts.push(`in=${usage.inputTokens}`);
  if (typeof usage.outputTokens === 'number') parts.push(`out=${usage.outputTokens}`);
  if (typeof usage.reasoningTokens === 'number' && usage.reasoningTokens > 0) {
    parts.push(`reason=${usage.reasoningTokens}`);
  }
  if (typeof usage.cacheReadTokens === 'number' && usage.cacheReadTokens > 0) {
    parts.push(`cache=${usage.cacheReadTokens}`);
  }
  return parts.join(' ');
}

export function mergeUsageTotals(totals, next) {
  if (!next || typeof next !== 'object') return totals;
  const out = {
    inputTokens: totals.inputTokens + (typeof next.inputTokens === 'number' ? next.inputTokens : 0),
    outputTokens: totals.outputTokens + (typeof next.outputTokens === 'number' ? next.outputTokens : 0),
    totalTokens: totals.totalTokens + (typeof next.totalTokens === 'number' ? next.totalTokens : 0),
    cacheReadTokens: totals.cacheReadTokens + (typeof next.cacheReadTokens === 'number' ? next.cacheReadTokens : 0),
    cacheWriteTokens: totals.cacheWriteTokens + (typeof next.cacheWriteTokens === 'number' ? next.cacheWriteTokens : 0),
    reasoningTokens: totals.reasoningTokens + (typeof next.reasoningTokens === 'number' ? next.reasoningTokens : 0),
    stepsWithUsage: totals.stepsWithUsage + 1,
  };
  return out;
}

export function createProgressCoalescer({ emitRaw, intervalMs = PROGRESS_COALESCE_MS }) {
  let timer = null;
  let lastSentAt = 0;
  let pending = [];
  let closed = false;

  const flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending.length) return;
    const batch = pending;
    pending = [];
    lastSentAt = Date.now();
    // Collapse redundant items while preserving order (keep up to last 4 distinct concise chunks)
    const deduped = [];
    for (const item of batch) {
      if (!item) continue;
      if (deduped.length && deduped[deduped.length - 1] === item) continue;
      deduped.push(item);
    }
    if (!deduped.length) return;
    const msg =
      deduped.length <= 3
        ? deduped.join(' | ')
        : `${deduped[0]} | …(+${deduped.length - 2}) | ${deduped[deduped.length - 1]}`;
    emitRaw(msg);
  };

  const push = (detail, immediate = false) => {
    if (closed || !detail) return;
    const now = Date.now();
    if (immediate || (lastSentAt === 0 && !timer) || (now - lastSentAt >= intervalMs && !timer && pending.length === 0)) {
      if (pending.length) {
        pending.push(detail);
        flush();
      } else {
        lastSentAt = now;
        emitRaw(detail);
      }
      return;
    }
    pending.push(detail);
    if (!timer) {
      const waitMs = Math.max(10, intervalMs - (now - lastSentAt));
      timer = setTimeout(() => {
        timer = null;
        if (!closed) flush();
      }, waitMs);
    }
  };

  const stop = (shouldFlush = false) => {
    if (shouldFlush && !closed) flush();
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pending = [];
  };

  return { push, flush, stop };
}

export class RunRegistry {
  constructor({
    maxRetainedRuns = MAX_RETAINED_RUNS,
    maxEventsPerRun = MAX_EVENTS_PER_RUN,
    maxEventBytesPerRun = MAX_EVENT_BYTES_PER_RUN,
  } = {}) {
    this.maxRetainedRuns = maxRetainedRuns;
    this.maxEventsPerRun = maxEventsPerRun;
    this.maxEventBytesPerRun = maxEventBytesPerRun;
    this.runs = new Map(); // runKey -> RunRecord (insertion order = oldest first)
  }

  createRun({
    runKey = `run_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
    source = 'agent',
    parentRunKey = null,
    cwd,
    provider,
    model,
    reasoningEffort = null,
    permissionMode = 'read-only',
    contextWindow = null,
    sessionId = null,
    task = '',
    displayPrompt = null,
    attachments = [],
    timeout = 1800,
    watchdog = null,
    startedAt = Date.now(),
    secrets = [],
  }) {
    const rawPrompt = displayPrompt !== null && displayPrompt !== undefined ? displayPrompt : task;
    const cleanTask = sanitizeString(rawPrompt, secrets);
    const taskTitle = collapseOneLine(cleanTask, 120);
    const cleanAttachments = Array.isArray(attachments)
      ? attachments.map((a) => ({
          kind: a.kind,
          name: a.name,
          ...(a.relPath ? { relPath: a.relPath } : {}),
          ...(a.path ? { path: a.path } : {}),
          ...(typeof a.size === 'number' ? { size: a.size } : {}),
          ...(a.isImage ? { isImage: true } : {}),
        }))
      : [];
    const record = {
      runKey,
      source, // 'agent' | 'panel'
      parentRunKey,
      status: 'running', // 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out' | 'idle_timeout' | 'startup_timeout'
      terminationReason: null,
      cwd,
      provider,
      model,
      reasoningEffort,
      permissionMode,
      contextWindow: typeof contextWindow === 'number' && contextWindow > 0 ? contextWindow : null,
      lastContextTokens: 0,
      sessionId: sessionId || null,
      taskTitle,
      startedAt,
      endedAt: null,
      lastEventAt: startedAt,
      lastStdoutEventAt: startedAt,
      turn: 0,
      step: 0,
      toolCallsCount: 0,
      lastActivity: 'starting',
      finalAnswerPreview: null,
      errorMessage: null,
      exitCode: null,
      timeout,
      watchdog,
      totalUsage: {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        stepsWithUsage: 0,
      },
      // Bounded ring buffer state
      events: [],
      nextSeq: 1,
      droppedCount: 0,
      eventBytes: 0,
      // Tool call name lookup for enriching tool_result events
      callIdToTool: new Map(),
      // Live cancellation callback attached by runtime while running
      cancelFn: null,
    };

    this.runs.set(runKey, record);
    this.evictOldRuns();

    // Seed the timeline with the user/agent prompt (sanitized & bounded)
    if (cleanTask.trim() || cleanAttachments.length > 0) {
      const { text, truncated } = truncateText(cleanTask, MAX_PROMPT_EVENT_CHARS);
      this.appendEvent(runKey, {
        type: 'prompt',
        source,
        text,
        ...(cleanAttachments.length > 0 ? { attachments: cleanAttachments } : {}),
        ...(truncated ? { truncated: true } : {}),
      });
    }

    return record;
  }

  get(runKey) {
    return this.runs.get(runKey) || null;
  }

  removeRun(runKey) {
    const rec = this.runs.get(runKey);
    if (!rec || rec.status === 'running') return false;
    return this.runs.delete(runKey);
  }

  findLatestBySessionId(sessionId) {
    if (!sessionId) return null;
    let latest = null;
    for (const rec of this.runs.values()) {
      if (rec.sessionId === sessionId) {
        if (!latest || rec.startedAt >= latest.startedAt) latest = rec;
      }
    }
    return latest;
  }

  evictOldRuns() {
    if (this.runs.size <= this.maxRetainedRuns) return;
    // Prefer evicting oldest finished runs first; never evict running runs
    for (const [key, rec] of this.runs.entries()) {
      if (this.runs.size <= this.maxRetainedRuns) break;
      if (rec.status !== 'running') {
        this.runs.delete(key);
      }
    }
  }

  appendEvent(runKey, payload, ts = Date.now()) {
    const rec = this.runs.get(runKey);
    if (!rec) return null;
    const entry = {
      seq: rec.nextSeq++,
      ts,
      ...payload,
    };
    let serializedBytes;
    try {
      serializedBytes = Buffer.byteLength(JSON.stringify(entry), 'utf8');
    } catch {
      serializedBytes = 256;
    }
    rec.events.push({ entry, bytes: serializedBytes });
    rec.eventBytes += serializedBytes;
    rec.lastEventAt = ts;

    while (
      rec.events.length > 1 &&
      (rec.events.length > this.maxEventsPerRun || rec.eventBytes > this.maxEventBytesPerRun)
    ) {
      const evicted = rec.events.shift();
      rec.eventBytes = Math.max(0, rec.eventBytes - evicted.bytes);
      rec.droppedCount += 1;
    }
    return entry;
  }

  recordDshEvent(runKey, event, secrets = [], ts = Date.now()) {
    const rec = this.runs.get(runKey);
    if (!rec || !event || typeof event !== 'object') return null;

    switch (event.type) {
      case 'session': {
        const sid = typeof event.sessionId === 'string' && event.sessionId ? event.sessionId : rec.sessionId;
        if (sid) rec.sessionId = sid;
        rec.lastActivity = 'session started';
        return {
          recorded: this.appendEvent(
            runKey,
            {
              type: 'session',
              sessionId: sid || null,
              cwd: typeof event.cwd === 'string' ? event.cwd : rec.cwd,
            },
            ts
          ),
          progressDetail: 'session started',
          immediateProgress: true,
        };
      }
      case 'status': {
        const phase = typeof event.phase === 'string' ? event.phase : 'status';
        if (typeof event.turn === 'number') rec.turn = event.turn;
        if (typeof event.step === 'number') rec.step = event.step;
        const usage = event.usage && typeof event.usage === 'object' ? event.usage : undefined;
        if (phase === 'step_end' && usage) {
          rec.totalUsage = mergeUsageTotals(rec.totalUsage, usage);
          const inTok = typeof usage.inputTokens === 'number' && Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0;
          const cacheRead = typeof usage.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0;
          const cacheWrite = typeof usage.cacheWriteTokens === 'number' && Number.isFinite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0;
          const occ = Math.max(0, Math.round(inTok + cacheRead + cacheWrite));
          if (occ > 0) rec.lastContextTokens = occ;
        }
        let progressDetail = null;
        if (phase === 'turn_start') {
          rec.lastActivity = `turn ${event.turn ?? rec.turn} started`;
          progressDetail = rec.lastActivity;
        } else if (phase === 'step_start') {
          rec.lastActivity = `step ${event.step ?? rec.step} thinking`;
        } else if (phase === 'step_end') {
          const compact = formatUsageCompact(usage);
          rec.lastActivity = compact ? `step ${event.step ?? rec.step} done (${compact})` : `step ${event.step ?? rec.step} done`;
          if (compact) progressDetail = rec.lastActivity;
        } else if (phase === 'turn_end') {
          const reasonKind = event.reason && typeof event.reason === 'object' ? event.reason.kind : event.reason;
          rec.lastActivity = `turn ${event.turn ?? rec.turn} ended${reasonKind ? ` (${reasonKind})` : ''}`;
        }
        return {
          recorded: this.appendEvent(
            runKey,
            {
              type: 'status',
              phase,
              ...(typeof event.turn === 'number' ? { turn: event.turn } : {}),
              ...(typeof event.step === 'number' ? { step: event.step } : {}),
              ...(event.reason !== undefined ? { reason: redactValue(event.reason, secrets) } : {}),
              ...(usage ? { usage } : {}),
            },
            ts
          ),
          progressDetail,
          immediateProgress: phase === 'turn_start',
        };
      }
      case 'thinking': {
        const clean = sanitizeString(event.text, secrets);
        if (!clean.trim()) return null;
        const { text, truncated } = truncateText(clean, MAX_EVENT_TEXT_CHARS);
        const snippet = collapseOneLine(clean, MAX_THINKING_PROGRESS_CHARS);
        rec.lastActivity = `thinking: ${collapseOneLine(clean, 80)}`;
        return {
          recorded: this.appendEvent(
            runKey,
            {
              type: 'thinking',
              text,
              ...(truncated ? { truncated: true } : {}),
            },
            ts
          ),
          progressDetail: `thinking: ${snippet}`,
          immediateProgress: false,
        };
      }
      case 'text': {
        const clean = sanitizeString(event.text, secrets);
        if (!clean.trim()) return null;
        const { text, truncated } = truncateText(clean, MAX_EVENT_TEXT_CHARS);
        rec.lastActivity = `reply: ${collapseOneLine(clean, 80)}`;
        return {
          recorded: this.appendEvent(
            runKey,
            {
              type: 'text',
              text,
              ...(truncated ? { truncated: true } : {}),
            },
            ts
          ),
          progressDetail: null,
          immediateProgress: false,
        };
      }
      case 'tool_call': {
        const toolName = typeof event.tool === 'string' && event.tool ? event.tool : 'tool';
        const callId = typeof event.callId === 'string' ? event.callId : null;
        rec.toolCallsCount += 1;
        if (callId) {
          if (rec.callIdToTool.size < 2000) rec.callIdToTool.set(callId, toolName);
        }
        const inputSummary = summarizeToolInput(toolName, event.input, secrets);
        const boundedInput = serializeBoundedInput(event.input, secrets);
        const detail = inputSummary ? `tool: ${toolName}(${inputSummary})` : `tool: ${toolName}`;
        rec.lastActivity = detail;
        return {
          recorded: this.appendEvent(
            runKey,
            {
              type: 'tool_call',
              callId,
              tool: toolName,
              inputSummary,
              ...(boundedInput ? { inputPreview: boundedInput.preview, inputTruncated: boundedInput.truncated } : {}),
            },
            ts
          ),
          progressDetail: detail,
          immediateProgress: false,
        };
      }
      case 'tool_result': {
        const callId = typeof event.callId === 'string' ? event.callId : null;
        const toolName = (callId && rec.callIdToTool.get(callId)) || (typeof event.tool === 'string' ? event.tool : null);
        const status = event.status === 'error' ? 'error' : 'completed';
        const rawResult = sanitizeString(event.result ?? '', secrets);
        const rawErr =
          event.error !== undefined && event.error !== null
            ? sanitizeString(typeof event.error === 'string' ? event.error : JSON.stringify(event.error), secrets)
            : null;
        const { text: preview, truncated } = truncateText(rawResult, MAX_TOOL_RESULT_PREVIEW_CHARS);
        const label = toolName || callId || 'tool';
        const detail = `result: ${label} ${status === 'error' ? 'err' : 'ok'} (${rawResult.length} chars)`;
        rec.lastActivity = detail;
        return {
          recorded: this.appendEvent(
            runKey,
            {
              type: 'tool_result',
              callId,
              tool: toolName,
              status,
              length: rawResult.length,
              preview,
              ...(truncated ? { truncated: true } : {}),
              ...(rawErr ? { error: truncateText(rawErr, 2000).text } : {}),
            },
            ts
          ),
          progressDetail: detail,
          immediateProgress: false,
        };
      }
      case 'error': {
        const message = sanitizeString(event.message ?? 'Unknown DSH error', secrets);
        rec.errorMessage = message;
        rec.lastActivity = `error: ${collapseOneLine(message, 80)}`;
        return {
          recorded: this.appendEvent(runKey, { type: 'error', message: truncateText(message, 4000).text }, ts),
          progressDetail: `error: ${collapseOneLine(message, 120)}`,
          immediateProgress: true,
        };
      }
      case 'final': {
        const clean = sanitizeString(event.text ?? '', secrets).trim();
        const reasonKind = event.reason && typeof event.reason === 'object' ? event.reason.kind : event.reason ?? null;
        if (typeof event.sessionId === 'string' && event.sessionId) rec.sessionId = event.sessionId;
        if (clean) {
          rec.finalAnswerPreview = collapseOneLine(clean, 240);
        }
        rec.lastActivity = reasonKind === 'completed' ? 'completed' : `final (${reasonKind || 'done'})`;
        const { text, truncated } = truncateText(clean, MAX_EVENT_TEXT_CHARS * 2);
        return {
          recorded: this.appendEvent(
            runKey,
            {
              type: 'final',
              sessionId: rec.sessionId,
              reason: reasonKind,
              text,
              ...(truncated ? { truncated: true } : {}),
            },
            ts
          ),
          progressDetail: null,
          immediateProgress: false,
        };
      }
      default:
        return null;
    }
  }

  finishRun(
    runKey,
    {
      terminationReason,
      exitCode = null,
      signal = null,
      cancelReason = null,
      errorMessage = null,
      answerText = '',
      lastEventAgeSec = null,
      sessionId = null,
    }
  ) {
    const rec = this.runs.get(runKey);
    if (!rec) return null;
    const now = Date.now();
    rec.endedAt = now;
    rec.cancelFn = null;
    rec.exitCode = exitCode;
    rec.terminationReason = terminationReason;
    if (sessionId) rec.sessionId = sessionId;
    if (errorMessage) rec.errorMessage = errorMessage;
    if (answerText && !rec.finalAnswerPreview) {
      rec.finalAnswerPreview = collapseOneLine(answerText, 240);
    }

    switch (terminationReason) {
      case 'completed':
        rec.status = 'completed';
        rec.lastActivity = 'completed';
        break;
      case 'cancelled':
        rec.status = 'cancelled';
        rec.lastActivity = cancelReason ? `cancelled (${collapseOneLine(cancelReason, 60)})` : 'cancelled';
        break;
      case 'timed_out':
        rec.status = 'timed_out';
        rec.lastActivity = `timed out (${rec.timeout}s)`;
        break;
      case 'idle_timeout':
        rec.status = 'idle_timeout';
        rec.lastActivity = `idle timeout (${lastEventAgeSec ?? '?'}s quiet)`;
        break;
      case 'startup_timeout':
        rec.status = 'startup_timeout';
        rec.lastActivity = 'startup timeout';
        break;
      default:
        rec.status = 'failed';
        rec.lastActivity = errorMessage ? `failed: ${collapseOneLine(errorMessage, 60)}` : `failed (exit ${exitCode ?? '?'})`;
        break;
    }

    this.appendEvent(
      runKey,
      {
        type: 'terminated',
        status: rec.status,
        terminationReason,
        exitCode,
        signal,
        ...(cancelReason ? { cancelReason } : {}),
        ...(errorMessage ? { error: truncateText(errorMessage, 2000).text } : {}),
        ...(lastEventAgeSec !== null ? { lastEventAgeSec } : {}),
      },
      now
    );

    this.evictOldRuns();
    return rec;
  }

  serializeSummary(rec, now = Date.now()) {
    const endTs = rec.endedAt ?? now;
    const elapsedSec = Math.max(0, Math.floor((endTs - rec.startedAt) / 1000));
    const quietSec =
      rec.status === 'running'
        ? Math.max(0, Math.floor((now - (rec.lastStdoutEventAt || rec.startedAt)) / 1000))
        : 0;
    return {
      runKey: rec.runKey,
      source: rec.source,
      parentRunKey: rec.parentRunKey,
      status: rec.status,
      terminationReason: rec.terminationReason,
      cwd: rec.cwd,
      provider: rec.provider,
      model: rec.model,
      reasoningEffort: rec.reasoningEffort,
      permissionMode: rec.permissionMode,
      contextWindow: rec.contextWindow,
      lastContextTokens: rec.lastContextTokens,
      sessionId: rec.sessionId,
      taskTitle: rec.taskTitle,
      startedAt: rec.startedAt,
      endedAt: rec.endedAt,
      elapsedSec,
      quietSec,
      turn: rec.turn,
      step: rec.step,
      toolCallsCount: rec.toolCallsCount,
      lastActivity: rec.lastActivity,
      finalAnswerPreview: rec.finalAnswerPreview,
      errorMessage: rec.errorMessage,
      exitCode: rec.exitCode,
      totalUsage: rec.totalUsage,
      eventCount: rec.events.length,
      droppedCount: rec.droppedCount,
      latestSeq: rec.nextSeq - 1,
      canCancel: rec.status === 'running' && typeof rec.cancelFn === 'function',
    };
  }

  listSummaries(limit = this.maxRetainedRuns) {
    const now = Date.now();
    const capped = Math.max(1, Math.min(this.maxRetainedRuns, Math.trunc(Number(limit) || this.maxRetainedRuns)));
    const all = [...this.runs.values()];
    // Running first (newest startedAt first), then finished (newest startedAt first)
    all.sort((a, b) => {
      const aRun = a.status === 'running' ? 1 : 0;
      const bRun = b.status === 'running' ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return b.startedAt - a.startedAt;
    });
    return all.slice(0, capped).map((r) => this.serializeSummary(r, now));
  }

  getEvents(runKey, cursor = 0, limit = 200) {
    const rec = this.runs.get(runKey);
    if (!rec) return null;
    const now = Date.now();
    const afterSeq = Math.max(0, Math.trunc(Number(cursor) || 0));
    const maxItems = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 200)));

    const firstAvailableSeq = rec.events.length ? rec.events[0].entry.seq : rec.nextSeq;
    const droppedBeforeCursor =
      afterSeq === 0 ? rec.droppedCount : Math.max(0, firstAvailableSeq - (afterSeq + 1));

    const picked = [];
    let bytes = 0;
    let hasMore = false;
    let nextCursor = afterSeq;

    for (const item of rec.events) {
      if (item.entry.seq <= afterSeq) continue;
      if (picked.length >= maxItems || (picked.length > 0 && bytes + item.bytes > MAX_EVENTS_RESPONSE_BYTES)) {
        hasMore = true;
        break;
      }
      picked.push(item.entry);
      bytes += item.bytes;
      nextCursor = item.entry.seq;
    }

    return {
      run: this.serializeSummary(rec, now),
      events: picked,
      nextCursor,
      droppedBeforeCursor,
      totalEvents: rec.events.length,
      hasMore,
      serverPid: process.pid,
    };
  }

  cancel(runKey, reason = 'cancelled from panel') {
    const rec = this.runs.get(runKey);
    if (!rec) return { ok: false, error: `Unknown runKey: ${runKey}` };
    if (rec.status !== 'running' || typeof rec.cancelFn !== 'function') {
      return { ok: false, error: `Run "${runKey}" is not running (status=${rec.status}).`, run: this.serializeSummary(rec) };
    }
    rec.cancelFn(reason);
    return { ok: true, run: this.serializeSummary(rec) };
  }
}
