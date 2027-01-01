// @ts-check
/* global navigator, window */
import { fitChatHistory } from './chat-context.js';
import { AGENT_TOOL_NAME, validateAgentInput, validateAgentResult } from './agent-contract.js';
import { createMessage, showWriting, updateMessageText, updateMessageState, updateGuideFilter, getGuideViewState, restoreGuideViewState } from './components/message.js';
import { renderMessageText } from './components/message-markdown.js';
import { createStreamReveal } from './components/stream-reveal.js';
import { getReviewPresentation, getProjectToolPresentation, replyPhase, getRunAnnouncement, getRunPresentation, formatTraceLabel } from './components/presentation.js';
import { createIcon } from './components/icons.js';
import { GUIDE_SUBJECTS, validateGuideInput, validateGuideResult } from './guide-contract.js';
import { createGuideArtifact } from './guide-artifact.js';
import { createArtifactDownloader } from './artifact-download.js';
import { SUPPORTED_CHAT_PROVIDERS } from './chat-transport.js';
import { CONVERSATION_STATES, copyLive, createConversationController, createDemoPlan, isConversationActive, normalizePlan } from './conversation-controller.js';

export { CONVERSATION_STATES, createConversationController, createDemoPlan };

/** @typedef {import('./session-store.js').SessionSnapshot['sessions'][number]} StoredSession */
/** @typedef {import('./components/message.js').RenderMessage} RenderMessage */
/** @typedef {ReturnType<typeof createConversationController>} Controller */
/** @typedef {import('./conversation-controller.js').LiveRequest} LiveRequest */
/** @typedef {import('./conversation-controller.js').ConversationControllerOptions} ControllerOptions */
/** @typedef {import('./conversation-controller.js').ConversationState} ConversationState */
/** @typedef {import('./conversation-controller.js').DemoPlanInput} DemoPlanInput */
/** @typedef {import('./guide-contract.js').GuideInput} GuideInput */
/** @typedef {import('./agent-contract.js').AgentResult} AgentResult */
/** @typedef {Omit<RenderMessage, 'live'> & { live?: LiveRequest | null; sourceUserId?: string | null }} ConversationMessage */
/** @typedef {Required<NonNullable<StoredSession['modelSelection']>>} ModelSelection */
/** @typedef {{ providerId: string; model: string; label?: string }} ModelSelectionInput */
/** @typedef {Pick<StoredSession, 'references' | 'pendingScenario'>} DraftContext */
/** @typedef {NonNullable<StoredSession['edit']>} DraftEdit */
/** @typedef {NonNullable<StoredSession['draftView']>} DraftView */
/** @typedef {NonNullable<StoredSession['viewState']>} ViewState */
/** @typedef {NonNullable<ViewState['messageWindow']>} MessageWindow */
/** @typedef {NonNullable<ViewState['readingAnchor']>} ReadingAnchor */
/** @typedef {Pick<AgentResult, 'runId' | 'kind' | 'projectRevision' | 'contextRevision'>} ArtifactReference */
/** @typedef {'pending' | 'success' | 'error'} CopyState */
/** @typedef {{ source: string; guide: boolean; timer?: import('./conversation-controller.js').TimerHandle; announcement?: number }} CopyJob */
/** @typedef {{ label: string | null; title: string; nodes: ChildNode[]; text: string | null }} CopyDefaults */
/** @typedef {{ width: number; height: number; top: number; anchor?: { node: Element; top: number } }} Viewport */
/** @typedef {{ input?: string; plan?: DemoPlanInput; live?: never; guide?: GuideInput | null; retry?: boolean; sourceUserId?: string; branchNote?: string }} SubmitOptions */
/** @typedef {import('./conversation-controller.js').StartResult | { ok: true } | { ok: false; reason: 'destroyed' | 'model-required' | 'record-only' | 'missing-source' }} SubmitResult */
/** @typedef {HTMLElementEventMap & { 'shipmate:model-select': CustomEvent<{ selection?: ModelSelectionInput | null }>; 'shipmate:guide-request': CustomEvent<{ input: unknown; accepted?: boolean }> }} ConversationEvents */
/**
 * @typedef {Omit<ControllerOptions, 'now'> & {
 *   initialMessages?: readonly ConversationMessage[];
 *   initialScroll?: 'top' | 'bottom';
 *   requireModel?: boolean; recordOnly?: boolean; allowRecords?: boolean;
 *   artifactDownloader?: ReturnType<typeof createArtifactDownloader>;
 *   getSendShortcut?: () => string;
 *   getDraftContext?: () => DraftContext;
 *   setDraftContext?: (context: DraftContext) => void;
 *   onDraftChange?: () => void;
 *   onModelSelectionChange?: (selection: ModelSelection | null) => void;
 *   onModelRequired?: () => void;
 *   onMessagesChange?: (messages: ConversationMessage[]) => void;
 *   onCopy?: (message: ConversationMessage, ok: boolean) => void;
 *   onEdit?: (message: ConversationMessage) => void;
 *   onOpenArtifact?: (artifactId: string, expected: ArtifactReference, trigger: HTMLElement) => Promise<void> | void;
 * }} ConversationOptions
 */

let messageSequence = 0;
const MESSAGES_PER_PAGE = 80;
const fallbackMessagePrefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** @param {ConversationMessage['role']} role */
function nextMessageId(role) {
  const id = globalThis.crypto?.randomUUID?.() || `${fallbackMessagePrefix}-${++messageSequence}`;
  return `${role}-${id}`;
}

/** @param {string} text */
async function copyText(text) {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** @param {unknown} value @returns {value is GuideInput} */
const isGuideInput = value => validateGuideInput(value).ok;
/** @param {unknown} value @returns {value is AgentResult} */
const isAgentResult = value => validateAgentResult(value).ok;

// User Timing is opt-in for this document. Retain one numeric summary, never a message or run ID.
/** @param {Performance | undefined} clock @param {(() => number | undefined) | undefined} revision */
function measureRender(clock, revision) {
  if (!clock?.getEntriesByName?.('weapp-shipmate.agent.observe', 'mark').length) return;
  const start = clock.now(), initial = revision?.();
  let chunks = 0, batches = 0, queued = 0, maxQueueMs = 0, renderMs = 0, maxRenderMs = 0;
  let hasText = false;
  /** @type {number | null} */
  let firstTextMs = null;
  return {
    /** @param {boolean} first @param {boolean} writing */
    chunk(first, writing) {
      chunks++;
      if (first) queued = clock.now();
      hasText ||= writing;
    },
    begin: () => clock.now(),
    remounted() {
      if (hasText) firstTextMs ??= clock.now() - start;
    },
    /** @param {number} at */
    rendered(at) {
      const end = clock.now();
      batches++;
      if (hasText) firstTextMs ??= end - start;
      maxQueueMs = Math.max(maxQueueMs, at - queued);
      renderMs += end - at;
      maxRenderMs = Math.max(maxRenderMs, end - at);
    },
    /** @param {'complete' | 'stopped' | 'error'} state */
    finish(state) {
      const name = 'weapp-shipmate.agent.render', last = revision?.();
      const workspaceWrites = initial == null || last == null ? null : last - initial;
      clock.clearMeasures(name);
      clock.measure(name, { start, detail: { state, chunks, batches, firstTextMs, maxQueueMs, renderMs, maxRenderMs, workspaceWrites } });
    },
  };
}

/**
 * @param {ConversationOptions & {
 *   input: HTMLTextAreaElement; sendButton: HTMLButtonElement; scroll: HTMLElement;
 *   list: HTMLElement; status: HTMLElement; jumpButton: HTMLElement;
 *   deferInitialRender?: boolean; onStreamMessage?: (message: ConversationMessage, pendingFrame: boolean) => void;
 *   onStreamFrame?: () => void;
 *   getSaveRevision?: () => number | undefined;
 * }} options
 */
export function mountConversation(options) {
  const { input, sendButton, scroll, list, status, jumpButton } = options;
  if (!input || !sendButton || !scroll || !list || !status || !jumpButton) {
    throw new Error('mountConversation requires input, sendButton, scroll, list, status, and jumpButton.');
  }
  const documentRef = list.ownerDocument;
  const view = documentRef.defaultView;
  const reveal = createStreamReveal(documentRef);
  const jumpLabel = documentRef.createElement('span');
  jumpLabel.textContent = '回到最新';
  jumpButton.replaceChildren(jumpLabel, createIcon(documentRef, 'arrow-down'));
  jumpButton.setAttribute('aria-label', '回到最新消息');
  jumpButton.title = '回到最新消息';
  let messages = (options.initialMessages || []).map((message) => ({ ...message }));
  let messageWindow = initialMessageWindow();
  /** @type {ViewState | null | undefined} */
  let savedMessageView = null;
  /** @type {ViewState | null} */
  let pendingLegacyView = null;
  const earlierPage = pageButton('上一页消息', 'earlier-messages');
  const laterPage = pageButton('下一页消息', 'later-messages');
  let composing = false;
  let sendBlocked = false;
  let followLatest = true;
  let readingDetails = false;
  /** @type {ReadingAnchor | null} */
  let readingAnchor = null;
  /** @type {string | null} */
  let activeAssistantId = null;
  let writing = false;
  /** @type {ReturnType<typeof measureRender>} */
  let measurement;
  /** @type {Set<number>} */
  const dirtyTextParts = new Set();
  /** @type {import('./components/message-markdown.js').InlineCache | undefined} */
  let streamInlines;
  /** @type {number | null} */
  let streamFrame = null;
  /** @type {string | null} */
  let activeSourceUserId = null;
  /** @type {import('./conversation-controller.js').RunResult | null} */
  let lastPlan = null;
  /** @type {DraftEdit | null} */
  let pendingEdit = null;
  let viewEpoch = 0;
  let destroyed = false;
  /** @type {ModelSelection | null} */
  let modelSelection = null;
  const composer = /** @type {HTMLElement | null} */ (input.closest('.composer'));
  if (composer) composer.dataset.liveChat = 'true';
  /** @type {Viewport | null} */
  let viewport = null;
  let announcementVersion = 0;
  /** @type {Map<string, CopyState>} */
  const copyStates = new Map();
  /** @type {Map<string, CopyJob>} */
  const copyJobs = new Map();
  /** @type {WeakMap<HTMLButtonElement, CopyDefaults>} */
  const copyDefaults = new WeakMap();
  const feedbackClock = documentRef.defaultView || globalThis;
  /** @param {HTMLElement} detail */
  const autoOpened = detail => detail.dataset.live === 'true' && !detail.dataset.progress;

  // The list contains mounted articles and the available paging controls.
  const messageArticles = () => [.../** @type {HTMLCollectionOf<HTMLElement>} */ (list.children)]
    .filter(node => node !== earlierPage && node !== laterPage);
  /** @param {string} messageId */
  const findArticle = messageId => messageArticles().find(node => node.dataset.messageId === messageId);
  /** @param {HTMLElement} container */
  const actionControls = container => /** @type {NodeListOf<HTMLButtonElement>} */ (container.querySelectorAll('[data-action]'));

  /** @param {string} key */
  function resetCopy(key) {
    const job = copyJobs.get(key);
    if (job?.timer !== undefined) feedbackClock.clearTimeout(job.timer);
    if (job?.announcement === announcementVersion) announce('');
    copyJobs.delete(key);
    copyStates.delete(key);
    for (const control of actionControls(list)) {
      if (copyKey(control) !== key) continue;
      const original = copyDefaults.get(control);
      if (!original) continue;
      delete control.dataset.copyState;
      control.removeAttribute('aria-busy');
      if (original.label === null) control.removeAttribute('aria-label');
      else control.setAttribute('aria-label', original.label);
      control.title = original.title;
      if (original.nodes.length) control.replaceChildren(...original.nodes);
      else control.textContent = original.text;
      copyDefaults.delete(control);
    }
  }

  function clearCopyFeedback() {
    for (const key of copyJobs.keys()) resetCopy(key);
    copyStates.clear();
  }

  function invalidateChangedCopies() {
    if (!copyJobs.size) return;
    for (const control of actionControls(list)) {
      const key = copyKey(control);
      const job = copyJobs.get(key);
      if (!job || job.guide || copyStates.get(key) === 'error') continue;
      const source = control.dataset.action === 'copy-code'
        ? control.closest('.markdown-code')?.querySelector('code')?.textContent
        : messages.find(message => message.id === control.dataset.messageId)?.text;
      if (source !== job.source) resetCopy(key);
    }
  }
  /** @type {WeakMap<Element, unknown>} */
  const guideCardResults = new WeakMap();
  /** @type {WeakSet<HTMLInputElement>} */
  const guideComposing = new WeakSet();
  const artifactDownloader = options.artifactDownloader || createArtifactDownloader({ documentRef });
  const hint = composer?.querySelector('.agent-composer__hint');
  const editBar = /** @type {HTMLElement | null | undefined} */ (composer?.querySelector('.agent-composer__edit'));
  /** @param {DraftContext} [context] @returns {DraftContext} */
  const copyContext = context => ({ pendingScenario: 'normal', ...context, references: [...(context?.references || [])] });
  const cancelEditButton = editBar?.querySelector('.agent-composer__cancel-edit');
  const editAnnouncement = '正在编辑较早消息；发送后会保留原版本。';

  /** @param {string} text */
  function announce(text, kind = 'action') {
    status.textContent = text;
    status.dataset.announcement = kind;
    return ++announcementVersion;
  }

  /** @param {ModelSelectionInput | null} selection */
  function setModelSelection(selection) {
    if (destroyed || isConversationActive(controller.getSnapshot().state)) {
      announce('请先停止当前回复，再切换模型。');
      return false;
    }
    if (selection && (!Object.hasOwn(SUPPORTED_CHAT_PROVIDERS, selection.providerId) || typeof selection.model !== 'string' || !selection.model.trim())) return false;
    modelSelection = selection ? { providerId: /** @type {ModelSelection['providerId']} */ (selection.providerId), model: selection.model, label: String(selection.label || selection.model) } : null;
    if (composer) {
      composer.dataset.modelProvider = modelSelection?.providerId || '';
      composer.dataset.modelId = modelSelection?.model || '';
      composer.dataset.modelLabel = modelSelection?.label || '';
      const button = composer.querySelector('.agent-composer__model');
      const label = button?.querySelector('.agent-composer__provider');
      if (label) label.textContent = modelSelection?.label || (options.requireModel ? '选择模型' : '本地演示');
      button?.setAttribute('aria-label', `选择模型，当前：${modelSelection?.label || (options.requireModel ? '选择模型' : '本地演示')}`);
      const permission = composer.querySelector('.agent-composer__permission span');
      if (permission) permission.textContent = modelSelection ? '真实文本对话' : (options.requireModel ? '连接模型后开始' : '只读演示');
    }
    updateControls(controller.getSnapshot().state);
    if (modelSelection && status.dataset.announcement === 'model-required') announce('');
    options.onModelSelectionChange?.(modelSelection ? { ...modelSelection } : null);
    return true;
  }

  /** @param {CustomEvent<{ selection?: ModelSelectionInput | null }>} event */
  function onModelSelect(event) { setModelSelection(event.detail?.selection || null); }
  /** @param {unknown} guide */
  function runGuide(guide) {
    if (!isGuideInput(guide)) return { ok: false, reason: /** @type {const} */ ('invalid-guide') };
    return submit({ input: `生成${GUIDE_SUBJECTS[guide.subject]}上线清单（敏感信息：${guide.sensitive ? '是' : '否'}；服务器域名：${guide.domain ? '是' : '否'}）`, guide });
  }
  /** @param {CustomEvent<{ input: unknown; accepted?: boolean }>} event */
  function onGuideRequest(event) {
    if (!event.detail || event.detail.accepted) return;
    const result = runGuide(event.detail.input);
    event.detail.accepted = result.ok;
    if (!result.ok && !(sendBlocked && result.reason === 'busy')) announce(result.reason === 'busy' ? '请先停止当前回复，再生成上线清单。' : '清单参数无效，请检查后重试。');
  }

  /** @param {string} label @param {string} action */
  function pageButton(label, action) {
    const button = documentRef.createElement('button');
    button.type = 'button';
    button.className = 'conversation-history-page';
    button.dataset.action = action;
    button.textContent = label;
    return button;
  }

  function latestMessageWindow() {
    return { start: Math.max(0, messages.length - MESSAGES_PER_PAGE), end: messages.length };
  }

  /** @param {ViewState | null} [saved] @returns {MessageWindow | null} */
  function savedMessageWindow(saved) {
    const previous = saved?.messageWindow;
    return previous && previous.start < previous.end && previous.end <= messages.length
      ? { start: previous.start, end: Math.min(previous.end, previous.start + MESSAGES_PER_PAGE) }
      : null;
  }

  /** @param {ViewState | null} [saved] */
  function initialMessageWindow(saved) {
    if (saved ? saved.followLatest : options.initialScroll === 'bottom') return latestMessageWindow();
    return savedMessageWindow(saved) ?? { start: 0, end: Math.min(messages.length, MESSAGES_PER_PAGE) };
  }

  function isNearBottom(collapsingHeight = 0) {
    return messageWindow.end === messages.length && scroll.scrollHeight - collapsingHeight - scroll.scrollTop - scroll.clientHeight < 88;
  }

  /** @param {boolean} hidden */
  function setJumpHidden(hidden) {
    // Avoid invalidating styles immediately before measuring the viewport.
    if (jumpButton.hidden !== hidden) jumpButton.hidden = hidden;
  }

  function rememberViewport() {
    let anchor;
    if (!followLatest || readingDetails) {
      const top = scroll.getBoundingClientRect().top;
      anchor = [...list.children].find(node => node.getBoundingClientRect().bottom > top);
    }
    viewport = { width: scroll.clientWidth, height: scroll.clientHeight, top: scroll.scrollTop,
      anchor: anchor && { node: anchor, top: anchor.getBoundingClientRect().top } };
  }

  function viewportResized() {
    return viewport && (viewport.width !== scroll.clientWidth || viewport.height !== scroll.clientHeight);
  }

  function compensateViewportResize() {
    if (!viewport || !viewportResized()) return;
    // A real upward scroll can arrive before the resize notification. Only a
    // browser clamp to the new scroll range is considered a layout movement.
    const clampedTop = Math.min(viewport.top, Math.max(0, scroll.scrollHeight - scroll.clientHeight));
    const movedUp = scroll.scrollTop < clampedTop - 1;
    if (movedUp) followLatest = false;
    if (!movedUp && !followLatest && viewport.width !== scroll.clientWidth && viewport.anchor?.node.parentElement === list) {
      scroll.scrollTop += viewport.anchor.node.getBoundingClientRect().top - viewport.anchor.top;
    }
  }

  function settleViewportResize() {
    // Wait for the visible composer height before resolving a legacy offset.
    if (pendingLegacyView) return true;
    if (!viewportResized()) return false;
    // A workspace page hides the conversation. Its zero-sized box is not a reflow.
    if (!scroll.clientWidth && !scroll.clientHeight) return true;
    settleScroll();
    return true;
  }

  function captureReadingAnchor() {
    const anchor = readingAnchor;
    if (!readingDetails || !anchor) return null;
    const article = findArticle(anchor.messageId);
    const detail = anchor.readingKey
      ? [...(/** @type {NodeListOf<HTMLElement> | undefined} */ (article?.querySelectorAll('[data-reading-key]')) || [])].find(node => node.dataset.readingKey === anchor.readingKey)
      : [...(/** @type {NodeListOf<HTMLElement> | undefined} */ (article?.querySelectorAll('[data-component]')) || [])].find(node => node.dataset.component === anchor.component);
    return detail ? { detail, top: detail.getBoundingClientRect().top } : null;
  }

  /** @param {ReturnType<typeof captureReadingAnchor>} previous */
  function restoreReadingAnchor(previous) {
    if (!previous) return;
    const current = captureReadingAnchor();
    if (current) scroll.scrollTop += current.top - previous.top;
  }

  function emitMessages() {
    options.onMessagesChange?.(messages.map((message) => ({ ...message })));
  }

  /** @param {ConversationMessage} message */
  function sourceUserMessage(message) {
    // Legacy records have no source ID. Explicit IDs must never fall back to a different question.
    if (Object.hasOwn(message, 'sourceUserId')) {
      return messages.find(item => item.role === 'user' && item.id === message.sourceUserId);
    }
    for (let index = messages.indexOf(message) - 1; index >= 0; index--) {
      if (messages[index].role === 'user') return messages[index];
    }
    return undefined;
  }

  /** @param {ConversationMessage} message @param {Map<number, HTMLElement>} [partNodes] */
  function renderMessage(message, partNodes) {
    const source = !options.recordOnly && message.role === 'assistant' ? sourceUserMessage(message) : undefined;
    const article = createMessage(documentRef, message, {
      canRegenerate: Boolean(source), partNodes, writing: message.id === activeAssistantId ? writing : undefined,
    });
    const guideCard = article.querySelector('[data-component="guide-result"]');
    if (guideCard) guideCardResults.set(guideCard, message.structuredResult);
    for (const control of actionControls(article)) {
      if (message.role === 'assistant' && message.guide && ['copy', 'copy-guide'].includes(control.dataset.action ?? '')) control.dataset.copyGuide = 'true';
      if (control.dataset.action === 'retry' || control.dataset.action === 'regenerate') {
        const label = source?.guide ? '使用原参数重新生成上线清单' : source?.live ? `使用原模型 ${source.live.label || source.live.model} ${control.dataset.action === 'retry' ? '重试' : '重新生成'}` : '重新运行本地演示';
        control.setAttribute('aria-label', label);
        control.title = label;
      }
      const state = copyStates.get(copyKey(control));
      if (state) showCopyState(control, state);
    }
    return article;
  }

  /** @param {HTMLButtonElement} control */
  function copyKey(control) {
    return JSON.stringify([control.dataset.messageId, control.dataset.action, control.dataset.blockKey || '']);
  }

  /** @param {HTMLButtonElement} control @param {CopyState} state */
  function showCopyState(control, state) {
    if (!copyDefaults.has(control)) copyDefaults.set(control, {
      label: control.getAttribute('aria-label'), title: control.title,
      nodes: [...(control.childNodes || control.children)], text: control.textContent,
    });
    const label = control.dataset.copyGuide === 'true'
      ? { pending: '正在复制完整清单', success: '已复制完整清单', error: '清单复制失败，重试' }[state]
      : { pending: '复制中', success: '已复制', error: '复制失败，重试' }[state];
    control.dataset.copyState = state;
    control.setAttribute('aria-label', label);
    control.setAttribute('aria-busy', String(state === 'pending'));
    control.title = state === 'error' ? '复制失败，可重试或手动选择文本' : label;
    const feedback = documentRef.createElement('span');
    feedback.className = 'message-action__feedback';
    feedback.textContent = label;
    control.replaceChildren(createIcon(documentRef, { pending: 'copy', success: 'check', error: 'circle-alert' }[state], 'message-action__icon'), feedback);
  }

  /** @param {HTMLButtonElement} control @param {ConversationMessage} message */
  async function copyFromControl(control, message) {
    const key = copyKey(control);
    if (copyStates.get(key) === 'pending') return;
    const isCode = control.dataset.action === 'copy-code';
    const isGuide = control.dataset.action === 'copy-guide' || (!isCode && message.role === 'assistant' && Boolean(message.guide));
    const artifact = isGuide ? guideArtifact(message, 'markdown') : null;
    if (isGuide && !artifact) return;
    if (isGuide) control.dataset.copyGuide = 'true';
    const source = isGuide && artifact ? artifact.text : isCode ? control.closest('.markdown-code')?.querySelector('code')?.textContent : message.text;
    if (typeof source !== 'string') return;
    const epoch = viewEpoch;
    resetCopy(key);
    /** @type {CopyJob} */
    const job = { source, guide: isGuide };
    copyJobs.set(key, job);
    copyStates.set(key, 'pending');
    showCopyState(control, 'pending');
    const ok = await copyText(source);
    if (epoch !== viewEpoch || copyJobs.get(key) !== job) return;
    // Code copy compares against rendered text, which may still have a frame queued.
    if (isCode && message.id === activeAssistantId && dirtyTextParts.size) drawStreamText(message);
    else invalidateChangedCopies();
    if (copyJobs.get(key) !== job) return;
    const state = ok ? 'success' : 'error';
    copyStates.set(key, state);
    const currentControl = [...actionControls(list)].find(item => copyKey(item) === key);
    if (currentControl) showCopyState(currentControl, state);
    if (ok) {
      job.timer = feedbackClock.setTimeout(() => {
        if (epoch === viewEpoch && copyJobs.get(key) === job) resetCopy(key);
      }, 2500);
      if (typeof job.timer === 'object') (/** @type {{ unref?: () => void }} */ (job.timer)).unref?.();
    }
    const announcement = announce(ok ? (isGuide ? '已复制完整清单，包含全部条目。' : isCode ? '已复制代码。' : '已复制消息。') : '当前环境无法复制，请重试或手动选择文本。');
    if (ok) job.announcement = announcement;
    if (!isCode) options.onCopy?.(message, ok);
  }

  /** @param {ConversationMessage} message @param {'markdown' | 'json'} format */
  function guideArtifact(message, format) {
    if (message.role !== 'assistant' || message.status !== 'complete' || !validateGuideInput(message.guide).ok || !validateGuideResult(message.structuredResult).ok) {
      announce('仅能导出已完成且有效的上线清单。');
      return null;
    }
    try { return createGuideArtifact(message.guide, message.structuredResult, format, { provenance: message.provenance }); }
    catch { announce('清单导出失败，请重试。'); return null; }
  }

  /** @param {ConversationMessage} message @param {'markdown' | 'json'} format */
  function downloadGuide(message, format) {
    const artifact = guideArtifact(message, format);
    if (!artifact) return;
    let started = false;
    try { started = artifactDownloader.download(artifact); } catch { /* Report a recoverable browser failure. */ }
    announce(started ? '已发起完整清单下载，请在浏览器下载列表中查看。' : '无法发起下载，请重试或复制完整清单。');
  }

  function mountMessageWindow(nodes = messages.slice(messageWindow.start, messageWindow.end).map(message => renderMessage(message))) {
    if (messageWindow.start > 0) nodes.unshift(earlierPage);
    if (messageWindow.end < messages.length) nodes.push(laterPage);
    list.replaceChildren(...nodes);
  }

  function render({ forceBottom = false } = {}) {
    const shouldFollow = forceBottom || (!readingDetails && (followLatest || isNearBottom()));
    if (forceBottom) readingDetails = false;
    mountMessageWindow();
    if (shouldFollow) {
      scroll.scrollTop = messages.length ? scroll.scrollHeight : 0;
      followLatest = true;
      setJumpHidden(true);
    } else {
      setJumpHidden(!messages.length);
    }
    rememberViewport();
  }

  function settleScroll(forceBottom = false) {
    compensateViewportResize();
    if (forceBottom) readingDetails = false;
    if (forceBottom || (followLatest && !readingDetails)) {
      scroll.scrollTop = messages.length ? scroll.scrollHeight : 0;
      followLatest = true;
      setJumpHidden(true);
    } else {
      setJumpHidden(!messages.length);
    }
    rememberViewport();
  }

  function appendLatestMessage(forceBottom = false) {
    const message = messages.at(-1);
    if (!message) return;
    const mountedCount = messageWindow.end - messageWindow.start;
    if (messageWindow.end < messages.length - 1 || mountedCount > MESSAGES_PER_PAGE) {
      showMessagePage(latestMessageWindow());
      settleScroll(forceBottom);
      return findArticle(message.id);
    }
    if (mountedCount === MESSAGES_PER_PAGE) {
      const oldest = messageArticles()[0];
      savedMessageView = collectMessageViewState([oldest]);
      if (messageWindow.start === 0) list.insertBefore(earlierPage, oldest);
      if (oldest.contains(documentRef.activeElement)) input.focus({ preventScroll: true });
      oldest.remove();
      messageWindow.start++;
    }
    messageWindow.end = messages.length;
    const article = renderMessage(message);
    list.append(article);
    settleScroll(forceBottom);
    return article;
  }

  /** @param {MessageWindow} range */
  function showMessagePage(range) {
    const saved = getViewState();
    pendingLegacyView = null;
    cancelStreamFrame();
    clearCopyFeedback();
    messageWindow = range;
    render();
    if (measurement && range.end === messages.length) measurement.remounted();
    restoreMessageViewState(saved);
  }

  /** @param {string} messageId */
  function focusMessage(messageId) {
    if (destroyed) return false;
    const index = messages.findIndex(message => message.id === messageId);
    if (index < 0) return false;
    if (index < messageWindow.start || index >= messageWindow.end) {
      const start = Math.floor(index / MESSAGES_PER_PAGE) * MESSAGES_PER_PAGE;
      showMessagePage({ start, end: Math.min(messages.length, start + MESSAGES_PER_PAGE) });
    }
    const article = findArticle(messageId);
    if (!article) return false;
    pendingLegacyView = null;
    const top = scroll.scrollTop + article.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 16;
    readingDetails = false;
    readingAnchor = null;
    scroll.scrollTop = Math.max(0, top);
    followLatest = isNearBottom();
    setJumpHidden(followLatest);
    rememberViewport();
    article.tabIndex = -1;
    article.focus({ preventScroll: true });
    return true;
  }

  /** @param {boolean} earlier */
  function turnMessagePage(earlier) {
    const { start, end } = messageWindow;
    const range = earlier
      ? { start: Math.max(0, start - MESSAGES_PER_PAGE), end: start }
      : { start: end, end: Math.min(messages.length, end + MESSAGES_PER_PAGE) };
    if (range.start === range.end) return;
    showMessagePage(range);
    focusMessage(messages[earlier ? range.end - 1 : range.start].id);
  }

  function cancelStreamFrame() {
    reveal?.clear();
    const frame = streamFrame;
    streamFrame = null;
    dirtyTextParts.clear();
    streamInlines = undefined;
    if (frame !== null) {
      view?.cancelAnimationFrame?.(frame);
      options.onStreamFrame?.();
    }
  }

  // A queued frame may predate the reader's click. Use the clock at paint time.
  /** @param {HTMLElement} trace @param {import('./conversation-controller.js').RunSnapshot} [timing] */
  function syncDuration(trace, timing = controller.getSnapshot()) {
    const label = trace.querySelector('.run-trace__label');
    const value = formatTraceLabel(timing, Boolean(timing.live));
    if (label && label.textContent !== value) label.textContent = value;
  }

  /** @param {ConversationMessage} message */
  function drawStreamText(message) {
    if (!dirtyTextParts.size) return;
    const started = measurement?.begin();
    const anchor = captureReadingAnchor();
    const article = findArticle(message.id);
    const parts = article?.querySelector('.msg__parts');
    if (parts) {
      for (const partIndex of dirtyTextParts) {
        const part = message.parts?.[partIndex];
        if (part?.type !== 'text') continue;
        let text = /** @type {HTMLDivElement | null} */ (parts.querySelector(`[data-part-index="${partIndex}"]`));
        if (!text) {
          text = documentRef.createElement('div');
          text.className = 'msg__text';
          text.dataset.partIndex = String(partIndex);
          text.dataset.messageId = message.id;
          text.dataset.role = message.role;
          parts.append(text);
        }
        streamInlines ??= { entries: [] };
        const revealTail = message.live && followLatest && !readingDetails && part === message.parts?.at(-1)
          ? reveal?.beforePaint(text) : undefined;
        renderMessageText(text, part.text, { stream: streamInlines });
        revealTail?.();
      }
    }
    dirtyTextParts.clear();
    if (article && message.trace) {
      const trace = /** @type {HTMLDetailsElement | null} */ (article.querySelector('.run-trace'));
      if (trace && (trace.open || !trace.dataset.progress)) syncDuration(trace);
      if (writing && trace) showWriting(trace);
    }
    const copy = /** @type {HTMLButtonElement | null | undefined} */ (article?.querySelector('[data-action="copy"]'));
    if (copy && copy.disabled === Boolean(message.text)) copy.disabled = !message.text;
    invalidateChangedCopies();
    restoreReadingAnchor(anchor);
    settleScroll();
    if (parts && started !== undefined) measurement?.rendered(started);
  }

  /** @param {ConversationMessage} message @param {string} [changedToolId] */
  function patchMessage(message, changedToolId) {
    if (message.id === activeAssistantId && !isConversationActive(message.status ?? CONVERSATION_STATES.IDLE)) streamInlines = undefined;
    const pending = message.id === activeAssistantId && streamFrame !== null ? new Set(dirtyTextParts) : null;
    if (!pending && message.id === activeAssistantId) reveal?.clear();
    const started = pending?.size ? measurement?.begin() : undefined;
    if (pending) {
      // Settle any reflow while the article can still anchor the viewport.
      settleViewportResize();
      cancelStreamFrame();
    }
    const article = findArticle(message.id);
    if (!article) return;
    const anchor = captureReadingAnchor();
    const activeElement = /** @type {HTMLElement | null} */ (documentRef.activeElement);
    const focused = activeElement && article.contains(activeElement) ? activeElement : null;
    const focusedControl = /** @type {HTMLButtonElement | null | undefined} */ (focused?.closest('[data-action]'));
    const focusedAction = focusedControl?.dataset.action;
    const focusedDisclosure = focused?.matches('summary')
      ? focused.parentElement?.dataset.component
      : null;
    const focusedLink = focused?.matches('a') ? focused.getAttribute('href') : null;
    const previousResult = /** @type {HTMLElement | null} */ (article.querySelector('.tool-result-json'));
    const focusedResult = focused === previousResult;
    const resultScroll = previousResult ? { top: previousResult.scrollTop, left: previousResult.scrollLeft } : null;
    const readers = /** @type {NodeListOf<HTMLElement>} */ (article.querySelectorAll('[data-reading-key]'));
    const readingPositions = Array.from(readers, node => ({ node, top: node.scrollTop, left: node.scrollLeft }));
    // Removing a retained reader collapses the live Selection, even when its text survives.
    const selection = documentRef.getSelection?.();
    const selected = selection?.rangeCount === 1 && !selection.isCollapsed
      ? { anchor: selection.anchorNode, start: selection.anchorOffset, focus: selection.focusNode, end: selection.focusOffset }
      : null;
    // Keep explicit disclosure choices, excluding the auto-opened local timeline.
    const disclosures = new Map();
    const partNodes = new Map();
    let readingTool = false;
    for (const node of /** @type {NodeListOf<HTMLDetailsElement>} */ (article.querySelectorAll('details[data-component]'))) {
      if (autoOpened(node)) continue;
      disclosures.set(node.dataset.component, node);
      // A later call cannot change a settled result. Keep its links, selection and validated rows.
      const index = Number(node.dataset.partIndex);
      const part = message.parts?.[index];
      if (part?.type === 'tool' && part.tool.kind === 'project' && part.tool.toolCallId !== changedToolId
        && part.tool.state === 'success' && node.dataset.toolState === 'success'
        && node.dataset.component === `project-tool-${part.tool.toolCallId}`) {
        partNodes.set(index, node);
        if (node.open || (focused && node.contains(focused)) || (selected?.anchor && node.contains(selected.anchor))
          || (selected?.focus && node.contains(selected.focus))) readingTool = true;
      }
    }
    // Only a still-queued frame can have changed the Markdown since the last draw.
    for (const node of /** @type {NodeListOf<HTMLDivElement>} */ (article.querySelectorAll('.msg__text'))) {
      const index = Number(node.dataset.partIndex);
      const part = message.parts?.[index];
      if (pending?.has(index) && part?.type === 'text') updateMessageText(node, part.text);
      partNodes.set(index, node);
    }
    const replacement = renderMessage(message, partNodes);
    const previousGuide = article.querySelector('[data-component="guide-result"]');
    const nextGuide = replacement.querySelector('[data-component="guide-result"]');
    if (message.status === 'complete' && previousGuide && nextGuide && guideCardResults.get(previousGuide) === message.structuredResult) nextGuide.replaceWith(previousGuide);
    for (const detail of /** @type {NodeListOf<HTMLDetailsElement>} */ (replacement.querySelectorAll('details[data-component]'))) {
      const previous = disclosures.get(detail.dataset.component);
      // Keep the default auto-open only on the transition into failure.
      if (previous && previous !== detail && !(detail.dataset.toolState === 'fail' && previous.dataset.toolState !== 'fail')) {
        detail.open = previous.open || (readingTool && detail.dataset.component === 'run-trace' && !!detail.querySelector('.agent-steps'));
      }
    }
    article.replaceWith(replacement);
    const nextResult = /** @type {HTMLElement | null} */ (replacement.querySelector('.tool-result-json'));
    if (resultScroll && nextResult) {
      nextResult.scrollTop = resultScroll.top;
      nextResult.scrollLeft = resultScroll.left;
    }
    if (focused) {
      let nextFocus;
      if (replacement.contains(focused)) {
        nextFocus = focused;
      } else if (focusedAction) {
        nextFocus = [...actionControls(replacement)]
          .find(control => control.dataset.action === focusedAction && control.dataset.blockKey === focused.dataset.blockKey && control.dataset.artifactId === focused.dataset.artifactId && !control.disabled);
      } else if (focusedDisclosure) {
        nextFocus = [.../** @type {NodeListOf<HTMLElement>} */ (replacement.querySelectorAll('details[data-component] > summary'))]
          .find(summary => summary.parentElement?.dataset.component === focusedDisclosure);
      } else if (focusedLink) {
        nextFocus = [...replacement.querySelectorAll('a')]
          .find(link => link.getAttribute('href') === focusedLink);
      } else if (focusedResult) {
        nextFocus = nextResult;
      }
      // A removed approval action keeps keyboard position at the updated message.
      if (!nextFocus) {
        replacement.tabIndex = -1;
        nextFocus = replacement;
      }
      nextFocus.focus({ preventScroll: true });
    }
    if (selected?.anchor && selected.focus
      && replacement.contains(selected.anchor) && replacement.contains(selected.focus)
      && selected.start <= (selected.anchor.nodeValue?.length ?? selected.anchor.childNodes.length)
      && selected.end <= (selected.focus.nodeValue?.length ?? selected.focus.childNodes.length)) {
      selection?.setBaseAndExtent(selected.anchor, selected.start, selected.focus, selected.end);
    }
    // WebView2 clears the scroll offsets of retained code and table readers during reparenting.
    for (const { node, top, left } of readingPositions) {
      if (!replacement.contains(node)) continue;
      node.scrollTop = top;
      node.scrollLeft = left;
    }
    invalidateChangedCopies();
    restoreReadingAnchor(anchor);
    settleScroll();
    if (started !== undefined) measurement?.rendered(started);
  }

  /** @param {ConversationState} state */
  function updateHint(state) {
    if (!hint) return;
    const busy = isConversationActive(state), sendKey = options.getSendShortcut?.() === 'mod-enter' ? 'Ctrl / ⌘ + Enter' : 'Enter';
    hint.textContent = busy ? '可继续写草稿，回复完成后发送 · Shift + Enter 换行' : pendingEdit ? `${sendKey} 发送修改 · Esc 取消 · 原版本保留` : `${sendKey} 发送 · Shift + Enter 换行`;
    if (modelSelection) hint.textContent += ` · ${modelSelection.label}`;
    if (busy && assistantMessage()?.guide) hint.textContent = '正在本机生成上线清单 · 不调用模型 · 草稿和模型选择保持不变';
    if (options.recordOnly) hint.textContent = pendingEdit ? `${sendKey} 保存修改 · Esc 取消 · 原版本保留` : `${sendKey} 保存记录 · Shift + Enter 换行 · 不调用模型`;
  }

  /** @param {boolean} busy */
  function updateSendButton(busy) {
    const disabled = input.disabled || (!busy && (sendBlocked || !input.value.trim()));
    if (sendButton.disabled !== disabled) sendButton.disabled = disabled;
  }

  /** @param {ConversationState} state */
  function updateControls(state) {
    const busy = isConversationActive(state);
    if (options.requireModel) {
      const picker = /** @type {HTMLButtonElement | null | undefined} */ (composer?.querySelector('.agent-composer__model'));
      if (picker) picker.disabled = busy;
    }
    updateHint(state);
    const sendLabel = busy ? '停止生成' : options.recordOnly ? (pendingEdit ? '保存修改' : '保存记录') : pendingEdit ? '发送修改' : '发送消息';
    sendButton.dataset.mode = busy ? 'stop' : 'send';
    sendButton.setAttribute('aria-label', sendLabel);
    sendButton.title = sendLabel;
    updateSendButton(busy);
    if (editBar) editBar.hidden = !pendingEdit;
    const controls = /** @type {NodeListOf<HTMLButtonElement>} */ (list.querySelectorAll('[data-action="regenerate"], [data-action="retry"], [data-action="edit"]'));
    controls.forEach(control => { control.disabled = busy; });
    composer?.setAttribute('data-chat-state', state);
    input.closest('.conversation-shell, .center')?.setAttribute('data-chat-state', state);
    status.setAttribute('aria-atomic', 'true');
    const turn = assistantMessage();
    // A model can enter streaming with whitespace, or while a tool is still running.
    if (status.dataset.state !== state && !(state === 'streaming' && turn?.live)) announce(getRunAnnouncement(state, turn), 'run');
    status.dataset.state = state;
  }

  function assistantMessage() {
    if (!activeAssistantId) return undefined;
    const tail = messages.at(-1);
    return tail?.id === activeAssistantId ? tail : messages.find(message => message.id === activeAssistantId);
  }

  /** @param {import('./conversation-controller.js').ConversationEvent} event */
  function handleEvent(event) {
    if (destroyed) return;
    options.onEvent?.(event);
    if (destroyed) return;
    if (event.type === 'run-start') {
      measurement = event.live ? measureRender(view?.performance, options.getSaveRevision) : undefined;
      writing = false;
      lastPlan = event.result;
      activeAssistantId = nextMessageId('assistant');
      messages.push({ id: activeAssistantId, role: 'assistant', sourceUserId: activeSourceUserId, text: '', parts: [], status: event.state, tool: null,
        live: event.live,
        guide: event.guide,
        trace: { runId: event.runId ?? undefined, state: event.state, elapsedMs: event.elapsedMs, ...(event.guide ? { kind: 'guide' } : {}) } });
      emitMessages();
      appendLatestMessage(true);
    }
    const current = assistantMessage();
    if (current?.trace && current.trace.runId === event.runId) {
      current.trace = { runId: event.runId, state: event.state, elapsedMs: event.elapsedMs, ...(event.guide ? { kind: 'guide' } : {}) };
      if (current.tool) current.tool.state = event.toolState;
      // Chunk timing and reply text share a paint. Structural events rebuild the trace below.
      if (event.type === 'state') {
        const trace = /** @type {HTMLDetailsElement | null | undefined} */ (findArticle(current.id)?.querySelector('.run-trace'));
        if (trace) {
          if (trace.open || !trace.dataset.progress) syncDuration(trace, event);
          trace.dataset.state = current.trace.state;
          trace.dataset.tone = getRunPresentation(current.trace.state).tone;
          const live = ['working', 'streaming'].includes(current.trace.state);
          if (!live && autoOpened(trace)) trace.open = false;
          trace.dataset.live = String(live);
        }
      }
    }
    if (current?.parts && event.type === 'agent-tool') {
      const value = event.toolEvent;
      // Argument fragments are private and cannot change a visible step.
      if (value.type === 'tool-input-delta') return;
      let part = current.parts.find(part => part.type === 'tool' && part.tool.toolCallId === value.toolCallId);
      if (!part && ['tool-input-start', 'tool-input-available', 'tool-input-error'].includes(value.type)) {
        part = { type: 'tool', tool: { name: AGENT_TOOL_NAME, kind: 'project', toolCallId: value.toolCallId, state: 'running', label: '项目只读工具' } };
        current.parts.push(part);
      }
      if (part?.type !== 'tool') return;
      if (value.type === 'tool-input-available' && validateAgentInput(value.input).ok) {
        part.tool.parameters = value.input;
        part.tool.label = { check: '检查当前项目', guide: '生成项目上线清单', explain: '查询项目规则' }[value.input.kind];
      }
      if (value.type === 'tool-output-available' && validateAgentResult(value.output).ok) {
        part.tool.state = 'success'; part.result = value.output;
      }
      if (value.type === 'tool-input-error' || value.type === 'tool-output-error') {
        part.tool.state = 'fail'; part.error = { code: 'project_tool_error', message: value.errorText, retryable: false };
      }
      writing = false;
      emitMessages();
      patchMessage(current, value.toolCallId);
      announce(getProjectToolPresentation(part.tool).announcement, 'tool');
    }
    if (current?.parts && event.type === 'tool-start') {
      current.tool = { ...event.tool, state: event.toolState };
      current.parts.push({ type: 'tool', tool: current.tool });
      emitMessages();
      patchMessage(current);
      announce(event.guide ? '正在生成本机上线清单…' : '正在运行本地规则演示…');
    }
    if (current && event.type === 'tool-result') {
      current.structuredResult = event.structuredResult;
      const part = current.parts?.find(part => part.type === 'tool');
      if (part) part.result = event.structuredResult;
      emitMessages();
      patchMessage(current);
      announce(event.guide ? '本机上线清单已生成。' : '工具演示已完成，正在生成说明…');
    }
    if (event.type === 'chunk') {
      const message = current;
      if (message?.parts) {
        if (!writing && /\S/.test(event.chunk)) {
          writing = true;
          // The reader can be on another page, with no mounted trace to update.
          if (message.live && !message.parts.some(item => item.type === 'tool' && item.tool.state === 'running')) {
            announce(`${replyPhase.writing}。`, 'run');
          }
        }
        message.text += event.chunk;
        let part = event.textId ? message.parts.find(part => part.type === 'text' && part.textId === event.textId) : message.parts.at(-1);
        if (!part || part.type !== 'text') {
          part = { type: 'text', text: '', ...(event.textId ? { textId: event.textId } : {}) };
          message.parts.push(part);
        }
        part.text += event.chunk;
        // Keep the message current for persistence, and paint each dirty part once per frame.
        measurement?.chunk(!dirtyTextParts.size, writing);
        dirtyTextParts.add(message.parts.indexOf(part));
        if (!view?.requestAnimationFrame || !isConversationActive(message.status ?? CONVERSATION_STATES.IDLE)) {
          drawStreamText(message);
        } else if (streamFrame === null) {
          const frame = view.requestAnimationFrame(() => {
            if (streamFrame !== frame) return;
            streamFrame = null;
            try { drawStreamText(message); } finally { options.onStreamFrame?.(); }
          });
          streamFrame = frame;
        }
      }
      if (message && message === messages.at(-1) && options.onStreamMessage) options.onStreamMessage({ ...message }, streamFrame !== null);
      else emitMessages();
    }
    if (event.type === 'complete') {
      const message = assistantMessage();
      if (message) {
        for (const previous of messages) {
          if (previous !== message && previous.review?.state === 'pending') {
            previous.review = { ...previous.review, state: 'stale', summary: '已被新方案替代；不能继续审批。' };
            patchMessage(previous);
          }
        }
        message.status = 'complete';
        message.fact = event.result?.fact;
        message.advice = event.result?.advice;
        message.structuredResult = event.result?.structuredResult;
        message.review = event.result?.review ? { ...event.result.review, runId: event.runId ?? undefined } : null;
      }
      emitMessages();
      if (message) patchMessage(message);
    }
    if (event.type === 'stopped') {
      const message = assistantMessage();
      if (message) {
        message.status = 'stopped';
        for (const part of message.parts || []) if (part.type === 'tool' && part.tool.state === 'running') part.tool.state = 'canceled';
      }
      emitMessages();
      if (message) patchMessage(message);
    }
    if (event.type === 'error') {
      const message = assistantMessage();
      if (message) {
        message.status = 'error';
        message.error = event.error;
        // A transport error says nothing about the outcome of an outstanding local call.
        for (const item of message.parts || []) if (item.type === 'tool' && item.tool.kind === 'project' && item.tool.state === 'running') item.tool.state = 'canceled';
        const part = message.parts?.find(part => part.type === 'tool');
        if (part && message.tool?.state === 'fail') part.error = event.error;
      }
      emitMessages();
      if (message) patchMessage(message);
    }
    if (measurement && (event.type === 'complete' || event.type === 'stopped' || event.type === 'error')) {
      measurement.finish(event.type);
      measurement = undefined;
    }
    if (event.type === 'state') {
      if (current) {
        current.status = event.state;
        if (event.error) current.error = event.error;
        const article = findArticle(current.id);
        if (article) updateMessageState(article, current);
      }
      updateControls(event.state);
    }
  }

  const historyNotice = '发送时已省略部分历史，本机保留全文。';
  const controller = createConversationController({
    planFactory: options.planFactory || createDemoPlan,
    onEvent: handleEvent,
    eventTarget: options.eventTarget,
    schedule: options.schedule,
    cancelSchedule: options.cancelSchedule,
    transport: options.transport && (request => {
      const turn = assistantMessage();
      return options.transport?.({ ...request, onHistoryTrim() {
        if (turn && !request.signal.aborted && turn === assistantMessage() && !sourceUserMessage(turn)?.branchNote?.includes(historyNotice)) {
          turn.branchNote = historyNotice;
        }
      }, onCancelResult(acknowledged) {
        // A delayed bridge receipt must never overwrite a newer notice, turn or session.
        if (destroyed || !request.signal.aborted || !turn || turn !== assistantMessage() || turn.status !== 'stopped'
            || status.dataset.announcement !== 'run' || status.textContent !== getRunAnnouncement('stopped', turn)) return;
        announce(acknowledged ? '已停止接收。本机已响应取消请求，后台取消未确认。' : '已停止接收。取消请求失败，后台取消未确认。', 'run');
      } });
    }),
    guideTransport: options.guideTransport,
  });

  function autosize() {
    if (destroyed) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 144)}px`;
    if (pendingLegacyView && scroll.clientWidth && scroll.clientHeight) {
      restoreViewState(pendingLegacyView);
    } else {
      settleViewportResize();
    }
  }

  function cancelEdit() {
    if (!pendingEdit) return;
    input.value = pendingEdit.originalDraft;
    if (pendingEdit.originalContext) options.setDraftContext?.(copyContext(pendingEdit.originalContext));
    pendingEdit = null;
    autosize();
    updateControls(controller.getSnapshot().state);
    announce('已取消编辑，恢复之前的草稿。');
    input.focus();
    options.onDraftChange?.();
  }

  /** @param {SubmitOptions} [submitOptions] @returns {SubmitResult} */
  function submit(submitOptions = {}) {
    if (destroyed) return { ok: false, reason: 'destroyed' };
    if (sendBlocked) {
      announce('消息未发送。请在项目确认后重试。');
      return { ok: false, reason: 'busy' };
    }
    const retry = Boolean(submitOptions.retry);
    const text = String(submitOptions.input ?? input.value).trim();
    if (!text) {
      updateControls(controller.getSnapshot().state);
      return { ok: false, reason: 'empty' };
    }
    if (controller.isBusy()) return { ok: false, reason: 'busy' };
    if (options.requireModel && !modelSelection && !retry) {
      announce('请先连接并选择模型。草稿已保留。', 'model-required');
      options.onModelRequired?.();
      return { ok: false, reason: 'model-required' };
    }
    if (options.recordOnly) {
      if (retry || submitOptions.live || submitOptions.guide || submitOptions.plan) return { ok: false, reason: 'record-only' };
      const fromComposer = submitOptions.input === undefined;
      const editing = fromComposer && pendingEdit;
      messages.push({ id: nextMessageId('user'), role: 'user', text, status: 'complete',
        record: { kind: 'note', label: '本地记录' },
        branchNote: `本地记录 · 未调用模型${editing ? ' · 修改后的版本；原记录保留' : ''}` });
      if (fromComposer) {
        input.value = pendingEdit?.originalDraft || '';
        if (pendingEdit?.originalContext) options.setDraftContext?.(copyContext(pendingEdit.originalContext));
        pendingEdit = null;
        autosize();
        options.onDraftChange?.();
      }
      emitMessages();
      appendLatestMessage(true);
      updateControls(CONVERSATION_STATES.IDLE);
      announce('已加入本地会话。');
      return { ok: true };
    }
    if (!submitOptions.plan && submitOptions.guide && !validateGuideInput(submitOptions.guide).ok) return { ok: false, reason: 'invalid-guide' };
    /** @type {DraftContext} */
    let requestContext = submitOptions.input === undefined ? copyContext(options.getDraftContext?.()) : { references: [], pendingScenario: 'normal' };
    /** @type {LiveRequest | null} */
    let live = null;
    /** @type {Readonly<GuideInput> | null} */
    let guide = !submitOptions.plan && submitOptions.guide ? Object.freeze({ ...submitOptions.guide }) : null;
    if (retry) {
      const sourceId = Object.hasOwn(submitOptions, 'sourceUserId') ? submitOptions.sourceUserId : activeSourceUserId;
      const source = messages.find(message => message.role === 'user' && message.id === sourceId);
      if (!source) return { ok: false, reason: 'missing-source' };
      if (options.requireModel && !source.live) return { ok: false, reason: 'model-required' };
      activeSourceUserId = source.id;
      requestContext = { references: [...(source.references || [])], pendingScenario: 'normal' };
      live = !submitOptions.plan ? source.live ?? null : null;
      const savedGuide = !submitOptions.plan ? source.guide : null;
      if (savedGuide && !isGuideInput(savedGuide)) return { ok: false, reason: 'invalid-guide' };
      guide = savedGuide ?? null;
      if (!guide) setModelSelection(live || null);
    } else {
      // Explicit page actions are independent of the unsent composer draft.
      const fromComposer = submitOptions.input === undefined;
      const currentEdit = fromComposer ? pendingEdit : null;
      const edited = currentEdit ? messages.find(message => message.id === currentEdit.messageId) : null;
      const previous = [...messages].reverse().find(message => !message.record);
      const selection = modelSelection;
      let historyShortened = false;
      if (!submitOptions.plan && !guide && selection && (!requestContext.pendingScenario || requestContext.pendingScenario === 'normal')) {
        const history = edited ? (edited.live?.providerId === selection.providerId && edited.live?.model === selection.model ? edited.live.messages.slice(0, -1) : [])
          : previous?.role === 'assistant' && previous.status === 'complete' && previous.live?.providerId === selection.providerId && previous.live?.model === selection.model
            ? [...previous.live.messages, { role: 'assistant', content: previous.text }] : [];
        const question = { role: 'user', content: text };
        const fitted = fitChatHistory(history, [question], selection.model);
        historyShortened = fitted !== history;
        live = copyLive({ ...selection, messages: [...fitted, question] });
        requestContext = { references: [], pendingScenario: 'normal' };
      }
      let branchNote = submitOptions.branchNote || (fromComposer && pendingEdit ? '由较早消息编辑后生成；原版本已保留。' : undefined);
      if (historyShortened) branchNote = (branchNote || '') + historyNotice;
      activeSourceUserId = nextMessageId('user');
      messages.push({
        id: activeSourceUserId,
        role: 'user',
        text,
        status: 'complete',
        branchNote: guide ? '本机上线清单 · 不调用模型、不读取项目文件' : branchNote,
        live,
        guide,
        references: [...requestContext.references],
      });
      if (fromComposer) {
        input.value = pendingEdit?.originalDraft || '';
        options.setDraftContext?.(pendingEdit?.originalContext ? copyContext(pendingEdit.originalContext) : { ...requestContext, pendingScenario: 'normal' });
        pendingEdit = null;
        autosize();
        options.onDraftChange?.();
      }
      emitMessages();
      appendLatestMessage(true);
    }
    const result = controller.start({ input: text, plan: submitOptions.plan, live, guide, retry, context: requestContext });
    updateControls(controller.getSnapshot().state);
    input.focus();
    return result;
  }

  /**
   * @param {{ plan?: DemoPlanInput }} [retryOptions]
   * @returns {ReturnType<Controller['retry']> | { ok: false; reason: 'destroyed' }}
   */
  function retry(retryOptions = {}) {
    if (destroyed) return { ok: false, reason: 'destroyed' };
    if (sendBlocked || controller.isBusy()) return { ok: false, reason: 'busy' };
    const plan = retryOptions.plan || (!controller.getSnapshot().live && !controller.getSnapshot().guide && lastPlan ? normalizePlan({ ...lastPlan, failAt: null }) : undefined);
    if (!controller.getSnapshot().guide || plan) setModelSelection(plan ? null : controller.getSnapshot().live);
    const result = controller.retry({ plan });
    updateControls(controller.getSnapshot().state);
    input.focus();
    return result;
  }

  function onSend() {
    if (isConversationActive(controller.getSnapshot().state)) {
      controller.stop();
      input.focus();
    }
    else submit();
  }

  /** @param {KeyboardEvent} event */
  function onKeydown(event) {
    if (event.isComposing || event.keyCode === 229 || composing || event.defaultPrevented || input.getAttribute('aria-expanded') === 'true') return;
    if (event.key === 'Escape' && pendingEdit) {
      event.preventDefault();
      cancelEdit();
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey || event.altKey) return;
    if (options.getSendShortcut?.() === 'mod-enter' && !event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    if (!isConversationActive(controller.getSnapshot().state)) submit();
    else {
      announce(input.value.trim() ? '草稿已保留，尚未发送；回复完成或停止后可发送。' : '正在生成回复；可继续写草稿，完成后发送。');
      if (hint) hint.textContent = input.value.trim() ? '草稿已保留，尚未发送；回复完成后可发送。' : '正在生成回复；可继续写草稿，完成后发送。';
    }
  }

  /** @param {MouseEvent} event */
  function onActions(event) {
    const target = /** @type {Element | null} */ (event.target);
    const control = /** @type {HTMLButtonElement | null | undefined} */ (target?.closest?.('[data-action]'));
    if (!control || control.disabled) return;
    if (control === earlierPage || control === laterPage) {
      turnMessagePage(control === earlierPage);
      return;
    }
    const message = messages.find((item) => item.id === control.dataset.messageId);
    if (!message) return;
    if (control.dataset.action === 'open-artifact') {
      const parts = message.parts || (message.tool ? [{ type: /** @type {const} */ ('tool'), tool: message.tool, result: message.structuredResult }] : []);
      const part = parts.find(item => item.type === 'tool' && item.tool.kind === 'project'
        && item.result && typeof item.result === 'object' && 'artifactId' in item.result && item.result.artifactId === control.dataset.artifactId);
      const result = part?.type === 'tool' ? part.result : undefined;
      if (isAgentResult(result)) {
        announce('正在查找并核验本机报告…');
        Promise.resolve().then(() => {
          if (!options.onOpenArtifact) throw new Error('Artifact host unavailable');
          return options.onOpenArtifact(result.artifactId, { runId: result.runId, kind: result.kind, projectRevision: result.projectRevision, contextRevision: result.contextRevision }, control);
        }).catch(() => {
          if (!destroyed) announce('无法打开本机报告，请从项目历史中重试。');
        });
      }
    }
    if (['copy', 'copy-code', 'copy-guide'].includes(control.dataset.action ?? '')) void copyFromControl(control, message);
    if (control.dataset.action === 'download-guide-markdown') downloadGuide(message, 'markdown');
    if (control.dataset.action === 'download-guide-json') downloadGuide(message, 'json');
    if (control.dataset.action === 'edit') {
      if (message.role !== 'user' || message.guide || isConversationActive(controller.getSnapshot().state)) return;
      pendingEdit = { messageId: message.id, originalDraft: pendingEdit?.originalDraft ?? input.value,
        ...(options.getDraftContext ? { originalContext: copyContext(pendingEdit?.originalContext || options.getDraftContext()) } : {}) };
      options.setDraftContext?.({ references: [...(message.references || [])], pendingScenario: 'normal' });
      input.value = message.text;
      autosize();
      updateControls(controller.getSnapshot().state);
      input.focus();
      announce(editAnnouncement);
      options.onDraftChange?.();
      options.onEdit?.(message);
    }
    if (control.dataset.action === 'regenerate' || control.dataset.action === 'retry') {
      const user = sourceUserMessage(message);
      if (user) submit({ input: user.text, sourceUserId: user.id, retry: true, ...(user.live || user.guide ? {} : { plan: createDemoPlan(user.text, { recovery: true }) }) });
    }
    if (control.dataset.action === 'open-review') {
      const view = documentRef.defaultView;
      if (view?.CustomEvent) view.dispatchEvent(new view.CustomEvent('shipmate:open-review', { detail: { messageId: message.id, review: message.review } }));
    }
  }

  // Keep the detail being read in place as streamed text above it grows.
  /** @param {MouseEvent} event */
  function onDisclosureClick(event) {
    const target = /** @type {Element | null} */ (event.target);
    const summary = target?.closest?.('summary');
    const detail = /** @type {HTMLDetailsElement | null | undefined} */ (summary?.parentElement);
    const messageId = (/** @type {HTMLElement | null | undefined} */ (summary?.closest('[data-message-id]')))?.dataset.messageId;
    if (!summary || !detail || !list.contains(summary) || messageId === undefined) return;
    // Local runs keep their automatically opened timeline.
    if (autoOpened(detail)) { event.preventDefault?.(); return; }
    readingDetails = !detail.open;
    // The active phase hides elapsed time. Refresh it before native click/keyboard expansion.
    if (readingDetails && detail.dataset.progress && messageId === activeAssistantId) {
      syncDuration(detail);
    }
    readingAnchor = readingDetails ? {
      messageId,
      component: detail.dataset.component,
    } : null;
    // The click precedes native collapse. Keyboard toggles can remove a tall
    // timeline without a scroll event to correct the old bottom gap.
    const collapsingHeight = detail.open && detail.dataset.component === 'run-trace'
      ? detail.clientHeight - summary.clientHeight : 0;
    followLatest = !readingDetails && isNearBottom(collapsingHeight);
    // The native disclosure expands after the click. Only watch a fitting,
    // settled reply until it overflows or the reader closes it.
    const fits = readingDetails && detail.dataset.live === 'false' && messageWindow.end === messages.length
      && scroll.scrollHeight <= scroll.clientHeight;
    if (fits) resizeObserver?.observe(list);
    setJumpHidden(followLatest || fits);
    rememberViewport();
  }
  /** @param {FocusEvent} event */
  function onReadingFocus(event) {
    const target = /** @type {HTMLElement | null} */ (event.target);
    if (target?.matches?.('[data-guide-search]')) { lockGuideReading(target); return; }
    if (!target?.matches?.('.tool-result-json, [data-reading-key]')) return;
    const messageId = (/** @type {HTMLElement | null} */ (target.closest('[data-message-id]')))?.dataset.messageId;
    if (messageId === undefined) return;
    readingDetails = true;
    readingAnchor = {
      messageId,
      component: (/** @type {HTMLDetailsElement | null} */ (target.closest('details')))?.dataset.component,
      readingKey: target.dataset.readingKey,
    };
    followLatest = false;
    setJumpHidden(false);
    rememberViewport();
  }
  /** @param {HTMLElement | null} target */
  function guideSearchCard(target) {
    if (!target?.matches?.('[data-guide-search]') || !list.contains(target)) return null;
    const card = /** @type {HTMLElement | null} */ (target.closest('[data-component="guide-result"]'));
    return card && card.dataset.messageId === target.dataset.messageId ? card : null;
  }
  /** @param {HTMLElement} target */
  function lockGuideReading(target) {
    if (!guideSearchCard(target) || target.dataset.messageId === undefined) return;
    readingDetails = true;
    readingAnchor = { messageId: target.dataset.messageId, component: 'guide-result' };
    followLatest = false;
    setJumpHidden(false);
    rememberViewport();
  }
  /** @param {{ target: EventTarget | null; isComposing?: boolean }} event */
  function onGuideSearch(event) {
    const target = /** @type {HTMLInputElement | null} */ (event.target);
    const card = guideSearchCard(target);
    if (!card || !target || event.isComposing || guideComposing.has(target)) return;
    lockGuideReading(target);
    const top = scroll.scrollTop;
    updateGuideFilter(card, target.value);
    scroll.scrollTop = top;
    rememberViewport();
  }
  /** @param {CompositionEvent} event */
  function onGuideCompositionStart(event) {
    const target = /** @type {HTMLInputElement | null} */ (event.target);
    if (target && guideSearchCard(target)) guideComposing.add(target);
  }
  /** @param {CompositionEvent} event */
  function onGuideCompositionEnd(event) {
    const target = /** @type {HTMLInputElement | null} */ (event.target);
    if (!target) return;
    guideComposing.delete(target);
    onGuideSearch({ target });
  }
  function onScroll() {
    if (settleViewportResize()) return;
    followLatest = !readingDetails && isNearBottom();
    setJumpHidden(!messages.length || followLatest);
    rememberViewport();
  }
  function onJump() {
    if (messageWindow.end < messages.length) {
      showMessagePage(latestMessageWindow());
      input.focus({ preventScroll: true });
    }
    readingDetails = false;
    followLatest = true;
    scroll.scrollTop = scroll.scrollHeight;
    setJumpHidden(true);
    rememberViewport();
  }

  /** @param {HTMLElement[]} articles */
  function collectMessageViewState(articles) {
    const mountedIds = new Set(articles.map(article => article.dataset.messageId));
    const regions = {
      guideResults: (savedMessageView?.guideResults || []).filter(item => !mountedIds.has(item.messageId)),
      readingPositions: (savedMessageView?.readingPositions || []).filter(item => !mountedIds.has(item.messageId)),
      disclosures: (savedMessageView?.disclosures || []).filter(item => !mountedIds.has(item.messageId)),
    };
    for (const article of articles) {
      const { messageId } = article.dataset;
      if (messageId === undefined) continue;
      for (const card of article.querySelectorAll('[data-component="guide-result"]')) {
        const state = getGuideViewState(card);
        if (state) regions.guideResults.push({ messageId, state });
      }
      const readers = /** @type {NodeListOf<HTMLElement>} */ (article.querySelectorAll('.tool-result-json, [data-reading-key]'));
      for (const node of readers) {
        regions.readingPositions.push({ messageId, key: node.dataset.readingKey || 'tool-result-json', top: node.scrollTop, left: node.scrollLeft });
      }
      const details = /** @type {NodeListOf<HTMLDetailsElement>} */ (article.querySelectorAll('details[data-component]'));
      for (const node of details) {
        const { component } = node.dataset;
        // A default closed trace must not hide an open result that settles off-page.
        if (!node.open && (node.dataset.toolState === 'running' || node.dataset.progress)) continue;
        if (component !== undefined && !autoOpened(node)) regions.disclosures.push({ messageId, component, open: Boolean(node.open) });
      }
    }
    return regions;
  }

  /** @returns {Required<Omit<ViewState, 'messageWindow'>> & Pick<ViewState, 'messageWindow'>} */
  function getViewState() {
    const pending = pendingLegacyView;
    const partial = !pending && (messageWindow.start > 0 || messageWindow.end < messages.length);
    const regions = pending ? {
      guideResults: pending.guideResults ?? [],
      readingPositions: pending.readingPositions ?? [],
      disclosures: pending.disclosures ?? [],
    } : collectMessageViewState(messageArticles());
    return { scrollTop: pending?.scrollTop ?? scroll.scrollTop, followLatest, readingDetails,
      readingAnchor: readingAnchor ? { ...readingAnchor } : null,
      ...(partial ? { messageWindow: { ...messageWindow } } : {}), ...regions };
  }
  /** @param {ViewState | null} [saved] */
  function restoreMessageViewState(saved) {
    savedMessageView = saved;
    const byId = new Map(messageArticles().map(article => [article.dataset.messageId, article]));
    for (const item of saved?.guideResults || []) {
      const article = byId.get(item.messageId);
      const card = article?.querySelector('[data-component="guide-result"]');
      if (card) restoreGuideViewState(card, item.state);
    }
    // Build each article's index only for this restore. A single answer can have
    // hundreds of readers. Keep the first matching node, as with querySelector.
    /** @param {string} selector @param {(node: HTMLElement) => string | undefined} keyOf */
    function lookup(selector, keyOf) {
      /** @type {Map<string, Map<string, HTMLElement>>} */
      const indexes = new Map();
      /** @param {string} messageId @param {string} key */
      return (messageId, key) => {
        const article = byId.get(messageId);
        if (!article) return;
        let index = indexes.get(messageId);
        if (!index) {
          index = new Map();
          for (const node of /** @type {NodeListOf<HTMLElement>} */ (article.querySelectorAll(selector))) {
            const name = keyOf(node);
            if (name !== undefined && !index.has(name)) index.set(name, node);
          }
          indexes.set(messageId, index);
        }
        return index.get(key);
      };
    }
    // Filtering opens matching stages; restore the user's current folds after its baseline.
    const findDetail = lookup('details[data-component]', node => node.dataset.component);
    // Restore children first. An explicit outer fold on a settled run takes precedence.
    const disclosures = saved?.disclosures || [];
    const anchor = saved?.readingDetails ? saved.readingAnchor : null;
    /** @type {HTMLDetailsElement | null} */
    let readingTrace = null;
    for (let i = disclosures.length - 1; i >= 0; i--) {
      const item = disclosures[i];
      const detail = /** @type {HTMLDetailsElement | undefined} */ (findDetail(item.messageId, item.component));
      if (!detail || detail === readingTrace || autoOpened(detail)) continue;
      detail.open = item.open;
      if (item.open && detail.dataset.foldable) {
        const trace = /** @type {HTMLDetailsElement | null} */ (detail.closest('.run-trace'));
        if (trace) trace.open = true;
        // In older sessions the focused result was a sibling of the closed trace.
        if (anchor?.messageId === item.messageId && anchor.component === item.component) readingTrace = trace;
      }
    }
    const findReader = lookup('.tool-result-json, [data-reading-key]', node => node.dataset.readingKey || 'tool-result-json');
    for (const item of saved?.readingPositions || []) {
      const region = findReader(item.messageId, item.key);
      if (region) { region.scrollTop = item.top; region.scrollLeft = item.left; }
    }
  }

  /** @param {ViewState | null} [saved] */
  function restoreViewState(saved) {
    if (destroyed) return;
    let top = Math.max(0, Number(saved?.scrollTop) || 0);
    const legacy = saved && !saved.followLatest && top > 0
      && messages.length > MESSAGES_PER_PAGE && !savedMessageWindow(saved) ? saved : null;
    pendingLegacyView = legacy && (!scroll.clientWidth || !scroll.clientHeight) ? legacy : null;
    if (legacy && !pendingLegacyView) top = restoreLegacyScroll(legacy, top);
    else restoreMessageViewState(saved);

    readingDetails = Boolean(saved?.readingDetails);
    readingAnchor = saved?.readingAnchor ? { ...saved.readingAnchor } : null;
    followLatest = saved ? Boolean(saved.followLatest) : options.initialScroll === 'bottom';
    scroll.scrollTop = !messages.length ? 0 : followLatest ? scroll.scrollHeight : top;
    if (!readingDetails && isNearBottom()) followLatest = true;
    setJumpHidden(!messages.length || followLatest);
    rememberViewport();
  }

  /** @param {ViewState} saved @param {number} absoluteTop */
  function restoreLegacyScroll(saved, absoluteTop) {
    const viewportTop = scroll.getBoundingClientRect().top + (scroll.clientTop || 0);
    const lastStart = messages.length - MESSAGES_PER_PAGE;
    let start = 0;
    /** @type {number | null} */
    let originalStart = null;

    while (true) {
      const articles = messages.slice(start, start + MESSAGES_PER_PAGE).map(message => renderMessage(message));
      list.replaceChildren(...articles);
      restoreMessageViewState(saved);
      scroll.scrollTop = 0;
      const boxes = articles.map(article => article.getBoundingClientRect());
      /** @type {number} */
      const shift = originalStart === null ? 0 : originalStart - boxes[0].top;
      const last = boxes[boxes.length - 1];
      const atEnd = start === lastStart;
      const maxTop = atEnd ? Math.max(0, scroll.scrollHeight - scroll.clientHeight + shift) : absoluteTop;
      const target = viewportTop + Math.min(absoluteTop, maxTop) - shift;

      if (!atEnd && target >= last.bottom) {
        // Overlap at least one message so sibling spacing is measured at the seam.
        const next = Math.min(start + MESSAGES_PER_PAGE - 1, lastStart);
        originalStart = boxes[next - start].top + shift;
        start = next;
        continue;
      }

      const firstVisible = boxes.findIndex(box => box.bottom > target);
      const anchorIndex = firstVisible < 0 ? boxes.length - 1 : firstVisible;
      const offset = target - boxes[anchorIndex].top;
      const anchorId = messages[start + anchorIndex].id;
      // If the viewport crosses a seam, leave room for those following messages.
      const pageStart = !atEnd && last.bottom - target < scroll.clientHeight
        ? Math.min(start + anchorIndex, lastStart) : start;
      messageWindow = { start: pageStart, end: pageStart + MESSAGES_PER_PAGE };
      mountMessageWindow(pageStart === start ? articles : undefined);
      restoreMessageViewState(saved);
      scroll.scrollTop = 0;
      const anchor = findArticle(anchorId);
      return Math.max(0, offset + scroll.scrollTop + (anchor?.getBoundingClientRect().top ?? viewportTop) - viewportTop);
    }
  }
  function onInput() { autosize(); updateControls(controller.getSnapshot().state); }
  function onCompositionStart() { composing = true; }
  function onCompositionEnd() { composing = false; }
  /** @type {Array<() => void>} */
  const unbind = [];
  /**
   * @template {keyof ConversationEvents} Type
   * @param {Element | null | undefined} node
   * @param {Type} type
   * @param {(event: ConversationEvents[Type]) => void} handler
   */
  function bind(node, type, handler) {
    if (!node) return;
    const listener = /** @type {EventListener} */ (handler);
    node.addEventListener(type, listener);
    unbind.push(() => node.removeEventListener(type, listener));
  }
  bind(composer, 'shipmate:model-select', onModelSelect);
  bind(composer, 'shipmate:guide-request', onGuideRequest);
  bind(sendButton, 'click', onSend);
  bind(cancelEditButton, 'click', cancelEdit);
  bind(input, 'keydown', onKeydown);
  bind(input, 'input', onInput);
  bind(input, 'compositionstart', onCompositionStart);
  bind(input, 'compositionend', onCompositionEnd);
  bind(list, 'click', onActions);
  bind(list, 'click', onDisclosureClick);
  bind(list, 'focusin', onReadingFocus);
  bind(list, 'input', onGuideSearch);
  bind(list, 'compositionstart', onGuideCompositionStart);
  bind(list, 'compositionend', onGuideCompositionEnd);
  bind(scroll, 'scroll', onScroll);
  bind(jumpButton, 'click', onJump);
  // Width changes rewrap text; ignore height notifications from autosize itself.
  /** @type {number | undefined} */
  let observedWidth;
  /** @type {number | null} */
  let resizeFrame = null;
  const ResizeObserver = view?.ResizeObserver;
  const resizeObserver = ResizeObserver ? new ResizeObserver(entries => {
    if (destroyed) return;
    if (entries.some(entry => entry.target === list)) {
      if (readingDetails && jumpButton.hidden && scroll.scrollHeight > scroll.clientHeight) setJumpHidden(false);
      if (!readingDetails || !jumpButton.hidden) resizeObserver?.unobserve(list);
      if (entries.length === 1) return;
    }
    const shell = /** @type {HTMLElement | null} */ (scroll.closest('.conversation-shell'));
    if (shell) {
      const offset = Math.ceil(shell.getBoundingClientRect().bottom - scroll.getBoundingClientRect().bottom + 14);
      jumpButton.style.setProperty('--conversation-jump-offset', `${Math.max(14, offset)}px`);
    }
    const width = entries.find(entry => !entry.target || entry.target === input)?.contentRect.width;
    const widthChanged = width !== undefined && Number.isFinite(width) && width > 0 && width !== observedWidth;
    if (widthChanged) observedWidth = width;
    const restoringVisibleReader = pendingLegacyView && scroll.clientWidth && scroll.clientHeight;
    if (widthChanged || restoringVisibleReader) {
      // Resizing an observed textarea during delivery can resize its parent
      // reader again. Coalesce that write into the next frame; direct typing
      // still autosizes synchronously in the input handler.
      if (!view?.requestAnimationFrame) autosize();
      else if (resizeFrame === null) resizeFrame = view.requestAnimationFrame(() => {
        resizeFrame = null;
        autosize();
      });
    }
    settleViewportResize();
  }) : null;
  resizeObserver?.observe(scroll);
  resizeObserver?.observe(input);

  // A workspace immediately restores messages, draft geometry and the saved viewport together.
  if (!options.deferInitialRender) {
    render({ forceBottom: true });
    if (options.initialScroll !== 'bottom') {
      scroll.scrollTop = 0;
      followLatest = isNearBottom();
      setJumpHidden(!messages.length || followLatest);
    }
    autosize();
    rememberViewport();
    updateControls(CONVERSATION_STATES.IDLE);
  }

  return {
    controller,
    /** @param {boolean} blocked */
    setSendBlocked(blocked) {
      if (destroyed) return;
      sendBlocked = blocked;
      updateSendButton(controller.isBusy());
    },
    /**
     * @param {{ text?: string; label?: string }} [record]
     * @returns {{ ok: true } | { ok: false; reason: 'destroyed' | 'not-record-mode' | 'busy' | 'empty' }}
     */
    appendRecord({ text, label } = {}) {
      if (destroyed) return { ok: false, reason: 'destroyed' };
      if (!options.recordOnly && !options.allowRecords) return { ok: false, reason: 'not-record-mode' };
      if (isConversationActive(controller.getSnapshot().state)) return { ok: false, reason: 'busy' };
      if (typeof text !== 'string' || !text.trim() || typeof label !== 'string' || !label.trim()) return { ok: false, reason: 'empty' };
      /** @type {ConversationMessage} */
      const message = { id: nextMessageId('assistant'), role: 'assistant', text, status: 'complete',
        branchNote: '本机执行报告 · 未调用模型；保存不会重新执行', record: { kind: 'report', label: label.trim() } };
      messages.push(message);
      emitMessages();
      const article = appendLatestMessage();
      readingDetails = false;
      readingAnchor = null;
      if (article) scroll.scrollTop += article.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
      followLatest = isNearBottom();
      setJumpHidden(followLatest);
      rememberViewport();
      announce('报告已加入本地会话。');
      return { ok: true };
    },
    refreshPreferences() { if (!destroyed) updateHint(controller.getSnapshot().state); },
    setModelSelection,
    getModelSelection: () => modelSelection ? { ...modelSelection } : null,
    submit,
    runGuide,
    retry,
    /** @returns {ReturnType<Controller['stop']> | { ok: false; reason: 'destroyed' }} */
    stop: () => destroyed ? { ok: false, reason: 'destroyed' } : controller.stop(),
    /**
     * @param {readonly ConversationMessage[]} nextMessages
     * @param {ViewState | null} [saved]
     * @param {{ deferViewRestore?: boolean; notify?: boolean }} [options]
     */
    replaceMessages(nextMessages, saved, { deferViewRestore = false, notify = true } = {}) {
      if (destroyed) return;
      viewEpoch++;
      cancelStreamFrame();
      clearCopyFeedback();
      artifactDownloader.dispose();
      if (isConversationActive(controller.getSnapshot().state)) controller.stop('session-switch');
      controller.dispose();
      messages = nextMessages.map((message) => ({ ...message }));
      pendingLegacyView = null;
      messageWindow = initialMessageWindow(saved);
      activeAssistantId = null;
      activeSourceUserId = null;
      lastPlan = null;
      pendingEdit = null;
      announce('');
      if (deferViewRestore) {
        // The host restores the new view after sizing the draft. Until then a
        // resize must not follow the old session to the bottom and trigger a save.
        viewport = null;
        mountMessageWindow();
      } else {
        render({ forceBottom: true });
        restoreViewState(saved);
      }
      updateControls(CONVERSATION_STATES.IDLE);
      if (notify) emitMessages();
    },
    getViewState,
    restoreViewState,
    focusMessage,
    getMessages: () => messages.map((message) => ({ ...message })),
    getDraftState: () => ({ draft: input.value, draftView: { selectionStart: input.selectionStart, selectionEnd: input.selectionEnd, selectionDirection: input.selectionDirection, scrollTop: input.scrollTop }, edit: pendingEdit ? { ...pendingEdit, ...(pendingEdit.originalContext ? { originalContext: copyContext(pendingEdit.originalContext) } : {}) } : null }),
    /**
     * @param {string} text
     * @param {DraftEdit | null} [edit]
     * @param {DraftView | null} [draftView]
     */
    setDraft(text, edit = null, draftView = null) {
      if (destroyed) return;
      pendingEdit = edit && typeof edit.originalDraft === 'string'
        && messages.some(message => message.role === 'user' && message.id === edit.messageId)
        ? { messageId: edit.messageId, originalDraft: edit.originalDraft, ...(edit.originalContext ? { originalContext: copyContext(edit.originalContext) } : {}) } : null;
      input.value = text || '';
      autosize();
      const length = input.value.length;
      const { selectionStart, selectionEnd, selectionDirection, scrollTop } = draftView ?? {};
      const start = selectionStart !== undefined && Number.isFinite(selectionStart) ? Math.max(0, Math.min(length, Math.trunc(selectionStart))) : length;
      const end = selectionEnd !== undefined && Number.isFinite(selectionEnd) ? Math.max(start, Math.min(length, Math.trunc(selectionEnd))) : length;
      const direction = selectionDirection === 'forward' || selectionDirection === 'backward' ? selectionDirection : 'none';
      input.setSelectionRange?.(start, end, direction);
      // Selection and autosizing can scroll the textarea; apply its saved viewport last.
      input.scrollTop = scrollTop !== undefined && Number.isFinite(scrollTop) ? Math.max(0, Math.min(scrollTop, input.scrollHeight - input.clientHeight)) : 0;
      updateControls(controller.getSnapshot().state);
      announce(pendingEdit ? editAnnouncement : getRunAnnouncement(controller.getSnapshot().state, assistantMessage()));
      options.onDraftChange?.();
    },
    /** @param {NonNullable<ConversationMessage['review']>['state']} state @param {Partial<NonNullable<ConversationMessage['review']>>} [detail] */
    updateReviewState(state, detail = {}) {
      if (destroyed) return false;
      const reversed = [...messages].reverse();
      const message = detail.runId
        ? reversed.find((item) => item.review?.runId === detail.runId)
        : reversed.find(item => item.review);
      if (!message?.review) return false;
      message.review = { ...message.review, ...detail, state, summary: getReviewPresentation(state).summary };
      emitMessages();
      patchMessage(message);
      return true;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      viewEpoch++;
      cancelStreamFrame();
      clearCopyFeedback();
      artifactDownloader.dispose();
      controller.dispose();
      resizeObserver?.disconnect();
      if (resizeFrame !== null) view?.cancelAnimationFrame?.(resizeFrame);
      for (const remove of unbind) remove();
    },
  };
}

if (typeof window !== 'undefined') {
  Object.assign(window, { shipmateConversation: {
    CONVERSATION_STATES,
    createConversationController,
    createDemoPlan,
    mountConversation,
  } });
}
