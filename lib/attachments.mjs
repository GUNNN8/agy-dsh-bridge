// Workspace file picker and local staged attachment helpers for agy-dsh-bridge sidebar chat.
// Zero external dependencies; strict path confinement & 0o600 temp staging.

import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { ensureBridgeTmpDir, getBridgeTmpDir } from './catalog.mjs';

export const MAX_STAGED_ATTACHMENT_BYTES = 4 * 1024 * 1024; // 4 MiB decoded per file
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_WORKSPACE_SCAN_ENTRIES = 4000;
export const MAX_WORKSPACE_SCAN_DEPTH = 8;
export const STALE_ATTACHMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.turbo',
  '.nuxt',
  '.svelte-kit',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'coverage',
  '.cache',
  'out',
]);

export function isImageExtension(fileName) {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

export function getAttachmentsRoot(dshHome) {
  return path.join(getBridgeTmpDir(dshHome), 'attachments');
}

export function ensureAttachmentsRoot(dshHome) {
  ensureBridgeTmpDir(dshHome);
  const root = getAttachmentsRoot(dshHome);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  try {
    chmodSync(root, 0o700);
  } catch {
    /* ignore on Windows */
  }
  return root;
}

export function sanitizeSessionFolderName(sessionKey) {
  const raw = String(sessionKey || 'draft').trim();
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80);
  return cleaned || 'draft';
}

export function sanitizeAttachmentFileName(name) {
  const base = path.basename(String(name || 'attachment').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\u0000-\u001f<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  if (!cleaned || cleaned === '.' || cleaned === '..') return 'attachment';
  return cleaned;
}

function isPathInside(rootDir, targetPath) {
  try {
    const realRoot = realpathSync(rootDir);
    const realTarget = realpathSync(targetPath);
    const rel = path.relative(realRoot, realTarget);
    if (!rel) return true;
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch {
    return false;
  }
}

export function listWorkspaceFiles({ cwd, query = '', limit = 40 }) {
  if (!cwd || typeof cwd !== 'string') {
    throw new Error('cwd is required.');
  }
  const root = path.resolve(cwd);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`cwd is not an existing directory: ${root}`);
  }

  const maxResults = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 40)));
  const q = String(query || '').trim().toLowerCase();
  const matches = [];
  let scanned = 0;
  let truncated = false;

  // Breadth-first walk so shallower project files appear first before hitting scan limits
  const queue = [{ dir: root, relPrefix: '', depth: 0 }];
  while (queue.length > 0) {
    if (scanned >= MAX_WORKSPACE_SCAN_ENTRIES) {
      truncated = true;
      break;
    }
    const { dir, relPrefix, depth } = queue.shift();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (scanned >= MAX_WORKSPACE_SCAN_ENTRIES) {
        truncated = true;
        break;
      }
      const name = entry.name;
      if (!name || name === '.' || name === '..') continue;
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(name)) continue;
        if (depth + 1 <= MAX_WORKSPACE_SCAN_DEPTH) {
          queue.push({
            dir: path.join(dir, name),
            relPrefix: relPrefix ? `${relPrefix}/${name}` : name,
            depth: depth + 1,
          });
        }
        continue;
      }

      if (!entry.isFile()) continue;
      scanned += 1;

      const relPath = relPrefix ? `${relPrefix}/${name}` : name;
      const lowerRel = relPath.toLowerCase();
      const lowerName = name.toLowerCase();
      if (q && !lowerRel.includes(q)) continue;

      let size = 0;
      try {
        size = statSync(path.join(dir, name)).size;
      } catch {
        size = 0;
      }

      let score = 3;
      if (!q) {
        score = 2;
      } else if (lowerName === q) {
        score = 0;
      } else if (lowerName.startsWith(q)) {
        score = 1;
      } else if (lowerName.includes(q)) {
        score = 2;
      }

      matches.push({
        relPath,
        name,
        size,
        ext: path.extname(name).toLowerCase(),
        isImage: isImageExtension(name),
        _score: score,
      });
    }
  }

  matches.sort((a, b) => {
    if (a._score !== b._score) return a._score - b._score;
    if (a.relPath.length !== b.relPath.length) return a.relPath.length - b.relPath.length;
    return a.relPath.localeCompare(b.relPath);
  });

  return {
    cwd: root,
    query: String(query || '').trim(),
    files: matches.slice(0, maxResults).map(({ _score, ...item }) => item),
    totalMatches: matches.length,
    scanned,
    truncated,
  };
}

export function stageAttachment({ dshHome, sessionKey = 'draft', name, mimeType = '', base64 }) {
  if (typeof base64 !== 'string' || !base64.trim()) {
    throw new Error('Attachment base64 data is required.');
  }
  const cleanB64 = base64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  const estimatedBytes = Math.floor((cleanB64.length * 3) / 4);
  if (estimatedBytes > MAX_STAGED_ATTACHMENT_BYTES + 64) {
    throw new Error(`Attachment exceeds the ${Math.round(MAX_STAGED_ATTACHMENT_BYTES / (1024 * 1024))} MiB per-file limit.`);
  }
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.byteLength === 0) {
    throw new Error('Attachment file is empty.');
  }
  if (buf.byteLength > MAX_STAGED_ATTACHMENT_BYTES) {
    throw new Error(`Attachment exceeds the ${Math.round(MAX_STAGED_ATTACHMENT_BYTES / (1024 * 1024))} MiB per-file limit.`);
  }

  const root = ensureAttachmentsRoot(dshHome);
  const folderName = sanitizeSessionFolderName(sessionKey);
  const sessionDir = path.join(root, folderName);
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(sessionDir, 0o700);
  } catch {
    /* ignore on Windows */
  }

  const safeName = sanitizeAttachmentFileName(name);
  const id = `att_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  const fileName = `${id}-${safeName}`;
  const fullPath = path.join(sessionDir, fileName);

  writeFileSync(fullPath, buf, { mode: 0o600 });
  try {
    chmodSync(fullPath, 0o600);
  } catch {
    /* ignore on Windows */
  }

  const isImg = isImageExtension(safeName) || String(mimeType || '').toLowerCase().startsWith('image/');
  return {
    id,
    kind: 'staged',
    name: safeName,
    path: fullPath,
    size: buf.byteLength,
    mimeType: typeof mimeType === 'string' && mimeType.trim() ? mimeType.trim() : null,
    isImage: isImg,
  };
}

export function removeSessionStagedAttachments(dshHome, sessionKey) {
  if (!sessionKey) return false;
  const root = getAttachmentsRoot(dshHome);
  if (!existsSync(root)) return false;
  const folderName = sanitizeSessionFolderName(sessionKey);
  const target = path.join(root, folderName);
  if (!existsSync(target)) return false;
  if (!isPathInside(root, target)) return false;
  try {
    rmSync(target, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

export function cleanupStaleStagedAttachments(dshHome, maxAgeMs = STALE_ATTACHMENT_MAX_AGE_MS, log = () => {}) {
  const root = getAttachmentsRoot(dshHome);
  if (!existsSync(root)) return 0;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  const now = Date.now();
  let removed = 0;
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    try {
      const st = statSync(full);
      if (now - st.mtimeMs > maxAgeMs) {
        rmSync(full, { recursive: true, force: true });
        removed += 1;
      }
    } catch {
      /* ignore */
    }
  }
  if (removed > 0) {
    log(`cleaned up ${removed} stale staged attachment folder(s) in ${root}`);
  }
  return removed;
}

export function validateAndFormatAttachments({ attachments, cwd, dshHome }) {
  if (!Array.isArray(attachments) || attachments.length === 0) {
    return { validated: [], promptPrefix: '' };
  }
  if (attachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new Error(`At most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments are allowed per message.`);
  }

  const rootCwd = path.resolve(cwd);
  const stagedRoot = getAttachmentsRoot(dshHome);
  const validated = [];
  const seen = new Set();

  for (const raw of attachments) {
    if (!raw || typeof raw !== 'object') continue;
    const kind = raw.kind === 'staged' ? 'staged' : raw.kind === 'workspace' ? 'workspace' : null;
    if (!kind) {
      throw new Error('Each attachment must specify kind="workspace" or kind="staged".');
    }

    if (kind === 'workspace') {
      const relInput = typeof raw.relPath === 'string' && raw.relPath.trim()
        ? raw.relPath.trim()
        : typeof raw.path === 'string' && raw.path.trim()
          ? raw.path.trim()
          : '';
      if (!relInput) throw new Error('Workspace attachment requires relPath.');
      const resolved = path.resolve(rootCwd, relInput);
      if (!existsSync(resolved) || !statSync(resolved).isFile()) {
        throw new Error(`Workspace file not found: ${relInput}`);
      }
      if (!isPathInside(rootCwd, resolved)) {
        throw new Error(`Workspace attachment escapes cwd: ${relInput}`);
      }
      const normRel = path.relative(rootCwd, resolved).replace(/\\/g, '/');
      const dedupeKey = `ws:${normRel}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const st = statSync(resolved);
      const name = path.basename(resolved);
      validated.push({
        kind: 'workspace',
        name,
        relPath: normRel,
        path: resolved,
        size: st.size,
        isImage: isImageExtension(name),
      });
    } else {
      const stagedPath = typeof raw.path === 'string' ? raw.path.trim() : '';
      if (!stagedPath) throw new Error('Staged attachment requires path.');
      const resolved = path.resolve(stagedPath);
      if (!existsSync(stagedRoot) || !existsSync(resolved) || !statSync(resolved).isFile()) {
        throw new Error(`Staged attachment not found: ${raw.name || stagedPath}`);
      }
      if (!isPathInside(stagedRoot, resolved)) {
        throw new Error('Staged attachment path is outside the bridge staging directory.');
      }
      const dedupeKey = `staged:${resolved}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const st = statSync(resolved);
      const name = sanitizeAttachmentFileName(raw.name || path.basename(resolved));
      const isImg = Boolean(raw.isImage) || isImageExtension(name) || isImageExtension(resolved);
      validated.push({
        kind: 'staged',
        name,
        path: resolved,
        size: st.size,
        isImage: isImg,
      });
    }
  }

  if (!validated.length) {
    return { validated: [], promptPrefix: '' };
  }

  const lines = ['[Attached files — inspect with your read / read_image tools as needed]'];
  for (const item of validated) {
    if (item.kind === 'workspace') {
      const hint = item.isImage ? 'workspace image — use read_image' : 'workspace file — use read';
      lines.push(`- ${item.relPath} (${hint})`);
    } else {
      const hint = item.isImage ? 'uploaded image — use read_image' : 'uploaded file — use read';
      lines.push(`- ${item.path} (name: ${item.name}, ${hint})`);
    }
  }
  lines.push('');
  return {
    validated,
    promptPrefix: lines.join('\n') + '\n',
  };
}
