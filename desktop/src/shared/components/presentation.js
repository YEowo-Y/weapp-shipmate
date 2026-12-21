// @ts-check
import { validateGuideResult } from '../guide-contract.js';
import { validateDemoResult } from '../demo-result.js';

/** @typedef {Pick<import('../conversation-controller.js').LiveRequest, 'providerId' | 'model' | 'label'>} LiveModel */

// Canonical presentation of the existing preview states. No transport protocol.
const reviews = Object.freeze({
  pending: Object.freeze({ label: '等待审批', summary: '示例差异等待审批，尚未写入文件。', tone: 'warning', canApprove: true, canReject: true, canRegenerate: false, canRollback: false }),
  accepted: Object.freeze({ label: '示例已批准 · 未写入文件', summary: '示例已批准；仍未执行写入。', tone: 'success', canApprove: false, canReject: false, canRegenerate: false, canRollback: true }),
  rejected: Object.freeze({ label: '已拒绝', summary: '示例改动已拒绝；没有写入文件。', tone: 'neutral', canApprove: false, canReject: false, canRegenerate: true, canRollback: false }),
  stale: Object.freeze({ label: '差异已失效', summary: '差异已失效；请基于最新内容重新生成。', tone: 'warning', canApprove: false, canReject: false, canRegenerate: true, canRollback: false }),
});
const tools = Object.freeze({
  running: Object.freeze({ label: '执行中', tone: 'active', icon: 'clock', phase: 'running', settle: 'pending' }),
  success: Object.freeze({ label: '成功', tone: 'success', icon: 'check', phase: 'success', settle: 'completed' }),
  fail: Object.freeze({ label: '失败', tone: 'danger', icon: 'circle-alert', phase: 'error', settle: 'failed' }),
  canceled: Object.freeze({ label: '已停止', tone: 'neutral', icon: 'square', phase: 'error', settle: 'canceled' }),
});
const runs = Object.freeze({
  idle: Object.freeze({ label: '准备就绪', announcement: '准备就绪', icon: 'clock', tone: 'neutral' }),
  working: Object.freeze({ label: '准备中', announcement: '正在准备本地演示…', icon: 'loader-circle', tone: 'active' }),
  streaming: Object.freeze({ label: '生成中', announcement: '正在生成…', icon: 'loader-circle', tone: 'active' }),
  complete: Object.freeze({ label: '已完成', announcement: '生成完成。', icon: 'check', tone: 'success' }),
  stopped: Object.freeze({ label: '已停止', announcement: '已停止，已保留生成内容。', icon: 'square', tone: 'neutral' }),
  error: Object.freeze({ label: '失败', announcement: '运行失败，可重试本次请求。', icon: 'circle-alert', tone: 'danger' }),
});

export const replyPhase = Object.freeze({
  waiting: '等待模型回复', resuming: '等待模型继续回复', writing: '正在撰写回答', writingIcon: 'pencil',
});
// Only the reply can confirm execution. A complete input proves a request, not a result.
const projectTools = Object.freeze({
  preparing: Object.freeze({ ...tools.running, label: '准备中', tone: 'neutral', pending: '等待模型提供参数',
    announcement: '正在准备项目工具，等待模型提供参数。', detail: '等待模型提供参数，工具尚未启动。' }),
  running: Object.freeze({ ...tools.running, label: '请求本机执行', tone: 'neutral', pending: '等待本机返回结果',
    announcement: '已请求本机执行项目工具，等待本机返回结果。', detail: '等待本机工具返回结果…' }),
  success: Object.freeze({ ...tools.success, pending: undefined,
    announcement: `项目工具已返回，${replyPhase.resuming}。`, detail: '' }),
  fail: Object.freeze({ ...tools.fail, pending: undefined,
    announcement: `项目工具未完成，${replyPhase.resuming}。`, detail: '工具未完成，请查看执行错误。' }),
  canceled: Object.freeze({ ...tools.canceled, label: '未收到结果', pending: undefined,
    announcement: '未收到项目工具结果。', detail: '本轮未收到工具结果。可查看本机运行记录，工具不会自动重试。' }),
});
/**
 * @template {Record<string, unknown>} Table
 * @param {Table} table
 * @param {unknown} state
 * @param {string} kind
 */
function lookup(table, state, kind) {
  const key = /** @type {keyof Table} */ (state);
  if (!Object.hasOwn(table, key)) throw new Error(`Unknown ${kind} state: ${String(state)}`);
  return table[key];
}
/** @param {unknown} state */
export const getReviewPresentation = state => lookup(reviews, state, 'review');
/** @param {unknown} state */
export const getToolPresentation = state => lookup(tools, state, 'tool');
/** @param {NonNullable<import('../session-store.js').SessionSnapshot['sessions'][number]['messages'][number]['tool']>} tool */
export function getProjectToolPresentation(tool) {
  return lookup(projectTools, tool.state === 'running' && !tool.parameters ? 'preparing' : tool.state, 'project tool');
}
/**
 * @param {unknown} state
 * @param {{ result?: unknown; error?: { message?: unknown; code?: unknown } | null; kind?: string }} [options]
 * @returns {{ kind: 'empty' | 'error' | 'unavailable' | 'result'; text: string; code?: string }}
 */
export function getToolOutputPresentation(state, { result, error, kind } = {}) {
  getToolPresentation(state);
  if (state === 'running') return { kind: 'empty', text: '等待工具返回结果…' };
  if (state === 'canceled') return { kind: 'empty', text: '执行已停止，本次没有生成可展示的结果。' };
  if (state === 'fail') {
    return {
      kind: 'error',
      text: typeof error?.message === 'string' && error.message.trim() ? error.message : '工具执行失败，本次没有生成可展示的结果。',
      code: typeof error?.code === 'string' && error.code.trim() ? error.code : undefined,
    };
  }
  if (!(kind === 'guide' ? validateGuideResult(result) : validateDemoResult(result)).ok) return { kind: 'unavailable', text: '结果不可用：本次未提供通过校验的数据。' };
  return { kind: 'result', text: JSON.stringify(result, null, 2) };
}
/** @param {unknown} state */
export const getRunPresentation = state => lookup(runs, state, 'run');
/**
 * @param {unknown} state
 * @param {{ text?: string; guide?: unknown; live?: LiveModel | null; error?: { retryable?: boolean } | null } | null} [message]
 */
export function getRunAnnouncement(state, message) {
  if (state === 'idle') return '';
  if (state === 'working' && message?.guide) return '正在整理本机已收录规则…';
  if (state === 'working' && message?.live) return `正在等待 ${message.live.providerId} · ${message.live.label || message.live.model} 回复…`;
  if (state === 'error' && message?.error?.retryable === false) return '本次执行失败，请检查错误说明。';
  if (state === 'stopped' && message?.live) return '已停止接收，后台取消未确认。';
  if (state === 'stopped' && !message?.text) return '已在输出前停止。';
  return getRunPresentation(state).announcement;
}
// assistant-ui ToolFallback's formatToolDuration, localized for live runs (MIT, see product-polish.css).
/** @param {number} ms */
function formatToolDuration(ms) {
  if (ms < 1000) return '不到 1 秒';
  const seconds = ms / 1000;
  if (seconds < 10) return `${(Math.floor(seconds * 10) / 10).toFixed(1)} 秒`;
  if (seconds < 60) return `${Math.floor(seconds)} 秒`;
  return `${Math.floor(seconds / 60)} 分 ${Math.floor(seconds % 60)} 秒`;
}

/** @param {{ state: unknown; elapsedMs?: number }} trace */
export function formatTraceLabel(trace, model = false) {
  const elapsed = typeof trace.elapsedMs === 'number' && Number.isFinite(trace.elapsedMs) ? Math.max(0, trace.elapsedMs) : 0;
  if (model && (trace.state === 'working' || trace.state === 'streaming')) return `运行记录 · ${formatToolDuration(elapsed)}`;
  const label = model && trace.state === 'stopped' ? '已停止接收' : getRunPresentation(trace.state).label;
  return `运行记录 · ${label} · ${(elapsed / 1000).toFixed(1)} 秒`;
}
