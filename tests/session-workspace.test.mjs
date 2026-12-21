import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createIcon } from '../desktop/design-previews/components/icons.js';
import { literalSessionQuery, sessionMatch } from '../desktop/design-previews/session-search.js';
import { createSessionPersistence } from '../desktop/design-previews/session-persistence.js';
import { sameStoredValue } from '../desktop/src/shared/session-store.js';
import { createActionButton, bindActionMenu } from './helpers/ui-action.mjs';

const source = readFileSync(new URL('../desktop/src/shared/session-workspace.js', import.meta.url), 'utf8');
function node(doc, tag = 'div') {
  const listeners = new Map();
  return { ownerDocument: doc, tag, children: [], dataset: {}, value: '', hidden: false,
    append(...children) { for (const child of children) { child.remove?.(); child.parentNode = this; this.children.push(child); } }, replaceChildren(...children) { for (const child of this.children) child.parentNode = null; this.children = []; this.append(...children); },
    insertBefore(child, before) { if (child === before) return; child.remove?.(); const index = this.children.indexOf(before); child.parentNode = this; this.children.splice(index < 0 ? this.children.length : index, 0, child); },
    setAttribute(name, value) { this[name] = value; }, remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(item => item !== this); this.parentNode = null; },
    contains(target) { return this === target || this.children.some(child => child.contains(target)); },
    get lastElementChild() { return this.children.at(-1); },
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
    removeEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).filter(item => item !== fn)); },
    fire(type, event = {}) { for (const fn of listeners.get(type) || []) fn({ target: this, preventDefault() {}, ...event }); },
    click() { this.fire('click'); },
    focus() { doc.activeElement = this; }, select() {}, showModal() { this.open = true; }, close() { this.open = false; Promise.resolve().then(() => this.fire('close')); },
  };
}
function harness({ loaded = null, loadError = false, saveError = false, layout, storageStatus, projectScoped, onOpenDataSettings, onSessionChange, onSave, conversationOptions } = {}) {
  const doc = { createElement(tag) { return node(doc, tag); } };
  doc.createTextNode = text => Object.assign(node(doc, '#text'), { textContent: text });
  doc.createElementNS = (_namespace, tag) => node(doc, tag);
  Object.assign(doc, node(doc)); doc.body = node(doc);
  const win = node(doc); win.performance = { now: () => 0 }; win.location = { reload() { win.reloaded = true; } }; doc.defaultView = win;
  const host = node(doc), input = node(doc), scroll = node(doc), writes = [], lifecycle = [], hooks = [], dataDialogs = [], dataPanels = [];
  const restoredViews = [];
  let revision = 3;
  const store = { async load() { if (loadError) throw new Error('offline'); return { revision, snapshot: writes.at(-1) ?? loaded }; },
    async save(snapshot, expected, options) {
      onSave?.(options);
      if (expected !== revision || (typeof saveError === 'function' ? saveError() : saveError)) throw Object.assign(new Error('Conflict'), { code: 'conflict' });
      writes.push(JSON.parse(JSON.stringify(snapshot))); return { revision: ++revision };
    }, close() {} };
  const context = vm.createContext({ createSessionStore: () => store, createSessionPersistence, sameStoredValue, literalSessionQuery, sessionMatch,
    normalizeSessionSnapshot: value => JSON.parse(JSON.stringify(value)), createIcon, createActionButton, bindActionMenu,
    openSessionDataDialog(options) { dataDialogs.push(options); return { node: node(doc, 'dialog') }; },
    createSessionDataPanel(options) {
      const panel = { options, element: node(doc, 'section'), opens: 0, closes: 0, destroyed: false,
        open() { panel.opens++; }, close() { panel.closes++; }, canClose: () => true,
        destroy() { panel.destroyed = true; } };
      dataPanels.push(panel); return panel;
    },
    mountConversation(options) {
      hooks.push(options); let messages = options.initialMessages, edit = null, view = null, model = null;
      return { stop() { lifecycle.push('stop'); }, destroy() { lifecycle.push('destroy'); },
        setSendBlocked(value) { options.sendButton.disabled = value || !input.value.trim(); },
        getMessages: () => messages, getDraftState: () => ({ draft: input.value, edit }), getViewState: () => view,
        getModelSelection: () => model, setModelSelection(value) { model = value; options.onModelSelectionChange?.(value); },
        replaceMessages(value, saved, { notify = true } = {}) {
          messages = value; restoredViews.push(saved);
          if (notify) options.onMessagesChange?.(value.map(message => ({ ...message })));
        },
        setDraft(value, editing) { input.value = value; edit = editing || null; options.onDraftChange?.(); },
        restoreViewState(value) { view = value || null; scroll.scrollTop = value?.scrollTop ?? 0; },
        focusMessage(messageId) {
          const article = options.list.children.find(child => child.dataset.messageId === messageId);
          article?.focus();
          return Boolean(article);
        },
      };
    },
  });
  vm.runInContext(source.replace(/^import .*;\r?\n/gm, '').replace(/^export \{.*\};\r?\n/gm, '').replace(/export /g, ''), context);
  const args = { host, input, layout, storageStatus, projectScoped, onOpenDataSettings, conversationOptions, sendButton: node(doc), scroll, list: node(doc), status: node(doc), jumpButton: node(doc),
    onSessionChange(session) { lifecycle.push(session.id); onSessionChange?.(session, scroll); } };
  const mounting = context.mountSessionWorkspace(args);
  return { mounting, context, host, doc, win, args, hooks, store, writes, lifecycle, dataDialogs, dataPanels, restoredViews, advanceRevision() { revision++; }, setLoadError(value) { loadError = value; }, setSaveError(value) { saveError = value; } };
}
const tick = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const find = (root, action) => [root, ...root.children.flatMap(child => flatten(child))].find(item => item.dataset.action === action);
const flatten = root => [root, ...root.children.flatMap(child => flatten(child))];

function rowMenu(app, id, action) {
  const row = flatten(app.host).find(item => item.dataset.action === 'recent-session' && item.dataset.sessionId === id);
  find(row.parentNode, 'session-actions').click();
  const menu = row.parentNode.children[1].children[0];
  menu.fire('wa-select', { detail: { item: { value: action } } });
  menu.fire('wa-after-hide');
  return menu;
}

test('restore only echoes the history for automatic titles or an external message observer', async () => {
  for (const mode of ['ordinary', 'title', 'observer']) {
    const messages = [{ id: 'q', role: 'user', text: '检查设置', status: 'complete' }];
    const session = { id: 'session-1', title: '已有标题', autoTitle: mode === 'title', draft: '', messages };
    const received = [];
    const app = harness({
      loaded: { version: 1, currentSessionId: session.id, sessionSequence: 1, sessions: [session] },
      conversationOptions: mode === 'observer' ? { onMessagesChange: value => received.push(value) } : {},
    });
    const workspace = await app.mounting;
    const restored = workspace.getCurrentSession();
    assert.equal(restored.messages === messages, mode === 'ordinary');
    assert.equal(restored.title, mode === 'title' ? '检查设置' : '已有标题');
    assert.deepEqual(received, mode === 'observer' ? [messages] : []);
    assert.equal(app.writes.length, 0);
    workspace.destroy();
  }
});

test('each streamed chunk updates only the reply until persistence takes its own snapshot', async () => {
  const app = harness({ layout: 'sidebar' });
  const workspace = await app.mounting;
  const hook = app.hooks[0];
  const question = { id: 'q', text: '检查', role: 'user' };
  const answer = { id: 'a', text: '', role: 'assistant', status: 'streaming' };
  workspace.conversation.replaceMessages([question, { ...answer }]);
  const session = workspace.getCurrentSession();
  const row = find(app.host, 'recent-session');
  let captures = 0;
  workspace.conversation.getMessages = () => {
    captures++;
    return [{ ...question }, { ...answer }];
  };
  for (const text of ['文字', '文字更新']) {
    const messages = session.messages;
    const first = messages[0];
    const previous = captures;
    answer.text = text;
    hook.onStreamMessage({ ...answer });
    assert.equal(captures, previous);
    assert.equal(session.messages, messages);
    assert.equal(session.messages[0], first);
    assert.equal(session.messages[1].text, text);
    assert.equal(find(app.host, 'recent-session'), row);
    await tick();
    assert.ok(captures > previous);
    assert.equal(app.writes.at(-1).sessions[0].messages[1].text, text);
  }
  workspace.destroy();
});

test('visible stream frames group writes while close, completion and hidden tabs protect the latest text', async () => {
  const app = harness();
  const workspace = await app.mounting;
  const hook = app.hooks[0];
  const answer = { id: 'a', role: 'assistant', text: '', status: 'streaming' };
  workspace.conversation.replaceMessages([{ ...answer }]);
  workspace.conversation.getMessages = () => [{ ...answer }];
  await tick();
  const start = app.writes.length;
  app.doc.visibilityState = 'visible';
  for (const text of ['一', '一二', '一二三']) {
    answer.text = text;
    hook.onStreamMessage({ ...answer }, true);
    assert.equal(workspace.getCurrentSession().messages[0].text, text);
    await tick();
  }
  assert.equal(app.writes.length, start);
  let blocked = false;
  app.win.fire('beforeunload', { preventDefault() { blocked = true; } });
  assert.equal(blocked, true);
  hook.onStreamFrame();
  await tick();
  assert.equal(app.writes.length, start + 1);
  assert.equal(app.writes.at(-1).sessions[0].messages[0].text, '一二三');

  answer.text += '四';
  hook.onStreamMessage({ ...answer }, true);
  app.doc.visibilityState = 'hidden';
  app.doc.fire('visibilitychange');
  await tick();
  assert.equal(app.writes.at(-1).sessions[0].messages[0].text, answer.text);
  answer.text += '五';
  hook.onStreamMessage({ ...answer }, true);
  await tick();
  assert.equal(app.writes.at(-1).sessions[0].messages[0].text, answer.text);

  app.doc.visibilityState = 'visible';
  answer.text += '六';
  hook.onStreamMessage({ ...answer }, true);
  answer.status = 'complete';
  hook.onMessagesChange([{ ...answer }]);
  await tick();
  assert.deepEqual(app.writes.at(-1).sessions[0].messages[0], answer);
  const completed = app.writes.length;
  hook.onStreamFrame();
  await tick();
  assert.equal(app.writes.length, completed);
  workspace.destroy();
});

// Controllable frame clock. A test decides when an outstanding save may run.
async function streamingWorkspace() {
  const app = harness();
  const workspace = await app.mounting, hook = app.hooks[0];
  const message = { id: 'a', role: 'assistant', text: '', status: 'streaming' };
  workspace.conversation.replaceMessages([message]);
  await tick();
  app.writes.length = 0;
  app.doc.visibilityState = 'visible';
  let now = 0, seq = 0;
  const timers = new Map();
  app.win.performance = { now: () => now };
  app.win.setTimeout = (fn, delay) => { timers.set(++seq, { fn, due: now + delay }); return seq; };
  app.win.clearTimeout = id => timers.delete(id);
  const advance = async ms => {
    now += ms;
    for (const [id, timer] of timers) {
      if (timer.due <= now) { timers.delete(id); timer.fn(); }
    }
    await tick();
  };
  function chunk(text) {
    message.text = text;
    hook.onStreamMessage({ ...message }, true);
  }
  async function paint(text, top) {
    chunk(text);
    workspace.conversation.restoreViewState({ followLatest: true, scrollTop: top });
    hook.onStreamFrame();
    await tick();
    app.args.scroll.fire('scroll');
    await tick();
  }
  const saved = () => app.writes.map(x => x.sessions[0].messages[0].text);
  return { app, workspace, hook, message, timers, advance, chunk, paint, saved };
}

test('paint-only saves reuse the streamed tail while an explicit flush captures the full conversation', async () => {
  const { app, workspace, paint, saved, advance, chunk, message } = await streamingWorkspace();
  let reads = 0;
  // The controller owns its own copy independently of the workspace tail.
  workspace.conversation.getMessages = () => { reads++; return [{ ...message }]; };
  await paint('第一帧', 15);
  await advance(10);
  await paint('接续', 34);
  await advance(90);
  assert.deepEqual(saved(), ['第一帧', '接续']);
  assert.equal(reads, 0);
  assert.equal(app.writes.at(-1).sessions[0].viewState.scrollTop, 34);
  chunk('末段');
  message.status = 'stopped';
  await workspace.flush();
  assert.equal(reads, 1);
  assert.equal(app.writes.at(-1).sessions[0].messages[0].status, 'stopped');
  assert.deepEqual(saved(), ['第一帧', '接续', '末段']);
  workspace.destroy();
});

test('dense visible frames save the first reply immediately, then the latest text and viewport on a fixed deadline', async () => {
  const { app, workspace, paint, saved, timers, advance } = await streamingWorkspace();
  await paint('一', 10);
  assert.deepEqual(saved(), ['一']);
  for (let n = 2; n <= 5; n++) {
    await advance(16);
    await paint('一'.repeat(n), 10 * n);
    assert.equal(workspace.getCurrentSession().messages[0].text.length, n);
    assert.deepEqual(saved(), ['一']);
    assert.equal(timers.size, 1);
  }
  await advance(2);
  assert.deepEqual(saved(), ['一', '一一一一一']);
  assert.equal(app.writes.at(-1).sessions[0].viewState.scrollTop, 50);
  await advance(150);
  await paint('下一段', 80);
  assert.equal(saved().at(-1), '下一段');
  assert.equal(timers.size, 0);
  workspace.destroy();
});

test('a cancelled timer cannot release a different frame or a new session', async () => {
  const { app, workspace, paint, timers, advance, chunk, saved } = await streamingWorkspace();
  await paint('第一帧', 10);
  await advance(10);
  await paint('待合并', 20);
  const stale = [...timers.values()][0].fn;
  chunk('新片段');
  stale();
  await tick();
  assert.deepEqual(saved(), ['第一帧']);
  await paint('下一帧', 30);
  stale();
  await tick();
  assert.deepEqual(saved(), ['第一帧']);
  assert.equal(timers.size, 1);
  const cancelled = [...timers.values()][0].fn;
  workspace.createSession();
  await tick();
  const count = app.writes.length;
  cancelled();
  await tick();
  assert.equal(app.writes.length, count);
  assert.equal(app.writes.at(-1).sessions[0].messages.length, 0);
  workspace.destroy();
});

test('a pending paint remains dirty, guards navigation and cannot overwrite another window', async () => {
  const { app, workspace, paint, saved, advance } = await streamingWorkspace();
  await paint('已写入', 20);
  await advance(10);
  await paint('只在内存中', 30);
  const state = () => flatten(app.host).find(item => item.dataset.saveState).dataset.saveState;
  assert.equal(state(), 'saving');
  let blocked = false;
  app.win.fire('beforeunload', { preventDefault() { blocked = true; } });
  assert.equal(blocked, true);
  app.advanceRevision();
  await advance(80);
  assert.equal(state(), 'error');
  assert.equal(await workspace.flush(), false);
  assert.deepEqual(saved(), ['已写入']);
  assert.equal(workspace.getCurrentSession().messages[0].text, '只在内存中');
  workspace.destroy();
});

test('automatic scroll behind a slow transaction cannot request an unpainted snapshot', async () => {
  const { app, workspace, paint, advance, chunk, saved } = await streamingWorkspace();
  let release;
  const first = new Promise(resolve => { release = resolve; });
  const save = app.store.save;
  app.store.save = async (...args) => {
    const result = await save(...args);
    await first;
    return result;
  };
  await paint('第一帧', 10);
  await advance(70);
  await paint('第二帧', 20);
  chunk('未绘制');
  release();
  await tick();
  assert.deepEqual(saved(), ['第一帧']);
  await paint('末帧', 30);
  await advance(70);
  assert.deepEqual(saved(), ['第一帧', '末帧']);
  assert.equal(app.writes.at(-1).sessions[0].viewState.scrollTop, 30);
  workspace.destroy();
});

test('a deadline cannot save a newer chunk paired with the previous frame viewport', async () => {
  const { app, workspace, paint, saved, advance, chunk, hook } = await streamingWorkspace();
  await paint('首帧', 20);
  await advance(20);
  await paint('等待保存', 40);
  chunk('还没有绘制');
  await advance(60);
  assert.deepEqual(saved(), ['首帧']);
  workspace.conversation.restoreViewState({ followLatest: true, scrollTop: 90 });
  hook.onStreamFrame();
  await tick();
  assert.deepEqual(saved(), ['首帧', '还没有绘制']);
  assert.equal(app.writes.at(-1).sessions[0].viewState.scrollTop, 90);
  workspace.destroy();
});

for (const event of ['complete', 'stopped', 'error', 'hidden', 'beforeunload', 'pagehide', 'input', 'scroll', 'flush', 'switch', 'destroy']) {
  test(`pending stream progress is saved immediately on ${event} without a later timer write`, async () => {
    const { app, workspace, paint, saved, timers, advance, message } = await streamingWorkspace();
    await paint('首帧', 10);
    await advance(15);
    await paint('最后一段', 20);
    assert.deepEqual(saved(), ['首帧']);
    if (event === 'hidden') { app.doc.visibilityState = 'hidden'; app.doc.fire('visibilitychange'); }
    else if (event === 'input') { app.args.input.value = '草稿'; app.args.input.fire('input'); }
    else if (event === 'scroll') { workspace.conversation.restoreViewState({ followLatest: false, scrollTop: 2 }); app.args.scroll.fire('scroll'); }
    else if (event === 'beforeunload') app.win.fire('beforeunload');
    else if (event === 'pagehide') app.win.fire('pagehide', { persisted: true });
    else if (event === 'flush') await workspace.flush();
    else if (event === 'switch') workspace.createSession();
    else if (event === 'destroy') workspace.destroy();
    else { message.status = event; workspace.conversation.replaceMessages([{ ...message }]); }
    await tick();
    assert.equal(timers.size, 0);
    assert.equal(app.writes.length, 2);
    const session = app.writes.at(-1).sessions.find(x => x.messages.length);
    assert.deepEqual(session.messages[0], message);
    if (event === 'input') assert.equal(session.draft, '草稿');
    if (event === 'scroll') assert.equal(session.viewState.scrollTop, 2);
    await advance(500);
    assert.equal(app.writes.length, 2);
    workspace.destroy();
  });
}

test('a follow scroll already captured by a text frame skips only the unchanged viewport', async () => {
  const app = harness();
  const workspace = await app.mounting;
  const hook = app.hooks[0];
  const message = { id: 'active', role: 'assistant', text: '流式', status: 'streaming' };
  workspace.conversation.replaceMessages([message]);
  let left = 5;
  app.args.scroll.scrollTop = 120;
  workspace.conversation.getViewState = () => ({
    scrollTop: app.args.scroll.scrollTop, followLatest: true,
    readingPositions: [{ messageId: 'active', key: 'code', top: 0, left }],
  });
  app.doc.visibilityState = 'visible';
  await tick();
  const start = app.writes.length;
  hook.onStreamMessage(message, true);
  hook.onStreamFrame();
  await Promise.resolve();
  app.args.scroll.fire('scroll');
  await tick();
  assert.equal(app.writes.length, start + 1);
  left = 30;
  app.args.scroll.fire('scroll');
  await tick();
  assert.equal(app.writes.at(-1).sessions[0].viewState.readingPositions[0].left, 30);
  app.args.scroll.scrollTop = 60;
  app.args.scroll.fire('scroll');
  await tick();
  assert.equal(app.writes.at(-1).sessions[0].viewState.scrollTop, 60);
  workspace.destroy();
});

test('restoring the sidebar keeps native triggers and mounts each menu only on first activation', async () => {
  const sessions = Array.from({ length: 120 }, (_, i) => ({
    id: 'session-' + (i + 1), title: 'Session ' + (i + 1), draft: '', messages: [],
  }));
  const app = harness({ layout: 'sidebar', loaded: {
    version: 1, currentSessionId: 'session-1', sessionSequence: sessions.length, sessions,
  } });
  const workspace = await app.mounting;
  const triggers = flatten(app.host).filter(item => item.dataset.action === 'session-actions');
  const menus = () => flatten(app.host).filter(item => item.tag === 'wa-dropdown');
  const items = () => flatten(app.host).filter(item => item.tag === 'wa-dropdown-item');
  assert.equal(triggers.length, sessions.length);
  assert.equal(menus().length, 0);
  assert.equal(items().length, 0);
  const trigger = triggers.at(-1);
  assert.equal(trigger.tag, 'button');
  assert.equal(trigger.type, 'button');
  assert.equal(trigger['aria-haspopup'], 'menu');
  assert.equal(trigger['aria-expanded'], 'false');
  assert.ok(trigger['aria-label'].startsWith('会话操作：'));
  // Older WebViews fall back to append(), which blurs the reparented button.
  const remove = trigger.remove.bind(trigger);
  trigger.remove = () => { remove(); app.doc.activeElement = app.doc.body; };
  trigger.focus();
  trigger.click();
  const [menu] = menus();
  assert.equal(menu.children[0], trigger);
  assert.equal(menu.open, '');
  assert.ok(app.doc.activeElement === trigger, 'keep focus through first mount');
  trigger.click();
  assert.equal(menus().length, 1);
  assert.equal(menus()[0], menu);
  assert.deepEqual(items().map(item => item.value), ['rename', 'archive']);
  assert.equal(items()[1].disabled, false);
  assert.equal(workspace.getCurrentSession().id, 'session-1');
  const untouched = triggers[0].parentNode;
  workspace.destroy();
  triggers[0].click();
  assert.equal(untouched.children[0], triggers[0]);
});

test('returning from an empty conversation restores reading position after the host changes layout', async () => {
  const app = harness({
    layout: 'sidebar',
    loaded: { version: 1, currentSessionId: 'session-2', sessionSequence: 2, sessions: [
      { id: 'session-2', title: 'Empty', draft: '', messages: [] },
      { id: 'session-1', title: 'Reading', draft: '', messages: [{ id: 'message-1', role: 'user', text: 'Saved message' }],
        viewState: { scrollTop: 708, messageWindow: { start: 0, end: 1 } } },
    ] },
    onSessionChange(session, viewport) {
      // Removing the host's empty state can adjust an already-restored scroll offset.
      if (session.messages.length) viewport.scrollTop = 0;
    },
  });
  const workspace = await app.mounting;
  const reading = flatten(app.host).find(item => item.dataset.action === 'recent-session' && item.dataset.sessionId === 'session-1');
  reading.click();
  assert.equal(app.args.scroll.scrollTop, 708);
  assert.deepEqual(JSON.parse(JSON.stringify(app.restoredViews.at(-1))), { scrollTop: 708, messageWindow: { start: 0, end: 1 } });
  workspace.destroy();
});

test('sidebar menus rename another conversation without switching or losing the current draft', async () => {
  const app = harness({ layout: 'sidebar' }), workspace = await app.mounting;
  workspace.createSession(); app.args.input.value = 'keep this draft';
  rowMenu(app, 'session-1', 'rename');
  const surface = app.doc.body.children.at(-1), form = flatten(surface).find(item => item.tag === 'form');
  form.children[0].value = 'Renamed first'; form.fire('submit'); await tick();
  assert.equal(workspace.getCurrentSession().id, 'session-2');
  assert.equal(app.args.input.value, 'keep this draft');
  await workspace.flush();
  assert.equal(app.writes.at(-1).sessions.find(item => item.id === 'session-1').title, 'Renamed first');
  assert.equal(app.doc.activeElement['aria-label'], '会话操作：Renamed first');
  workspace.destroy();
});

test('sidebar archive retains drafts, switches only the active target, and restores through history', async () => {
  const app = harness({ layout: 'sidebar' }), workspace = await app.mounting;
  app.args.input.value = 'first draft'; workspace.createSession(); app.args.input.value = 'second draft';
  rowMenu(app, 'session-1', 'archive'); await tick();
  assert.equal(workspace.getCurrentSession().id, 'session-2');
  assert.equal(app.args.input.value, 'second draft');
  assert.equal(app.writes.at(-1).sessions.find(item => item.id === 'session-1').draft, 'first draft');
  rowMenu(app, 'session-2', 'archive'); await tick();
  assert.equal(workspace.getCurrentSession().id, 'session-3');
  assert.equal(app.doc.activeElement.dataset.sessionId, 'session-3');
  workspace.openHistory(undefined, 'archived');
  find(app.doc.body.children.at(-1), 'restore-session').click(); await tick();
  assert.ok(app.writes.at(-1).sessions.some(item => !item.archived && item.draft === 'second draft'));
  workspace.destroy();
});

test('sidebar archive conflict preserves the row, current draft and a reachable recovery dialog', async () => {
  const app = harness({ layout: 'sidebar' }), workspace = await app.mounting;
  await workspace.flush(); app.setSaveError(true); app.args.input.value = 'unsaved';
  const menu = rowMenu(app, 'session-1', 'archive'); await tick();
  assert.equal(workspace.getCurrentSession().archived, undefined);
  assert.equal(app.args.input.value, 'unsaved');
  assert.ok(menu.parentNode);
  const surface = app.doc.body.children.at(-1);
  assert.equal(surface['aria-label'], '未能完成归档');
  assert.equal(app.doc.activeElement, find(surface, 'cancel'));
  find(surface, 'cancel').click(); await tick();
  assert.equal(app.doc.activeElement, menu.children[0]);
  app.setSaveError(false); await workspace.flush(); workspace.destroy();
});

test('a failed data dialog initialization keeps later close callbacks safe and surfaces the original error', async () => {
  const app = harness(), workspace = await app.mounting;
  let closed;
  app.context.openSessionDataDialog = options => { closed = options.onClose; throw new Error('Dialog initialization failed'); };
  assert.throws(() => workspace.openData(), /Dialog initialization failed/);
  assert.doesNotThrow(() => closed(node(app.doc, 'dialog')));
  workspace.destroy();
});

test('failed UI apply after commit offers reload instead of retry or stale backup', () => {
  const context = vm.createContext({ disposed: false, temporaryMode: false, saved: {}, root: { dataset: {} },
    notice: { contains: () => false }, doc: {}, temporary: {}, retry: {}, reload: {}, backup: {}, noticeText: {}, storageLabel: 'Saved' });
  const fn = source.match(/^ {2}function saveStatus\(state\) \{[^]*?^ {2}\}/m)[0];
  vm.runInContext(fn, context);
  context.saveStatus({ state: 'error', code: 'apply-failed' });
  assert.equal(context.retry.hidden, true); assert.equal(context.reload.hidden, false); assert.equal(context.backup.hidden, true);
  assert.match(context.noticeText.textContent, /已保存.*重新载入/);
  assert.doesNotMatch(context.saved.textContent, /尚未保存/);
});

test('empty workspace creates only one session and persists drafts before creating another', async () => {
  const app = harness(); const workspace = await app.mounting;
  await workspace.flush(); assert.equal(app.writes.at(-1).sessions.length, 1);
  app.args.input.value = 'Unsent'; app.args.input.fire('input');
  workspace.createSession(); await workspace.flush();
  assert.equal(app.writes.at(-1).sessions.length, 2);
  assert.equal(app.writes.at(-1).sessions[1].draft, 'Unsent');
  assert.ok(app.lifecycle.includes('stop'));
  workspace.destroy();
});

test('restores existing sessions without replacing schema fields and flushes on hidden/pagehide', async () => {
  const loaded = { version: 1, sessionSequence: 2, currentSessionId: 'session-2', sessions: [
    { id: 'session-2', title: 'Saved', draft: 'editing', messages: [], references: ['x'], pendingScenario: 'normal', modelSelection: null,
      edit: null, viewState: { scrollTop: 42, followLatest: false }, draftView: { selectionStart: 2, selectionEnd: 2 } },
  ] };
  const app = harness({ loaded }); const workspace = await app.mounting;
  assert.equal(app.args.input.value, 'editing');
  assert.equal(workspace.getCurrentSession().references[0], 'x');
  app.args.input.value = 'latest'; app.doc.visibilityState = 'hidden'; app.doc.fire('visibilitychange'); await tick();
  assert.equal(app.writes.at(-1).sessions[0].draft, 'latest');
  app.win.fire('pagehide', { persisted: true }); await tick();
  assert.ok(app.lifecycle.includes('stop')); assert.ok(!app.lifecycle.includes('destroy'));
  workspace.destroy();
});

test('an external save status stays accurate through read errors, temporary use and save conflicts', async () => {
  const status = node(null, 'span');
  const offline = harness({ layout: 'sidebar', loadError: true, storageStatus: status });
  assert.equal(status.textContent, '正在读取历史…');
  await tick();
  assert.equal(status.textContent, '历史暂不可用');
  assert.equal(status.role, 'status');
  assert.equal(find(offline.host, 'save-status'), undefined);
  find(offline.host, 'temporary').click();
  const temporary = await offline.mounting;
  assert.equal(status.textContent, '临时会话 · 未保存');
  temporary.destroy();

  const app = harness({ layout: 'sidebar', storageStatus: status });
  const workspace = await app.mounting;
  await workspace.flush();
  assert.equal(status.textContent, '已保存在此浏览器');
  app.setSaveError(true);
  app.args.input.fire('input');
  assert.equal(status.textContent, '正在保存…');
  await workspace.flush();
  assert.equal(status.textContent, '尚未保存');
  workspace.destroy();

  const closing = harness({ layout: 'sidebar', storageStatus: status });
  const ready = await closing.mounting;
  ready.destroy();
  status.textContent = '会话不可用';
  await tick();
  assert.equal(status.textContent, '会话不可用');
});

test('read failure offers temporary mode without writing over existing history', async () => {
  const app = harness({ loadError: true }); await tick();
  assert.equal(app.args.input.disabled, true);
  find(app.host, 'temporary').fire('click');
  const workspace = await app.mounting; workspace.createSession(); await workspace.flush();
  assert.equal(app.writes.length, 0); assert.match(find(app.host, 'save-status').textContent, /临时/);
  workspace.destroy();
});

test('CAS conflict exposes backup and requires explicit confirmation before reload', async () => {
  const app = harness({ saveError: true }); const workspace = await app.mounting; await workspace.flush();
  assert.equal(find(app.host, 'backup').hidden, false);
  find(app.host, 'reload').fire('click');
  assert.equal(app.win.reloaded, undefined);
  const dialog = app.doc.body.children.at(-1);
  find(dialog, 'cancel').fire('click'); assert.equal(app.win.reloaded, undefined);
  find(app.host, 'reload').fire('click');
  find(app.doc.body.children.at(-1), 'confirm').fire('click');
  assert.equal(app.win.reloaded, true);
  workspace.destroy();
});

test('sessionMatch finds a title or returns a message location and bounded excerpt', async () => {
  const app = harness(); const workspace = await app.mounting;
  const session = { title: 'Work', messages: [{ id: 'm', text: 'The saved answer has a needle inside.' }] };
  assert.equal(app.context.sessionMatch(session, 'work').snippet, '');
  assert.equal(app.context.sessionMatch(session, 'NEEDLE').messageId, 'm');
  assert.equal(app.context.sessionMatch(session, 'absent').matched, false);
  workspace.destroy();
});

test('history distinguishes same-title conversations without searching or revealing draft text', () => {
  const saved = { title: '上线准备', draft: '未公开口令', messages: [
    { role: 'user', text: '先做预检' }, { role: 'user', text: '核对  隐私声明' }, { role: 'assistant', id: 'reply', text: '检查完成' },
  ] };
  assert.equal(sessionMatch(saved, '上线').snippet, '核对 隐私声明');
  assert.equal(sessionMatch(saved, '未公开口令').matched, false);
  assert.equal(sessionMatch(saved, '检查').messageId, 'reply');
  assert.equal(sessionMatch({ ...saved, messages: [] }, '').snippet, '有未发送的草稿');
  const long = sessionMatch({ ...saved, messages: [{ role: 'user', text: '🚢'.repeat(100) }] }, '');
  assert.equal(long.snippet, '🚢'.repeat(72) + '…');
});

test('opening the current history result does not stop the run or return focus to the history trigger', async () => {
  const app = harness(); const workspace = await app.mounting;
  workspace.openHistory();
  const dialog = app.doc.body.children.at(-1);
  assert.ok(find(dialog, 'backup'), 'Normal history includes export');
  const before = app.lifecycle.filter(item => item === 'stop').length;
  find(dialog, 'session').fire('click'); await tick();
  assert.equal(app.lifecycle.filter(item => item === 'stop').length, before);
  assert.equal(app.doc.activeElement, app.args.input);
  workspace.destroy();
});

test('bfcache clean return reloads while a conflict keeps the local version and guards leaving', async () => {
  const clean = harness(); const cleanWorkspace = await clean.mounting; await cleanWorkspace.flush();
  clean.win.fire('pageshow', { persisted: true }); assert.equal(clean.win.reloaded, true); cleanWorkspace.destroy();
  const dirty = harness({ saveError: true }); const dirtyWorkspace = await dirty.mounting;
  assert.equal(await dirtyWorkspace.flush(), false);
  dirty.win.fire('pageshow', { persisted: true }); await tick(); assert.equal(dirty.win.reloaded, undefined);
  let blocked = false; dirty.win.fire('beforeunload', { preventDefault() { blocked = true; } });
  assert.equal(blocked, true); dirtyWorkspace.destroy();
});

test('read retry restores input focus and preserves the loaded record', async () => {
  const app = harness({ loadError: true }); await tick();
  find(app.host, 'retry').focus(); app.setLoadError(false); find(app.host, 'retry').fire('click');
  const workspace = await app.mounting;
  assert.equal(app.doc.activeElement, app.args.input);
  assert.equal(await workspace.flush(), true);
  workspace.destroy();
});

test('rename validates an empty name and persists a valid title without altering messages', async () => {
  const app = harness(); const workspace = await app.mounting;
  find(app.host, 'rename').fire('click');
  const dialog = app.doc.body.children.at(-1);
  const form = flatten(dialog).find(item => item.tag === 'form');
  const field = flatten(form).find(item => item.tag === 'input');
  const save = find(dialog, 'confirm');
  assert.equal(save.tag, 'wa-button');
  assert.equal(save.type, 'submit');
  assert.equal(find(dialog, 'cancel').type, 'button');
  assert.ok(form.id);
  assert.equal(save.form, form.id, 'Footer save still submits the rename form');
  field.value = '  '; form.fire('submit'); assert.equal(dialog.open, true);
  assert.equal(field['aria-invalid'], 'true');
  assert.ok(flatten(form).some(item => item.id === field['aria-describedby'] && /1–80/.test(item.textContent)));
  field.value = 'Focused'; field.fire('input');
  assert.equal(field['aria-invalid'], 'false');
  field.fire('compositionstart'); form.fire('submit'); assert.equal(dialog.open, true);
  field.fire('compositionend');
  field.value = '  Focused   task  '; form.fire('submit'); await tick();
  assert.equal(workspace.getCurrentSession().title, 'Focused task');
  assert.equal(workspace.getCurrentSession().messages.length, 0);
  await workspace.flush(); assert.equal(app.writes.at(-1).sessions[0].title, 'Focused task');
  workspace.destroy();
});

test('rename from the header menu preserves the draft and returns focus to that menu', async () => {
  const app = harness({ layout: 'sidebar' }); const workspace = await app.mounting;
  app.args.input.value = 'keep this draft';
  const trigger = node(app.doc, 'button'); workspace.renameSession(trigger);
  const dialog = app.doc.body.children.at(-1), form = flatten(dialog).find(item => item.tag === 'form');
  flatten(form).find(item => item.tag === 'input').value = 'Header rename'; form.fire('submit'); await tick();
  assert.equal(app.doc.activeElement, trigger); assert.equal(app.args.input.value, 'keep this draft');
  await workspace.flush(); assert.equal(app.writes.at(-1).sessions[0].title, 'Header rename');
  assert.equal(app.writes.at(-1).sessions[0].draft, 'keep this draft');
  workspace.destroy();
});

test('history search clears empty results, supports keyboard selection and preserves IME input', async () => {
  const loaded = { version: 1, sessionSequence: 2, currentSessionId: 'session-1', sessions: [
    { id: 'session-1', title: 'First', draft: 'first draft', messages: [] },
    { id: 'session-2', title: 'Second', draft: 'second draft', messages: [] },
  ] };
  const app = harness({ loaded }); const workspace = await app.mounting; workspace.openHistory();
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(item => item.tag === 'input');
  const rows = () => flatten(dialog).filter(item => item.dataset.action === 'session');
  const clear = find(dialog, 'clear-search');
  assert.equal(clear.tag, 'wa-button');
  assert.equal(clear['aria-label'], '清除搜索');
  assert.equal(rows()[0].tag, 'button', 'Search rows keep native keyboard semantics');
  assert.equal(clear.hidden, true);
  search.fire('compositionstart'); search.value = 'Second'; search.fire('input', { isComposing: true });
  dialog.fire('keydown', { key: 'Enter', isComposing: true });
  assert.equal(rows().length, 2); assert.equal(dialog.open, true);
  search.fire('compositionend'); assert.equal(rows().length, 1); assert.equal(clear.hidden, false);
  let prevented = false;
  dialog.fire('cancel', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(search.value, ''); assert.equal(rows().length, 2);
  search.value = 'missing'; search.fire('input'); assert.equal(rows().length, 0);
  find(dialog, 'clear-empty').click(); assert.equal(rows().length, 2); assert.equal(app.doc.activeElement, search);
  dialog.fire('keydown', { key: 'ArrowUp' }); assert.equal(app.doc.activeElement, rows()[1]);
  dialog.fire('keydown', { key: 'ArrowDown' }); assert.equal(app.doc.activeElement, rows()[0]);
  search.focus(); search.value = 'Second'; search.fire('input');
  dialog.fire('keydown', { key: 'Enter' }); await tick();
  assert.equal(workspace.getCurrentSession().id, 'session-2');
  assert.equal(app.args.input.value, 'second draft');
  assert.equal(app.doc.activeElement, app.args.input);
  workspace.destroy();
});

test('current conversation find starts empty and excludes titles, drafts, internals and other sessions', async () => {
  const loaded = { version: 1, sessionSequence: 2, currentSessionId: 'session-1', sessions: [
    { id: 'session-1', title: 'title-only', draft: 'private-draft', messages: [
      { id: 'visible', role: 'user', text: 'saved content', tool: { output: 'private-tool' } },
    ] },
    { id: 'session-2', title: 'Other', draft: '', messages: [{ id: 'other', role: 'assistant', text: 'other-only' }] },
  ] };
  const app = harness({ loaded }), workspace = await app.mounting; workspace.openFind();
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(item => item.tag === 'input');
  const empty = flatten(dialog).find(item => item.className === 'session-workspace__empty');
  const count = flatten(dialog).find(item => item.className === 'session-workspace__status');
  assert.equal(dialog['aria-label'], '在当前会话中查找');
  assert.equal(search['aria-label'], '查找当前会话消息');
  assert.equal(search.placeholder, '查找当前会话消息');
  assert.equal(find(dialog, 'find-message'), undefined);
  assert.equal(empty.hidden, false); assert.equal(count.hidden, true);
  assert.match(empty.children[2].textContent, /输入关键词/);
  for (const query of ['title-only', 'private-draft', 'private-tool', 'other-only', 'missing', '   ']) {
    search.value = query; search.fire('input');
    assert.equal(find(dialog, 'find-message'), undefined, query);
    assert.equal(empty.hidden, false);
  }
  search.value = 'saved'; search.fire('input');
  assert.equal(find(dialog, 'find-message').dataset.messageId, 'visible');
  assert.equal(empty.hidden, true);
  find(dialog, 'clear-search').click();
  assert.equal(search.value, ''); assert.equal(find(dialog, 'find-message'), undefined);
  assert.equal(app.doc.activeElement, search);
  assert.equal(app.args.input.value, 'private-draft');
  workspace.destroy();
});

test('current conversation find counts matching messages and exposes literal highlighted snippets', async () => {
  const loaded = { version: 1, sessionSequence: 1, currentSessionId: 'session-1', sessions: [{
    id: 'session-1', title: 'Find', draft: '', messages: [
      { id: 'user', role: 'user', text: 'a+b and a+b' },
      { id: 'assistant', role: 'assistant', text: 'A+B answer' },
      { id: 'record', role: 'assistant', text: 'a+b report', record: { kind: 'report', label: '本地报告' } },
      { id: 'regex-only', role: 'user', text: 'aaab' },
    ],
  }] };
  const app = harness({ loaded }), workspace = await app.mounting; workspace.openFind();
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(item => item.tag === 'input');
  search.value = 'a+b'; search.fire('input');
  const rows = flatten(dialog).filter(item => item.dataset.action === 'find-message');
  assert.deepEqual(rows.map(row => row.dataset.messageId), ['user', 'assistant', 'record']);
  assert.deepEqual(rows.map(row => row.children[1].textContent), ['用户', '助手', '记录']);
  assert.equal(flatten(dialog).find(item => item.className === 'session-workspace__status').textContent, '3 条匹配消息');
  assert.deepEqual(rows.map(row => flatten(row).find(item => item.tag === 'mark').textContent), ['a+b', 'A+B', 'a+b']);
  for (const row of rows) {
    assert.equal(row.tag, 'button');
    assert.equal(row['aria-describedby'], row.children[2].id);
  }
  dialog.fire('keydown', { key: 'ArrowUp' }); assert.equal(app.doc.activeElement, rows[2]);
  dialog.fire('keydown', { key: 'ArrowDown' }); assert.equal(app.doc.activeElement, rows[0]);
  dialog.fire('keydown', { key: 'ArrowDown' }); assert.equal(app.doc.activeElement, rows[1]);
  workspace.destroy();
});

test('current conversation find locates the first result with Enter without interrupting or losing a draft', async () => {
  const loaded = { version: 1, sessionSequence: 1, currentSessionId: 'session-1', sessions: [{
    id: 'session-1', title: 'Find', draft: '继续编辑', messages: [
      { id: 'first', role: 'assistant', text: '检查隐私声明' }, { id: 'second', role: 'user', text: '确认隐私' },
    ],
  }] };
  const app = harness({ loaded }), workspace = await app.mounting;
  const original = node(app.doc, 'article'); original.dataset.messageId = 'first';
  app.args.list.append(original);
  workspace.openFind(node(app.doc, 'button'));
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(item => item.tag === 'input');
  search.value = '隐私'; search.fire('input'); dialog.fire('keydown', { key: 'Enter' }); await tick();
  assert.equal(dialog.open, false);
  assert.equal(app.doc.activeElement, original);
  assert.equal(app.args.input.value, '继续编辑');
  assert.equal(app.lifecycle.includes('stop'), false);
  assert.equal(app.args.status.textContent, '已定位到匹配消息。');
  const second = node(app.doc, 'article'); second.dataset.messageId = 'second';
  app.args.list.append(second);
  workspace.openFind();
  const nextDialog = app.doc.body.children.at(-1), nextSearch = flatten(nextDialog).find(item => item.tag === 'input');
  nextSearch.value = '隐私'; nextSearch.fire('input');
  flatten(nextDialog).find(item => item.dataset.messageId === 'second').click(); await tick();
  assert.equal(app.doc.activeElement, second);
  assert.equal(app.args.input.value, '继续编辑');
  await workspace.flush();
  assert.equal(app.writes.at(-1).sessions[0].draft, '继续编辑');
  workspace.destroy();
});

test('current conversation find respects composition and clears Escape before restoring its opener', async () => {
  const app = harness(), workspace = await app.mounting, trigger = node(app.doc, 'button');
  workspace.conversation.replaceMessages([{ id: 'm', role: 'user', text: '关键词' }]);
  workspace.openFind(trigger);
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(item => item.tag === 'input');
  search.fire('compositionstart'); search.value = '关键词'; search.fire('input', { isComposing: true });
  dialog.fire('keydown', { key: 'Enter', isComposing: true });
  assert.equal(find(dialog, 'find-message'), undefined); assert.equal(dialog.open, true);
  let prevented = false;
  dialog.fire('cancel', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(search.value, '关键词');
  search.fire('compositionend');
  assert.equal(find(dialog, 'find-message').dataset.messageId, 'm');
  dialog.fire('keydown', { key: 'Enter', keyCode: 229 }); assert.equal(dialog.open, true);
  dialog.fire('cancel', { preventDefault() { prevented = true; } });
  assert.equal(search.value, ''); assert.equal(find(dialog, 'find-message'), undefined);
  assert.equal(dialog.open, true); assert.equal(app.doc.activeElement, search);
  prevented = false; dialog.fire('cancel', { preventDefault() { prevented = true; } });
  assert.equal(prevented, false, 'Empty-query Escape retains native dialog dismissal');
  dialog.close(); await tick(); assert.equal(app.doc.activeElement, trigger);
  workspace.destroy();
});

test('current conversation find closes on session change and stale results cannot reopen that session', async () => {
  const app = harness(), workspace = await app.mounting;
  workspace.conversation.replaceMessages([{ id: 'old', role: 'user', text: 'old message' }]);
  workspace.openFind();
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(item => item.tag === 'input');
  search.value = 'old'; search.fire('input'); const stale = find(dialog, 'find-message');
  workspace.createSession();
  assert.equal(dialog.open, false);
  stale.click(); await tick();
  assert.equal(workspace.getCurrentSession().id, 'session-2');
  assert.equal(app.doc.activeElement, app.args.input);
  workspace.destroy();
});

test('history close restores opener and Escape without a query retains native dismissal', async () => {
  const app = harness(); const workspace = await app.mounting; workspace.openHistory();
  const dialog = app.doc.body.children.at(-1);
  let prevented = false; dialog.fire('cancel', { preventDefault() { prevented = true; } });
  assert.equal(prevented, false);
  find(dialog, 'close').click(); await tick();
  assert.equal(dialog.open, false); assert.equal(app.doc.activeElement, find(app.host, 'history'));
  workspace.destroy();
});

test('history opened from a persistent menu restores that trigger instead of the sidebar', async () => {
  const app = harness(); const workspace = await app.mounting;
  const trigger = node(app.doc, 'button');
  workspace.openHistory(trigger);
  const dialog = app.doc.body.children.at(-1);
  find(dialog, 'close').click(); await tick();
  assert.equal(app.doc.activeElement, trigger);
  workspace.destroy();
});

test('Enter on a title and message match focuses the original message and keeps the draft', async () => {
  const loaded = { version: 1, sessionSequence: 1, currentSessionId: 'session-1', sessions: [{
    id: 'session-1', title: '隐私检查', draft: '待续', messages: [
      { id: 'first', role: 'assistant', text: '请核对隐私声明。' }, { id: 'last', role: 'user', text: '稍后继续' },
    ],
  }] };
  const app = harness({ loaded }); const workspace = await app.mounting;
  const original = node(app.doc, 'article'); original.dataset.messageId = 'first';
  app.args.list.append(original);
  workspace.openHistory();
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(n => n.tag === 'input');
  search.value = '隐私'; search.fire('input');
  assert.deepEqual(flatten(find(dialog, 'session')).filter(n => n.tag === 'mark').map(n => n.textContent), ['隐私', '隐私']);
  dialog.fire('keydown', { key: 'Enter' }); await tick();
  assert.equal(app.doc.activeElement, original);
  assert.equal(app.args.input.value, '待续');
  workspace.destroy();
});

test('history message match missing from rendered DOM falls back to the composer', async () => {
  const loaded = { version: 1, sessionSequence: 1, currentSessionId: 'session-1', sessions: [
    { id: 'session-1', title: 'Saved', draft: '', messages: [{ id: 'missing-node', role: 'assistant', text: 'needle' }] },
  ] };
  const app = harness({ loaded }); const workspace = await app.mounting; workspace.openHistory();
  const dialog = app.doc.body.children.at(-1), search = flatten(dialog).find(item => item.tag === 'input');
  search.value = 'needle'; search.fire('input'); find(dialog, 'session').click(); await tick();
  assert.equal(app.doc.activeElement, app.args.input);
  workspace.destroy();
});

test('history message matches expose their snippet as an accessible description', async () => {
  const loaded = { version: 1, sessionSequence: 1, currentSessionId: 'session-1', sessions: [{
    id: 'session-1', title: 'Saved task', draft: '', messages: [{ id: 'm', role: 'user', text: 'Find needle in this answer' }],
  }] };
  const app = harness({ loaded }); const workspace = await app.mounting; workspace.openHistory();
  const dialog = app.doc.body.children.at(-1);
  const search = flatten(dialog).find(item => item.tag === 'input'); search.value = 'needle'; search.fire('input');
  const row = find(dialog, 'session'); const snippet = row.children.find(item => item.tag === 'small');
  assert.ok(snippet.id); assert.equal(row['aria-describedby'], snippet.id);
  assert.deepEqual(snippet.children.filter(n => n.tag === 'mark').map(n => n.textContent), ['needle']);
  search.value = 'Saved'; search.fire('input');
  const titleMatch = find(dialog, 'session'), preview = titleMatch.children.find(item => item.tag === 'small');
  assert.equal(preview.textContent, 'Find needle in this answer');
  assert.equal(titleMatch['aria-describedby'], preview.id);
  assert.deepEqual(flatten(titleMatch).filter(n => n.tag === 'mark').map(n => n.textContent), ['Saved']);
  search.value = ''; search.fire('input');
  assert.equal(flatten(find(dialog, 'session')).some(n => n.tag === 'mark'), false);
  workspace.destroy();
});

for (const surface of ['history', 'reload', 'notice']) {
  test(`backup failure is visible and retryable in the ${surface} surface`, async () => {
    const app = harness({ saveError: surface !== 'history' }); const workspace = await app.mounting; await workspace.flush();
    let attempts = 0;
    app.win.Blob = class {};
    app.win.URL = { createObjectURL() { attempts++; throw new Error('Download unavailable'); } };
    let root = app.host;
    if (surface === 'history') { workspace.openHistory(); root = app.doc.body.children.at(-1); }
    if (surface === 'reload') { find(app.host, 'reload').fire('click'); root = app.doc.body.children.at(-1); }
    const control = find(root, 'backup'); control.fire('click');
    const feedback = flatten(root).find(item => item.role === 'status' && /无法下载备份/.test(item.textContent || ''));
    assert.ok(feedback, 'The initiating surface owns the download error announcement');
    assert.equal(feedback.hidden, false);
    if (surface !== 'notice') assert.equal(root.open, true);
    else assert.equal(app.host.children[0].children.at(-1).hidden, false);
    assert.equal(control.hidden, false); assert.notEqual(control.disabled, true);
    control.fire('click'); assert.equal(attempts, 2, 'A failed download can be retried');
    assert.equal(app.win.reloaded, undefined); workspace.destroy();
  });
}

test('sidebar uses the shared store to switch drafts and preserves current running session', async () => {
  const app = harness({ layout: 'sidebar' }); const workspace = await app.mounting;
  const rows = () => flatten(app.host).filter(item => item.dataset.action === 'recent-session');
  assert.equal(find(app.host, 'new').lastElementChild.textContent, '新建会话');
  assert.equal(find(app.host, 'new')['aria-label'], '新建会话');
  assert.equal(find(app.host, 'history').lastElementChild.textContent, '搜索历史');
  assert.equal(rows().length, 1);
  app.args.input.value = 'first unsent draft'; app.args.input.fire('input');
  find(app.host, 'new').click();
  assert.deepEqual(rows().map(row => row.dataset.sessionId), ['session-2', 'session-1']);
  app.args.input.value = 'second unsent draft'; app.args.input.fire('input');
  const oldRow = rows()[1]; oldRow.click();
  assert.equal(app.args.input.value, 'first unsent draft');
  assert.equal(oldRow['aria-current'], 'true');
  assert.equal(rows()[0]['aria-current'], 'false');
  const stops = app.lifecycle.filter(item => item === 'stop').length;
  oldRow.click();
  assert.equal(app.lifecycle.filter(item => item === 'stop').length, stops);
  assert.equal(app.doc.activeElement, app.args.input);
  await workspace.flush();
  const persisted = app.writes.at(-1);
  assert.equal(persisted.currentSessionId, 'session-1');
  assert.equal(persisted.sessions[0].draft, 'second unsent draft');
  workspace.destroy();
  const restored = harness({ layout: 'sidebar', loaded: persisted }); const restoredWorkspace = await restored.mounting;
  assert.equal(restored.args.input.value, 'first unsent draft');
  find(restored.host, 'recent-session').click();
  assert.equal(restored.args.input.value, 'second unsent draft');
  restoredWorkspace.destroy();
});

test('sidebar keeps row identity and focus during streaming and updates automatic and renamed titles', async () => {
  const app = harness({ layout: 'sidebar' }); const workspace = await app.mounting;
  const row = find(app.host, 'recent-session'); row.focus();
  const messages = [{ role: 'user', text: 'Inspect my project' }];
  app.hooks[0].onMessagesChange(messages);
  assert.equal(find(app.host, 'recent-session'), row);
  assert.equal(row.lastElementChild.textContent, 'Inspect my project');
  assert.equal(row['aria-label'], 'Inspect my project');
  assert.equal(app.doc.activeElement, row);
  for (let i = 0; i < 20; i++) app.hooks[0].onMessagesChange([...messages, { role: 'assistant', text: `Chunk ${i}` }]);
  assert.equal(find(app.host, 'recent-session'), row);
  assert.equal(app.doc.activeElement, row);
  find(app.host, 'rename').click();
  const dialog = app.doc.body.children.at(-1);
  const form = flatten(dialog).find(item => item.tag === 'form');
  flatten(form).find(item => item.tag === 'input').value = 'Release check';
  form.fire('submit'); await tick();
  assert.equal(row.lastElementChild.textContent, 'Release check');
  assert.equal(find(app.host, 'rename')['aria-label'], '重命名当前会话：Release check');
  assert.equal(find(app.host, 'history').lastElementChild.textContent, '搜索历史');
  assert.equal(app.doc.activeElement, find(app.host, 'rename'));
  workspace.destroy();
});

test('the sidebar marks only pending history reads as busy, including retries', async () => {
  const app = harness({ layout: 'sidebar', loadError: true });
  const recent = flatten(app.host).find(item => item.className === 'session-workspace__recent');
  assert.equal(recent['aria-busy'], 'true');
  await tick();
  assert.equal(recent['aria-busy'], 'false');
  app.setLoadError(false);
  let finishRetry;
  const load = app.store.load;
  app.store.load = () => new Promise(resolve => { finishRetry = () => resolve(load()); });
  find(app.host, 'retry').click();
  await tick();
  assert.equal(recent['aria-busy'], 'true');
  finishRetry();
  const workspace = await app.mounting;
  assert.equal(recent['aria-busy'], 'false');
  assert.ok(find(recent, 'recent-session'));
  workspace.destroy();
});

test('toolbar remains the default and sidebar read failures retain recovery controls', async () => {
  const app = harness(); const workspace = await app.mounting;
  assert.equal(app.host.children[0].className, 'session-workspace');
  assert.equal(find(app.host, 'recent-session'), undefined);
  assert.equal(find(app.host, 'new').lastElementChild.textContent, '新建会话');
  assert.equal(find(app.host, 'history').lastElementChild.textContent, '新会话');
  workspace.destroy();
  const failed = harness({ layout: 'sidebar', loadError: true }); await tick();
  assert.equal(find(failed.host, 'history').disabled, true);
  assert.equal(find(failed.host, 'new').disabled, true);
  assert.equal(find(failed.host, 'recent-session'), undefined);
  assert.equal(find(failed.host, 'temporary').hidden, false);
  find(failed.host, 'temporary').click(); const temporary = await failed.mounting;
  assert.equal(find(failed.host, 'new').disabled, false);
  assert.equal(find(failed.host, 'recent-session')['aria-current'], 'true');
  assert.equal(await temporary.flush(), false);
  assert.equal(failed.writes.length, 0);
  assert.match(find(failed.host, 'save-status').textContent, /未保存/);
  temporary.destroy();
});

test('archive is committed before removing a sidebar row and restores drafts through archived history', async () => {
  const app = harness({ layout: 'sidebar' }); const workspace = await app.mounting;
  app.args.input.value = 'keep this draft'; app.args.input.fire('input'); await workspace.flush();
  workspace.openHistory(); let dialog = app.doc.body.children.at(-1);
  find(dialog, 'archive-session').click(); await tick();
  const archived = app.writes.at(-1).sessions.find(item => item.id === 'session-1');
  assert.equal(archived.archived, true); assert.equal(archived.draft, 'keep this draft');
  assert.notEqual(workspace.getCurrentSession().id, 'session-1');
  assert.equal(flatten(app.host).filter(item => item.dataset.action === 'recent-session').length, 1);
  find(dialog, 'filter-archived').click();
  assert.equal(find(dialog, 'session').dataset.sessionId, 'session-1');
  find(dialog, 'restore-session').click(); await tick();
  assert.equal(app.writes.at(-1).sessions.find(item => item.id === 'session-1').archived, false);
  find(dialog, 'filter-active').click();
  flatten(dialog).find(item => item.dataset.action === 'session' && item.dataset.sessionId === 'session-1').click(); await tick();
  assert.equal(app.args.input.value, 'keep this draft'); workspace.destroy();
});

test('failed archive preserves active session and reports an error without success', async () => {
  const app = harness({ layout: 'sidebar' }); const workspace = await app.mounting; await workspace.flush();
  app.setSaveError(true); workspace.openHistory(); const dialog = app.doc.body.children.at(-1);
  find(dialog, 'archive-session').click(); await tick();
  assert.equal(workspace.getCurrentSession().id, 'session-1');
  assert.notEqual(workspace.getCurrentSession().archived, true);
  assert.equal(find(app.host, 'recent-session').dataset.sessionId, 'session-1');
  assert.ok(flatten(dialog).some(item => /未归档|操作未完成/.test(item.textContent || '')));
  workspace.destroy();
});

test('archive saved before UI apply failure directs reload without claiming no change', async () => {
  const app = harness({ layout: 'sidebar' }); const workspace = await app.mounting; await workspace.flush();
  workspace.conversation.replaceMessages = () => { throw new Error('render failed'); };
  workspace.openHistory(); const dialog = app.doc.body.children.at(-1);
  find(dialog, 'archive-session').click(); await tick();
  assert.equal(app.writes.at(-1).sessions.find(item => item.id === 'session-1').archived, true);
  const notices = flatten(dialog).map(item => item.textContent || '').join(' ');
  assert.match(notices, /已保存.*重新载入/); assert.doesNotMatch(notices, /原会话未归档|操作未完成/);
  dialog.close(); await tick();
  const savedCount = app.writes.length;
  app.args.input.value = '新输入的草稿'; app.args.input.fire('input');
  assert.equal(await workspace.flush(), false);
  assert.equal(app.writes.length, savedCount);
  const label = find(app.host, 'save-status').textContent;
  assert.doesNotMatch(label, /已保存/);
  assert.match(label, /复制.*重新载入/);
  workspace.destroy();
});

test('archived filter composes with search and keeps row actions outside session buttons', async () => {
  const loaded = { version: 1, sessionSequence: 2, currentSessionId: 'session-1', sessions: [
    { id: 'session-1', title: 'First', draft: '', messages: [] },
    { id: 'session-2', title: 'Archived', draft: 'saved', archived: true, messages: [] },
  ] };
  const app = harness({ layout: 'sidebar', loaded }); const workspace = await app.mounting;
  assert.equal(flatten(app.host).filter(item => item.dataset.action === 'recent-session').length, 1);
  workspace.openHistory(undefined, 'archived'); const dialog = app.doc.body.children.at(-1);
  assert.equal(find(dialog, 'session').dataset.sessionId, 'session-2');
  assert.equal(find(dialog, 'session').contains(find(dialog, 'restore-session')), false);
  const search = flatten(dialog).find(item => item.tag === 'input'); search.value = 'missing'; search.fire('input');
  assert.equal(find(dialog, 'session'), undefined);
  find(dialog, 'clear-empty').click(); assert.equal(find(dialog, 'session').dataset.sessionId, 'session-2');
  workspace.destroy();
});

test('archive transaction failure after a successful pre-save does not mutate the live session', async () => {
  const app = harness({ layout: 'sidebar' }); const workspace = await app.mounting; await workspace.flush();
  app.args.input.value = 'preserved'; app.args.input.fire('input'); await workspace.flush();
  let attempts = 0; app.setSaveError(() => ++attempts === 2);
  workspace.openHistory(); const dialog = app.doc.body.children.at(-1);
  find(dialog, 'archive-session').click(); await tick();
  assert.equal(attempts, 2); assert.equal(workspace.getCurrentSession().id, 'session-1');
  assert.notEqual(workspace.getCurrentSession().archived, true); assert.equal(app.args.input.value, 'preserved');
  assert.notEqual(app.writes.at(-1).sessions[0].archived, true);
  assert.ok(find(dialog, 'archive-session')); workspace.destroy();
});

async function restoredProject({ legacy = false } = {}) {
  const draftView = { selectionStart: 2, selectionEnd: 5, selectionDirection: 'backward', scrollTop: 0 };
  const viewState = { scrollTop: 708, followLatest: false, readingDetails: false,
    readingAnchor: null, disclosures: [], guideResults: [],
    readingPositions: [{ messageId: 'm', key: 'code', top: 0, left: 5 }] };
  const loaded = { version: 1, currentSessionId: 'session-1', sessionSequence: 1, sessions: [
    { id: 'session-1', projectId: 'a', title: 'Reading', draft: 'draft',
      ...(legacy ? { viewState: { scrollTop: 708, followLatest: false } } : { viewState, draftView }),
      messages: [{ id: 'u', role: 'user', text: 'Question' }, { id: 'm', role: 'assistant', text: 'Saved message' }] },
  ] };
  const app = harness({ loaded, projectScoped: true, layout: 'sidebar' });
  const workspace = await app.mounting;
  // The real conversation returns fresh objects and fills in missing legacy fields.
  const chat = workspace.conversation;
  const { getDraftState, getViewState } = chat;
  chat.getDraftState = () => ({ ...getDraftState(), draftView: { ...draftView } });
  chat.getViewState = () => globalThis.structuredClone({ ...viewState, ...getViewState() });
  return { app, workspace, chat };
}

test('only the first unchanged restore scroll shares the initial project check', async () => {
  for (const order of ['before', 'during', 'after']) {
    const { app, workspace } = await restoredProject();
    workspace.setKnownProjects(['a']);
    if (order === 'before') { app.args.scroll.fire('scroll'); await tick(); }
    const pending = workspace.selectProject('a');
    if (order === 'during') { await Promise.resolve(); app.args.scroll.fire('scroll'); }
    assert.equal(await pending, true);
    if (order === 'after') { app.args.scroll.fire('scroll'); await tick(); }
    assert.equal(app.writes.length, 1, order);
    app.args.scroll.fire('scroll'); await tick();
    assert.equal(app.writes.length, 2, 'subsequent same-position events still check the store');
    workspace.destroy();
  }
});

test('restoring a draft selection and scroll in either order needs only the project check', async () => {
  for (const selectionFirst of [true, false]) {
    const { app, workspace } = await restoredProject();
    workspace.setKnownProjects(['a']);
    const select = () => app.args.input.fire('select');
    const scroll = () => app.args.scroll.fire('scroll');
    (selectionFirst ? select : scroll)(); await tick();
    assert.equal(await workspace.selectProject('a'), true);
    (selectionFirst ? scroll : select)(); await tick();
    assert.equal(app.writes.length, 1);
    select(); await tick();
    assert.equal(app.writes.length, 2, 'later selection events follow the normal save path');
    workspace.destroy();
  }
});

test('a first selection event that changes direction still saves the draft', async () => {
  const { app, workspace, chat } = await restoredProject();
  const { getDraftState } = chat;
  chat.getDraftState = () => {
    const state = getDraftState();
    return { ...state, draftView: { ...state.draftView, selectionDirection: 'forward' } };
  };
  app.args.input.fire('select'); await tick();
  assert.equal(app.writes.length, 1);
  assert.equal(app.writes[0].sessions[0].draftView.selectionDirection, 'forward');
  workspace.destroy();
});

test('capturing unsaved changes for search or history cannot suppress their first event', async () => {
  for (const open of ['openFind', 'openHistory']) {
    for (const event of ['select', 'scroll']) {
      const { app, workspace, chat } = await restoredProject();
      workspace.setKnownProjects(['a']);
      assert.equal(await workspace.selectProject('a'), true);
      if (event === 'select') {
        const { getDraftState } = chat;
        chat.getDraftState = () => ({ ...getDraftState(), draftView: { selectionStart: 0, selectionEnd: 5 } });
      } else chat.restoreViewState({ scrollTop: 510, followLatest: false });
      workspace[open]();
      if (event === 'select') app.args.input.fire('select');
      else app.args.scroll.fire('scroll');
      await tick();
      assert.equal(app.writes.length, 2, `${open} before ${event}`);
      const saved = app.writes.at(-1).sessions[0];
      assert.deepEqual(saved.draftView, chat.getDraftState().draftView);
      assert.deepEqual(saved.viewState, chat.getViewState());
      workspace.destroy();
    }
  }
});

test('the initial scroll still saves legacy defaults and changes inside the reader or composer', async () => {
  for (const change of ['legacy', 'reader', 'draft', 'selection', 'edit', 'model', 'position']) {
    const { app, workspace, chat } = await restoredProject({ legacy: change === 'legacy' });
    const { getDraftState } = chat;
    if (change === 'reader') chat.restoreViewState({ scrollTop: 708, followLatest: false,
      readingPositions: [{ messageId: 'm', key: 'code', top: 0, left: 32 }] });
    if (change === 'draft') app.args.input.value = 'updated without an input event';
    if (change === 'selection') chat.getDraftState = () => ({ ...getDraftState(), draftView: { selectionStart: 1, selectionEnd: 3 } });
    if (change === 'edit') chat.getDraftState = () => ({ ...getDraftState(), edit: { messageId: 'u', originalDraft: 'saved' } });
    if (change === 'model') chat.getModelSelection = () => ({ providerId: 'openai', model: 'other', label: 'Other' });
    if (change === 'position') chat.restoreViewState({ scrollTop: 620, followLatest: false });
    app.args.scroll.fire('scroll'); await tick();
    assert.equal(app.writes.length, 1, change);
    const saved = app.writes[0].sessions[0];
    assert.deepEqual(saved.viewState, chat.getViewState());
    assert.deepEqual(saved.draftView, chat.getDraftState().draftView);
    assert.deepEqual(saved.edit, chat.getDraftState().edit);
    assert.equal(saved.draft, chat.getDraftState().draft);
    assert.deepEqual(saved.modelSelection, chat.getModelSelection());
    workspace.destroy();
  }
});

test('a restored scroll never replaces the initial project revision check', async () => {
  const { app, workspace } = await restoredProject();
  workspace.setKnownProjects(['a']);
  app.advanceRevision();
  app.args.scroll.fire('scroll'); await tick();
  assert.equal(await workspace.selectProject('a'), false);
  assert.equal(app.writes.length, 0);
  assert.match(find(app.host, 'save-status').textContent, /尚未保存/);
  workspace.destroy();
});

test('only navigation checks and viewport saves opt into conditional writes', async () => {
  const modes = [];
  const app = harness({ projectScoped: true, onSave: options => modes.push(options?.ifChanged === true) });
  const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  await workspace.selectProject('a'); await workspace.flush();
  modes.length = 0;
  await workspace.selectProject('b');
  await workspace.selectProject('b');
  workspace.conversation.restoreViewState({ scrollTop: 210, followLatest: false });
  app.args.scroll.fire('scroll'); await tick();
  app.args.scroll.fire('scroll'); await tick();
  app.args.input.fire('input'); await tick();
  await workspace.flush();
  await workspace.associateCurrentSession('a');
  assert.deepEqual(modes, [true, false, true, false, true, false, false, false, false]);
  workspace.destroy();
});

test('project switching preserves A/B drafts, remembers sessions after reload and does not remount', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  assert.equal(await workspace.selectProject('a'), true);
  const a = workspace.getCurrentSession().id;
  app.args.input.value = 'Draft A'; app.args.input.fire('input');
  assert.equal(await workspace.selectProject('b'), true);
  app.args.input.value = 'Draft B'; app.args.input.fire('input');
  assert.equal(await workspace.selectProject('a'), true);
  assert.equal(app.args.input.value, 'Draft A');
  assert.equal(workspace.getCurrentSession().id, a);
  assert.equal(app.hooks.length, 1);
  const count = app.writes.at(-1).sessions.length;
  await workspace.selectProject('a');
  assert.equal(app.writes.at(-1).sessions.length, count);
  await workspace.flush();
  const reload = harness({ loaded: app.writes.at(-1), projectScoped: true }); const restored = await reload.mounting;
  restored.setKnownProjects(['a', 'b']); await restored.selectProject('b');
  assert.equal(reload.args.input.value, 'Draft B');
  workspace.destroy(); restored.destroy();
});

test('startup checks the revision while accepting drafts and locking session navigation as a group', async () => {
  const app = harness({ projectScoped: true, layout: 'sidebar' });
  const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  await workspace.selectProject('a');
  const { input, sendButton } = app.args;
  const recent = flatten(app.host).find(item => item.className === 'session-workspace__recent');
  const save = app.store.save;
  let finish;
  app.store.save = (...args) => {
    app.store.save = save;
    assert.equal(args[2].ifChanged, true);
    return new Promise(resolve => { finish = () => resolve(save(...args)); });
  };
  input.focus();
  const pending = workspace.selectProject('a', 'startup');
  await tick();
  assert.equal(input.disabled, false);
  assert.equal(sendButton.disabled, true);
  assert.equal(recent.tag, 'fieldset');
  assert.equal(recent.disabled, true);
  assert.notEqual(find(recent, 'recent-session').disabled, true);
  assert.notEqual(find(recent, 'session-actions').disabled, true);
  assert.equal(workspace.createSession(), undefined);
  assert.equal(await workspace.selectProject('b'), false);
  assert.equal(await workspace.associateCurrentSession('b'), false);
  input.value = '确认期间输入的草稿'; input.fire('input');
  finish();
  assert.equal(await pending, true);
  assert.equal(recent.disabled, false);
  assert.equal(sendButton.disabled, false);
  assert.equal(app.writes.at(-1).sessions[0].draft, input.value);
  assert.ok(app.doc.activeElement === input);
  workspace.destroy();
});

test('startup still detects conflicts and locks edits for switches or orphan reconciliation', async () => {
  const app = harness({ projectScoped: true });
  const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  const change = workspace.selectProject('a', 'startup');
  assert.equal(app.args.input.disabled, true);
  assert.equal(await change, true);
  await workspace.selectProject('b');
  workspace.setKnownProjects(['b']);
  const repair = workspace.selectProject('b', 'startup');
  assert.equal(app.args.input.disabled, true);
  assert.equal(await repair, true);
  app.advanceRevision();
  const check = workspace.selectProject('b', 'startup');
  app.args.input.value = '保留这段内容'; app.args.input.fire('input');
  assert.equal(await check, false);
  assert.equal(app.args.input.value, '保留这段内容');
  assert.equal(app.args.sendButton.disabled, false);
  assert.match(find(app.host, 'save-status').textContent, /尚未保存/);
  workspace.destroy();
});

test('switching projects blocks sends before stopping and unlocks against the destination draft', async () => {
  const app = harness({ projectScoped: true });
  const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  await workspace.selectProject('a');
  app.args.input.value = 'Draft A';
  app.args.sendButton.disabled = false;
  const events = [];
  const setBlocked = workspace.conversation.setSendBlocked;
  workspace.conversation.setSendBlocked = value => { events.push(value); setBlocked(value); };
  workspace.conversation.stop = () => events.push('stop');
  assert.equal(await workspace.selectProject('b'), true);
  assert.deepEqual(events, [true, 'stop', false]);
  assert.equal(app.args.sendButton.disabled, true);
  assert.equal(await workspace.selectProject('a'), true);
  assert.equal(app.args.input.value, 'Draft A');
  assert.equal(app.args.sendButton.disabled, false);
  workspace.destroy();
});

test('same-project confirmation restores the focused editor after unlocking without scrolling', async () => {
  const app = harness({ projectScoped: true, layout: 'sidebar' });
  const workspace = await app.mounting;
  workspace.setKnownProjects(['a']);
  await workspace.selectProject('a');
  const { input, sendButton } = app.args;
  input.value = '草稿';
  input.focus();
  const pending = workspace.selectProject('a');
  assert.equal(input.disabled, true);
  assert.equal(sendButton.disabled, true);
  app.doc.activeElement = app.doc.body; // WebView2 blurs a disabled textarea.
  input.focus = options => {
    assert.equal(input.disabled, false);
    assert.equal(options.preventScroll, true);
    app.doc.activeElement = input;
  };
  assert.equal(await pending, true);
  assert.ok(app.doc.activeElement === input);
  assert.equal(app.writes.at(-1).sessions[0].draft, '草稿');
  workspace.destroy();
});

test('confirming the initial unassigned project leaves an unfocused editor alone', async () => {
  const app = harness({ projectScoped: true });
  const workspace = await app.mounting;
  app.doc.activeElement = app.doc.body;
  assert.equal(await workspace.selectProject(null), true);
  assert.ok(app.doc.activeElement === app.doc.body);
  workspace.destroy();
});

test('project confirmation respects a new focus target and does not focus another project', async () => {
  const app = harness({ projectScoped: true });
  const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  await workspace.selectProject('a');
  const { input } = app.args;
  const other = app.doc.createElement('button');
  input.focus();
  const pending = workspace.selectProject('a');
  other.focus();
  assert.equal(await pending, true);
  assert.ok(app.doc.activeElement === other);
  input.focus();
  const switching = workspace.selectProject('b');
  app.doc.activeElement = app.doc.body;
  assert.equal(await switching, true);
  assert.ok(app.doc.activeElement === app.doc.body);
  workspace.destroy();
});

test('same-project reselection persists unsignaled draft and view changes before saving', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a']); await workspace.selectProject('a'); await workspace.flush();
  app.args.input.value = 'Unsignaled draft';
  assert.equal(await workspace.selectProject('a'), true);
  assert.equal(app.writes.at(-1).sessions[0].draft, 'Unsignaled draft');
  const getDraft = workspace.conversation.getDraftState;
  workspace.conversation.getDraftState = () => ({ ...getDraft(), draftView: { selectionStart: 2, selectionEnd: 5, scrollTop: 8 } });
  assert.equal(await workspace.selectProject('a'), true);
  assert.deepEqual(app.writes.at(-1).sessions[0].draftView, { selectionStart: 2, selectionEnd: 5, scrollTop: 8 });
  const pending = workspace.selectProject('a');
  workspace.conversation.restoreViewState({ scrollTop: 99, followLatest: false });
  assert.equal(await pending, true);
  assert.equal(app.writes.at(-1).sessions[0].viewState.scrollTop, 99);
  workspace.destroy();
});

test('same-project reselection waits for a queued save and reports its conflict', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a']); await workspace.selectProject('a'); await workspace.flush();
  app.setSaveError(true);
  app.args.input.value = 'Keep this'; app.args.input.fire('input');
  assert.equal(await workspace.selectProject('a'), false);
  assert.equal(app.args.input.value, 'Keep this');
  assert.match(find(app.host, 'save-status').textContent, /尚未保存/);
  workspace.destroy();
});

test('same-project reselection detects a remote save even with a clean local editor', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a']); await workspace.selectProject('a'); await workspace.flush();
  app.advanceRevision();
  assert.equal(await workspace.selectProject('a'), false);
  assert.match(find(app.host, 'save-status').textContent, /尚未保存/);
  assert.equal(await workspace.selectProject('a'), false);
  workspace.destroy();
});

test('failed project association preserves original metadata and draft', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a']); await workspace.flush();
  app.args.input.value = 'Keep'; app.setSaveError(true);
  assert.equal(await workspace.associateCurrentSession('a'), false);
  assert.equal(workspace.getCurrentSession().projectId ?? null, null);
  assert.equal(app.args.input.value, 'Keep');
  workspace.destroy();
});

test('project association changes metadata once, preserves messages, and survives commit conflict', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  workspace.conversation.replaceMessages([{ id: 'u', role: 'user', text: 'Existing' }]);
  app.args.input.value = 'Unsent';
  const original = workspace.getCurrentSession().id;
  assert.equal(await workspace.associateCurrentSession('a'), true);
  assert.equal(workspace.getCurrentSession().id, original);
  assert.equal(workspace.getCurrentSession().messages[0].text, 'Existing');
  assert.equal(app.writes.at(-1).sessions.length, 1);
  let saves = 0; app.setSaveError(() => ++saves === 2);
  assert.equal(await workspace.associateCurrentSession('b'), false);
  assert.equal(workspace.getCurrentSession().projectId, 'a');
  assert.equal(app.args.input.value, 'Unsent');
  workspace.destroy();
});

test('project scope filters sidebar/history and archive fallback stays in the same project', async () => {
  const app = harness({ layout: 'sidebar', projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a', 'b']);
  await workspace.selectProject('a'); const a = workspace.getCurrentSession().id;
  await workspace.selectProject('b'); const b = workspace.getCurrentSession().id;
  await workspace.selectProject('a');
  assert.deepEqual(flatten(app.host).filter(item => item.dataset.action === 'recent-session').map(item => item.dataset.sessionId), [a]);
  workspace.openHistory();
  const dialog = app.doc.body.children.at(-1);
  assert.deepEqual(flatten(dialog).filter(item => item.dataset.action === 'session').map(item => item.dataset.sessionId), [a]);
  find(dialog, 'archive-session').fire('click'); await tick();
  assert.equal(workspace.getCurrentSession().projectId, 'a');
  assert.notEqual(workspace.getCurrentSession().id, b);
  assert.notEqual(workspace.getCurrentSession().id, a);
  workspace.destroy();
});

test('import keeps existing projects and maps unknown imported project references to unassigned', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['a']); await workspace.selectProject('a');
  workspace.openData(); const surface = app.dataDialogs.at(-1);
  await surface.prepare();
  const snapshot = JSON.parse(JSON.stringify(surface.capture()));
  snapshot.sessions.push({ id: 'session-99', projectId: 'foreign', title: 'Imported', draft: 'Keep', messages: [{ id: 'imported-message', role: 'user', text: 'Retained' }] });
  snapshot.sessionSequence = 99;
  await surface.commit(snapshot);
  const saved = app.writes.at(-1);
  assert.equal(saved.sessions.find(item => item.id === 'session-99').projectId, null);
  assert.equal(saved.sessions.find(item => item.id === 'session-99').messages[0].text, 'Retained');
  assert.equal(workspace.getCurrentSession().projectId, 'a');
  workspace.destroy();
});

test('project-scoped import waits for trusted registry before preparing or committing', async () => {
  const app = harness({ projectScoped: true }); const workspace = await app.mounting;
  await workspace.flush(); workspace.openData(); const surface = app.dataDialogs.at(-1);
  const before = app.writes.length;
  await assert.rejects(surface.prepare(), error => error.code === 'projects-unavailable');
  await assert.rejects(surface.commit(surface.capture()), error => error.code === 'projects-unavailable');
  assert.equal(app.writes.length, before);
  workspace.setKnownProjects([]);
  await surface.prepare(); await surface.commit(surface.capture());
  assert.equal(workspace.getCurrentSession().projectId ?? null, null);
  workspace.destroy();
});

test('both same-project and cross-project selection block new and competing scope changes while saving', async () => {
  for (const target of [null, 'a']) {
    const app = harness({ projectScoped: true }); const workspace = await app.mounting;
    workspace.setKnownProjects(['a', 'b']); await workspace.flush();
    const pending = workspace.selectProject(target);
    assert.equal(workspace.createSession(), undefined);
    assert.equal(await workspace.selectProject('b'), false);
    assert.equal(await workspace.associateCurrentSession('b'), false);
    assert.equal(await pending, true);
    assert.equal(workspace.getCurrentSession().projectId ?? null, target);
    assert.equal(app.writes.at(-1).sessions.length, target === null ? 1 : 2);
    workspace.destroy();
  }
});

function orphanedProjectSnapshot() {
  return { version: 1, currentSessionId: 'session-1', sessionSequence: 2,
    projectCurrentSessions: [{ projectId: 'removed', sessionId: 'session-1' }, { projectId: 'kept', sessionId: 'session-2' }],
    sessions: [{ id: 'session-1', projectId: 'removed', title: 'Recover me', draft: 'Unsent recovery', messages: [{ id: 'retained', role: 'user', text: 'Keep message' }], viewState: { scrollTop: 42, followLatest: false }, modelSelection: { providerId: 'openai', model: 'saved', label: 'Saved' } },
      { id: 'session-2', projectId: 'kept', title: 'Kept', draft: 'Other draft', messages: [] }] };
}

test('trusted restored project registry reconciles orphaned associations without losing session content', async () => {
  const app = harness({ loaded: orphanedProjectSnapshot(), projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects(['kept']);
  assert.equal(await workspace.selectProject(null), true);
  const recovered = workspace.getCurrentSession();
  assert.equal(recovered.id, 'session-1'); assert.equal(recovered.projectId, null);
  assert.equal(recovered.draft, 'Unsent recovery'); assert.equal(recovered.messages[0].text, 'Keep message');
  assert.equal(recovered.viewState.scrollTop, 42); assert.equal(recovered.modelSelection.model, 'saved');
  const saved = app.writes.at(-1);
  assert.equal(saved.sessions.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.projectCurrentSessions)), [{ projectId: 'kept', sessionId: 'session-2' }, { projectId: null, sessionId: 'session-1' }]);
  workspace.destroy();
});

test('trusted empty registry recovers all orphaned sessions while an unloaded registry never rewrites associations', async () => {
  const app = harness({ loaded: orphanedProjectSnapshot(), projectScoped: true }); const workspace = await app.mounting;
  await workspace.selectProject(null);
  assert.equal(app.writes.at(-1).sessions.find(item => item.id === 'session-1').projectId, 'removed');
  workspace.setKnownProjects([]); assert.equal(await workspace.selectProject(null), true);
  assert.ok(app.writes.at(-1).sessions.every(item => item.projectId == null));
  assert.equal(app.writes.at(-1).sessions.find(item => item.id === 'session-1').draft, 'Unsent recovery');
  workspace.destroy();
});

test('orphan reconciliation failed CAS leaves original associations and selected session untouched', async () => {
  const app = harness({ loaded: orphanedProjectSnapshot(), projectScoped: true }); const workspace = await app.mounting;
  workspace.setKnownProjects([]); let writes = 0; app.setSaveError(() => ++writes === 2);
  assert.equal(await workspace.selectProject(null), false);
  assert.equal(workspace.getCurrentSession().id, 'session-1');
  assert.equal(workspace.getCurrentSession().projectId, 'removed');
  assert.equal(workspace.getCurrentSession().draft, 'Unsent recovery');
  assert.equal(app.writes.at(-1).sessions[0].projectId, 'removed');
  assert.match(find(app.host, 'save-status').textContent, /尚未保存/);
  workspace.destroy();
});


test('temporary workspace exposes its mode without permitting project changes or association', async () => {
  const normal = harness(); const saved = await normal.mounting;
  assert.equal(saved.isTemporary(), false); saved.destroy();
  const app = harness({ loadError: true, projectScoped: true }); await tick();
  find(app.host, 'temporary').fire('click');
  const workspace = await app.mounting;
  assert.equal(workspace.isTemporary(), true);
  workspace.setKnownProjects(['a']);
  assert.equal(await workspace.selectProject('a'), false);
  assert.equal(await workspace.associateCurrentSession('a'), false);
  assert.equal(workspace.getCurrentSession().projectId ?? null, null);
  workspace.openData();
  await assert.rejects(app.dataDialogs.at(-1).prepare(), /临时模式不能导入/);
  assert.equal(app.writes.length, 0);
  workspace.destroy();
});

test('data settings panel is lazy, stable and owned by the workspace lifetime', async () => {
  const app = harness(), workspace = await app.mounting;
  assert.equal(app.dataPanels.length, 0);
  const panel = workspace.getDataSettingsPanel();
  assert.equal(workspace.getDataSettingsPanel(), panel);
  assert.equal(app.dataPanels.length, 1); assert.equal(app.dataDialogs.length, 0);
  assert.equal(panel.element.tag, 'section');
  const mounts = app.hooks.length;
  panel.open(); panel.close(); panel.open();
  assert.equal(app.dataPanels[0].opens, 2); assert.equal(app.dataPanels[0].closes, 1);
  assert.equal(app.hooks.length, mounts);
  workspace.openData();
  assert.equal(app.dataPanels[0].closes, 2); assert.equal(app.dataDialogs.length, 1);
  workspace.destroy();
  assert.equal(app.dataPanels[0].destroyed, true);
  assert.equal(app.dataPanels[0].options.isDisposed(), true);
  panel.open(); assert.equal(app.dataPanels[0].opens, 2);
});

test('embedded data transaction flushes the live draft and guards the same workspace mutation', async () => {
  const app = harness({ projectScoped: true }), workspace = await app.mounting;
  workspace.setKnownProjects(['a']); await workspace.selectProject('a');
  const panel = workspace.getDataSettingsPanel(), options = app.dataPanels[0].options;
  app.args.input.disabled = false; app.args.sendButton.disabled = true;
  app.args.input.value = 'Draft changed in the current conversation';
  options.onBusyChange(true);
  assert.equal(panel.canClose(), false); assert.equal(app.args.input.disabled, true);
  assert.equal(workspace.createSession(), undefined);
  panel.open(); assert.equal(app.dataPanels[0].opens, 0);
  const stops = app.lifecycle.filter(item => item === 'stop').length;
  await options.prepare();
  assert.equal(app.lifecycle.filter(item => item === 'stop').length, stops + 1);
  assert.equal(app.writes.at(-1).sessions.find(item => item.id === workspace.getCurrentSession().id).draft, app.args.input.value);
  const snapshot = JSON.parse(JSON.stringify(options.capture()));
  snapshot.sessions.push({ id: 'session-99', projectId: 'foreign', title: 'Imported', draft: 'Imported draft', messages: [] });
  snapshot.sessionSequence = 99;
  await options.commit(snapshot); options.onBusyChange(false);
  assert.equal(panel.canClose(), true); assert.equal(app.args.input.disabled, false); assert.equal(app.args.sendButton.disabled, true);
  const imported = app.writes.at(-1).sessions.find(item => item.id === 'session-99');
  assert.equal(imported.projectId, null); assert.equal(imported.draft, 'Imported draft');
  assert.equal(workspace.getCurrentSession().projectId, 'a');
  assert.equal(app.args.input.value, 'Draft changed in the current conversation');
  workspace.destroy();
});

test('embedded data rejects missing registry and detects a persisted import whose UI apply failed', async () => {
  let navigations = 0;
  const app = harness({ projectScoped: true, onOpenDataSettings: () => { navigations++; } }), workspace = await app.mounting;
  workspace.getDataSettingsPanel(); const options = app.dataPanels[0].options;
  await assert.rejects(options.prepare(), error => error.code === 'projects-unavailable');
  await assert.rejects(options.commit(options.capture()), error => error.code === 'projects-unavailable');
  workspace.setKnownProjects([]); await options.prepare();
  assert.equal(options.isReloadRequired(), false);
  const snapshot = JSON.parse(JSON.stringify(options.capture()));
  workspace.conversation.replaceMessages = () => { throw new Error('Conversation UI failed'); };
  await assert.rejects(options.commit(snapshot), error => error.code === 'apply-failed');
  assert.equal(options.isReloadRequired(), true);
  assert.throws(options.capture, error => error.code === 'apply-failed');
  await assert.rejects(options.prepare(), error => error.code === 'apply-failed');
  workspace.openData(); assert.equal(navigations, 0, 'persisted but unapplied import cannot navigate into another import surface');
  workspace.destroy();
});

test('history data navigation uses the host route without replacing the stable data panel or mutating sessions', async () => {
  const anchors = [], app = harness({ onOpenDataSettings: anchor => anchors.push(anchor) });
  const workspace = await app.mounting; await workspace.flush();
  const panel = workspace.getDataSettingsPanel(), anchor = node(app.doc, 'button');
  const writes = app.writes.length, lifecycle = [...app.lifecycle];
  workspace.openHistory(anchor, 'archived');
  const history = app.doc.body.children.find(child => child.dataset.kind === 'history');
  find(history, 'data').click(); await tick();
  assert.equal(history.open, false); assert.equal(anchors[0], anchor);
  assert.equal(app.dataDialogs.length, 0); assert.equal(workspace.getDataSettingsPanel(), panel);
  assert.equal(app.dataPanels[0].closes, 0, 'host owns embedded panel lifecycle');
  assert.equal(app.writes.length, writes); assert.deepEqual(app.lifecycle, lifecycle);
  workspace.destroy(); workspace.openData(anchor); assert.equal(anchors.length, 1);
});

test('data navigation cannot close history or escape a pending import transaction', async () => {
  const anchors = [], app = harness({ onOpenDataSettings: anchor => anchors.push(anchor) });
  const workspace = await app.mounting; workspace.getDataSettingsPanel();
  workspace.openHistory();
  const history = app.doc.body.children.find(child => child.dataset.kind === 'history');
  const options = app.dataPanels[0].options; options.onBusyChange(true);
  find(history, 'data').click(); workspace.openData();
  assert.equal(history.open, true); assert.equal(anchors.length, 0); assert.equal(app.dataDialogs.length, 0);
  options.onBusyChange(false); app.dataPanels[0].canClose = () => false;
  find(history, 'data').click(); assert.equal(history.open, true); assert.equal(anchors.length, 0);
  app.dataPanels[0].canClose = () => true;
  workspace.openData(); assert.equal(anchors.length, 1);
  workspace.destroy();
});

test('standalone history data entry retains the existing backup dialog fallback', async () => {
  const app = harness(), workspace = await app.mounting, anchor = node(app.doc, 'button');
  workspace.openHistory(anchor);
  find(app.doc.body.children.find(child => child.dataset.kind === 'history'), 'data').click();
  await tick(); assert.equal(app.dataDialogs.length, 1); assert.equal(app.dataDialogs[0].trigger, anchor);
  workspace.destroy();
});
