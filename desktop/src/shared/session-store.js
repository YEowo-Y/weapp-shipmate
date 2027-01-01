// @ts-check
/* global TextEncoder */
import { validateAgentInput, validateAgentResult } from './agent-contract.js';
import { validateGuideInput, validateGuideResult } from './guide-contract.js';
import { validateDemoResult } from './demo-result.js';
import { SUPPORTED_CHAT_PROVIDERS } from './chat-transport.js';

const MAX_BYTES = 20 * 1024 * 1024;
const runStates = /** @type {const} */ (['idle', 'working', 'streaming', 'complete', 'stopped', 'error']);
/** @param {unknown} state */
const active = state => state === 'working' || state === 'streaming';
/** @param {string} code */
const failure = (code, message = '无法读取或保存本地会话。') => Object.assign(new Error(message), { code });
/** @returns {never} */
function invalid() { throw failure('invalid', '会话存档格式无效；原记录未被修改。'); }
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const record = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));
/** @param {unknown} value */
function boundedText(value, max = 2 * 1024 * 1024) { if (typeof value !== 'string') invalid(); if (value.length > max) throw failure('limit'); return value; }
/** @param {unknown} value */
function id(value) { const parsed = boundedText(value, 256); if (!parsed.trim()) invalid(); return parsed; }
/** @param {unknown} value */
function number(value, min = 0) { if (typeof value !== 'number' || !Number.isFinite(value) || value < min) invalid(); return value; }
/** @param {unknown} value */
function integer(value) { const parsed = number(value); if (!Number.isSafeInteger(parsed)) invalid(); return parsed; }
/** @param {unknown} value */
function boolean(value) { if (typeof value !== 'boolean') invalid(); return value; }

/**
 * @template {string | number} T
 * @param {T[]} values
 * @returns {(value: unknown) => T}
 */
function choice(...values) {
  return value => {
    if (!(/** @type {readonly unknown[]} */ (values)).includes(value)) invalid();
    return /** @type {T} */ (value);
  };
}

/** @template T @param {unknown} value @param {(value: unknown) => T} convert */
function boundedList(value, convert, max = 2000) {
  if (!Array.isArray(value)) invalid();
  if (value.length > max) throw failure('limit');
  return value.map(convert);
}

/**
 * @template {Record<string, (value: unknown) => unknown>} Schema
 * @template {Extract<keyof Schema, string>} [RequiredKey=never]
 * @param {unknown} value
 * @param {Schema} schema
 * @param {readonly RequiredKey[]} [required]
 * @returns {{ [Key in keyof Schema]?: ReturnType<Schema[Key]> } & { [Key in RequiredKey]: ReturnType<Schema[Key]> }}
 */
function fields(value, schema, required = []) {
  if (!record(value)) invalid();
  const requiredNames = /** @type {readonly string[]} */ (required);
  /** @type {Record<string, unknown>} */
  const result = {};
  for (const name of Object.keys(schema)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!descriptor || descriptor.value === undefined) { if (requiredNames.includes(name)) invalid(); continue; }
    if (!Object.hasOwn(descriptor, 'value')) invalid();
    result[name] = schema[name](descriptor.value);
  }
  // Only schema keys are copied, and a missing required field fails above.
  return /** @type {{ [Key in keyof Schema]?: ReturnType<Schema[Key]> } & { [Key in RequiredKey]: ReturnType<Schema[Key]> }} */ (result);
}
/** @param {unknown} value */
const runId = value => typeof value === 'number' ? integer(value) : id(value);
/** @template T @param {(value: unknown) => T} convert @returns {(value: unknown) => T | null} */
const nullable = convert => value => value === null ? null : convert(value);
// Export retains the same field/type validation while lifting storage capacity limits.
/** @param {boolean} exporting */
function sessionSchema(exporting) {
  /** @param {unknown} value @param {number} [max] */
  const text = (value, max) => boundedText(value, exporting ? Infinity : max);
  /** @template T @param {unknown} value @param {(value: unknown) => T} convert @param {number} [max] */
  const list = (value, convert, max) => boundedList(value, convert, exporting ? Infinity : max);
  /** @param {unknown} value */
  const strings = value => list(value, item => text(item, 4096), 500);
  const scenario = choice('normal', 'timeout', 'tool-failure');
  /** @param {unknown} value */
  const context = value => ({ references: [], pendingScenario: /** @type {const} */ ('normal'), ...fields(value, { references: strings, pendingScenario: scenario }) });
  /** @param {unknown} value */
  const model = value => fields(value, {
    providerId: choice(.../** @type {Array<keyof typeof SUPPORTED_CHAT_PROVIDERS>} */ (Object.keys(SUPPORTED_CHAT_PROVIDERS))),
    model: id, label: value => text(value, 4096),
  }, ['providerId', 'model']);
  /** @param {unknown} value */
  const live = value => {
    if (!record(value)) invalid();
    return { ...model(value), messages: list(value.messages, item => fields(item, { role: choice('user', 'assistant'), content: text }, ['role', 'content'])) };
  };
  /** @param {unknown} value */
  const errorData = value => fields(value, { code: id, message: text, retryable: boolean });
  /** @param {unknown} value */
  const guide = value => { const output = fields(value, { subject: text, sensitive: boolean, domain: boolean }, ['subject', 'sensitive', 'domain']); if (!validateGuideInput(output).ok) invalid(); return output; };
  /** @param {unknown} value */
  function resultData(value) {
    if (!(validateGuideResult(value).ok || validateDemoResult(value).ok || validateAgentResult(value).ok)) invalid();
    // Keep the complete bounded artifact, including schema-validated inert signal data.
    const result = /** @type {unknown} */ (JSON.parse(JSON.stringify(value)));
    if (!record(result)) invalid();
    return result;
  }
  /** @param {unknown} value */
  function source(value) {
    const parsed = text(value, 4096);
    if (/^(?:audit|stage-workspace|guided-step|category-advisor)\.html(?:[?#][^\s]*)?$/.test(parsed)) return parsed;
    try { const url = new URL(parsed); if (url.protocol === 'https:' && !url.username && !url.password) return parsed; } catch { /* invalid source */ }
    return invalid();
  }
  // Only the restrictive historical marker is persisted; local/verified claims grant nothing.
  /** @param {unknown} value */
  const provenance = value => value === 'imported' ? 'imported' : undefined;
  /** @param {unknown} value */
  const tool = value => {
    if (!record(value)) invalid();
    return fields(value, {
      provenance,
      label: text, state: nullable(choice('running', 'success', 'fail', 'canceled')), name: id, kind: choice('guide', 'project'), toolCallId: id, summary: strings,
      /** @returns {Record<string, unknown>} */
      parameters: parameters => {
        if (value.kind !== 'project') return fields(parameters, { subject: text, sensitive: boolean, domain: boolean, source: text, readOnly: boolean });
        if (!parameters || typeof parameters !== 'object' || !validateAgentInput(parameters).ok) invalid();
        return { ...parameters };
      },
    });
  };
  /** @param {unknown} value */
  const review = value => fields(value, { state: choice('pending', 'accepted', 'rejected', 'stale'), kind: choice('local-demo-change'), files: strings, summary: text, runId, sessionId: id, reason: text }, ['state']);
  /** @param {unknown} value */
  const trace = value => fields(value, { runId, state: choice(...runStates), elapsedMs: number, kind: choice('guide') }, ['state']);
  // The complete snapshot has a byte budget. Live answer text can span many frames.
  /** @param {unknown} value */
  const answer = value => text(value, Infinity);
  /** @param {unknown} value @param {typeof text} [readText] */
  const part = (value, readText = text) => {
    if (record(value) && value.type === 'text') return fields(value, { type: choice('text'), text: readText, textId: id }, ['type', 'text']);
    const output = fields(value, { type: choice('tool'), tool, result: nullable(resultData), error: nullable(errorData) }, ['type', 'tool']);
    if (output.tool.kind === 'project' && (output.tool.name !== 'project_read' || !output.tool.toolCallId || (output.result && (!validateAgentResult(output.result).ok || output.result.kind !== output.tool.parameters?.kind || output.tool.state !== 'success')) || (output.tool.state === 'success' && !output.result))) invalid();
    return output;
  };
  /** @satisfies {Record<string, (value: unknown) => unknown>} */
  const messageSchema = {
    provenance, id, role: choice('user', 'assistant'), text, status: choice(...runStates), sourceUserId: id, branchNote: text,
    record: value => fields(value, { kind: choice('note', 'report'), label: value => text(value, 4096) }, ['kind', 'label']),
    references: strings, live: nullable(live), guide: nullable(guide), tool: nullable(tool), parts: value => list(value, item => part(item), 4000),
    structuredResult: nullable(resultData), fact: nullable(value => fields(value, { label: text, text, source })),
    advice: nullable(value => fields(value, { text })), review: nullable(review), trace: nullable(trace), error: nullable(errorData),
  };
  const liveReply = { ...messageSchema, text: answer,
    /** @param {unknown} value */
    parts: value => list(value, item => part(item, answer), Infinity),
  };
  /** @param {unknown} value */
  const message = value => fields(value, record(value) && value.role === 'assistant' && value.live ? liveReply : messageSchema, ['id', 'role', 'text']);
  /** @param {unknown} value */
  const disclosure = value => fields(value, { component: id, open: boolean }, ['component', 'open']);
  /** @param {unknown} value */
  const view = value => fields(value, {
    scrollTop: number, followLatest: boolean, readingDetails: boolean,
    messageWindow: value => fields(value, { start: integer, end: integer }, ['start', 'end']),
    readingAnchor: nullable(value => fields(value, { messageId: id, component: id, readingKey: id }, ['messageId'])),
    disclosures: value => list(value, item => ({ ...fields(item, { messageId: id }, ['messageId']), ...disclosure(item) }), 20000),
    readingPositions: value => list(value, item => fields(item, { messageId: id, key: id, top: number, left: value => number(value, -1e9) }, ['messageId', 'key', 'top', 'left']), 20000),
    guideResults: value => list(value, item => fields(item, { messageId: id, state: value => fields(value, { query: text, disclosures: value => list(value, disclosure, 100) }) }, ['messageId', 'state'])),
  });
  /** @param {unknown} value */
  const session = value => ({ references: [], pendingScenario: /** @type {const} */ ('normal'), ...fields(value, {
    id, projectId: nullable(id), title: value => text(value, 4096), draft: text, references: strings, pendingScenario: scenario, autoTitle: boolean, archived: boolean,
    messages: value => list(value, message), modelSelection: nullable(model), viewState: nullable(view),
    draftView: nullable(value => fields(value, { selectionStart: integer, selectionEnd: integer, selectionDirection: choice('none', 'forward', 'backward'), scrollTop: number })),
    edit: nullable(value => fields(value, { messageId: id, originalDraft: text, originalContext: context }, ['messageId', 'originalDraft'])),
  }, ['id', 'title', 'draft', 'messages']) });
  return session;
}

// Only used on normalized data. Count one separator per entry, including the last.
/** @param {unknown} value @param {number} remaining @param {boolean} refine @param {number} [depth] @returns {number} */
function jsonByteUpperBound(value, remaining, refine, depth = 0) {
  if (typeof value === 'string') {
    // Tabs, newlines, quotes and backslashes need only two bytes after escaping.
    // Other controls and surrogate units may need a six-byte JSON escape.
    const bytesPerUnit = !refine || /[^\t\n\r\u0020-\ud7ff\ue000-\uffff]/.test(value) ? 6 : 3;
    return 2 + bytesPerUnit * value.length;
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value).length;
  // Deep or custom values fall back to the exact, bounded encoder.
  if (depth >= 12 || typeof value !== 'object' || 'toJSON' in value) return Infinity;
  let bytes = 2;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      bytes += 1 + jsonByteUpperBound(value[i], remaining - bytes, refine, depth + 1);
      if (bytes > remaining) return Infinity;
    }
  } else {
    if (!record(value)) return Infinity;
    for (const key of Object.keys(value)) {
      // Quotes around the key, colon, comma and the value.
      bytes += 4 + 6 * key.length + jsonByteUpperBound(value[key], remaining - bytes, refine, depth + 1);
      if (bytes > remaining) return Infinity;
    }
  }
  return bytes;
}

/**
 * @param {unknown} snapshot
 * @param {{ restore?: boolean; maxBytes?: number; mode?: 'storage' | 'export' }} [options]
 */
export function normalizeSessionSnapshot(snapshot, { restore = false, maxBytes = MAX_BYTES, mode = 'storage' } = {}) {
  if (!['storage', 'export'].includes(mode)) invalid();
  if (mode === 'export') maxBytes = Infinity;
  if (maxBytes !== Infinity) number(maxBytes);
  const session = sessionSchema(mode === 'export');
  if (!record(snapshot)) invalid();
  if (snapshot.version !== 1) throw failure('version', '会话存档版本不受支持；原记录未被修改。');
  const output = fields(snapshot, { version: choice(1), currentSessionId: id, sessionSequence: integer, projectCurrentSessions: value => boundedList(value, item => fields(item, { projectId: nullable(id), sessionId: id }, ['projectId', 'sessionId']), 201), sessions: value => boundedList(value, session, mode === 'export' ? Infinity : 200) }, ['version', 'currentSessionId', 'sessionSequence', 'sessions']);
  const ids = new Set(), messageIds = new Set();
  for (const item of output.sessions) {
    if (ids.has(item.id)) invalid(); ids.add(item.id);
    const sequence = /^session-(\d+)$/.exec(item.id);
    if (sequence && Number(sequence[1]) > output.sessionSequence) invalid();
    const users = new Set(item.messages.filter(message => message.role === 'user').map(message => message.id));
    if (item.edit && !users.has(item.edit.messageId)) invalid();
    const { selectionStart, selectionEnd } = item.draftView ?? {};
    if ((selectionStart !== undefined && selectionStart > item.draft.length)
        || (selectionEnd !== undefined && selectionEnd > item.draft.length)
        || (selectionStart !== undefined && selectionEnd !== undefined && selectionStart > selectionEnd)) invalid();
    for (const msg of item.messages) {
      if (messageIds.has(msg.id)) invalid(); messageIds.add(msg.id);
      if (msg.sourceUserId && !users.has(msg.sourceUserId)) invalid();
      if (msg.parts) {
        let projectCalls;
        for (const part of msg.parts) {
          // Array.map skips empty slots. They cannot round-trip through a JSON backup.
          if (!part) invalid();
          if (part.type !== 'tool' || part.tool.kind !== 'project') continue;
          projectCalls ??= new Set();
          if (projectCalls.has(part.tool.toolCallId)) invalid();
          projectCalls.add(part.tool.toolCallId);
        }
      }
      if (!restore) continue;
      const interrupted = active(msg.status) || active(msg.trace?.state) || msg.tool?.state === 'running' || msg.parts?.some(part => part.type === 'tool' && part.tool.state === 'running');
      if (interrupted) {
        msg.status = 'stopped'; msg.branchNote = '页面刷新中断了上次回复；已保留已有内容。';
        if (msg.trace && active(msg.trace.state)) msg.trace.state = 'stopped';
        if (msg.tool?.state === 'running') msg.tool.state = 'canceled';
        for (const part of msg.parts || []) if (part.type === 'tool' && part.tool.state === 'running') part.tool.state = 'canceled';
      }
      if (msg.review?.state === 'pending' || msg.review?.state === 'accepted') {
        msg.review.state = 'stale'; msg.review.summary = '历史审批已过期；请基于最新内容重新生成。';
      }
    }
  }
  if (!ids.has(output.currentSessionId)) invalid();
  const scopes = new Set();
  for (const reference of output.projectCurrentSessions || []) {
    const target = output.sessions.find(item => item.id === reference.sessionId);
    if (scopes.has(reference.projectId) || !target || (target.projectId ?? null) !== reference.projectId) invalid();
    scopes.add(reference.projectId);
  }
  if (maxBytes !== Infinity) {
    // Most histories fit even at six bytes per UTF-16 unit. Only scan string
    // contents for a tighter bound when lengths alone cannot prove they fit.
    if (messageIds.size && (jsonByteUpperBound(output, maxBytes, false) <= maxBytes
        || jsonByteUpperBound(output, maxBytes, true) <= maxBytes)) return output;
    // Splitting a custom array would bypass its JSON conversion.
    const split = output.sessions.length > 1 && !('toJSON' in output.sessions);
    const encoder = new TextEncoder();
    const parts = split ? [{ ...output, sessions: [] }, ...output.sessions] : [output];
    let bytes = split ? output.sessions.length - 1 : 0;
    let buffer;
    for (const part of parts) {
      const json = JSON.stringify(part);
      // A single UTF-16 code unit contributes at most three UTF-8 bytes.
      if (part === output && json.length * 3 <= maxBytes) break;
      buffer ??= new Uint8Array(16 * 1024);
      for (let offset = 0; offset < json.length;) {
        const { read, written } = encoder.encodeInto(json.slice(offset), buffer);
        bytes += written;
        if (bytes > maxBytes) throw failure('limit', '会话存档超过 20 MiB，请先备份。');
        // read counts UTF-16 units, so the next slice never splits a surrogate pair.
        offset += read;
      }
    }
  }
  return output;
}

/** @typedef {ReturnType<typeof normalizeSessionSnapshot>} SessionSnapshot */
/** @typedef {{ revision: number; snapshot: SessionSnapshot | null }} SessionLoadResult */

/** @param {unknown} error */
function storageError(error) {
  const details = /** @type {{ code?: unknown; name?: unknown } | null | undefined} */ (error);
  if (typeof details?.code === 'string' && ['invalid', 'version', 'limit', 'quota', 'conflict', 'unavailable', 'version-change'].includes(details.code)) return error;
  return failure(details?.name === 'QuotaExceededError' ? 'quota' : details?.name === 'VersionError' ? 'version' : 'unavailable');
}

// Compare the raw record, including unknown keys that a normal save would remove.
// Avoid allocating serialized copies of both histories inside the transaction.
/** @param {unknown} a @param {unknown} b @returns {boolean} */
export function sameStoredValue(a, b, depth = 0) {
  if (Object.is(a, b)) return true;
  // Allow the full nested guide signal in a message tool result.
  if (depth > 16) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
  } else if (!record(a) || !record(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(b, key) || !sameStoredValue(Reflect.get(a, key), Reflect.get(b, key), depth + 1)) return false;
  }
  return true;
}

/** @param {{ indexedDB?: IDBFactory | null; databaseName?: string; workspace?: string }} [options] */
export function createSessionStore({ indexedDB = globalThis.indexedDB, databaseName = 'shipmate-chat-history', workspace = 'my-miniprogram' } = {}) {
  id(workspace); id(databaseName);
  let closed = false;
  /** @type {IDBDatabase | null} */
  let connection = null;
  /** @type {Promise<IDBDatabase> | null} */
  let opening = null;
  /** @type {(() => void) | null} */
  let cancelOpen = null;
  let closedError = failure('unavailable');
  /** @type {Set<IDBTransaction>} */
  const transactions = new Set();
  function close() {
    closed = true; cancelOpen?.();
    for (const transaction of transactions) { try { transaction.abort(); } catch { /* already settled */ } }
    connection?.close(); connection = null;
  }
  function open() {
    if (closed) return Promise.reject(closedError);
    if (!indexedDB?.open) return Promise.reject(failure('unavailable'));
    if (connection) return Promise.resolve(connection);
    if (opening) return opening;
    /** @type {Promise<IDBDatabase>} */
    const pending = new Promise((resolve, reject) => {
      let request, settled = false;
      const timer = setTimeout(() => finish(failure('unavailable')), 5000);
      /** @param {unknown} error @param {IDBDatabase} [db] */
      function finish(error, db) {
        if (settled) { db?.close(); return; }
        settled = true; clearTimeout(timer); cancelOpen = null;
        if (db) { connection = db; resolve(db); } else reject(storageError(error));
      }
      cancelOpen = () => finish(failure('unavailable'));
      try { request = indexedDB.open(databaseName, 1); } catch (error) { finish(error); return; }
      request.onblocked = () => finish(failure('unavailable', '其他页面阻止了历史数据库打开，请关闭旧页面后重试。'));
      request.onerror = () => finish(request.error);
      request.onupgradeneeded = () => {
        if (settled || closed) { request.transaction?.abort(); return; }
        try { if (!request.result.objectStoreNames.contains('workspaces')) request.result.createObjectStore('workspaces'); }
        catch (error) { request.transaction?.abort(); finish(error); }
      };
      request.onsuccess = () => {
        const db = request.result;
        if (closed || settled) { db.close(); return; }
        db.onversionchange = () => { closedError = failure('version-change', '历史数据库版本已更改，请先备份当前内容再重新加载页面。'); close(); };
        db.onclose = () => { if (connection === db) connection = null; };
        finish(null, db);
      };
    });
    opening = pending.finally(() => { opening = null; });
    return opening;
  }
  /**
   * @overload
   * @param {null} snapshot
   * @returns {Promise<SessionLoadResult>}
   */
  /**
   * @overload
   * @param {SessionSnapshot} snapshot
   * @param {number} expectedRevision
   * @param {boolean} ifChanged
   * @returns {Promise<{ revision: number }>}
   */
  /**
   * @param {SessionSnapshot | null} snapshot
   * @param {number} [expectedRevision]
   * @param {boolean} [ifChanged]
   * @returns {Promise<SessionLoadResult | { revision: number }>}
   */
  async function transact(snapshot, expectedRevision, ifChanged = false) {
    const db = await open();
    if (closed) throw closedError;
    return new Promise((resolve, reject) => {
      /** @type {IDBTransaction | undefined} */
      let transaction;
      /** @type {SessionLoadResult | { revision: number } | undefined} */
      let result;
      /** @type {unknown} */
      let problem;
      let settled = false;
      /** @param {unknown} error */
      const finish = error => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (transaction) transactions.delete(transaction);
        if (error || !result) reject(storageError(error));
        else resolve(result);
      };
      const timer = setTimeout(() => { problem = failure('unavailable'); try { transaction?.abort(); } catch { /* already settled */ } finish(problem); }, 10000);
      try {
        const tx = db.transaction('workspaces', snapshot ? 'readwrite' : 'readonly');
        transaction = tx; transactions.add(tx);
        tx.oncomplete = () => finish(problem);
        tx.onabort = () => finish(closed ? closedError : problem || tx.error || failure('unavailable'));
        tx.onerror = ({ target }) => { problem ||= (target && 'error' in target ? target.error : null) || tx.error || failure('unavailable'); };
        const store = tx.objectStore('workspaces'), request = store.get(workspace);
        request.onsuccess = () => {
          try {
            const current = /** @type {unknown} */ (request.result);
            let revision = 0;
            let unchanged = false;
            /** @type {SessionSnapshot | null} */
            let saved = null;
            if (current !== undefined) {
              if (!record(current) || typeof current.revision !== 'number' || !Number.isSafeInteger(current.revision) || current.revision < 1) invalid();
              revision = current.revision;
              // save() already validated the candidate. An exact raw match at the
              // expected revision needs no second copy of the entire history.
              unchanged = !!snapshot && ifChanged && revision === expectedRevision && sameStoredValue({ revision, snapshot }, current);
              if (!unchanged) saved = normalizeSessionSnapshot(current.snapshot, { restore: !snapshot });
            }
            if (!snapshot) result = { revision, snapshot: saved };
            else {
              if (revision !== expectedRevision) throw failure('conflict', '其他页面已保存更新，当前内容未覆盖历史记录。');
              if (!Number.isSafeInteger(revision + 1)) throw failure('limit');
              if (unchanged) {
                result = { revision };
              } else {
                store.put({ revision: revision + 1, snapshot }, workspace);
                result = { revision: revision + 1 };
              }
            }
          } catch (error) { problem = storageError(error); tx.abort(); }
        };
        request.onerror = () => { problem = storageError(request.error); };
      } catch (error) { finish(error); }
    });
  }
  return {
    load: () => transact(null),
    /** @param {unknown} snapshot @param {number} expectedRevision @param {{ ifChanged?: boolean }} [options] */
    async save(snapshot, expectedRevision, { ifChanged = false } = {}) {
      integer(expectedRevision);
      return transact(normalizeSessionSnapshot(snapshot), expectedRevision, ifChanged);
    },
    close,
  };
}
