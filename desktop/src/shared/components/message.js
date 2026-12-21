// @ts-check
import { validateAgentResult } from '../agent-contract.js';
import { STAGES } from '../stages.js';
import { validateGuideResult } from '../guide-contract.js';
import { formatRuleActions, formatRuleConfidence } from '../guide-artifact.js';
import { validateDemoResult } from '../demo-result.js';
import { getReviewPresentation, getToolPresentation, getProjectToolPresentation, replyPhase, getToolOutputPresentation, getRunPresentation, formatTraceLabel } from './presentation.js';
import { createIcon } from './icons.js';
import { renderMessageText } from './message-markdown.js';

/** @typedef {import('../session-store.js').SessionSnapshot['sessions'][number]} Session */
/** @typedef {Session['messages'][number]} SessionMessage */
/** @typedef {import('./presentation.js').LiveModel} LiveModel */
/** @typedef {NonNullable<SessionMessage['parts']>[number]} SessionPart */
/** @typedef {Extract<SessionPart, { type: 'text' }> | (Omit<Extract<SessionPart, { type: 'tool' }>, 'result'> & { result?: unknown })} RenderPart */
/** @typedef {Omit<SessionMessage, 'live' | 'parts' | 'structuredResult' | 'sourceUserId'> & { live?: LiveModel | null; parts?: RenderPart[]; structuredResult?: unknown }} RenderMessage */
/** @typedef {NonNullable<SessionMessage['tool']>} MessageTool */
/** @typedef {ReturnType<typeof import('../demo-result.js').createDemoResult>} DemoResult */
/** @typedef {import('../agent-contract.js').AgentResult} AgentResult */
/** @typedef {import('../guide-contract.js').GuideItem} GuideItem */
/** @typedef {import('../guide-contract.js').GuideResult} GuideResult */
/** @typedef {{ result?: unknown; error?: SessionMessage['error']; messageId?: string; provenance?: SessionMessage['provenance'] }} ToolCardContext */
/** @typedef {Omit<NonNullable<SessionMessage['trace']>, 'kind'> & { kind?: 'guide' | 'model' }} RunTrace */
/** @typedef {{ label: string; phase: ReturnType<typeof getToolPresentation>['phase'] | 'stopped'; reply?: 'waiting' | 'writing'; tool?: boolean; pending?: string }} TraceStep */

/**
 * @template {keyof HTMLElementTagNameMap} Tag
 * @param {Document} doc
 * @param {Tag} tag
 * @param {string} [className]
 * @param {string} [text]
 */
function element(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
/** @param {Document} doc @param {string} label @param {string} name @param {string} messageId */
function action(doc, label, name, messageId) {
  const node = element(doc, 'button', 'message-action', label);
  node.type = 'button';
  node.dataset.action = name;
  node.dataset.messageId = messageId;
  return node;
}
// Tool cards expose one of three visual phases plus why they settled.
/** @param {HTMLElement} card @param {Pick<ReturnType<typeof getToolPresentation>, 'phase' | 'settle'>} view */
function applyToolPhase(card, view) {
  card.dataset.toolPhase = view.phase;
  card.dataset.settle = view.settle;
}
// shadcn/ui TraceLine and ToolRow, adapted to our native disclosure (MIT, see product-polish.css).
/** @param {Document} doc @param {string} icon @param {string} className */
function traceIcon(doc, icon, className) {
  const node = createIcon(doc, icon, className);
  node.setAttribute('data-slot', 'trace-icon');
  return node;
}
/**
 * @param {Document} doc @param {'run-trace' | 'tool-details'} kind @param {string} icon
 * @param {HTMLElement[]} titles @param {'running' | 'error' | undefined} status @param {HTMLElement} [description]
 */
function agentSummary(doc, kind, icon, titles, status, description) {
  const line = element(doc, 'summary', `${kind}__header`);
  line.dataset.slot = 'trace-line';
  if (status === 'running') line.setAttribute('aria-busy', 'true');
  if (status) line.dataset.status = status;
  for (const title of titles) title.dataset.slot = 'trace-title';
  line.append(traceIcon(doc, icon, kind === 'run-trace' ? 'run-trace__indicator' : 'tool-details__icon'), ...titles);
  if (description) {
    description.dataset.slot = 'trace-description';
    line.append(description);
  }
  line.append(createIcon(doc, 'chevron-right', `${kind}__chevron`));
  return line;
}
/** @param {HTMLElement} trace */
export function showWriting(trace) {
  if (trace.dataset.progress === 'writing') return;
  const step = trace.querySelector('[data-reply="waiting"]');
  if (!step) return;
  step.setAttribute('data-reply', 'writing');
  step.textContent = replyPhase.writing;
  const phase = trace.querySelector('.run-trace__phase');
  if (phase) {
    trace.dataset.progress = 'writing';
    trace.querySelector('.run-trace__indicator')?.replaceWith(traceIcon(trace.ownerDocument, replyPhase.writingIcon, 'run-trace__indicator'));
    phase.textContent = replyPhase.writing;
  }
}
/** @param {Document} doc @param {{ label: string; tone: string }} presentation */
function badge(doc, presentation) {
  const node = element(doc, 'span', 'component-status', presentation.label);
  node.dataset.tone = presentation.tone;
  return node;
}
/** @param {HTMLElement} host @param {unknown} value */
export function updateMessageText(host, value) {
  renderMessageText(host, value);
}

/** @param {HTMLElement} article @param {Pick<SessionMessage, 'status' | 'role'>} message */
export function updateMessageState(article, message) {
  const state = message.status || 'complete';
  const busy = state === 'working' || state === 'streaming';
  article.dataset.state = state;
  article.className = `msg ${message.role === 'user' ? 'msg--user' : 'msg--agent'} msg--${state}`;
  article.querySelector('.msg__parts')?.setAttribute('aria-busy', String(busy));
  const progress = /** @type {HTMLElement | null} */ (article.querySelector('.message-progress'));
  if (progress) {
    progress.hidden = !busy;
    const label = progress.querySelector('span');
    if (label) label.textContent = state === 'working' ? '正在准备…' : '正在生成…';
  }
}

/** @param {Document} doc @param {MessageTool} tool @param {ToolCardContext} [context] */
export function createToolCard(doc, tool, context = {}) {
  // Version 1 history may contain a tool without an execution state.
  if (tool.state == null) return element(doc, 'p', 'tool-output-message', `${tool.label || '工具'} · 状态未记录`);
  if (tool.kind === 'project') return createProjectToolCard(doc, tool, context);
  const imported = tool.provenance === 'imported' || context.provenance === 'imported';
  const state = getToolPresentation(tool.state);
  const view = imported ? { label: `历史记录：${state.label} · 未核验`, tone: 'neutral' } : state;
  const card = element(doc, 'details', 'tool-details');
  card.dataset.component = 'tool';
  card.dataset.toolState = card.dataset.state = String(tool.state);
  applyToolPhase(card, state);
  card.open = tool.state === 'fail';
  const header = element(doc, 'summary', 'tool-details__header');
  if (tool.state !== 'running') header.append(createIcon(doc, state.icon, 'tool-details__icon'));
  header.append(element(doc, 'span', 'tool-details__title', tool.label), badge(doc, view));
  const body = element(doc, 'div', 'tool-details__body');
  body.append(element(doc, 'p', 'tool-identity', imported ? '导入历史 · 工具输出未在本机核验' : `${tool.name || 'demo_preflight'} · ${tool.kind === 'guide' ? '本机已收录规则 · 未扫描项目' : '只读本地演示'}`));
  const raw = element(doc, 'details', 'tool-details__raw');
  raw.dataset.component = 'tool-raw';
  raw.append(element(doc, 'summary', '', '原始数据'));
  const input = element(doc, 'section', 'tool-details__input');
  input.setAttribute('aria-label', '工具参数');
  const code = element(doc, 'code', 'tool-parameters', JSON.stringify(tool.parameters || {}, null, 2));
  const pre = element(doc, 'pre');
  pre.append(code);
  input.append(element(doc, 'strong', 'component-caption', '输入参数'), pre);
  const outputView = getToolOutputPresentation(tool.state, { ...context, kind: tool.kind });
  const output = element(doc, 'section', 'tool-details__output');
  output.dataset.outputKind = outputView.kind;
  output.setAttribute('aria-label', '工具结果');
  output.append(element(doc, 'strong', 'component-caption', '工具结果'));
  if (outputView.kind === 'result') {
    let description = '清单已生成；工具成功不代表合规通过，仍需人工核对。';
    if (tool.kind !== 'guide') {
      // A result for a non-guide tool has passed validateDemoResult in the presentation helper.
      const { counts } = /** @type {DemoResult} */ (context.result);
      description = `示例检查完成：${counts.warning} 项提醒，${counts.info} 项说明。未扫描真实项目。`;
    }
    output.append(element(doc, 'p', 'tool-output-message', description));
    const resultPre = element(doc, 'pre', 'tool-result-json');
    resultPre.tabIndex = 0;
    resultPre.setAttribute('role', 'region');
    resultPre.setAttribute('aria-label', imported ? '导入的工具结果，仅校验格式，可滚动' : '已校验的工具结果，可滚动');
    resultPre.append(element(doc, 'code', '', outputView.text));
    raw.append(resultPre);
  } else {
    output.append(element(doc, 'p', 'tool-output-message', outputView.text));
    if (outputView.code) output.append(element(doc, 'code', 'tool-error-code', outputView.code));
  }
  raw.append(input);
  body.append(output);
  if (tool.summary?.length) {
    const summary = element(doc, 'section', 'tool-details__summary');
    summary.setAttribute('aria-label', '公开执行摘要');
    const items = element(doc, 'ul');
    for (const line of tool.summary) items.append(element(doc, 'li', '', line));
    summary.append(element(doc, 'strong', 'component-caption', '执行摘要'), items);
    body.append(summary);
  }
  body.append(raw);
  card.append(header, body);
  return card;
}

/** @param {Document} doc @param {MessageTool} tool @param {ToolCardContext} context */
function createProjectToolCard(doc, tool, context) {
  const imported = tool.provenance === 'imported' || context.provenance === 'imported';
  const card = element(doc, 'details', 'tool-details');
  card.dataset.component = `project-tool-${tool.toolCallId}`;
  card.dataset.toolState = card.dataset.state = String(tool.state);
  const state = getProjectToolPresentation(tool);
  applyToolPhase(card, state);
  if (state.phase === 'running') card.setAttribute('aria-current', 'step');
  card.open = tool.state === 'fail';
  const title = element(doc, 'span', 'tool-details__title', tool.label);
  const status = imported ? { label: `历史记录：${state.label} · 未核验`, tone: 'neutral' } : state;
  const header = agentSummary(doc, 'tool-details', state.icon, [title],
    state.phase === 'running' ? 'running' : state.settle === 'failed' ? 'error' : undefined, badge(doc, status));
  const body = element(doc, 'div', 'tool-details__body');
  if (imported) body.append(element(doc, 'p', 'tool-identity', '导入历史 · 尚未核验本机报告'));
  if (tool.state === 'success' && validateAgentResult(context.result).ok) {
    const result = /** @type {AgentResult} */ (context.result);
    const count = result.truncated ? `摘要 ${result.items.length}/${result.itemCount} 项` : `共 ${result.itemCount} 项`;
    title.append(element(doc, 'span', 'tool-details__count', count));
    const blockers = imported || result.kind !== 'check' ? 0 : result.items.filter(item => item.severity === 'blocker').length;
    if (!imported && !result.truncated && !blockers && (result.kind !== 'check' || result.scopeComplete)
      && !result.items.some(item => item.severity === 'error')) card.dataset.foldable = 'true';
    if (blockers) title.append(element(doc, 'span', 'tool-details__blockers', `${result.truncated ? '摘要中含' : '含'} ${blockers} 条阻断规则`));
    if (result.scopeComplete === false) title.append(element(doc, 'span', 'tool-details__notice', '扫描范围不完整'));
    body.append(element(doc, 'strong', '', result.title), element(doc, 'p', 'tool-output-message', result.summary));
    body.append(element(doc, 'p', 'component-caption', `${result.truncated ? '仅展示部分摘要 · ' : ''}项目版本 ${result.projectRevision} · 事实版本 ${result.contextRevision}`));
    if (result.scopeComplete === false) body.append(element(doc, 'p', 'component-caption', '本次扫描范围不完整，请在报告中核对限制。'));
    const open = action(doc, '查找并核验本机报告', 'open-artifact', context.messageId || '');
    open.dataset.artifactId = result.artifactId; body.append(open);
    const items = element(doc, 'ul', 'structured-result__issues');
    for (const item of result.items) {
      const row = element(doc, 'li', 'structured-result__issue');
      row.dataset.severity = item.severity;
      const level = { blocker: '阻断', warning: '警告', info: '提示', error: '错误' }[item.severity];
      const copy = element(doc, 'span', 'structured-result__copy');
      copy.append(element(doc, 'span', 'structured-result__title', item.title), element(doc, 'small', '', item.ruleId));
      row.append(element(doc, 'span', 'tool-details__level', level), copy);
      if (item.sourceUrl) {
        const link = element(doc, 'a', '', '来源');
        link.setAttribute('aria-label', `查看 ${item.ruleId} 的来源`);
        link.href = item.sourceUrl; link.target = '_blank'; link.rel = 'noopener noreferrer'; row.append(link);
      }
      items.append(row);
    }
    if (result.items.length) body.append(items);
    body.append(element(doc, 'p', 'component-caption', imported ? '以上为备份中的历史摘要，不证明本机已执行或报告仍存在。会话备份不包含完整本机成果；如无法找到，请在原设备导出报告，或关联项目后重新检查。' : '只读工具摘要，打开时核验本机记录。请人工核对结果。'));
  } else if (tool.state === 'success') {
    title.append(element(doc, 'span', 'tool-details__notice', '摘要不可用'));
    body.append(element(doc, 'p', 'tool-output-message', '工具已结束，未收到格式有效的结果摘要。'));
  } else {
    const message = (tool.state === 'fail' && context.error?.message) || state.detail;
    body.append(element(doc, 'p', 'tool-output-message', message));
  }
  card.append(header, body); return card;
}

/** @param {Document} doc @param {unknown} value */
export function createResultCard(doc, value) {
  if (!validateDemoResult(value).ok) throw new Error('Cannot render an invalid demo result');
  const result = /** @type {DemoResult} */ (value);
  const card = element(doc, 'section', 'structured-result');
  card.dataset.component = 'result';
  card.dataset.simulation = 'true';
  card.setAttribute('aria-label', '预检结果示例');
  const head = element(doc, 'div', 'structured-result__head');
  head.append(element(doc, 'strong', '', '预检结果示例'), element(doc, 'span', 'component-caption', '非项目扫描'));
  card.append(head, element(doc, 'p', 'structured-result__counts', `个人主体 · ${result.counts.warning} 项待核对 · ${result.counts.info} 项说明`));
  const issues = element(doc, 'ul', 'structured-result__issues');
  for (const issue of result.issues) {
    const item = element(doc, 'li', 'structured-result__issue');
    item.dataset.severity = issue.severity;
    const copy = element(doc, 'div', 'structured-result__copy');
    copy.append(element(doc, 'span', 'structured-result__title', issue.title), element(doc, 'small', '', `${issue.ruleId} · 示例文件 ${issue.file}`));
    item.append(badge(doc, { label: issue.severity === 'warning' ? '提醒' : '说明', tone: issue.severity === 'warning' ? 'warning' : 'neutral' }), copy);
    issues.append(item);
  }
  card.append(issues);
  card.append(element(doc, 'p', 'structured-result__next', '下一步：核对涉及的接口与用途，再审阅改动建议。'));
  return card;
}

/** @typedef {{ detail: HTMLDetailsElement; component: string; rows: { row: HTMLLIElement; text: string }[] }} GuideStageView */
/** @typedef {{ query: string; stages: GuideStageView[]; baseline: Map<string, boolean>; total: number; input: HTMLInputElement; status: HTMLElement; empty: HTMLElement }} GuideView */
/** @typedef {NonNullable<NonNullable<Session['viewState']>['guideResults']>[number]['state']} SavedGuideView */

/** @type {WeakMap<Element, GuideView>} */
const guideViews = new WeakMap();
/** @param {Element} card */
export function getGuideViewState(card) {
  const view = guideViews.get(card);
  if (!view) return null;
  return { query: view.query, disclosures: view.stages.map(({ detail, component }) => ({ component, open: view.query.trim() ? view.baseline.get(component) === true : detail.open === true })) };
}
/** @param {Element} card @param {unknown} query */
export function updateGuideFilter(card, query) {
  const view = guideViews.get(card);
  if (!view) return;
  const next = typeof query === 'string' ? query.slice(0, 200) : '';
  if (!view.query.trim() && next.trim()) view.baseline = new Map(view.stages.map(({ detail, component }) => [component, detail.open === true]));
  const needle = next.trim().toLocaleLowerCase();
  let count = 0;
  for (const { detail, component, rows } of view.stages) {
    let matches = 0;
    for (const { row, text } of rows) { row.hidden = Boolean(needle) && !text.includes(needle); if (!row.hidden) matches++; }
    detail.hidden = matches === 0;
    count += matches;
    if (needle) detail.open = matches > 0;
    else if (view.query.trim()) detail.open = view.baseline.get(component) === true;
  }
  view.query = next;
  if (view.input.value !== next) view.input.value = next;
  view.status.textContent = needle ? `找到 ${count} 项，共 ${view.total} 项` : `共 ${view.total} 项`;
  view.empty.hidden = count > 0;
}
/** @param {Element} card @param {SavedGuideView | null | undefined} saved */
export function restoreGuideViewState(card, saved) {
  const view = guideViews.get(card);
  if (!view || !saved || typeof saved !== 'object') return;
  const disclosures = new Map((Array.isArray(saved.disclosures) ? saved.disclosures : []).filter(item => item && typeof item.component === 'string' && typeof item.open === 'boolean').map(item => [item.component, item.open]));
  view.query = '';
  for (const { detail, component } of view.stages) detail.open = disclosures.get(component) === true;
  updateGuideFilter(card, saved.query);
}

/** @typedef {Pick<ToolCardContext, 'messageId' | 'provenance'> & { input?: SessionMessage['guide'] }} GuideCardContext */

/** @param {Document} doc @param {unknown} value @param {GuideCardContext} [context] */
export function createGuideResultCard(doc, value, context = {}) {
  if (!validateGuideResult(value).ok) throw new Error('Cannot render an invalid guide result');
  const result = /** @type {GuideResult} */ (value);
  const card = element(doc, 'section', 'structured-result guide-result');
  card.dataset.component = 'guide-result';
  card.dataset.messageId = context.messageId || '';
  /** @type {GuideView} */
  const view = {
    query: '',
    stages: [],
    baseline: new Map(),
    total: result.items.length + result.selfCheck.length,
    input: element(doc, 'input'),
    status: element(doc, 'p', 'component-caption'),
    empty: element(doc, 'p', 'guide-result__empty', '没有匹配条目，请尝试其他关键词。'),
  };
  guideViews.set(card, view);
  const imported = context.provenance === 'imported';
  card.setAttribute('aria-label', imported ? '导入历史上线清单' : '本机规则上线清单');
  card.append(element(doc, 'h3', '', '上线清单'), element(doc, 'p', '', imported ? '本清单来自外部会话备份；规则内容、来源和执行情况未在本机核验，不证明使用了本机当前规则，不代表合规通过。' : '根据本机已收录规则整理；未扫描项目、未调用模型、未实时核验，不代表合规通过。'));
  const toolbar = element(doc, 'div', 'guide-result__actions');
  toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', '完整清单操作');
  for (const [label, name] of [['复制完整清单', 'copy-guide'], ['下载 Markdown', 'download-guide-markdown'], ['导出 JSON', 'download-guide-json']]) toolbar.append(action(doc, label, name, context.messageId || ''));
  const search = element(doc, 'label', 'guide-result__search', '搜索清单');
  view.input.type = 'search'; view.input.maxLength = 200; view.input.value = ''; view.input.dataset.guideSearch = ''; view.input.dataset.messageId = context.messageId || ''; search.append(view.input);
  view.status.setAttribute('role', 'status'); view.status.setAttribute('aria-live', 'polite');
  card.append(toolbar, element(doc, 'p', 'component-caption', '搜索仅影响显示；复制和下载始终导出完整清单。'), search, view.status, view.empty);
  for (const [label, items] of /** @type {const} */ ([['适用规则', result.items], ['条件待确认', result.selfCheck]])) {
    const section = element(doc, 'section', 'guide-result__section');
    section.append(element(doc, 'h4', '', `${label} · ${items.length} 项`));
    if (label === '条件待确认') section.append(element(doc, 'p', 'component-caption', '请先确认是否适用；这些条目不计为已确认阻断。'));
    if (!items.length) section.append(element(doc, 'p', 'component-caption', '此分组没有条目。'));
    /** @type {Map<string, GuideItem[]>} */
    const stages = new Map();
    for (const item of items) {
      const entries = stages.get(item.stage);
      if (entries) entries.push(item);
      else stages.set(item.stage, [item]);
    }
    for (const [stage, entries] of stages) {
      const detail = element(doc, 'details', 'guide-result__stage');
      const stageTitle = STAGES.find(entry => entry.id === stage)?.title || stage;
      const component = `guide-${label === '适用规则' ? 'applicable' : 'conditional'}-${stage}`;
      detail.dataset.component = component;
      /** @type {GuideStageView} */
      const stageView = { detail, component, rows: [] }; view.stages.push(stageView);
      detail.append(element(doc, 'summary', '', `${stageTitle} · ${entries.length} 项`));
      const list = element(doc, 'ul', 'guide-result__items');
      for (const item of entries) {
        const row = element(doc, 'li', 'guide-result__item');
        stageView.rows.push({ row, text: [item.title, item.ruleId, stageTitle, item.why, item.warn, item.note, ...item.requires, item.source_quote].filter(Boolean).join(' ').toLocaleLowerCase() });
        row.append(element(doc, 'strong', '', item.title), element(doc, 'small', 'component-caption', `${item.ruleId} · 操作类型：${formatRuleActions(item)}`));
        for (const value of [item.why, item.warn, item.note]) if (value) row.append(element(doc, 'p', '', value));
        const requirements = element(doc, 'ul');
        for (const requirement of item.requires) requirements.append(element(doc, 'li', '', requirement));
        if (item.requires.length) row.append(element(doc, 'span', 'component-caption', '要求'), requirements);
        if (item.source_quote) row.append(element(doc, 'blockquote', '', item.source_quote));
        if (item.official_url) {
          const link = element(doc, 'a', '', '查看官方来源');
          link.href = item.official_url; link.target = '_blank'; link.rel = 'noopener noreferrer'; row.append(link);
        } else row.append(element(doc, 'span', 'component-caption', '尚无可展示的官方来源'));
        if (formatRuleConfidence(item, imported)) row.append(element(doc, 'small', 'component-caption', formatRuleConfidence(item, imported)));
        row.append(element(doc, 'small', 'component-caption', `${imported ? '备份记录的核验日期' : '规则收录的核验日期'}：${item.last_verified || '未记录'} · 非本次实时核验`));
        list.append(row);
      }
      detail.append(list); section.append(detail);
    }
    card.append(section);
  }
  for (const note of result.notes) card.append(element(doc, 'p', 'component-caption', note));
  updateGuideFilter(card, '');
  return card;
}

/** @param {Document} doc @param {NonNullable<SessionMessage['review']>} review */
export function createApprovalCard(doc, review, { messageId = '' } = {}) {
  const view = getReviewPresentation(review.state);
  const card = element(doc, 'section', 'approval-card');
  card.dataset.component = 'approval';
  card.dataset.reviewState = review.state;
  card.dataset.tone = view.tone;
  const header = element(doc, 'div', 'approval-card__header');
  header.append(element(doc, 'strong', '', '本地改动建议'), badge(doc, view));
  card.append(header, element(doc, 'p', '', review.summary || view.summary));
  if (view.canApprove) {
    const actions = element(doc, 'div', 'approval-card__actions');
    actions.append(action(doc, '查看改动', 'open-review', messageId));
    card.append(actions);
  }
  return card;
}

// Process accordion adapted from open-claude-ui ThinkingAccordion (MIT).
// The model's current public step fits in the summary. The reader can expand
// the complete timeline without interrupting the stream. As before,
// private model reasoning is intentionally never published to the UI.
const LIVE_RUN_STATES = new Set(['working', 'streaming']);
const TOOL_STATES = new Set(['running', 'success', 'fail', 'canceled']);
/** @param {SessionMessage['status']} state */
export function isLiveRun(state) { return state !== undefined && LIVE_RUN_STATES.has(state); }
/**
 * @param {Pick<RenderMessage, 'status' | 'parts' | 'tool' | 'text' | 'error' | 'live'>} message
 * @param {boolean} [writing]
 */
export function getTraceSteps(message, writing) {
  const live = isLiveRun(message.status);
  /** @type {RenderPart[]} */
  const parts = message.parts || (message.tool ? [{ type: 'tool', tool: message.tool }] : []);
  /** @type {TraceStep[]} */
  const steps = [{ label: '已接收请求', phase: 'success' }];
  for (const part of parts) {
    if (part.type !== 'tool' || !part.tool?.state || !TOOL_STATES.has(part.tool.state)) continue;
    const project = part.tool.kind === 'project' ? getProjectToolPresentation(part.tool) : undefined;
    const view = project ?? getToolPresentation(part.tool.state);
    const phase = view.settle === 'canceled' ? 'stopped' : view.phase;
    steps.push({ label: `${part.tool.label || '工具'} · ${view.label}`, phase, tool: Boolean(project), pending: project?.pending });
  }
  if (live) {
    if (!steps.some(step => step.phase === 'running')) {
      const waiting = !message.live ? '正在准备' : steps.length > 1 ? replyPhase.resuming : replyPhase.waiting;
      const started = writing ?? (parts.at(-1)?.type !== 'tool' && Boolean(message.text?.trim()));
      steps.push({ label: started ? replyPhase.writing : waiting, phase: 'running', reply: started ? 'writing' : 'waiting' });
    }
  } else if (message.text?.trim() || parts.some(part => part.type === 'text' && typeof part.text === 'string' && part.text.trim())) {
    const partial = message.live && (message.status === 'stopped' || message.status === 'error');
    steps.push({ label: partial ? '已收到部分回复' : '已生成回答', phase: 'success' });
  }
  if (message.status === 'stopped') steps.push({ label: message.live ? '已停止接收，后台取消未确认' : '已停止', phase: 'stopped' });
  if (message.status === 'error' || message.error) steps.push({ label: '本次执行未完成', phase: 'error' });
  return steps;
}
/**
 * @param {Document} doc
 * @param {RunTrace} trace
 * @param {LiveModel | null | undefined} live
 * @param {TraceStep[]} [steps]
 * @param {HTMLElement | null} [results] Settled tool rows in place of a second, text-only timeline.
 */
export function createRunTrace(doc, trace, live, steps = [], imported = false, results = null) {
  const card = element(doc, 'details', 'run-trace');
  const running = isLiveRun(trace.state);
  card.dataset.component = 'run-trace';
  card.dataset.state = trace.state;
  const view = getRunPresentation(trace.state);
  card.dataset.tone = view.tone;
  card.dataset.live = String(running);
  const current = running && live && steps.find(step => step.phase === 'running');
  if (current) card.dataset.progress = current.reply ?? 'tool';
  card.open = running && !current;
  const labels = [];
  if (current) labels.push(element(doc, 'span', 'run-trace__phase', current.pending ?? current.label));
  labels.push(element(doc, 'span', 'run-trace__label', formatTraceLabel(trace, Boolean(live) || trace.kind === 'model')));
  let tools;
  const body = element(doc, 'div', 'run-trace__body');
  if (results || steps.length) {
    const list = results ?? element(doc, 'ol', 'run-trace__steps');
    if (!results) {
      list.setAttribute('role', 'list');
      list.setAttribute('aria-label', '公开执行步骤');
    }
    let calls = results?.children.length ?? 0, failed = 0, stopped = 0;
    for (const step of steps) {
      if (step.tool) {
        calls++;
        if (step.phase === 'error') failed++;
        if (step.phase === 'stopped') stopped++;
      }
      const item = element(doc, 'li', 'run-trace__step', step.label);
      item.dataset.phase = step.phase;
      if (step.phase === 'running') item.setAttribute('aria-current', 'step');
      if (step.reply) item.dataset.reply = step.reply;
      list.append(item);
    }
    if (calls > 1 || failed || stopped || imported) {
      const info = [];
      if (imported) info.push('导入历史 · 未核验');
      if (calls > 1) info.push(`${calls} 次工具请求`);
      if (failed) info.push(`${failed} 次失败`);
      if (stopped) info.push(`${stopped} 次未收到结果`);
      tools = element(doc, 'span', 'run-trace__tools', info.join(' · '));
      if (failed) tools.dataset.tone = 'danger';
    }
    body.append(list);
  }
  const icon = card.dataset.progress === 'writing' ? replyPhase.writingIcon : view.icon;
  card.append(agentSummary(doc, 'run-trace', icon, labels, running ? 'running' : trace.state === 'error' ? 'error' : undefined, tools), body);
  body.append(element(doc, 'p', 'run-trace__source', `运行 #${trace.runId} · ${imported ? '导入历史 · 未核验' : live ? `真实模型 · ${live.providerId} · ${live.label || live.model}` : trace.kind === 'guide' ? '本机规则工具' : trace.kind === 'model' ? '真实模型' : '本地演示'} · 会话记录，不含可恢复的执行检查点`));
  return card;
}

/**
 * @param {Document} doc
 * @param {Pick<SessionMessage, 'id' | 'role' | 'status'> & {
 *   text?: string; guide?: unknown; record?: Pick<NonNullable<SessionMessage['record']>, 'kind'> | null;
 * }} message
 */
export function createMessageActions(doc, message, { canRegenerate = false } = {}) {
  /** @param {string} label @param {'copy' | 'edit' | 'regenerate'} name */
  function iconAction(label, name) {
    const control = action(doc, '', name, message.id);
    control.setAttribute('aria-label', label);
    control.title = label;
    control.append(createIcon(doc, { copy: 'copy', edit: 'pencil', regenerate: 'rotate-ccw' }[name], 'message-action__icon'));
    return control;
  }
  const actions = element(doc, 'div', 'msg__actions');
  actions.dataset.component = 'message-actions';
  actions.setAttribute('role', 'group');
  actions.setAttribute('aria-label', message.role === 'user' ? '用户消息操作' : '回复操作');
  if (message.text) actions.append(iconAction(message.record?.kind === 'report' ? '复制完整报告' : '复制', 'copy'));
  if (message.role === 'user' && !message.guide) actions.append(iconAction('编辑并分支', 'edit'));
  if (!message.record && message.role === 'assistant' && (message.status === 'complete' || message.status === 'stopped') && canRegenerate) actions.append(iconAction(message.guide ? '重新生成上线清单' : '重新生成', 'regenerate'));
  return actions;
}

/**
 * @param {Document} doc
 * @param {RenderMessage} message
 * @param {{ canRegenerate?: boolean; partNodes?: Map<number, HTMLElement>; writing?: boolean }} [options]
 */
export function createMessage(doc, message, { canRegenerate = false, partNodes, writing } = {}) {
  const article = element(doc, 'article', `msg ${message.role === 'user' ? 'msg--user' : 'msg--agent'} msg--${message.status || 'complete'}`);
  article.dataset.component = 'message';
  article.dataset.messageId = message.id;
  article.dataset.state = message.status || 'complete';
  const imported = message.provenance === 'imported';
  const record = message.record;
  const report = record?.kind === 'report';
  const recordLabel = report ? record.label.replace(/^桌面工具 · /, '') : record?.label;
  article.append(element(doc, 'div', 'msg__meta', imported ? '导入历史 · 内容与工具结果未在本机核验' : message.record ? (report ? `本机工具 · ${recordLabel}` : `你 · ${recordLabel}`) : message.role === 'user' ? '你' : message.guide ? '船友 · 本机规则工具' : message.live ? `真实模型 · ${message.live.providerId} · ${message.live.label || message.live.model}` : '船友 Agent · 本地演示'));
  if (message.branchNote) article.append(element(doc, 'p', 'branch-note', message.branchNote));
  if (report) article.append(createMessageActions(doc, message, { canRegenerate }));
  if (message.role === 'user' && Array.isArray(message.references)) {
    const paths = [...new Set(message.references.filter(path => typeof path === 'string' && path.trim()))];
    if (paths.length) {
      const references = element(doc, 'section', 'message-references');
      references.setAttribute('aria-label', '本次消息的示例引用');
      references.append(element(doc, 'p', 'message-references__caption', '引用的示例路径 · 未读取文件'));
      const list = element(doc, 'ul', 'message-references__list');
      for (const path of paths) list.append(element(doc, 'li', 'message-references__path', path));
      references.append(list);
      article.append(references);
    }
  }
  const parts = element(doc, 'div', 'msg__parts');
  parts.setAttribute('aria-busy', String(isLiveRun(message.status)));
  let content = message.parts;
  if (!content) {
    content = [{ type: 'text', text: message.text }];
    if (message.tool) content.push({ type: 'tool', tool: message.tool, result: message.structuredResult, error: message.error });
  }
  // ToolGroup / RunActivity: keep contiguous calls together without moving
  // a tool across commentary or putting the answer inside the disclosure.
  /** @type {HTMLElement | null} */
  let queue = null;
  /** @type {HTMLElement | null} */
  let results = null;
  content.forEach((part, index) => {
    let node = partNodes?.get(index);
    if (!node && part.type === 'text') {
      node = element(doc, 'div', 'msg__text');
      node.dataset.role = message.role;
      node.dataset.messageId = message.id;
      node.dataset.partIndex = String(index);
      updateMessageText(node, part.text);
    } else if (!node && part.type === 'tool') {
      node = createToolCard(doc, part.tool, { result: part.result, error: part.error, messageId: message.id, provenance: message.provenance });
      node.dataset.partIndex = String(index);
    }
    if (!node) return;
    if (message.live && part.type === 'tool') {
      if (!queue && content[index + 1]?.type === 'tool') {
        queue = element(doc, 'ol', 'agent-steps');
        queue.setAttribute('role', 'list');
        queue.setAttribute('aria-label', '项目工具步骤');
        parts.append(queue);
        const last = content.at(-1);
        if (index === 0 && message.trace?.state === 'complete' && message.status === 'complete' && !message.error
          && last?.type === 'text' && last.text?.trim()) results = queue;
      }
      if (queue !== results || !node.dataset.foldable) results = null;
    } else queue = null;
    if (queue) {
      const row = element(doc, 'li', 'agent-step');
      row.append(node);
      queue.append(row);
    } else {
      parts.append(node);
    }
  });
  // Keep the model's disclosure in one place as text and tools arrive.
  const trace = message.trace && createRunTrace(doc, {
    ...message.trace, kind: message.guide ? 'guide' : message.live ? 'model' : message.trace.kind,
  }, message.live, results ? [] : getTraceSteps(message, writing), imported, results);
  if (trace && message.live) article.append(trace);
  article.append(parts);
  if (message.role === 'assistant' && !(trace && message.live)) {
    const progress = element(doc, 'div', 'message-progress');
    progress.setAttribute('aria-hidden', 'true');
    progress.hidden = !isLiveRun(message.status);
    progress.append(element(doc, 'span', '', message.status === 'working' ? '正在准备…' : '正在生成…'));
    article.append(progress);
  }
  if (message.status === 'stopped' && (!message.live || !message.branchNote)) {
    const note = message.live ? (message.text ? '已保留部分回复' : '未收到回复正文') : (message.text ? '已停止 · 已保留生成内容' : '已在输出前停止');
    article.append(element(doc, 'p', 'branch-note', note));
  }
  if (message.status === 'complete' && message.guide && validateGuideResult(message.structuredResult).ok) article.append(createGuideResultCard(doc, message.structuredResult, { messageId: message.id, input: message.guide, provenance: message.provenance }));
  if (!message.guide && message.status === 'complete' && message.structuredResult && validateDemoResult(message.structuredResult).ok) article.append(createResultCard(doc, message.structuredResult));
  if (message.fact) {
    const fact = element(doc, 'details', 'fact-block');
    fact.dataset.component = 'evidence';
    fact.dataset.verification = imported ? 'imported' : 'example';
    fact.append(element(doc, 'summary', '', imported ? '导入历史引用 · 未核验' : message.fact.label || '规则示例'), element(doc, 'p', '', message.fact.text || ''));
    if (typeof message.fact.source === 'string' && /^(?:[a-z0-9-]+\.html)(?:#[a-z0-9_-]+)?$/i.test(message.fact.source)) {
      const source = element(doc, 'a', '', imported ? '查看备份记录的示例链接（未核验）' : '查看规则示例来源');
      source.href = message.fact.source;
      fact.append(source);
    }
    article.append(fact);
  }
  if (message.advice) {
    const advice = element(doc, 'section', 'advice-block');
    advice.dataset.component = 'advice';
    advice.append(element(doc, 'strong', '', '处理建议 · 供你判断'), element(doc, 'p', '', message.advice.text || ''));
    article.append(advice);
  }
  if (message.review) article.append(createApprovalCard(doc, message.review, { messageId: message.id }));
  if (message.error) {
    const error = element(doc, 'div', 'error-card');
    error.dataset.component = 'error';
    // Only the final failed project step can stand in for the same run error.
    const last = content.at(-1);
    if (!(message.live && last?.type === 'tool' && last.tool.kind === 'project' &&
        last.tool.state === 'fail' && last.error?.message === message.error.message)) {
      error.append(element(doc, 'strong', '', '本次执行未完成'), element(doc, 'p', '', message.error.message));
    }
    if (!message.record && message.error.retryable) error.append(action(doc, '重试本次请求', 'retry', message.id));
    article.append(error);
  }
  if (trace && !message.live) article.append(trace);
  if (!report) article.append(createMessageActions(doc, message, { canRegenerate }));
  return article;
}
