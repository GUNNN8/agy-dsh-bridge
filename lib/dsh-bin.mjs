// Cross-platform helpers to locate @deepseek-ai/dsh and executables on PATH.

import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const DSH_REL_ENTRY = path.join('@deepseek-ai', 'dsh', 'lib', 'bin.js');

/**
 * Check whether a file path exists and refers to a regular file.
 * @param {string | undefined | null} filePath
 * @returns {boolean}
 */
function isRegularFile(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Safely resolve symlinks for a file path when possible.
 * @param {string} filePath
 * @returns {string}
 */
function safeRealpath(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return filePath;
  }
}

/**
 * Given a binary or shim path inside a bin directory, try to locate DSH's lib/bin.js.
 * @param {string} binDir
 * @param {string} [resolvedEntry]
 * @returns {string | null}
 */
function inferDshEntryFromBin(binDir, resolvedEntry) {
  const candidates = [];
  if (resolvedEntry) {
    const norm = resolvedEntry.replace(/\\/g, '/');
    if (norm.endsWith('/@deepseek-ai/dsh/lib/bin.js')) candidates.push(resolvedEntry);
    const pkgIdx = norm.lastIndexOf('/@deepseek-ai/dsh/');
    if (pkgIdx >= 0) {
      const pkgRoot = resolvedEntry.slice(0, pkgIdx + '/@deepseek-ai/dsh'.length);
      candidates.push(path.join(pkgRoot, 'lib', 'bin.js'));
    }
  }
  candidates.push(
    path.join(binDir, 'node_modules', DSH_REL_ENTRY),
    path.resolve(binDir, '..', 'node_modules', DSH_REL_ENTRY),
    path.resolve(binDir, '..', 'lib', 'node_modules', DSH_REL_ENTRY),
  );
  for (const candidate of candidates) {
    if (isRegularFile(candidate)) return safeRealpath(candidate);
  }
  return null;
}

/**
 * Locate @deepseek-ai/dsh's lib/bin.js across Windows, macOS, and Linux.
 * Returns null if not found.
 * @returns {string | null}
 */
export function resolveDshBinOptional() {
  const directCandidates = [];
  if (process.env.DSH_BIN && process.env.DSH_BIN.trim()) {
    directCandidates.push(process.env.DSH_BIN.trim());
  }
  if (process.env.APPDATA) {
    directCandidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', DSH_REL_ENTRY));
  }
  if (process.env.NPM_CONFIG_PREFIX) {
    directCandidates.push(
      path.join(process.env.NPM_CONFIG_PREFIX, 'node_modules', DSH_REL_ENTRY),
      path.join(process.env.NPM_CONFIG_PREFIX, 'lib', 'node_modules', DSH_REL_ENTRY),
    );
  }
  if (process.execPath) {
    const nodeDir = path.dirname(process.execPath);
    directCandidates.push(
      path.join(nodeDir, 'node_modules', DSH_REL_ENTRY),
      path.resolve(nodeDir, '..', 'lib', 'node_modules', DSH_REL_ENTRY),
      path.resolve(nodeDir, '..', 'node_modules', DSH_REL_ENTRY),
    );
  }
  for (const candidate of directCandidates) {
    if (isRegularFile(candidate)) return safeRealpath(candidate);
  }

  // Scan PATH entries and follow symlinks (for npm/pnpm/yarn/nvm/Homebrew globals).
  const pathEnv = process.env.PATH || '';
  const pathDirs = pathEnv.split(path.delimiter).filter(Boolean);
  const binNames = process.platform === 'win32' ? ['dsh.cmd', 'dsh.exe', 'dsh'] : ['dsh'];
  for (const dir of pathDirs) {
    for (const binName of binNames) {
      const full = path.join(dir, binName);
      if (!existsSync(full)) continue;
      const resolved = safeRealpath(full);
      const found = inferDshEntryFromBin(dir, resolved) || (resolved !== full ? inferDshEntryFromBin(path.dirname(resolved), resolved) : null);
      if (found) return found;
    }
    const sibling = path.join(dir, 'node_modules', DSH_REL_ENTRY);
    if (isRegularFile(sibling)) return safeRealpath(sibling);
  }

  // Last resort: query `npm root -g`.
  try {
    const res = spawnSync('npm', ['root', '-g'], {
      encoding: 'utf8',
      shell: process.platform === 'win32',
      windowsHide: true,
      timeout: 5000,
    });
    if (res.status === 0 && res.stdout) {
      const globalRoot = res.stdout.trim().split(/\r?\n/)[0]?.trim();
      if (globalRoot) {
        const entry = path.join(globalRoot, DSH_REL_ENTRY);
        if (isRegularFile(entry)) return safeRealpath(entry);
      }
    }
  } catch {
    /* ignore missing npm */
  }

  return null;
}

/**
 * Locate @deepseek-ai/dsh's lib/bin.js or throw an actionable error.
 * @returns {string}
 */
export function resolveDshBin() {
  const bin = resolveDshBinOptional();
  if (bin) return bin;
  throw new Error(
    'DSH launcher not found. Install @deepseek-ai/dsh globally (npm install -g @deepseek-ai/dsh) ' +
      'or set DSH_BIN to .../node_modules/@deepseek-ai/dsh/lib/bin.js.'
  );
}

/**
 * Verify whether a command (path or bare executable name) exists and can be executed.
 * @param {string} command
 * @returns {string | null}
 */
export function resolveExecutableOnPath(command) {
  if (typeof command !== 'string' || !command.trim()) return null;
  const cmd = command.trim();
  const hasSep = cmd.includes('/') || cmd.includes('\\') || path.isAbsolute(cmd);
  if (hasSep) {
    if (!isRegularFile(cmd)) return null;
    if (process.platform !== 'win32') {
      try {
        accessSync(cmd, constants.X_OK);
      } catch {
        return null;
      }
    }
    return safeRealpath(cmd);
  }

  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];
  const candidatesFor = (name) => {
    if (process.platform !== 'win32') return [name];
    const lower = name.toLowerCase();
    if (exts.some((ext) => lower.endsWith(ext.toLowerCase()))) return [name];
    return [name, ...exts.map((ext) => name + ext)];
  };

  for (const dir of dirs) {
    for (const fileName of candidatesFor(cmd)) {
      const full = path.join(dir, fileName);
      if (!isRegularFile(full)) continue;
      if (process.platform !== 'win32') {
        try {
          accessSync(full, constants.X_OK);
        } catch {
          continue;
        }
      }
      return safeRealpath(full);
    }
  }
  return null;
}
