// @ts-check
import { AGENT_INPUT_STREAM_LIMIT, AGENT_TOOL_NAME, agentTaskKey, isAgentProgress, validateAgentInput, validateAgentResult } from './agent-contract.js';
import { isStreamId, parseUIMessagePayload, readUIMessageStream } from './ui-message-stream.js';

/** @typedef {import('./agent-contract.js').AgentInput} AgentInput */
/** @typedef {import('./agent-contract.js').AgentResult} AgentResult */
/** @typedef {import('./chat-transport.js').AgentToolEvent} AgentToolEvent */
/** @typedef {{ state: 'input' | 'running' | 'success' | 'error'; inputLength: number; input?: AgentInput; queued?: AgentToolEvent }} ToolProgress */

// Agent mode uses the SDK's standard lifecycle, independently of the legacy text subset.
/**
 * @param {ReadableStream<Uint8Array>} body
 * @param {AbortSignal} signal
 * @param {import('./chat-transport.js').OnDelta} onDelta
 * @param {import('./chat-transport.js').OnToolEvent} onToolEvent
 * @param {(message: string) => never} fail
 * @param {(signal: AbortSignal) => void} checkAbort
 * @param {() => void} [onProgress]
 */
export async function readAgentStream(body, signal, onDelta, onToolEvent, fail, checkAbort, onProgress) {
  let started = false, finished = false, step = false, hadStep = false, hasText = false, toolFailed = false;
  /** @type {Map<string, 'open' | 'closed'>} */
  const texts = new Map();
  const toolIds = new Set(), stepTasks = new Set();
  /** @type {Map<string, ToolProgress>} */
  const pending = new Map();
  /** @type {() => never} */
  const malformed = () => fail('Agent 回复流格式或执行顺序无效，已保留收到的内容。');
  /** @param {Record<string, unknown>} value */
  const createTool = value => {
    if (!isStreamId(value.toolCallId) || value.toolName !== AGENT_TOOL_NAME || toolIds.has(value.toolCallId)) return malformed();
    toolIds.add(value.toolCallId);
    /** @type {ToolProgress} */
    const tool = { state: 'input', inputLength: 0 };
    pending.set(value.toolCallId, tool);
    return tool;
  };
  await readUIMessageStream(body, { signal, fail, checkAbort, maxBytes: Infinity, onData(payload) {
    if (payload === '[DONE]') {
      if (!finished) malformed();
      // Only a clean terminal can close a successful tool turn with no final
      // model text. This receipt may enter follow-up history, so keep it generic.
      if (toolIds.size && !hasText) {
        checkAbort(signal);
        onDelta('本机提示 · 工具结果已保存。模型未返回文字说明，可展开上方工具步骤查看结果。');
      }
      return true;
    }
    const value = parseUIMessagePayload(payload, malformed);
    if (finished) malformed();
    if (value.type === 'error') fail(typeof value.errorText === 'string' && value.errorText.length <= 500 ? value.errorText : 'Agent 未完成本次执行。');
    if (value.type === 'abort') fail('执行已中止，已保留收到的内容。');
    if (value.type === 'start') { if (started || !isStreamId(value.messageId)) malformed(); started = true; return; }
    if (!started) malformed();
    if (value.type === 'start-step') { if (step) malformed(); step = true; return; }
    if (value.type === 'finish-step') {
      if (!step || [...texts.values()].includes('open') || pending.size) malformed();
      stepTasks.clear(); texts.clear(); step = false; hadStep = true; return;
    }
    if (value.type === 'finish') {
      if (step || !hadStep || (!hasText && !toolIds.size)) malformed();
      if (toolFailed || ((toolIds.size || value.finishReason) && value.finishReason !== 'stop')) fail('模型未完成本次执行，已保留已有结果。');
      finished = true; return;
    }
    if (!step) malformed();
    if (value.type === 'text-start') { if (!isStreamId(value.id) || texts.has(value.id)) malformed(); texts.set(value.id, 'open'); return; }
    if (value.type === 'text-delta') {
      if (typeof value.id !== 'string' || texts.get(value.id) !== 'open' || typeof value.delta !== 'string') malformed();
      if (isAgentProgress(value)) { hasText = true; onProgress?.(); }
      checkAbort(signal); if (value.delta) onDelta(value.delta, { textId: value.id }); return;
    }
    if (value.type === 'text-end') { if (typeof value.id !== 'string' || texts.get(value.id) !== 'open') malformed(); texts.set(value.id, 'closed'); return; }
    if (!isStreamId(value.toolCallId)) malformed();
    let tool = pending.get(value.toolCallId);
    if (value.type === 'tool-input-start') { if (tool) malformed(); tool = createTool(value); }
    else if (value.type === 'tool-input-delta') {
      if (!tool || tool.state !== 'input' || typeof value.inputTextDelta !== 'string') malformed();
      tool.inputLength += value.inputTextDelta.length; if (tool.inputLength > AGENT_INPUT_STREAM_LIMIT) malformed();
    } else if (value.type === 'tool-input-available' || value.type === 'tool-input-error') {
      if (!tool) tool = createTool(value);
      if (tool.state !== 'input' || value.toolName !== AGENT_TOOL_NAME) malformed();
      if (value.type === 'tool-input-available') {
        if (!validateAgentInput(value.input).ok) malformed();
        tool.state = 'running'; tool.input = /** @type {AgentInput} */ (value.input);
        const task = agentTaskKey(tool.input);
        if (stepTasks.has(task)) malformed();
        stepTasks.add(task);
      } else { if (typeof value.errorText !== 'string' || value.errorText.length > 500) malformed(); tool.state = 'error'; }
    } else if (value.type === 'tool-output-available') {
      if (!tool || tool.state !== 'running' || !validateAgentResult(value.output).ok || (/** @type {AgentResult} */ (value.output)).kind !== tool.input?.kind) malformed();
      tool.state = 'success';
      hasText = false;
    } else if (value.type === 'tool-output-error') {
      if (!tool || tool.state !== 'running' || typeof value.errorText !== 'string' || value.errorText.length > 500) malformed(); tool.state = 'error';
    } else malformed();
    checkAbort(signal);
    const progress = isAgentProgress(value);
    if (progress) onProgress?.();
    // The SDK can stream several inputs together. Only the head is running on
    // this device. Retain validated parameters, never the raw argument deltas.
    const event = /** @type {AgentToolEvent} */ (value);
    if (pending.keys().next().value !== value.toolCallId) {
      if (event.type === 'tool-input-available') tool.queued = event;
      else if (tool.state !== 'input') malformed();
      return;
    }
    onToolEvent(event);
    if (tool.state === 'success' || tool.state === 'error') {
      pending.delete(value.toolCallId);
      if (tool.state === 'error') {
        toolFailed = true;
        if (!progress) return;
      }
      const next = pending.values().next().value;
      if (next?.queued) { checkAbort(signal); onToolEvent(next.queued); }
    }
  } });
}
