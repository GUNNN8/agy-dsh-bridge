// Persistent session aggregator & bridge store (~/.dsh/agy-bridge-sessions.json)
// for agy-dsh-bridge v0.5.0+ multi-turn sidebar chat.
//
// Responsibilities:
//   - Group multi-turn runs (agent dsh_run + sidebar follow-ups) by session_id
//   - Promote temporary pending:<runKey> keys seamlessly once DSH emits its session event
//   - Persist bounded chat transcripts, archive state, and context occupancy across restarts
//   - Safely delete bridge records, staged attachments, and (only when explicitly requested)
//     the exact matching session directory under ~/.dsh/sessions/<workspace>/<sessionId>

import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { removeSessionStagedAttachments } from './attachments.mjs';
import {
  collapseOneLine,
  mergeUsageTotals,
  sanitizeString,
  truncateText,
} from './runs.mjs';

export const SESSIONS_SCHEMA_VERSION = 1;
export const MAX_PERSISTED_SESSIONS = 50;
export const MAX_TURNS_PER_SESSION = 50;
export const MAX_PERSISTED_EVENTS_PER_TURN = 400;
export const MAX_PERSISTED_ANSWER_CHARS = 64 * 1024;
export const MAX_PERSISTED_PROMPT_CHARS = 16 * 1024;
export const MAX_PERSISTED_THINKING_CHARS = 16 * 1024;
export const MAX_PERSISTED_TOOL_PREVIEW_CHARS = 4096;
export const FLUSH_DEBOUNCE_MS = 1500;

const SAFE_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{3,127}$/;

export function emptyUsageTotals() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    stepsWithUsage: 0,
  };
}

/**
 * Compute current prompt-side context occupancy matching @deepseek-ai/dsh-token-meter:
 * inputTokens + cacheReadTokens + cacheWriteTokens (excludes output tokens).
 */
export function computeContextOccupancy(usage) {
  if (!usage || typeof usage !== 'object') return 0;
  const input = typeof usage.inputTokens === 'number' && Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0;
  const cacheRead =
    typeof usage.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0;
  const cacheWrite =
    typeof usage.cacheWriteTokens === 'number' && Number.isFinite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0;
  return Math.max(0, Math.round(input + cacheRead + cacheWrite));
}

export function getSessionsFilePath(dshHome) {
  if (process.env.DSH_BRIDGE_SESSIONS_FILE && process.env.DSH_BRIDGE_SESSIONS_FILE.trim()) {
    return path.resolve(process.env.DSH_BRIDGE_SESSIONS_FILE.trim());
  }
  return path.join(dshHome, 'agy-bridge-sessions.json');
}

function compactEventForDisk(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const base = {
    seq: entry.seq,
    ts: entry.ts,
    type: entry.type,
  };
  switch (entry.type) {
    case 'prompt':
      return {
        ...base,
        source: entry.source || 'agent',
        text: truncateText(entry.text || '', MAX_PERSISTED_PROMPT_CHARS).text,
        ...(Array.isArray(entry.attachments) && entry.attachments.length
          ? {
              attachments: entry.attachments.map((a) => ({
                kind: a.kind,
                name: a.name,
                ...(a.relPath ? { relPath: a.relPath } : {}),
                ...(a.path ? { path: a.path } : {}),
                ...(typeof a.size === 'number' ? { size: a.size } : {}),
                ...(a.isImage ? { isImage: true } : {}),
              })),
            }
          : {}),
      };
    case 'thinking':
      return {
        ...base,
        text: truncateText(entry.text || '', MAX_PERSISTED_THINKING_CHARS).text,
      };
    case 'tool_call':
      return {
        ...base,
        callId: entry.callId ?? null,
        tool: entry.tool ?? 'tool',
        inputSummary: entry.inputSummary ?? '',
        ...(entry.inputPreview
          ? { inputPreview: truncateText(entry.inputPreview, MAX_PERSISTED_TOOL_PREVIEW_CHARS).text }
          : {}),
      };
    case 'tool_result':
      return {
        ...base,
        callId: entry.callId ?? null,
        tool: entry.tool ?? null,
        status: entry.status === 'error' ? 'error' : 'completed',
        length: typeof entry.length === 'number' ? entry.length : 0,
        preview: truncateText(entry.preview || '', MAX_PERSISTED_TOOL_PREVIEW_CHARS).text,
        ...(entry.error ? { error: truncateText(entry.error, 2000).text } : {}),
      };
    case 'status':
      if (entry.phase !== 'step_end' || !entry.usage) return null;
      return {
        ...base,
        phase: 'step_end',
        ...(typeof entry.turn === 'number' ? { turn: entry.turn } : {}),
        ...(typeof entry.step === 'number' ? { step: entry.step } : {}),
        usage: entry.usage,
      };
    case 'text':
      return {
        ...base,
        text: truncateText(entry.text || '', MAX_PERSISTED_ANSWER_CHARS).text,
      };
    case 'final':
      return {
        ...base,
        sessionId: entry.sessionId ?? null,
        reason: entry.reason ?? null,
        text: truncateText(entry.text || '', MAX_PERSISTED_ANSWER_CHARS).text,
      };
    case 'error':
      return {
        ...base,
        message: truncateText(entry.message || 'Unknown error', 4000).text,
      };
    case 'terminated':
      return {
        ...base,
        status: entry.status || 'failed',
        terminationReason: entry.terminationReason || null,
        ...(entry.cancelReason ? { cancelReason: entry.cancelReason } : {}),
        ...(entry.error ? { error: truncateText(entry.error, 2000).text } : {}),
        ...(typeof entry.lastEventAgeSec === 'number' ? { lastEventAgeSec: entry.lastEventAgeSec } : {}),
      };
    default:
      return null;
  }
}

export function deleteDshDiskSession(dshHome, sessionId) {
  if (typeof sessionId !== 'string' || !SAFE_SESSION_ID_RE.test(sessionId)) {
    return {
      deleted: false,
      path: null,
      deletedProjCache: false,
      projCachePath: null,
      reason: 'invalid sessionId format',
    };
  }

  let deleted = false;
  let deletedPath = null;
  let reason = null;

  const sessionsRoot = path.join(dshHome, 'sessions');
  if (!existsSync(sessionsRoot)) {
    reason = 'sessions root not found';
  } else {
    let realRoot = null;
    try {
      realRoot = realpathSync(sessionsRoot);
    } catch {
      reason = 'sessions root unreadable';
    }

    if (realRoot) {
      let workspaceDirs = null;
      try {
        workspaceDirs = readdirSync(sessionsRoot, { withFileTypes: true });
      } catch {
        reason = 'cannot read sessions root';
      }

      if (workspaceDirs) {
        for (const wsEntry of workspaceDirs) {
          if (!wsEntry.isDirectory() || wsEntry.isSymbolicLink()) continue;
          const candidate = path.join(sessionsRoot, wsEntry.name, sessionId);
          if (!existsSync(candidate)) continue;
          let stat;
          try {
            stat = lstatSync(candidate);
          } catch {
            continue;
          }
          if (!stat.isDirectory() || stat.isSymbolicLink()) continue;

          let realCandidate;
          try {
            realCandidate = realpathSync(candidate);
          } catch {
            continue;
          }
          const rel = path.relative(realRoot, realCandidate);
          if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
          const segments = rel.split(path.sep).filter(Boolean);
          if (segments.length !== 2 || segments[1] !== sessionId) continue;

          rmSync(realCandidate, { recursive: true, force: true });
          deleted = true;
          deletedPath = realCandidate;
          break;
        }
        if (!deleted) {
          reason = 'not found on disk';
        }
      }
    }
  }

  // Also safely clean DSH's optional projection cache JSON file for this session.
  let deletedProjCache = false;
  let projCachePath = null;
  const projCacheDir = path.join(dshHome, 'storages', 'session_projcache', 'sessions');
  if (existsSync(projCacheDir)) {
    let realCacheDir = null;
    try {
      const dirStat = lstatSync(projCacheDir);
      if (dirStat.isDirectory() && !dirStat.isSymbolicLink()) {
        realCacheDir = realpathSync(projCacheDir);
      }
    } catch {
      realCacheDir = null;
    }
    if (realCacheDir) {
      const expectedFile = `${sessionId}.json`;
      const candidate = path.join(projCacheDir, expectedFile);
      if (existsSync(candidate)) {
        try {
          const stat = lstatSync(candidate);
          if (stat.isFile() && !stat.isSymbolicLink()) {
            const realCandidate = realpathSync(candidate);
            const rel = path.relative(realCacheDir, realCandidate);
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
              const segments = rel.split(path.sep).filter(Boolean);
              if (segments.length === 1 && segments[0] === expectedFile) {
                rmSync(realCandidate, { force: true });
                deletedProjCache = true;
                projCachePath = realCandidate;
              }
            }
          }
        } catch {
          // ignore transient filesystem errors on optional cache cleanup
        }
      }
    }
  }

  return {
    deleted,
    path: deletedPath,
    deletedProjCache,
    projCachePath,
    reason: deleted ? null : reason,
  };
}

export class SessionStore {
  constructor({
    dshHome,
    filePath = null,
    maxPersistedSessions = MAX_PERSISTED_SESSIONS,
    maxTurnsPerSession = MAX_TURNS_PER_SESSION,
    maxPersistedEventsPerTurn = MAX_PERSISTED_EVENTS_PER_TURN,
    log = () => {},
  }) {
    this.dshHome = dshHome;
    this.filePath = filePath || getSessionsFilePath(dshHome);
    this.maxPersistedSessions = maxPersistedSessions;
    this.maxTurnsPerSession = maxTurnsPerSession;
    this.maxPersistedEventsPerTurn = maxPersistedEventsPerTurn;
    this.log = log;

    this.sessions = new Map(); // canonical sessionKey -> SessionRecord
    this.runKeyToSessionKey = new Map(); // runKey -> canonical sessionKey
    this.pendingAliases = new Map(); // pending:<runKey> -> promoted sessionId
    this.flushTimer = null;

    this.loadFromDisk();
  }

  loadFromDisk() {
    if (!this.filePath || !existsSync(this.filePath)) return;
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(this.filePath, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      this.log(`warning: could not parse ${this.filePath}: ${err?.message ?? err}`);
      return;
    }
    const rows = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
    let healedRunning = false;

    for (const raw of rows) {
      if (!raw || typeof raw !== 'object') continue;
      const sessionKey = typeof raw.sessionKey === 'string' && raw.sessionKey.trim()
        ? raw.sessionKey.trim()
        : typeof raw.sessionId === 'string' && raw.sessionId.trim()
          ? raw.sessionId.trim()
          : null;
      if (!sessionKey) continue;

      const turns = Array.isArray(raw.turns) ? raw.turns.map((t, idx) => {
        const turn = {
          runKey: typeof t.runKey === 'string' && t.runKey ? t.runKey : `persisted_${idx + 1}`,
          turnIndex: typeof t.turnIndex === 'number' ? t.turnIndex : idx + 1,
          source: t.source === 'panel' ? 'panel' : 'agent',
          status: typeof t.status === 'string' ? t.status : 'completed',
          terminationReason: t.terminationReason ?? null,
          startedAt: typeof t.startedAt === 'number' ? t.startedAt : Date.now(),
          endedAt: typeof t.endedAt === 'number' ? t.endedAt : null,
          provider: typeof t.provider === 'string' ? t.provider : '',
          model: typeof t.model === 'string' ? t.model : '',
          reasoningEffort: typeof t.reasoningEffort === 'string' ? t.reasoningEffort : null,
          permissionMode: typeof t.permissionMode === 'string' ? t.permissionMode : 'read-only',
          contextWindow: typeof t.contextWindow === 'number' && t.contextWindow > 0 ? t.contextWindow : null,
          prompt: typeof t.prompt === 'string' ? t.prompt : '',
          attachments: Array.isArray(t.attachments) ? t.attachments : [],
          answer: typeof t.answer === 'string' ? t.answer : '',
          errorMessage: typeof t.errorMessage === 'string' ? t.errorMessage : null,
          toolCallsCount: typeof t.toolCallsCount === 'number' ? t.toolCallsCount : 0,
          lastContextTokens: typeof t.lastContextTokens === 'number' ? t.lastContextTokens : 0,
          usage: t.usage && typeof t.usage === 'object' ? { ...emptyUsageTotals(), ...t.usage } : emptyUsageTotals(),
          events: Array.isArray(t.events) ? t.events : [],
        };
        if (turn.status === 'running') {
          turn.status = 'failed';
          turn.terminationReason = 'interrupted';
          turn.endedAt = turn.endedAt ?? Date.now();
          turn.errorMessage = turn.errorMessage || 'Interrupted by bridge restart.';
          healedRunning = true;
        }
        return turn;
      }) : [];

      const session = {
        sessionKey,
        sessionId: typeof raw.sessionId === 'string' && raw.sessionId.trim() ? raw.sessionId.trim() : null,
        title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : sessionKey,
        cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
        provider: typeof raw.provider === 'string' ? raw.provider : '',
        model: typeof raw.model === 'string' ? raw.model : '',
        reasoningEffort: typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort : null,
        permissionMode: typeof raw.permissionMode === 'string' ? raw.permissionMode : 'read-only',
        archived: raw.archived === true,
        archivedAt: typeof raw.archivedAt === 'number' ? raw.archivedAt : null,
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
        lastContextTokens: typeof raw.lastContextTokens === 'number' ? raw.lastContextTokens : 0,
        contextWindow: typeof raw.contextWindow === 'number' && raw.contextWindow > 0 ? raw.contextWindow : null,
        totalUsage: raw.totalUsage && typeof raw.totalUsage === 'object'
          ? { ...emptyUsageTotals(), ...raw.totalUsage }
          : emptyUsageTotals(),
        toolCallsCount: typeof raw.toolCallsCount === 'number' ? raw.toolCallsCount : 0,
        lastStatus: raw.lastStatus === 'running' ? 'failed' : (typeof raw.lastStatus === 'string' ? raw.lastStatus : 'completed'),
        lastActivity: raw.lastStatus === 'running' ? 'bridge restarted' : (typeof raw.lastActivity === 'string' ? raw.lastActivity : 'completed'),
        lastAnswerPreview: typeof raw.lastAnswerPreview === 'string' ? raw.lastAnswerPreview : null,
        lastErrorMessage: typeof raw.lastErrorMessage === 'string' ? raw.lastErrorMessage : null,
        turns,
      };
      if (raw.lastStatus === 'running') healedRunning = true;

      this.sessions.set(sessionKey, session);
      for (const t of turns) {
        this.runKeyToSessionKey.set(t.runKey, sessionKey);
      }
    }

    if (healedRunning) {
      this.flushSync();
    }
  }

  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushSync();
    }, FLUSH_DEBOUNCE_MS);
    if (typeof this.flushTimer.unref === 'function') this.flushTimer.unref();
  }

  flushIfDirty() {
    if (this.flushTimer) {
      this.flushSync();
    }
  }

  flushSync() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      mkdirSync(dir, { recursive: true });
      const payload = {
        version: SESSIONS_SCHEMA_VERSION,
        updatedAt: new Date().toISOString(),
        sessions: [...this.sessions.values()],
      };
      const content = JSON.stringify(payload, null, 2) + '\n';
      const tmp = path.join(dir, `.agy-bridge-sessions.${process.pid}.${randomUUID()}.tmp`);
      writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
      try {
        chmodSync(tmp, 0o600);
      } catch {
        /* ignore on Windows */
      }
      try {
        renameSync(tmp, this.filePath);
      } catch {
        writeFileSync(this.filePath, content, { encoding: 'utf8', mode: 0o600 });
        try {
          rmSync(tmp, { force: true });
        } catch {
          /* ignore */
        }
      }
      try {
        chmodSync(this.filePath, 0o600);
      } catch {
        /* ignore on Windows */
      }
    } catch (err) {
      this.log(`warning: failed to persist sessions store: ${err?.message ?? err}`);
    }
  }

  resolveSessionKey(keyOrId) {
    if (typeof keyOrId !== 'string') return null;
    const trimmed = keyOrId.trim();
    if (!trimmed) return null;
    if (this.sessions.has(trimmed)) return trimmed;
    const aliased = this.pendingAliases.get(trimmed);
    if (aliased && this.sessions.has(aliased)) return aliased;
    for (const [k, s] of this.sessions.entries()) {
      if (s.sessionId === trimmed) return k;
    }
    return null;
  }

  getSession(keyOrId) {
    const key = this.resolveSessionKey(keyOrId);
    return key ? this.sessions.get(key) : null;
  }

  findByRunKey(runKey) {
    const key = this.runKeyToSessionKey.get(runKey);
    if (!key) return null;
    const resolved = this.resolveSessionKey(key);
    return resolved ? this.sessions.get(resolved) : null;
  }

  hasRunningTurn(session) {
    return Boolean(session && session.turns.some((t) => t.status === 'running'));
  }

  getRunningTurn(session) {
    if (!session) return null;
    for (let i = session.turns.length - 1; i >= 0; i -= 1) {
      if (session.turns[i].status === 'running') return session.turns[i];
    }
    return null;
  }

  evictOldSessions() {
    if (this.sessions.size <= this.maxPersistedSessions) return;
    // Never evict sessions with a running turn; prefer evicting oldest archived first, then oldest finished
    const candidates = [...this.sessions.values()]
      .filter((s) => !this.hasRunningTurn(s))
      .sort((a, b) => {
        if (a.archived !== b.archived) return a.archived ? -1 : 1;
        return a.updatedAt - b.updatedAt;
      });
    for (const victim of candidates) {
      if (this.sessions.size <= this.maxPersistedSessions) break;
      this.sessions.delete(victim.sessionKey);
      for (const t of victim.turns) {
        if (this.runKeyToSessionKey.get(t.runKey) === victim.sessionKey) {
          this.runKeyToSessionKey.delete(t.runKey);
        }
      }
    }
  }

  startTurn({
    runKey,
    source = 'agent',
    sessionId = null,
    cwd,
    provider,
    model,
    reasoningEffort = null,
    permissionMode = 'read-only',
    contextWindow = null,
    task = '',
    displayPrompt = null,
    attachments = [],
    startedAt = Date.now(),
    secrets = [],
  }) {
    const rawPrompt = displayPrompt !== null && displayPrompt !== undefined ? displayPrompt : task;
    const cleanPrompt = sanitizeString(rawPrompt, secrets);
    const titleCandidate = collapseOneLine(cleanPrompt, 120);

    let session = sessionId ? this.getSession(sessionId) : null;
    if (!session) {
      const sessionKey = sessionId || `pending:${runKey}`;
      session = {
        sessionKey,
        sessionId: sessionId || null,
        title: titleCandidate || sessionKey,
        cwd,
        provider,
        model,
        reasoningEffort,
        permissionMode,
        archived: false,
        archivedAt: null,
        createdAt: startedAt,
        updatedAt: startedAt,
        lastContextTokens: 0,
        contextWindow: typeof contextWindow === 'number' && contextWindow > 0 ? contextWindow : null,
        totalUsage: emptyUsageTotals(),
        toolCallsCount: 0,
        lastStatus: 'running',
        lastActivity: 'starting',
        lastAnswerPreview: null,
        lastErrorMessage: null,
        turns: [],
      };
      this.sessions.set(sessionKey, session);
    } else {
      session.provider = provider;
      session.model = model;
      session.reasoningEffort = reasoningEffort;
      session.permissionMode = permissionMode;
      if (typeof contextWindow === 'number' && contextWindow > 0) {
        session.contextWindow = contextWindow;
      }
      session.updatedAt = startedAt;
      session.lastStatus = 'running';
      session.lastActivity = 'starting';
      session.lastErrorMessage = null;
      if (session.archived) {
        session.archived = false;
        session.archivedAt = null;
      }
    }

    const turnIndex = session.turns.length > 0 ? session.turns[session.turns.length - 1].turnIndex + 1 : 1;
    const boundedPrompt = truncateText(cleanPrompt, MAX_PERSISTED_PROMPT_CHARS).text;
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

    const initialEvents = [];
    if (boundedPrompt.trim() || cleanAttachments.length > 0) {
      initialEvents.push({
        seq: 1,
        ts: startedAt,
        type: 'prompt',
        source,
        text: boundedPrompt,
        ...(cleanAttachments.length > 0 ? { attachments: cleanAttachments } : {}),
      });
    }

    const turn = {
      runKey,
      turnIndex,
      source,
      status: 'running',
      terminationReason: null,
      startedAt,
      endedAt: null,
      provider,
      model,
      reasoningEffort,
      permissionMode,
      contextWindow: typeof contextWindow === 'number' && contextWindow > 0 ? contextWindow : session.contextWindow,
      prompt: boundedPrompt,
      attachments: cleanAttachments,
      answer: '',
      errorMessage: null,
      toolCallsCount: 0,
      lastContextTokens: 0,
      usage: emptyUsageTotals(),
      events: initialEvents,
    };

    session.turns.push(turn);
    while (session.turns.length > this.maxTurnsPerSession) {
      const dropped = session.turns.shift();
      if (dropped && this.runKeyToSessionKey.get(dropped.runKey) === session.sessionKey) {
        this.runKeyToSessionKey.delete(dropped.runKey);
      }
    }

    this.runKeyToSessionKey.set(runKey, session.sessionKey);
    this.evictOldSessions();
    this.flushSync();
    return { session, turn };
  }

  promoteSessionId(session, realSessionId) {
    if (!session || !realSessionId || typeof realSessionId !== 'string') return session;
    const trimmed = realSessionId.trim();
    if (!trimmed) return session;
    if (session.sessionKey === trimmed) {
      session.sessionId = trimmed;
      return session;
    }

    const oldKey = session.sessionKey;
    const existingTarget = this.sessions.get(trimmed);
    if (existingTarget && existingTarget !== session) {
      // Merge turns into the already existing session with this real sessionId
      for (const t of session.turns) {
        if (!existingTarget.turns.some((et) => et.runKey === t.runKey)) {
          t.turnIndex =
            existingTarget.turns.length > 0 ? existingTarget.turns[existingTarget.turns.length - 1].turnIndex + 1 : 1;
          existingTarget.turns.push(t);
        }
        this.runKeyToSessionKey.set(t.runKey, trimmed);
      }
      existingTarget.provider = session.provider || existingTarget.provider;
      existingTarget.model = session.model || existingTarget.model;
      existingTarget.reasoningEffort = session.reasoningEffort ?? existingTarget.reasoningEffort;
      existingTarget.permissionMode = session.permissionMode || existingTarget.permissionMode;
      if (session.contextWindow) existingTarget.contextWindow = session.contextWindow;
      if (session.lastContextTokens > 0) existingTarget.lastContextTokens = session.lastContextTokens;
      existingTarget.updatedAt = Math.max(existingTarget.updatedAt, session.updatedAt);
      existingTarget.lastStatus = session.lastStatus;
      existingTarget.lastActivity = session.lastActivity;
      this.sessions.delete(oldKey);
      this.pendingAliases.set(oldKey, trimmed);
      return existingTarget;
    }

    this.sessions.delete(oldKey);
    session.sessionKey = trimmed;
    session.sessionId = trimmed;
    if (session.title === oldKey) session.title = trimmed;
    this.sessions.set(trimmed, session);
    for (const t of session.turns) {
      this.runKeyToSessionKey.set(t.runKey, trimmed);
    }
    this.pendingAliases.set(oldKey, trimmed);
    return session;
  }

  recordEvent(runKey, recordedEntry, runRecord = null) {
    let session = this.findByRunKey(runKey);
    if (!session || !recordedEntry) return;
    const turn = session.turns.find((t) => t.runKey === runKey);
    if (!turn) return;

    let immediateFlush = false;

    if (recordedEntry.type === 'session' && recordedEntry.sessionId) {
      const prevKey = session.sessionKey;
      session = this.promoteSessionId(session, recordedEntry.sessionId);
      if (session.sessionKey !== prevKey) immediateFlush = true;
    }

    if (recordedEntry.type === 'tool_call') {
      turn.toolCallsCount += 1;
      session.toolCallsCount += 1;
    }

    if (recordedEntry.type === 'status' && recordedEntry.phase === 'step_end' && recordedEntry.usage) {
      const occ = computeContextOccupancy(recordedEntry.usage);
      if (occ > 0) {
        turn.lastContextTokens = occ;
        session.lastContextTokens = occ;
      }
      turn.usage = mergeUsageTotals(turn.usage, recordedEntry.usage);
      session.totalUsage = mergeUsageTotals(session.totalUsage, recordedEntry.usage);
    }

    if (recordedEntry.type === 'final' && recordedEntry.text) {
      turn.answer = truncateText(recordedEntry.text, MAX_PERSISTED_ANSWER_CHARS).text;
      session.lastAnswerPreview = collapseOneLine(recordedEntry.text, 240);
    } else if (recordedEntry.type === 'text' && recordedEntry.text) {
      turn.answer = truncateText(recordedEntry.text, MAX_PERSISTED_ANSWER_CHARS).text;
    }

    if (recordedEntry.type === 'error' && recordedEntry.message) {
      turn.errorMessage = recordedEntry.message;
      session.lastErrorMessage = recordedEntry.message;
    }

    if (runRecord?.lastActivity) {
      session.lastActivity = runRecord.lastActivity;
    }
    session.updatedAt = recordedEntry.ts || Date.now();

    const compact = compactEventForDisk(recordedEntry);
    if (compact) {
      // Avoid duplicating prompt if already seeded at seq 1
      if (!(compact.type === 'prompt' && turn.events.some((e) => e.type === 'prompt'))) {
        turn.events.push(compact);
        while (turn.events.length > this.maxPersistedEventsPerTurn) {
          turn.events.shift();
        }
      }
    }

    if (immediateFlush) {
      this.flushSync();
    } else {
      this.scheduleFlush();
    }
  }

  finishTurn(
    runKey,
    {
      status,
      terminationReason,
      exitCode = null,
      cancelReason = null,
      errorMessage = null,
      answerText = '',
      sessionId = null,
      lastActivity = null,
      lastContextTokens = null,
      endedAt = Date.now(),
    }
  ) {
    let session = this.findByRunKey(runKey);
    if (!session) return null;
    const turn = session.turns.find((t) => t.runKey === runKey);
    if (!turn) return null;

    if (sessionId) {
      session = this.promoteSessionId(session, sessionId);
    }

    turn.status = status || 'completed';
    turn.terminationReason = terminationReason || null;
    turn.endedAt = endedAt;
    if (errorMessage) turn.errorMessage = errorMessage;
    if (answerText) {
      turn.answer = truncateText(answerText, MAX_PERSISTED_ANSWER_CHARS).text;
      session.lastAnswerPreview = collapseOneLine(answerText, 240);
    }
    if (typeof lastContextTokens === 'number' && lastContextTokens > 0) {
      turn.lastContextTokens = lastContextTokens;
      session.lastContextTokens = lastContextTokens;
    }

    if (turn.status !== 'completed') {
      const nextSeq = turn.events.length ? (turn.events[turn.events.length - 1].seq || turn.events.length) + 1 : 1;
      turn.events.push({
        seq: nextSeq,
        ts: endedAt,
        type: 'terminated',
        status: turn.status,
        terminationReason: turn.terminationReason,
        ...(cancelReason ? { cancelReason } : {}),
        ...(errorMessage ? { error: truncateText(errorMessage, 2000).text } : {}),
      });
    }

    const stillRunning = this.hasRunningTurn(session);
    session.lastStatus = stillRunning ? 'running' : turn.status;
    session.lastActivity = lastActivity || (stillRunning ? 'running' : turn.status);
    if (errorMessage) session.lastErrorMessage = errorMessage;
    session.updatedAt = endedAt;

    this.evictOldSessions();
    this.flushSync();
    return session;
  }

  setArchived(keyOrId, archived) {
    const session = this.getSession(keyOrId);
    if (!session) return { ok: false, error: `Unknown session: ${keyOrId}` };
    session.archived = Boolean(archived);
    session.archivedAt = session.archived ? Date.now() : null;
    this.flushSync();
    return { ok: true, session };
  }

  deleteSession(keyOrId, { deleteDiskSession = false, runRegistry = null } = {}) {
    const session = this.getSession(keyOrId);
    if (!session) return { ok: false, error: `Unknown session: ${keyOrId}` };
    if (this.hasRunningTurn(session)) {
      return { ok: false, error: 'Cannot delete a running session. Stop it first.' };
    }

    const { sessionKey, sessionId, turns } = session;
    this.sessions.delete(sessionKey);
    for (const t of turns) {
      if (this.runKeyToSessionKey.get(t.runKey) === sessionKey) {
        this.runKeyToSessionKey.delete(t.runKey);
      }
      if (runRegistry && typeof runRegistry.removeRun === 'function') {
        runRegistry.removeRun(t.runKey);
      }
    }
    for (const [alias, target] of this.pendingAliases.entries()) {
      if (target === sessionKey) this.pendingAliases.delete(alias);
    }

    // Clean up bridge staged attachments for this session
    removeSessionStagedAttachments(this.dshHome, sessionKey);
    if (sessionId && sessionId !== sessionKey) {
      removeSessionStagedAttachments(this.dshHome, sessionId);
    }

    let diskDeleteResult = {
      deleted: false,
      path: null,
      deletedProjCache: false,
      projCachePath: null,
      reason: null,
    };
    if (deleteDiskSession && sessionId) {
      diskDeleteResult = deleteDshDiskSession(this.dshHome, sessionId);
    }

    this.flushSync();
    return {
      ok: true,
      sessionKey,
      sessionId,
      deletedDiskSession: diskDeleteResult.deleted,
      deletedDiskPath: diskDeleteResult.path,
      deletedProjCache: Boolean(diskDeleteResult.deletedProjCache),
      deletedProjCachePath: diskDeleteResult.projCachePath ?? null,
      diskDeleteNote: diskDeleteResult.reason,
    };
  }

  serializeSummary(session, { runRegistry = null, now = Date.now() } = {}) {
    const runningTurn = this.getRunningTurn(session);
    const liveRun = runningTurn && runRegistry ? runRegistry.get(runningTurn.runKey) : null;
    const latestTurn = session.turns.length ? session.turns[session.turns.length - 1] : null;

    const isRunning = Boolean(runningTurn);
    const activeRunKey = runningTurn ? runningTurn.runKey : latestTurn?.runKey ?? null;
    const canCancel = Boolean(liveRun && liveRun.status === 'running' && typeof liveRun.cancelFn === 'function');
    const startedAt = runningTurn ? runningTurn.startedAt : latestTurn?.startedAt ?? session.createdAt;
    const endedAt = isRunning ? null : latestTurn?.endedAt ?? session.updatedAt;
    const elapsedSec = Math.max(0, Math.floor(((endedAt ?? now) - startedAt) / 1000));
    const quietSec =
      isRunning && liveRun
        ? Math.max(0, Math.floor((now - (liveRun.lastStdoutEventAt || liveRun.startedAt)) / 1000))
        : 0;
    const lastContextTokens =
      (liveRun && liveRun.lastContextTokens > 0 ? liveRun.lastContextTokens : 0) ||
      session.lastContextTokens ||
      0;
    const contextWindow =
      (liveRun && liveRun.contextWindow > 0 ? liveRun.contextWindow : null) ||
      session.contextWindow ||
      null;

    return {
      sessionKey: session.sessionKey,
      sessionId: session.sessionId,
      title: session.title,
      cwd: session.cwd,
      provider: session.provider,
      model: session.model,
      reasoningEffort: session.reasoningEffort,
      permissionMode: session.permissionMode,
      archived: session.archived,
      archivedAt: session.archivedAt,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      status: isRunning ? 'running' : session.lastStatus,
      lastActivity: liveRun?.lastActivity || session.lastActivity,
      lastAnswerPreview: session.lastAnswerPreview,
      lastErrorMessage: session.lastErrorMessage,
      turnCount: session.turns.length,
      toolCallsCount: session.toolCallsCount,
      activeRunKey,
      latestRunKey: latestTurn?.runKey ?? null,
      latestSeq: liveRun ? liveRun.nextSeq - 1 : (latestTurn?.events.length ?? 0),
      canCancel,
      elapsedSec,
      quietSec,
      lastContextTokens,
      contextWindow,
      totalUsage: session.totalUsage,
    };
  }

  listSummaries({ includeArchived = true, archivedOnly = false, limit = 50, runRegistry = null } = {}) {
    const now = Date.now();
    const capped = Math.max(1, Math.min(this.maxPersistedSessions, Math.trunc(Number(limit) || this.maxPersistedSessions)));
    const all = [...this.sessions.values()];
    let activeSessionsCount = 0;
    let archivedSessionsCount = 0;
    for (const s of all) {
      if (s.archived) archivedSessionsCount += 1;
      else activeSessionsCount += 1;
    }

    const filtered = all.filter((s) => {
      if (archivedOnly) return s.archived;
      if (!includeArchived) return !s.archived;
      return true;
    });

    filtered.sort((a, b) => {
      const aRun = this.hasRunningTurn(a) ? 1 : 0;
      const bRun = this.hasRunningTurn(b) ? 1 : 0;
      if (aRun !== bRun) return bRun - aRun;
      return b.updatedAt - a.updatedAt;
    });

    return {
      sessions: filtered.slice(0, capped).map((s) => this.serializeSummary(s, { runRegistry, now })),
      activeSessionsCount,
      archivedSessionsCount,
    };
  }

  getTimeline(keyOrId, { cursorRunKey = null, cursorSeq = 0, runRegistry = null } = {}) {
    const session = this.getSession(keyOrId);
    if (!session) return null;
    const now = Date.now();
    const summary = this.serializeSummary(session, { runRegistry, now });
    const latestTurn = session.turns.length ? session.turns[session.turns.length - 1] : null;

    // Fast incremental path when caller already rendered up to latestTurn.runKey and it is live in RunRegistry
    if (cursorRunKey && latestTurn && cursorRunKey === latestTurn.runKey && runRegistry) {
      const liveBatch = runRegistry.getEvents(latestTurn.runKey, cursorSeq, 200);
      if (liveBatch) {
        return {
          mode: 'delta',
          session: summary,
          delta: {
            runKey: latestTurn.runKey,
            turnIndex: latestTurn.turnIndex,
            status: liveBatch.run.status,
            events: liveBatch.events,
            nextCursor: liveBatch.nextCursor,
            droppedBeforeCursor: liveBatch.droppedBeforeCursor,
            hasMore: liveBatch.hasMore,
          },
          serverPid: process.pid,
        };
      }
      // If run was already persisted and no longer in RunRegistry, nothing new if turn is finished
      if (latestTurn.status !== 'running') {
        return {
          mode: 'delta',
          session: summary,
          delta: {
            runKey: latestTurn.runKey,
            turnIndex: latestTurn.turnIndex,
            status: latestTurn.status,
            events: [],
            nextCursor: cursorSeq,
            droppedBeforeCursor: 0,
            hasMore: false,
          },
          serverPid: process.pid,
        };
      }
    }

    // Build full turn list (or tail turns if caller already has an earlier turn)
    let startIdx = 0;
    let mode = 'full';
    if (cursorRunKey) {
      const prevIdx = session.turns.findIndex((t) => t.runKey === cursorRunKey);
      if (prevIdx >= 0 && prevIdx < session.turns.length - 1) {
        // Also flush any final events from prevIdx turn? Safer to start at prevIdx + 1 only if prevIdx wasn't running;
        // if we return 'full' only when prevIdx is missing, wait: returning 'append_turns' from prevIdx + 1 could miss
        // the final event of prevIdx if it finished right before the next turn started! So return full cleanly on turn transition.
        mode = 'full';
        startIdx = 0;
      }
    }

    let activeCursor = {
      runKey: latestTurn?.runKey ?? null,
      nextCursor: 0,
      droppedBeforeCursor: 0,
      hasMore: false,
    };

    const turnsPayload = session.turns.slice(startIdx).map((t) => {
      const liveBatch = runRegistry ? runRegistry.getEvents(t.runKey, 0, 500) : null;
      const isLatest = latestTurn && t.runKey === latestTurn.runKey;
      let events = t.events;
      let droppedCount = 0;
      if (liveBatch) {
        events = liveBatch.events;
        droppedCount = liveBatch.droppedBeforeCursor;
        if (isLatest) {
          activeCursor = {
            runKey: t.runKey,
            nextCursor: liveBatch.nextCursor,
            droppedBeforeCursor: liveBatch.droppedBeforeCursor,
            hasMore: liveBatch.hasMore,
          };
        }
      } else if (isLatest) {
        const lastSeq = events.length ? (events[events.length - 1].seq || events.length) : 0;
        activeCursor = {
          runKey: t.runKey,
          nextCursor: lastSeq,
          droppedBeforeCursor: 0,
          hasMore: false,
        };
      }

      return {
        runKey: t.runKey,
        turnIndex: t.turnIndex,
        source: t.source,
        status: liveBatch?.run?.status || t.status,
        terminationReason: liveBatch?.run?.terminationReason ?? t.terminationReason,
        startedAt: t.startedAt,
        endedAt: liveBatch?.run?.endedAt ?? t.endedAt,
        provider: t.provider,
        model: t.model,
        reasoningEffort: t.reasoningEffort,
        permissionMode: t.permissionMode,
        prompt: t.prompt,
        attachments: t.attachments || [],
        answer: t.answer,
        errorMessage: liveBatch?.run?.errorMessage ?? t.errorMessage,
        toolCallsCount: liveBatch?.run?.toolCallsCount ?? t.toolCallsCount,
        lastContextTokens: liveBatch?.run?.lastContextTokens ?? t.lastContextTokens,
        usage: liveBatch?.run?.totalUsage ?? t.usage,
        droppedCount,
        events,
      };
    });

    return {
      mode,
      session: summary,
      turns: turnsPayload,
      activeCursor,
      serverPid: process.pid,
    };
  }
}
