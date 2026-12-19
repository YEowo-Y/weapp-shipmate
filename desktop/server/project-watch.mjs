// @ts-check
import { watch, lstatSync, realpathSync } from 'node:fs';
import { resolve, join, relative, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isScanPathEligible, readProjectRoot } from '../../src/scanner.mjs';

const plainPath = (path) => path.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '');
const samePath = (a, b) => process.platform === 'win32'
  ? plainPath(a).toLowerCase() === plainPath(b).toLowerCase()
  : a === b;

function rootIdentity(root) {
  const stat = lstatSync(root, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(realpathSync.native(root), resolve(root))) throw new Error('root');
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

// Never read event content. Existing ancestors must be ordinary in-root directories.
// A deleted link is indistinguishable from a deleted file: it may cause one extra
// dirty signal, but cannot supply content or authorize traversal by the scanner.
/** @param {string[]} selected */
export function relevantWatchEvent(root, filename, event = 'rename', selected = []) {
  if (filename == null) return true;
  if (typeof filename !== 'string' || filename.length > 32768 || isAbsolute(filename)) return false;
  const parts = filename.split(/[\\/]/);
  const prefix = Math.min(parts.length, selected.length);
  for (let i = 0; i < prefix; i++) if (!samePath(parts[i], selected[i])) return false;
  const local = parts.slice(prefix);
  // Replacement of the selected directory or an ancestor invalidates the report,
  // even when its new entry is a junction. Never inspect the target.
  if (!local.length && event === 'rename') return true;
  if (local.length && !isScanPathEligible(local, 'directory')) return false;
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return event === 'rename' && (!local.length || isScanPathEligible(local, 'missing'));
      throw error;
    }
    if (stat.isSymbolicLink()) return false;
    const canonical = realpathSync.native(current);
    const rel = relative(process.platform === 'win32' ? plainPath(root) : root, canonical);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || !samePath(canonical, resolve(current))) return false;
    if (index < parts.length - 1 && !stat.isDirectory()) return false;
    if (index === parts.length - 1) return !local.length || isScanPathEligible(local, stat.isDirectory() ? 'directory' : 'file');
  }
  return false;
}

/**
 * @param {string} root
 * @param {Record<string, any>} [options]
 */
export function startProjectWatch(root, {
  emit, watchFactory = watch, quietMs = 500, maxDelayMs = 3000, rootCheckMs = 1000,
} = {}) {
  let watcher, quietTimer, maxTimer, rootTimer;
  /** @type {string[] | null} */
  let selected = null;
  let configChanged = false;
  let stopped = false, dirty = false, identity;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(quietTimer); clearTimeout(maxTimer); clearTimeout(rootTimer);
    watcher?.close();
  };
  const send = (message) => { if (emit(message) === false) stop(); };
  const fail = (code) => { if (!stopped) { stop(); send({ type: 'error', code }); } };
  const check = () => {
    try { if (rootIdentity(root) !== identity) { fail('root_changed'); return false; } }
    catch { fail('root_unavailable'); return false; }
    return true;
  };
  const flush = () => {
    clearTimeout(quietTimer); clearTimeout(maxTimer);
    quietTimer = maxTimer = undefined;
    if (stopped || !dirty || !check()) return;
    if (configChanged) {
      // Read once after coalescing. An editor may report the change mid-write.
      selected = readProjectRoot(root).parts ?? null;
      configChanged = false;
    }
    dirty = false;
    send({ type: 'changed' });
  };
  const onEvent = (event, filename) => {
    if (stopped || !check()) return;
    try {
      if (filename == null || (typeof filename === 'string' && samePath(filename, 'project.config.json'))) {
        configChanged = true;
      } else if (!selected || !relevantWatchEvent(root, filename, event, selected)) return;
      dirty = true;
      clearTimeout(quietTimer);
      quietTimer = setTimeout(flush, quietMs);
      maxTimer ??= setTimeout(flush, maxDelayMs);
    } catch { fail('watch_failed'); }
  };
  const pollRoot = () => {
    if (!stopped && check()) rootTimer = setTimeout(pollRoot, rootCheckMs);
  };
  try {
    if (typeof root !== 'string' || !isAbsolute(root)) throw new Error('root');
    identity = rootIdentity(root);
    root = realpathSync.native(root);
    watcher = watchFactory(root, { recursive: true, encoding: 'utf8' }, onEvent);
    selected = readProjectRoot(root).parts ?? null;
    watcher.on('error', () => fail('watch_failed'));
    watcher.on('close', () => { if (!stopped) fail('watch_closed'); });
    if (check()) { send({ type: 'ready' }); if (!stopped) rootTimer = setTimeout(pollRoot, rootCheckMs); }
  } catch { fail('watch_unavailable'); }
  return { stop };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  let controller;
  const shutdown = () => { controller?.stop(); process.stdin.destroy(); };
  process.stdout.on('error', shutdown);
  const emit = (message) => {
    const accepted = process.stdout.write(`${JSON.stringify(message)}\n`);
    if (message.type === 'error' || !accepted) { process.exitCode = 1; process.stdin.destroy(); }
    return accepted;
  };
  if (process.argv.length !== 3) { emit({ type: 'error', code: 'invalid_arguments' }); }
  else {
    controller = startProjectWatch(process.argv[2], { emit });
    process.stdin.on('end', shutdown);
    process.stdin.on('error', shutdown);
    // Any control input is a stop request; never accumulate or interpret commands.
    process.stdin.on('data', shutdown);
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    if (!process.exitCode) process.stdin.resume();
  }
}
