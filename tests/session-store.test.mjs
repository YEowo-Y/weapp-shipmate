/* global structuredClone, queueMicrotask, setImmediate */
import test from 'node:test';
import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { createSessionStore, normalizeSessionSnapshot } from '../desktop/design-previews/session-store.js';
import { parseSessionBackup, mergeSessionBackup } from '../desktop/design-previews/session-transfer.js';
import { createDemoResult } from '../desktop/design-previews/demo-result.js';
import { runGuide } from '../src/guide.mjs';

const snapshot = () => ({ version: 1, currentSessionId: 'session-1', sessionSequence: 2, sessions: [{ id: 'session-1', title: 'Conversation', draft: 'Draft', references: ['app.json'], pendingScenario: 'normal', messages: [{ id: 'u1', role: 'user', text: 'Question', status: 'complete' }] }] });
const code = expected => error => error.code === expected;

test('rich snapshots round-trip as isolated JSON with all continuity fields', () => {
  const value = snapshot(), session = value.sessions[0];
  session.draftView = { selectionStart: 1, selectionEnd: 3, selectionDirection: 'backward', scrollTop: 2 };
  session.edit = { messageId: 'u1', originalDraft: 'Original', originalContext: { references: ['app.json'], pendingScenario: 'timeout' } };
  session.modelSelection = { providerId: 'anthropic', model: 'claude-test', label: 'Claude' };
  session.messages[0].live = { ...session.modelSelection, messages: [{ role: 'user', content: 'Question' }] };
  session.viewState = { scrollTop: 34, followLatest: false, readingDetails: true, readingAnchor: { messageId: 'u1', readingKey: 'code-0' }, disclosures: [{ messageId: 'u1', component: 'trace', open: true }], readingPositions: [{ messageId: 'u1', key: 'code-0', top: 2, left: 3 }], guideResults: [{ messageId: 'u1', state: { query: '备案', disclosures: [{ component: 'guide-stage-filing', open: true }] } }] };
  session.messages.push({ id: 'a1', role: 'assistant', sourceUserId: 'u1', text: 'Answer', status: 'complete', structuredResult: createDemoResult(), parts: [{ type: 'text', text: 'Answer' }], fact: { text: 'Fact', source: 'audit.html' }, advice: { text: 'Advice' }, trace: { runId: 'r1', state: 'complete', elapsedMs: 20 }, review: { state: 'rejected', kind: 'local-demo-change', files: ['app.json'] } });
  const result = normalizeSessionSnapshot(value);
  assert.deepEqual(result, value);
  assert.deepEqual(normalizeSessionSnapshot(JSON.parse(JSON.stringify(result))), value);
  result.sessions[0].messages[0].live.messages[0].content = 'Changed';
  assert.equal(session.messages[0].live.messages[0].content, 'Question');
});

test('allowlists exclude credential, controller, attachment and unknown data at each boundary', () => {
  const value = snapshot(); value.credentials = { apiKey: 'secret' };
  const session = value.sessions[0]; session.oauth = { token: 'secret' }; session.controller = new AbortController();
  session.modelSelection = { providerId: 'openai', model: 'test', label: 'Test', apiKey: 'secret' };
  Object.assign(session.messages[0], { token: 'secret', attachment: 'blob:secret', live: { ...session.modelSelection, messages: [{ role: 'user', content: 'Question', authorization: 'secret' }] } });
  const output = JSON.stringify(normalizeSessionSnapshot(value));
  assert.doesNotMatch(output, /secret|apiKey|credentials|oauth|controller|attachment|authorization/);
});

test('archive metadata is optional for old snapshots and strictly boolean when present', () => {
  const value = snapshot();
  assert.equal(Object.hasOwn(normalizeSessionSnapshot(value).sessions[0], 'archived'), false);
  for (const archived of [true, false]) {
    value.sessions[0].archived = archived;
    assert.equal(normalizeSessionSnapshot(value, { restore: true }).sessions[0].archived, archived);
  }
  value.sessions[0].archived = 'true';
  assert.throws(() => normalizeSessionSnapshot(value), code('invalid'));
});

test('guide results reuse their schema and retain safe tool/result display', () => {
  const value = snapshot(); const result = runGuide({ subject_type: 'personal', collects_sensitive: false, has_server_domain: true });
  value.sessions[0].messages.push({ id: 'g1', role: 'assistant', text: 'Guide', status: 'complete', guide: { subject: 'personal', sensitive: false, domain: true }, tool: { kind: 'guide', name: 'weapp_shipmate_guide', parameters: { subject: 'personal', sensitive: false, domain: true }, label: 'Guide', state: 'success' }, structuredResult: result });
  assert.deepEqual(normalizeSessionSnapshot(value).sessions[0].messages[1].structuredResult, result);
  result.items[0].signal = { pattern: ['备案'], present: true };
  assert.deepEqual(normalizeSessionSnapshot(value).sessions[0].messages[1].structuredResult, result);
  value.sessions[0].messages[1].structuredResult.items[0].severity = 'fabricated';
  assert.throws(() => normalizeSessionSnapshot(value), code('invalid'));
});

test('restoring plain and empty-part messages still stops interrupted responses and expires reviews', () => {
  const value = snapshot();
  const messages = value.sessions[0].messages;
  messages.push(
    { id: 'a1', role: 'assistant', text: '第一段', status: 'streaming', review: { state: 'pending' } },
    { id: 'a2', role: 'assistant', text: '第二段', parts: [], trace: { state: 'working' } },
  );
  const [, plain, empty] = normalizeSessionSnapshot(value, { restore: true }).sessions[0].messages;
  assert.equal(plain.status, 'stopped');
  assert.equal(plain.review.state, 'stale');
  assert.equal(empty.status, 'stopped');
  assert.equal(empty.trace.state, 'stopped');
  assert.deepEqual(empty.parts, []);
  assert.equal(messages[1].status, 'streaming');
});

test('only live assistant replies lift per-field and part-count limits within the snapshot budget', () => {
  const value = snapshot();
  const text = 'a'.repeat(2 * 1024 * 1024 + 1);
  const parts = [{ type: 'text', text }, ...Array.from({ length: 4000 }, () => ({ type: 'text', text: 'b' }))];
  const reply = { id: 'long-reply', role: 'assistant', text: text + 'b'.repeat(4000), parts,
    live: { providerId: 'openai', model: 'fixture', messages: [] } };
  value.sessions[0].messages.push(reply);
  const saved = normalizeSessionSnapshot(value).sessions[0].messages.at(-1);
  assert.ok(saved.parts[0].text === text && saved.parts.length === 4001);
  assert.throws(() => normalizeSessionSnapshot(value, { maxBytes: 1024 }), code('limit'));
  reply.role = 'user'; reply.text = ''; reply.parts = parts.slice(0, 1);
  assert.throws(() => normalizeSessionSnapshot(value), code('limit'));
});

test('project call IDs stay unique per message across interleaved text and long runs', () => {
  const value = snapshot();
  const call = toolCallId => ({ type: 'tool', tool: { kind: 'project', name: 'project_read', toolCallId, state: 'running' } });
  const parts = [call('a'), { type: 'text', text: '进度' }, call('b')];
  const messages = value.sessions[0].messages;
  messages.push({ id: 'a1', role: 'assistant', text: '', parts }, { id: 'a2', role: 'assistant', text: '', parts: [call('a')] });
  assert.deepEqual(normalizeSessionSnapshot(value), value);
  messages[2].parts.push(call('a'));
  assert.throws(() => normalizeSessionSnapshot(value), code('invalid'));
  messages[2].parts = [call('a'), call('b'), call('c')];
  assert.deepEqual(normalizeSessionSnapshot(value), value);
  messages[2].parts.push(call('b'));
  assert.throws(() => normalizeSessionSnapshot(value), code('invalid'));
});

test('restore interrupts all active display states and expires approvals without changing stored input', () => {
  const value = snapshot();
  value.sessions[0].messages.push({ id: 'a1', role: 'assistant', text: 'Partial', status: 'streaming', trace: { runId: 'r1', state: 'working', elapsedMs: 10 }, tool: { label: 'Tool', state: 'running' }, parts: [{ type: 'text', text: 'Partial' }, { type: 'tool', tool: { label: 'Tool', state: 'running' } }], review: { state: 'accepted', files: ['app.json'], kind: 'local-demo-change' } });
  const message = normalizeSessionSnapshot(value, { restore: true }).sessions[0].messages[1];
  assert.equal(message.status, 'stopped'); assert.equal(message.trace.state, 'stopped'); assert.equal(message.tool.state, 'canceled');
  assert.equal(message.parts[1].tool.state, 'canceled'); assert.equal(message.review.state, 'stale');
  assert.equal(message.branchNote, '页面刷新中断了上次回复；已保留已有内容。');
  assert.equal(value.sessions[0].messages[1].status, 'streaming');
});

for (const [name, mutate, expected = 'invalid'] of [
  ['version', value => { value.version = 2; }, 'version'],
  ['duplicate sessions', value => value.sessions.push(structuredClone(value.sessions[0]))],
  ['duplicate messages', value => value.sessions[0].messages.push(structuredClone(value.sessions[0].messages[0]))],
  ['unknown active session', value => { value.currentSessionId = 'absent'; }],
  ['counter collision', value => { value.sessionSequence = 0; }],
  ['invalid role', value => { value.sessions[0].messages[0].role = 'system'; }],
  ['invalid status', value => { value.sessions[0].messages[0].status = 'fake'; }],
  ['invalid number', value => { value.sessions[0].draftView = { scrollTop: NaN }; }],
  ['unsafe fact URL', value => { value.sessions[0].messages[0].fact = { text: 'Fact', source: 'blob:secret' }; }],
  ['invalid structure', value => { value.sessions[0].messages[0].structuredResult = { simulation: true }; }],
  ['session limit', value => { value.sessions = Array.from({ length: 201 }, (_, i) => ({ ...value.sessions[0], id: `s${i}` })); }, 'limit'],
]) test(`rejects ${name} as a whole archive`, () => { const value = snapshot(); mutate(value); assert.throws(() => normalizeSessionSnapshot(value), code(expected)); });

// This fake models serialized transactions and rollback, not browser storage internals.
function fakeIDB() {
  const records = new Map(), queue = []; let running = false;
  const api = { records, failNext: null, block: false, connections: [], commits: 0, releaseCommit: null, holdCommit: false };
  function pump() { if (running || !queue.length) return; running = true; queue.shift()(); }
  const next = () => { running = false; queueMicrotask(pump); };
  api.open = () => {
    const request = {};
    queueMicrotask(() => {
      if (api.block) { request.onblocked?.(); return; }
      const db = { closed: false, objectStoreNames: { contains: () => true }, close() { this.closed = true; }, transaction() {
        if (this.closed) throw new Error('Closed');
        const tx = { aborted: false, error: null, abort() { if (this.aborted) return; this.aborted = true; queueMicrotask(() => { this.onabort?.(); }); } };
        let staged; let key; let requestGet;
        tx.objectStore = () => ({ get(value) { key = value; requestGet = {}; return requestGet; }, put(value, target) { staged = structuredClone(value); key = target; return {}; } });
        queue.push(() => { queueMicrotask(() => {
          if (tx.aborted) { next(); return; }
          requestGet.result = structuredClone(records.get(key)); api.onRead?.(requestGet.result); requestGet.onsuccess?.();
          const commit = () => {
            if (tx.aborted) { next(); return; }
            if (api.failNext) { tx.error = { name: api.failNext }; api.failNext = null; tx.abort(); next(); return; }
            if (staged !== undefined) { records.set(key, staged); api.commits++; }
            tx.oncomplete?.(); next();
          };
          if (api.holdCommit) api.releaseCommit = commit; else queueMicrotask(commit);
        }); }); queueMicrotask(pump); return tx;
      } };
      api.connections.push(db); request.result = db; request.onsuccess?.();
    }); return request;
  };
  return api;
}

test('appended backups persist archive metadata, drafts and remapped messages after reopening', async () => {
  const indexedDB = fakeIDB();
  const store = createSessionStore({ indexedDB });
  const original = snapshot();
  await store.save(original, 0);
  const backup = snapshot(); backup.sessions[0].archived = true; backup.sessions[0].title = 'Imported archive';
  const merged = mergeSessionBackup(original, parseSessionBackup(JSON.stringify(backup)));
  await store.save(merged.snapshot, 1); store.close();
  const reopened = createSessionStore({ indexedDB });
  const loaded = await reopened.load();
  assert.equal(loaded.revision, 2); assert.equal(loaded.snapshot.currentSessionId, original.currentSessionId);
  assert.equal(loaded.snapshot.sessions.length, 2);
  const added = loaded.snapshot.sessions.find(session => session.title === 'Imported archive');
  assert.equal(added.archived, true); assert.equal(added.draft, 'Draft');
  assert.notEqual(added.messages[0].id, 'u1');
  reopened.close();
});
const tick = () => new Promise(resolve => setImmediate(resolve));

test('conditional saves skip only identical records after CAS and wait for transaction completion', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db });
  const save = (value, revision) => store.save(value, revision, { ifChanged: true });
  assert.deepEqual(await save(snapshot(), 0), { revision: 1 });
  db.holdCommit = true;
  let settled = false;
  const pending = save(snapshot(), 1).then(result => { settled = true; return result; });
  await tick();
  assert.equal(settled, false);
  db.holdCommit = false; db.releaseCommit();
  assert.deepEqual(await pending, { revision: 1 });
  assert.equal(db.commits, 1);
  db.failNext = 'QuotaExceededError';
  await assert.rejects(save(snapshot(), 1), code('quota'));
  assert.deepEqual(await store.save(snapshot(), 1), { revision: 2 });
  await assert.rejects(save(snapshot(), 1), code('conflict'));
  assert.equal(db.commits, 2);
  store.close();
});

test('identical conditional saves avoid reparsing the stored messages while changed saves and loads still validate them', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db });
  const value = snapshot();
  await store.save(value, 0);
  let traversals = 0;
  db.onRead = record => {
    const messages = record.snapshot.sessions[0].messages;
    Object.defineProperty(messages, 'map', { value: callback => {
      traversals++;
      return Array.prototype.map.call(messages, callback);
    } });
  };
  assert.deepEqual(await store.save(value, 1, { ifChanged: true }), { revision: 1 });
  assert.equal(traversals, 0);
  value.sessions[0].draft = 'Edited';
  assert.deepEqual(await store.save(value, 1, { ifChanged: true }), { revision: 2 });
  assert.equal(traversals, 1);
  await store.load();
  assert.equal(traversals, 2);
  store.close();
});

test('conditional comparisons reach nested guide signals without skipping changes', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db });
  const value = snapshot(), result = runGuide({ subject_type: 'personal', collects_sensitive: false, has_server_domain: true });
  result.items[0].signal = { pattern: ['备案'] };
  const tool = { kind: 'guide', name: 'weapp_shipmate_guide', state: 'success' };
  value.sessions[0].messages.push({ id: 'a', role: 'assistant', text: '', parts: [{ type: 'tool', tool, result }] });
  await store.save(value, 0);
  assert.deepEqual(await store.save(value, 1, { ifChanged: true }), { revision: 1 });
  result.items[0].signal.pattern[0] = '域名';
  assert.deepEqual(await store.save(value, 1, { ifChanged: true }), { revision: 2 });
  assert.equal(db.commits, 2);
  store.close();
});

test('conditional saves keep changed drafts, view state and messages, and sanitize old fields', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db });
  const value = snapshot(), session = value.sessions[0];
  await store.save(value, 0);
  let revision = 1;
  for (const change of [
    () => { session.draft = '草稿'; },
    () => { session.viewState = { scrollTop: 210, followLatest: false }; },
    () => { session.viewState.scrollTop = 810; },
    () => { session.messages[0].text += 'changed'; },
    () => { session.references = new Array(2); },
    () => { session.references = new Array(1); },
    () => { db.records.get('my-miniprogram').snapshot.sessions[0].extra = 1; },
    () => { db.records.get('my-miniprogram').extra = 1; },
  ]) {
    change();
    const write = await store.save(value, revision, { ifChanged: true });
    assert.equal(write.revision, ++revision);
    assert.deepEqual(db.records.get('my-miniprogram'), { revision, snapshot: value });
  }
  const record = db.records.get('my-miniprogram');
  record.snapshot.sessions[0].messages[0].role = 'invalid';
  await assert.rejects(store.save(value, revision, { ifChanged: true }), code('invalid'));
  assert.equal(db.commits, revision);
  store.close();
});

test('writes acknowledge only commit and survive closing/reopening by workspace', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db });
  assert.deepEqual(await store.load(), { revision: 0, snapshot: null });
  db.holdCommit = true; let done = false;
  const pending = store.save(snapshot(), 0).then(result => { done = true; return result; });
  await tick(); assert.equal(done, false); assert.equal(db.commits, 0);
  db.holdCommit = false; db.releaseCommit(); assert.deepEqual(await pending, { revision: 1 });
  store.close(); const reopened = createSessionStore({ indexedDB: db });
  assert.deepEqual(await reopened.load(), { revision: 1, snapshot: snapshot() });
  assert.deepEqual(await createSessionStore({ indexedDB: db, workspace: 'other' }).load(), { revision: 0, snapshot: null });
  reopened.close();
});

test('concurrent stale writers use transaction CAS and never overwrite the winner', async () => {
  const db = fakeIDB(), a = createSessionStore({ indexedDB: db }), b = createSessionStore({ indexedDB: db });
  const first = snapshot(), second = snapshot(); second.sessions[0].title = 'Other';
  const outcomes = await Promise.allSettled([a.save(first, 0), b.save(second, 0)]);
  assert.equal(outcomes[0].status, 'fulfilled'); assert.equal(outcomes[1].reason.code, 'conflict');
  assert.equal((await a.load()).snapshot.sessions[0].title, 'Conversation'); a.close(); b.close();
});

test('write abort and quota failures preserve previous record and revision', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db }); await store.save(snapshot(), 0);
  for (const [failure, expected] of [['QuotaExceededError', 'quota'], ['AbortError', 'unavailable']]) {
    db.failNext = failure; await assert.rejects(store.save(snapshot(), 1), code(expected));
    assert.equal((await store.load()).revision, 1);
  }
  store.close();
});

test('sparse message parts fail validation before save, restore or export without overwriting history', async () => {
  const value = snapshot();
  value.sessions[0].messages.push({ id: 'a1', role: 'assistant', text: '', status: 'streaming', parts: new Array(1) });
  for (const options of [{}, { restore: true }, { mode: 'export' }]) {
    assert.throws(() => normalizeSessionSnapshot(value, options), code('invalid'));
  }

  const db = fakeIDB(), store = createSessionStore({ indexedDB: db });
  await store.save(snapshot(), 0);
  await assert.rejects(store.save(value, 1), code('invalid'));
  assert.deepEqual(await store.load(), { revision: 1, snapshot: snapshot() });
  db.records.set('my-miniprogram', { revision: 2, snapshot: value });
  await assert.rejects(store.load(), code('invalid'));
  await assert.rejects(store.save(snapshot(), 2), code('invalid'));
  assert.deepEqual(db.records.get('my-miniprogram'), { revision: 2, snapshot: value });
  store.close();
});

test('invalid stored records are preserved and cannot be overwritten by a fresh save', async () => {
  const db = fakeIDB(); db.records.set('my-miniprogram', { revision: 4, snapshot: { version: 2 } });
  const store = createSessionStore({ indexedDB: db });
  await assert.rejects(store.load(), code('version')); await assert.rejects(store.save(snapshot(), 4), code('version'));
  assert.equal(db.records.get('my-miniprogram').revision, 4); store.close();
});

test('missing/blocked storage and versionchange reject promptly and close connections', async () => {
  await assert.rejects(createSessionStore({ indexedDB: null }).load(), code('unavailable'));
  const blocked = fakeIDB(); blocked.block = true;
  await assert.rejects(createSessionStore({ indexedDB: blocked }).load(), code('unavailable'));
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db }); await store.load();
  db.connections[0].onversionchange(); assert.equal(db.connections[0].closed, true);
  await assert.rejects(store.save(snapshot(), 0), code('version-change'));
});

test('numeric controller run IDs and tool metadata survive without changing identity', () => {
  const value = snapshot();
  value.sessions[0].messages.push({ id: 'a1', role: 'assistant', text: '', status: 'working', trace: { runId: 1, state: 'working', elapsedMs: 0 }, review: { state: 'pending', runId: 1 }, tool: { name: 'demo_preflight', label: 'Demo', state: null, parameters: { subject: 'personal', source: 'fixed-example', readOnly: true } } });
  assert.equal(normalizeSessionSnapshot(value).sessions[0].messages[1].trace.runId, 1);
});

test('UTF-8 limits match the exact serialized snapshot including escapes, commas and restored state', () => {
  const input = snapshot();
  input.projectCurrentSessions = [{ projectId: null, sessionId: 'session-1' }];
  input.sessions.push({ id: 'session-2', title: '📌', messages: [], draft: 'a'.repeat(16381) + '🚢'.repeat(4200) + '中\n"\\\ud800' });
  input.sessions[0].messages.push({ id: 'a1', role: 'assistant', status: 'streaming', text: '正在生成' });
  for (const restore of [true, false]) {
    const normalized = normalizeSessionSnapshot(input, { restore, maxBytes: Infinity });
    const bytes = Buffer.byteLength(JSON.stringify(normalized));
    assert.deepEqual(normalizeSessionSnapshot(input, { restore, maxBytes: bytes }), normalized);
    assert.throws(() => normalizeSessionSnapshot(input, { restore, maxBytes: bytes - 1 }), code('limit'));
  }
});

test('a small single-session save needs no UTF-8 scratch allocation when its upper bound fits', t => {
  const into = t.mock.method(globalThis.TextEncoder.prototype, 'encodeInto');
  const value = snapshot();
  value.sessions[0].draft = '中🚢';
  const ceiling = JSON.stringify(value).length * 3;
  assert.deepEqual(normalizeSessionSnapshot(value, { maxBytes: ceiling }), value);
  assert.equal(into.mock.callCount(), 0);
  const exact = Buffer.byteLength(JSON.stringify(value));
  assert.deepEqual(normalizeSessionSnapshot(value, { maxBytes: exact }), value);
  assert.throws(() => normalizeSessionSnapshot(value, { maxBytes: exact - 1 }), code('limit'));
});

test('message history well below the storage limit needs no serialized copy or UTF-8 buffer', t => {
  const value = snapshot();
  value.sessions = Array.from({ length: 200 }, (_, i) => ({
    id: 's' + i, title: '主题', draft: '', references: [], pendingScenario: 'normal',
    messages: Array.from({ length: 20 }, (_, j) => ({
      id: 'm-' + i + '-' + j, role: j % 2 ? 'user' : 'assistant', text: '测'.repeat(512),
    })),
  }));
  value.currentSessionId = 's0';
  const into = t.mock.method(globalThis.TextEncoder.prototype, 'encodeInto');
  const encode = t.mock.method(globalThis.TextEncoder.prototype, 'encode');
  const stringify = t.mock.method(JSON, 'stringify');
  const actual = normalizeSessionSnapshot(value);
  assert.equal(into.mock.callCount(), 0);
  assert.equal(encode.mock.callCount(), 0);
  assert.equal(stringify.mock.calls.some(({ arguments: [part] }) => part !== null && typeof part === 'object'), false);
  assert.deepEqual(actual, value);
});

test('long text that fits the three-byte bound avoids encoding while controls and lone surrogates stay exact', t => {
  const input = snapshot();
  const message = input.sessions[0].messages[0];
  message.text = '问题\t"\\\r\n'.repeat(4096);
  const into = t.mock.method(globalThis.TextEncoder.prototype, 'encodeInto');
  const limit = message.text.length * 3 + 4096;
  assert.deepEqual(normalizeSessionSnapshot(input, { maxBytes: limit }), input);
  assert.equal(into.mock.callCount(), 0);
  for (const unit of ['\0', '\u000b', '\u001f', '\ud800', '\udfff']) {
    message.text = unit.repeat(4096);
    const bytes = Buffer.byteLength(JSON.stringify(input));
    assert.throws(() => normalizeSessionSnapshot(input, { maxBytes: bytes - 1 }), code('limit'));
    assert.deepEqual(normalizeSessionSnapshot(input, { maxBytes: bytes }), input);
  }
});

test('refining the string bound avoids serialization and still counts late escapes in other sessions', t => {
  const value = snapshot();
  const body = '问答'.repeat(40000);
  value.sessions[0].messages[0].text = body;
  value.sessions.push({ id: 'second', title: '其他', draft: '', references: [], pendingScenario: 'normal', messages: [] });
  const stringify = t.mock.method(JSON, 'stringify');
  assert.deepEqual(normalizeSessionSnapshot(value, { maxBytes: body.length * 3 + 4096 }), value);
  assert.equal(stringify.mock.calls.some(({ arguments: [item] }) => item && typeof item === 'object'), false);
  value.sessions[1].draft = '\u0000\ud800'.repeat(2000);
  const size = Buffer.byteLength(JSON.stringify(value));
  assert.throws(() => normalizeSessionSnapshot(value, { maxBytes: size - 1 }), code('limit'));
  assert.deepEqual(normalizeSessionSnapshot(value, { maxBytes: size }), value);
});

test('near the limit the exact JSON bytes decide even for escaped and nested message history', () => {
  const value = snapshot();
  value.sessions.push({ id: 'second', title: '\ud800', draft: '🚢', messages: [] });
  const escapeHeavy = '\0'.repeat(24000) + '\u001f\ud800"\\中🚢\n';
  value.sessions[0].messages.push({
    id: 'reply', role: 'assistant', text: escapeHeavy, status: 'streaming',
    parts: [{ type: 'text', text: escapeHeavy }], trace: { state: 'working', elapsedMs: 1e-7 },
    review: { state: 'pending', files: ['app.json', escapeHeavy.slice(0, 100)] },
  });
  for (const restore of [false, true]) {
    const expected = normalizeSessionSnapshot(value, { restore, maxBytes: Infinity });
    const size = Buffer.byteLength(JSON.stringify(expected));
    assert.deepEqual(normalizeSessionSnapshot(value, { restore, maxBytes: size }), expected);
    assert.throws(() => normalizeSessionSnapshot(value, { restore, maxBytes: size - 1 }), code('limit'));
  }
});

test('capacity checks account for inherited JSON conversion and empty array slots', () => {
  class ExpandedReferences extends Array {
    toJSON() { return ['文'.repeat(2000)]; }
  }
  for (const references of [new ExpandedReferences('one'), new Array(500)]) {
    const input = snapshot();
    input.sessions[0].references = references;
    const normalized = normalizeSessionSnapshot(input, { maxBytes: Infinity });
    const bytes = Buffer.byteLength(JSON.stringify(normalized));
    assert.ok(bytes > 1024);
    assert.throws(() => normalizeSessionSnapshot(input, { maxBytes: 1024 }), code('limit'));
    assert.deepEqual(normalizeSessionSnapshot(input, { maxBytes: bytes }), normalized);
    assert.throws(() => normalizeSessionSnapshot(input, { maxBytes: bytes - 1 }), code('limit'));
  }
});

test('a custom array mapping to NaN is counted at its serialized null size', () => {
  class NumericReferences extends Array {
    map(fn) { return Array.from(super.map(fn), Number); }
  }
  const input = snapshot();
  const references = new NumericReferences(500).fill('x');
  input.sessions[0].references = references;
  input.sessions[0].messages[0].references = references;
  const normalized = normalizeSessionSnapshot(input, { maxBytes: Infinity });
  const bytes = Buffer.byteLength(JSON.stringify(normalized));
  assert.deepEqual(normalizeSessionSnapshot(input, { maxBytes: bytes }), normalized);
  assert.throws(() => normalizeSessionSnapshot(input, { maxBytes: bytes - 1 }), code('limit'));
});

test('multiple sessions with custom JSON conversion are measured as one archive', () => {
  class SessionList extends Array {
    toJSON() { return this.map(item => ({ ...item, draft: '文'.repeat(1000) })); }
  }
  const input = snapshot();
  input.sessions = new SessionList(input.sessions[0], { id: 'second', title: '第二条', draft: '', messages: [] });
  const normalized = normalizeSessionSnapshot(input, { maxBytes: Infinity });
  const bytes = Buffer.byteLength(JSON.stringify(normalized));
  assert.throws(() => normalizeSessionSnapshot(input, { maxBytes: 1024 }), code('limit'));
  assert.deepEqual(normalizeSessionSnapshot(input, { maxBytes: bytes }), normalized);
  assert.throws(() => normalizeSessionSnapshot(input, { maxBytes: bytes - 1 }), code('limit'));
});

test('storage checks avoid a workspace-sized UTF-8 allocation and reuse bounded scratch space', t => {
  const input = snapshot();
  input.sessions = Array.from({ length: 32 }, (_, i) => ({
    id: 's' + i, title: '主题', draft: '文🚢'.repeat(6000), messages: [],
  }));
  input.currentSessionId = 's0';
  const encoder = globalThis.TextEncoder.prototype;
  const { encode, encodeInto } = encoder;
  const buffers = new Set();
  let largest = 0, measured = 0;
  t.mock.method(encoder, 'encode', function (text) {
    const output = encode.call(this, text);
    largest = Math.max(largest, output.byteLength);
    measured += output.byteLength;
    return output;
  });
  t.mock.method(encoder, 'encodeInto', function (text, buffer) {
    buffers.add(buffer);
    largest = Math.max(largest, buffer.byteLength);
    const result = encodeInto.call(this, text, buffer);
    measured += result.written;
    return result;
  });
  const output = normalizeSessionSnapshot(input);
  assert.ok(largest <= 16 * 1024, 'largest encoding buffer was ' + largest);
  assert.equal(buffers.size, 1);
  assert.equal(measured + input.sessions.length - 1, Buffer.byteLength(JSON.stringify(output)));
});

test('oversized message counts and UTF-8 archives reject rather than truncate', () => {
  let value = snapshot(); value.sessions[0].messages = Array.from({ length: 2001 }, (_, i) => ({ id: `u${i}`, role: 'user', text: '' }));
  assert.throws(() => normalizeSessionSnapshot(value), code('limit'));
  value = snapshot(); value.sessions[0].messages = Array.from({ length: 8 }, (_, i) => ({ id: `u${i}`, role: 'user', text: '字'.repeat(1024 * 1024) }));
  assert.throws(() => normalizeSessionSnapshot(value), code('limit'));
  assert.equal(normalizeSessionSnapshot(value, { maxBytes: Infinity }).sessions[0].messages.length, 8);
});

test('close aborts pending writes and future calls reject without mutating the record', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db }); await store.save(snapshot(), 0);
  db.holdCommit = true; const pending = store.save(snapshot(), 1); await tick(); store.close();
  await assert.rejects(pending, code('unavailable')); db.releaseCommit();
  assert.equal(db.records.get('my-miniprogram').revision, 1);
  await assert.rejects(store.load(), code('unavailable'));
});

test('export mode retains oversized counts and strings while validating and stripping unknown keys', () => {
  const value = snapshot();
  value.sessions = Array.from({ length: 201 }, (_, i) => ({ id: `archive-${i}`, title: 'Title', draft: '', messages: [] }));
  value.currentSessionId = 'archive-0';
  value.sessions[0].messages = Array.from({ length: 2001 }, (_, i) => ({ id: `message-${i}`, role: 'user', text: '' }));
  value.sessions[0].draft = 'x'.repeat(2 * 1024 * 1024 + 1); value.apiKey = 'secret';
  assert.throws(() => normalizeSessionSnapshot(value), code('limit'));
  const exported = normalizeSessionSnapshot(value, { mode: 'export' });
  assert.equal(exported.sessions.length, 201); assert.equal(exported.sessions[0].messages.length, 2001);
  assert.equal(exported.sessions[0].draft, value.sessions[0].draft); assert.equal(exported.apiKey, undefined);
  value.sessions[0].messages[0].role = 'system';
  assert.throws(() => normalizeSessionSnapshot(value, { mode: 'export' }), code('invalid'));
});

test('missing references and scenario receive explicit safe defaults for sessions and edit context', () => {
  const value = snapshot(); delete value.sessions[0].references; delete value.sessions[0].pendingScenario;
  value.sessions[0].edit = { messageId: 'u1', originalDraft: '', originalContext: {} };
  const session = normalizeSessionSnapshot(value).sessions[0];
  assert.deepEqual(session.references, []); assert.equal(session.pendingScenario, 'normal');
  assert.deepEqual(session.edit.originalContext, { references: [], pendingScenario: 'normal' });
});

test('unexpected database close permits reopening with the same CAS revision', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db }); await store.save(snapshot(), 0);
  db.connections[0].closed = true; db.connections[0].onclose();
  assert.deepEqual(await store.save(snapshot(), 1), { revision: 2 });
  assert.equal(db.connections.length, 2); assert.equal((await store.load()).revision, 2);
  store.close(); await assert.rejects(store.load(), code('unavailable'));
});

test('local note and tool report identities round-trip and reject unsupported record kinds', () => {
  const value = snapshot();
  value.sessions[0].messages[0].record = { kind: 'note', label: '本地记录' };
  value.sessions[0].messages.push({ id: 'report-1', role: 'assistant', text: 'Local tool output', status: 'complete', record: { kind: 'report', label: '真实本机检查' } });
  const restored = normalizeSessionSnapshot(JSON.parse(JSON.stringify(normalizeSessionSnapshot(value))), { restore: true });
  assert.deepEqual(restored.sessions[0].messages, value.sessions[0].messages);
  value.sessions[0].messages[1].record.kind = 'model';
  assert.throws(() => normalizeSessionSnapshot(value), code('invalid'));
});

test('project metadata preserves legacy snapshots and validates remembered scope', () => {
  const value = snapshot();
  assert.equal(normalizeSessionSnapshot(value).sessions[0].projectId, undefined);
  value.sessions[0].projectId = 'project-a';
  value.projectCurrentSessions = [{ projectId: 'project-a', sessionId: 'session-1' }];
  assert.deepEqual(normalizeSessionSnapshot(value), value);
  value.projectCurrentSessions[0].projectId = 'project-b';
  assert.throws(() => normalizeSessionSnapshot(value), code('invalid'));
});

test('import provenance persists through committed storage reopen and export/import without restoring grants', async () => {
  const db = fakeIDB(), store = createSessionStore({ indexedDB: db });
  const source = snapshot();
  source.sessions[0].messages.push({ id: 'a1', role: 'assistant', text: '外部说明', provenance: 'verified',
    tool: { label: '历史工具', state: 'success', provenance: 'local' }, review: { state: 'accepted' },
    agent: { allowRead: true }, attachment: { text: 'private-attachment' } });
  const imported = mergeSessionBackup(snapshot(), parseSessionBackup(JSON.stringify(source))).snapshot;
  await store.save(imported, 0); store.close();
  const reopened = createSessionStore({ indexedDB: db });
  const restored = (await reopened.load()).snapshot;
  const historical = restored.sessions.at(-1).messages.at(-1);
  assert.equal(historical.provenance, 'imported');
  assert.equal(historical.tool.provenance, 'imported');
  assert.equal(historical.review.state, 'stale');
  assert.equal(restored.sessions[0].messages[0].provenance, undefined, 'existing local messages stay local');
  const exported = JSON.stringify(normalizeSessionSnapshot(restored, { mode: 'export' }));
  assert.doesNotMatch(exported, /allowRead|private-attachment/);
  assert.equal(parseSessionBackup(exported).sessions.at(-1).messages.at(-1).provenance, 'imported');
  reopened.close();
});
