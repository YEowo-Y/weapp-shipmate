/* global Response, ReadableStream */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { streamAgentResponse, validateAgentRequest } from '../desktop/server/agent-stream.mjs';
import { readAgentStream } from '../desktop/src/shared/chat-transport.js';
import { agentProviderFixtures } from './fixtures/provider-agent-streams.mjs';
import { pinProviderEndpoints } from './helpers/provider-env.mjs';

// Must run before the first client factory call in this file. Without it,
// OPENAI_BASE_URL rewrites the canonical URL this file asserts on.
pinProviderEndpoints();

const body = { model: 'test-model', messages: [{ role: 'user', content: '检查当前项目' }], agent: { projectId: 'p1', sessionId: 's1', allowRead: true, shareResults: false } };
const output = { schemaVersion: 1, kind: 'check', runId: 'run-1', artifactId: 'artifact-1', title: '检查结果', summary: 'SECRET_LOCAL_SUMMARY', itemCount: 0, items: [], truncated: false, scopeComplete: true, projectRevision: 1, contextRevision: 1 };
const sse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
const complete = { type: 'response.completed', response: {} };
const textEvents = text => [
  { type: 'response.output_item.added', output_index: 0, item: { type: 'message', id: 'msg-1' } },
  { type: 'response.output_text.delta', item_id: 'msg-1', delta: text },
  { type: 'response.output_item.done', output_index: 0, item: { type: 'message', id: 'msg-1' } }, complete,
];
const toolEvents = (input = { kind: 'check', query: '' }, callId = 'call-1') => {
  const item = { type: 'function_call', id: `item-${callId}`, call_id: callId, name: 'project_read', arguments: JSON.stringify(input) };
  return [{ type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } }, { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed' } }, complete];
};
function response(events, fragmented = false) {
  const bytes = Buffer.from(sse(events)); let offset = 0;
  return new Response(fragmented ? new ReadableStream({ pull(controller) { if (offset === bytes.length) controller.close(); else controller.enqueue(bytes.subarray(offset, ++offset)); } }) : bytes, { headers: { 'content-type': 'text/event-stream' } });
}
async function runStream({ onEvent, ...options } = {}, value = body) {
  let text = '';
  const sink = { destroyed: false, writeHead() {}, end() {}, write(chunk) {
    text += chunk;
    if (onEvent && chunk !== 'data: [DONE]\n\n') onEvent(JSON.parse(chunk.slice(6)));
  } };
  await streamAgentResponse(sink, 'test-key', value, { requestId: 'request-1', projectToolRunner: async () => output, fetchImpl: async () => response(textEvents('你好')), ...options });
  return text;
}
async function run(options, value) {
  const text = await runStream(options, value);
  return text.split('\n').filter(line => line.startsWith('data: ') && line !== 'data: [DONE]').map(line => JSON.parse(line.slice(6)));
}

test('SDK trial: one OpenAI provider + check tool executes once then returns standard UI events', async () => {
  const requests = []; let tools = 0;
  const events = await run({ fetchImpl: async (url, init) => {
    requests.push({ url, ...JSON.parse(init.body) });
    assert.equal(init.redirect, 'error');
    return response(requests.length === 1 ? toolEvents() : textEvents('报告已保存。'), true);
  }, projectToolRunner: async args => { tools++; assert.equal(args.requestId, 'request-1'); assert.deepEqual(args.input, { kind: 'check', query: '' }); return output; } });
  assert.equal(tools, 1); assert.equal(requests.length, 2);
  assert.equal(requests[0].url, 'https://api.openai.com/v1/responses');
  assert.equal(requests[0].parallel_tool_calls, undefined); assert.equal(requests[0].store, false);
  assert.equal(Object.hasOwn(requests[0], 'max_output_tokens'), false);
  assert.ok(events.some(event => event.type === 'tool-input-available'));
  assert.deepEqual(events.find(event => event.type === 'tool-output-available').output, output);
  assert.equal(events.at(-1).type, 'finish');
  assert.match(events[0].messageId, /^[\w-]+$/);
  assert.ok(!JSON.stringify(requests[1]).includes('SECRET_LOCAL_SUMMARY'));
  assert.ok(JSON.stringify(requests[1]).includes('未授权读取内容'));
});
test('SDK completed check trial extends unchanged to guide and explain with explicit sharing', async () => {
  for (const kind of ['guide', 'explain']) {
    let requests = 0, second;
    const result = { ...output, kind, scopeComplete: null };
    const input = { kind, query: kind === 'explain' ? '审核提示诱导分享' : '' };
    const events = await run({ fetchImpl: async (_, init) => { requests++; if (requests === 2) second = JSON.parse(init.body); return response(requests === 1 ? toolEvents(input) : textEvents('结果说明')); }, projectToolRunner: async () => result }, { ...body, agent: { ...body.agent, shareResults: true } });
    assert.equal(events.at(-1).type, 'finish');
    assert.ok(JSON.stringify(second).includes('SECRET_LOCAL_SUMMARY'));
    assert.equal(events.find(event => event.type === 'tool-output-available').output.kind, kind);
  }
});
const check = { kind: 'check', query: '' }, guide = { kind: 'guide', query: '' };
const explain = { kind: 'explain', query: '诱导分享' };
const batch = (...inputs) => [...inputs.flatMap((input, index) =>
  toolEvents(input, 'batch-' + index).slice(0, -1).map(event => ({ ...event, output_index: index }))), complete];

test('one OpenAI step schedules independent reads in order and returns every private receipt together', async () => {
  const requests = [], calls = [], visible = [];
  let active = 0, peak = 0;
  const inputs = [check, guide, explain, { ...explain, query: '缺少备案' }];
  const stream = await runStream({
    fetchImpl: async (_, init) => {
      requests.push(JSON.parse(init.body));
      return response(requests.length === 1 ? batch(...inputs) : textEvents('已完成。'), true);
    },
    projectToolRunner: async ({ input }) => {
      peak = Math.max(peak, ++active);
      calls.push(input);
      await new Promise(resolve => setTimeout(resolve, 0));
      active--;
      return { ...output, kind: input.kind, scopeComplete: null };
    },
  });
  assert.deepEqual(calls, inputs);
  assert.equal(peak, 1);
  assert.equal(requests.length, 2);
  assert.ok(!JSON.stringify(requests[1]).includes(output.summary));
  const results = requests[1].input.filter(item => item.type === 'function_call_output');
  assert.deepEqual(results.map(item => item.call_id), inputs.map((_, i) => 'batch-' + i));
  assert.ok(results.every(item => item.output.includes('未授权读取内容')));
  await readAgentStream(new Response(stream).body, new AbortController().signal, () => {}, event => {
    if (event.type === 'tool-input-available' || event.type === 'tool-output-available') visible.push(event.toolCallId);
  });
  assert.deepEqual(visible, results.flatMap(item => [item.call_id, item.call_id]));
});

test('mixed whole and streamed calls retain declaration order through the UI reader', async () => {
  const [a, doneA, b, doneB, finish] = batch(check, guide);
  for (const step of [[doneA, b, doneB, finish], [a, b, doneB, doneA, finish]]) {
    const calls = [], visible = [];
    let requests = 0;
    const stream = await runStream({
      fetchImpl: async () => response(++requests === 1 ? step : textEvents('完成。')),
      projectToolRunner: async ({ input }) => {
        calls.push(input.kind);
        return { ...output, kind: input.kind, scopeComplete: null };
      },
    });
    await readAgentStream(new Response(stream).body, new AbortController().signal, () => {}, event => {
      if (event.type === 'tool-output-available') visible.push(event.output.kind);
    });
    assert.deepEqual(calls, ['check', 'guide']);
    assert.deepEqual(visible, calls);
  }
});

test('reject a malformed, duplicate or truncated batch before the first native operation', async () => {
  const duplicate = batch(check, guide);
  for (const event of duplicate.slice(2, 4)) event.item.call_id = 'batch-0';
  const oversized = batch(check, guide);
  const delta = { type: 'response.function_call_arguments.delta', item_id: oversized[2].item.id, output_index: 1, delta: ' '.repeat(16385) };
  oversized[3].item.arguments = delta.delta.repeat(2) + oversized[3].item.arguments;
  oversized.splice(3, 0, delta, delta);
  for (const fixture of [
    duplicate, oversized, batch(check, { ...guide, path: 'private' }), batch(check, explain, { ...explain, query: ' 诱导分享 ' }),
    batch(check, guide).slice(0, -1), [...batch(check, guide).slice(0, -2), complete],
  ]) {
    let calls = 0;
    const events = await run({ fetchImpl: async () => response(fixture), projectToolRunner: async () => { calls++; return output; } });
    assert.equal(calls, 0);
    assert.equal(events.at(-1).type, 'error');
  }
});

test('cancellation, revoked permission or invalid results stop the remaining batch without replaying work', async () => {
  for (const reason of ['cancel', 'not_authorized', 'corrupt']) {
    const controller = new AbortController(), calls = [];
    let requests = 0;
    const events = await run({
      signal: controller.signal,
      fetchImpl: async () => { requests++; return response(batch(check, guide, explain)); },
      projectToolRunner: async ({ input }) => {
        calls.push(input.kind);
        if (input.kind === 'check') return output;
        if (reason === 'cancel') controller.abort();
        if (reason === 'not_authorized') throw Object.assign(new Error('PRIVATE_PATH'), { code: reason });
        return { ...output, kind: input.kind, unexpected: 'PRIVATE_PATH' };
      },
    });
    assert.equal(requests, 1);
    assert.deepEqual(calls, ['check', 'guide']);
    assert.equal(events.filter(e => e.type === 'tool-output-available').length, 1);
    const failed = events.filter(e => e.type === 'tool-output-error').map(e => e.toolCallId);
    assert.deepEqual(failed, reason === 'cancel' ? [] : ['batch-1']);
    assert.ok(!JSON.stringify(events).includes('PRIVATE_PATH'));
    assert.equal(events.at(-1).type, 'error');
  }
});

test('a rejected read leaves the rest of its validated batch useful without a paid follow-up', async () => {
  for (const shareResults of [false, true]) {
    for (const rejected of [['check'], ['guide'], ['explain'], ['check', 'guide'], ['check', 'guide', 'explain']]) {
      const calls = [], visible = [];
      let requests = 0;
      const stream = await runStream({
        fetchImpl: async () => { requests++; return response(batch(check, guide, explain)); },
        projectToolRunner: async ({ input }) => {
          calls.push(input.kind);
          if (rejected.includes(input.kind)) throw Object.assign(new Error('PRIVATE_PATH'), { code: 'tool_rejected' });
          return { ...output, kind: input.kind, scopeComplete: null };
        },
      }, { ...body, agent: { ...body.agent, shareResults } });
      assert.deepEqual(calls, ['check', 'guide', 'explain']);
      assert.equal(requests, 1);
      assert.ok(!stream.includes('PRIVATE_PATH') && !stream.includes('"type":"finish"'));
      await assert.rejects(readAgentStream(new Response(stream).body, new AbortController().signal, assert.fail, event => {
        if (event.type === 'tool-input-available') visible.push(event.input.kind);
        if (event.type === 'tool-output-error') visible.push('failed');
        if (event.type === 'tool-output-available') visible.push('saved');
      }), rejected.length === 3 ? /本地项目工具未完成/ : /部分.*未完成.*本机/);
      assert.deepEqual(visible, calls.flatMap(kind => [kind, rejected.includes(kind) ? 'failed' : 'saved']));
    }
  }
});

test('recovery never skips a stop or turns a terminal fault into a recoverable one', async () => {
  for (const reason of ['user', 'not_authorized', 'tool_timeout', 'busy', 'invalid_request', 'tool_failed', 'canceled', 'unknown']) {
    const controller = new AbortController(), calls = [];
    let requests = 0;
    const stream = await runStream({
      signal: controller.signal,
      fetchImpl: async () => { requests++; return response(batch(check, guide, explain)); },
      onEvent(event) { if (reason === 'user' && event.type === 'tool-output-error') controller.abort(); },
      projectToolRunner: async ({ input }) => {
        calls.push(input.kind);
        throw Object.assign(new Error('PRIVATE_PATH'), { code: input.kind === 'check' ? 'tool_rejected' : reason });
      },
    });
    assert.deepEqual(calls, reason === 'user' ? ['check'] : ['check', 'guide']);
    assert.equal(requests, 1);
    assert.ok(!stream.includes('PRIVATE_PATH') && !stream.includes('"type":"finish"'));
    if (reason === 'user') assert.match(stream, /已停止/);
    if (reason === 'not_authorized') assert.match(stream, /授权已失效/);
  }
});

test('a normal empty post-tool reply receives one private-safe local receipt, even after a preamble', async () => {
  for (const final of [[complete], textEvents('   '), textEvents('模型已说明。'), textEvents('未结束').slice(0, -1)]) {
    const text = [];
    let requests = 0;
    const stream = await runStream({
      fetchImpl: async () => response(++requests === 1
        ? [...textEvents('我先检查。').slice(0, -1), ...toolEvents().map(event => ({ ...event, output_index: 1 }))]
        : final),
    });
    const read = readAgentStream(new Response(stream).body, new AbortController().signal, delta => text.push(delta), () => {});
    if (final.at(-1) !== complete) await assert.rejects(read);
    else await read;
    const answer = text.join('');
    assert.equal(requests, 2);
    assert.ok(answer.startsWith('我先检查。'));
    assert.equal(answer.includes('本机提示'), !answer.includes('模型已说明') && !answer.includes('未结束'));
    assert.doesNotMatch(answer, /SECRET_LOCAL_SUMMARY|artifact-1|run-1/);
  }
});

test('new observations allow a recheck and further work but repeated cycles still end in a summary', async () => {
  for (const shareResults of [false, true]) {
    for (const sequence of [[check, guide, check, explain], [check, guide, check, guide]]) {
      const requests = [], calls = [];
      const events = await run({
        fetchImpl: async (_, init) => {
          const payload = JSON.parse(init.body);
          const next = sequence[requests.length];
          requests.push(payload);
          return response(next && payload.tool_choice !== 'none' ? toolEvents(next, 'call-' + requests.length) : textEvents('完成。'));
        },
        projectToolRunner: async ({ input }) => {
          calls.push(input);
          return { ...output, kind: input.kind, scopeComplete: null };
        },
      }, { ...body, agent: { ...body.agent, shareResults } });
      assert.deepEqual(calls, sequence);
      assert.equal(requests.at(-1).tool_choice === 'none', sequence.at(-1) === guide);
      assert.equal(events.at(-1).type, 'finish');
    }
  }
});

test('a mixed batch makes progress even when its last result is unchanged', async () => {
  const requests = [];
  const events = await run({
    fetchImpl: async (_, init) => {
      requests.push(JSON.parse(init.body));
      return response([toolEvents(check), batch(guide, check), toolEvents(explain, 'last'), textEvents('完成。')][requests.length - 1]);
    },
    projectToolRunner: async ({ input }) => ({ ...output, kind: input.kind, scopeComplete: null }),
  });
  assert.equal(requests.length, 4);
  assert.notEqual(requests[2].tool_choice, 'none');
  assert.equal(events.at(-1).type, 'finish');
});

test('incomplete tool steps and identical calls in one batch never execute native work', async () => {
  for (const fixture of [toolEvents().slice(0, -1), [...toolEvents().slice(0, -1), ...toolEvents({ kind: 'check', query: '' }, 'parallel').slice(0, -1), complete]]) {
    let calls = 0;
    const events = await run({ fetchImpl: async () => response(fixture), projectToolRunner: async () => { calls++; return output; } });
    assert.equal(calls, 0); assert.ok(!events.some(event => event.type === 'finish'));
  }
});
test('hidden reasoning is not published and an empty answer cannot pretend to complete', async () => {
  const hidden = [
    { type: 'response.output_item.added', output_index: 0, item: { type: 'reasoning', id: 'reason-1' } },
    { type: 'response.reasoning_summary_part.added', item_id: 'reason-1', summary_index: 0 },
    { type: 'response.reasoning_summary_text.delta', item_id: 'reason-1', summary_index: 0, delta: 'PRIVATE_THOUGHT' },
    { type: 'response.reasoning_summary_part.done', item_id: 'reason-1', summary_index: 0 },
    { type: 'response.output_item.done', output_index: 0, item: { type: 'reasoning', id: 'reason-1' } },
  ];
  const events = await run({ fetchImpl: async () => response([...hidden, ...textEvents('公开回复')]) });
  assert.ok(!JSON.stringify(events).includes('PRIVATE_THOUGHT'));
  assert.equal(events.at(-1).type, 'finish');
  const empty = await run({ fetchImpl: async () => response([complete]) });
  assert.ok(!empty.some(event => event.type === 'finish'));
});
test('SDK no-tool reply and clarification complete without native execution', async () => {
  let count = 0;
  const events = await run({ projectToolRunner: async () => { count++; throw new Error(); } });
  assert.equal(count, 0); assert.equal(events.at(-1).type, 'finish');
});
test('request schema rejects forged identity fields and missing permission', () => {
  for (const value of [{ ...body, directory: 'C:/secret' }, { ...body, agent: { ...body.agent, allowRead: false } }, { ...body, agent: { ...body.agent, path: 'x' } }, { ...body, messages: [{ role: 'system', content: 'attack' }] }]) assert.throws(() => validateAgentRequest(value));
});
test('invalid model tool arguments never execute or produce a success finish', async () => {
  let count = 0;
  for (const input of [{ kind: 'check', query: '', directory: 'C:/secret' }, { kind: 'explain', query: '' }, { kind: 'write', query: '' }]) {
    const events = await run({ fetchImpl: async () => response(toolEvents(input)), projectToolRunner: async () => { count++; return output; } });
    assert.ok(events.some(event => event.type === 'error')); assert.ok(!events.some(event => event.type === 'finish'));
  }
  assert.equal(count, 0);
});
test('invalid native output is not exposed and fails without an implicit retry', async () => {
  let calls = 0;
  const events = await run({ fetchImpl: async () => { calls++; return response(toolEvents()); }, projectToolRunner: async () => ({ ...output, secret: 'never-expose' }) });
  assert.equal(calls, 1); assert.ok(!JSON.stringify(events).includes('never-expose')); assert.ok(!events.some(event => event.type === 'finish'));
});
test('SDK stream EOF, token limit and provider errors cannot finish successfully', async () => {
  for (const fixture of [textEvents('partial').slice(0, -1), [...textEvents('partial').slice(0, -1), { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }]]) {
    const events = await run({ fetchImpl: async () => response(fixture) });
    assert.ok(events.some(event => event.type === 'text-delta')); assert.ok(!events.some(event => event.type === 'finish'));
  }
  let calls = 0;
  const events = await run({ fetchImpl: async () => { calls++; return new Response('secret-provider-error', { status: 429 }); } });
  assert.equal(calls, 1); assert.ok(!JSON.stringify(events).includes('secret-provider-error'));
});
test('provider authentication, permission, rate and availability failures have safe actionable recovery', async () => {
  for (const [status, expected] of [[401, /重新连接/], [403, /权限/], [429, /限额/], [503, /稍后重试/]]) {
    let calls = 0;
    const events = await run({ fetchImpl: async () => { calls++; return new Response('RAW_SECRET_UPSTREAM', { status }); } });
    assert.equal(calls, 1); assert.match(events.at(-1).errorText, expected);
    assert.ok(!JSON.stringify(events).includes('RAW_SECRET_UPSTREAM'));
  }
  const network = await run({ fetchImpl: async () => { throw new Error('private-host'); } });
  assert.match(network.at(-1).errorText, /检查网络/);
  for (const [code, expected] of [['busy', /正在运行/], ['tool_timeout', /执行超时/], ['not_authorized', /重新选择项目/], ['invalid_request', /请求无效/]]) {
    const events = await run({ fetchImpl: async () => response(toolEvents()), projectToolRunner: async () => { throw Object.assign(new Error('private-path'), { code }); } });
    assert.match(events.at(-1).errorText, expected);
    assert.ok(!JSON.stringify(events).includes('private-path'));
    assert.ok(!events.some(event => event.type === 'finish'));
  }
});
test('settled rejections advance the broker and UI idle clocks, terminal failures do not', async () => {
  const { readAgentStream: read } = await import('../desktop/src/shared/agent-message-stream.js');
  const progress = [], broker = [], ui = [];
  const stream = await runStream({
    fetchImpl: async () => response(batch(check, guide, explain)),
    projectToolRunner: async ({ input }) => {
      throw Object.assign(new Error('private'), { code: input.kind === 'explain' ? 'not_authorized' : 'tool_rejected' });
    },
    onProgress(id) { progress.push(id); },
    onEvent(event) { if (event.type === 'tool-output-error') broker.push(progress.length); },
  });
  let ticks = 0;
  await assert.rejects(read(new Response(stream).body, new AbortController().signal, assert.fail,
    event => { if (event.type === 'tool-output-error') ui.push(ticks); },
    message => { throw new Error(message); }, () => {}, () => { ticks++; }), /授权已失效/);
  assert.deepEqual(broker, [4, 5, 5]); // Three completed inputs, then two recoverable errors.
  assert.deepEqual(ui, broker);
});

test('only real Agent progress refreshes the broker deadline, including the transition back from a tool', async t => {
  const schedule = globalThis.setTimeout;
  let timer, requests = 0;
  const events = [];
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
    const handle = schedule(callback, ms, ...args);
    if (ms === 119876) {
      timer = handle;
      t.mock.method(timer, 'refresh');
    }
    return handle;
  });
  const [start, delta, end, finish] = textEvents('检查结果');
  await runStream({
    timeoutMs: 119876,
    fetchImpl: async () => response(++requests === 1 ? toolEvents() : [start, delta, { ...delta, delta: '  ' }, end, finish]),
    onEvent(event) { events.push([event.type, timer.refresh.mock.callCount()]); },
  });
  const refreshes = type => events.find(([name]) => name === type)[1];
  assert.equal(refreshes('start'), 0);
  assert.ok(refreshes('tool-input-available') > 0);
  assert.ok(refreshes('tool-output-available') > refreshes('tool-input-available'));
  assert.ok(refreshes('text-delta') > refreshes('tool-output-available'));
  assert.equal(refreshes('finish'), refreshes('text-delta'));
});

test('idle timeout and stop reach native tool and abort without a success finish', async () => {
  for (const stop of [false, true]) {
    const controller = new AbortController(); let nativeSignal;
    const events = await run({ signal: controller.signal, timeoutMs: 25, fetchImpl: async () => response(toolEvents()), projectToolRunner: async ({ signal }) => { nativeSignal = signal; if (stop) controller.abort(); return new Promise(() => {}); } });
    assert.equal(nativeSignal?.aborted, true); assert.ok(!events.some(event => event.type === 'finish'));
  }
});
test('one Agent turn runs distinct tools to completion and leaves private summaries local', async () => {
  const inputs = [{ kind: 'check', query: '' }, { kind: 'guide', query: '' },
    ...Array.from({ length: 4 }, (_, n) => ({ kind: 'explain', query: '拒因 ' + n }))];
  const requests = [], calls = [];
  const stream = await runStream({
    fetchImpl: async (_, init) => {
      const i = requests.length;
      requests.push(JSON.parse(init.body));
      return response(inputs[i] ? toolEvents(inputs[i], 'call-' + i) : textEvents('所有结果已保存。'));
    },
    projectToolRunner: async ({ input }) => { calls.push(input); return { ...output, kind: input.kind, scopeComplete: null }; },
  });
  const text = [], results = [];
  await readAgentStream(new Response(stream).body, new AbortController().signal, delta => text.push(delta), event => {
    if (event.type === 'tool-output-available') results.push(event.output.kind);
  });
  assert.deepEqual(calls, inputs);
  assert.deepEqual(results, inputs.map(item => item.kind));
  assert.equal(requests.length, inputs.length + 1);
  assert.ok(!JSON.stringify(requests).includes(output.summary));
  assert.equal(text.join(''), '所有结果已保存。');
});

test('long Agent replies survive large deltas and cumulative SSE overhead without truncation', async () => {
  const [start, part, end, finish] = textEvents('首' + '中文🙂'.repeat(40000));
  const chunks = Array(14).fill(part);
  const stream = await runStream({ fetchImpl: async () => response([start, ...chunks, end, finish]) });
  const received = [];
  await readAgentStream(new Response(stream).body, new AbortController().signal, delta => received.push(delta), assert.fail);
  const answer = received.join('');
  assert.equal(answer.length, chunks.length * part.delta.length);
  assert.ok(answer === part.delta.repeat(chunks.length));
  assert.ok(received.every(chunk => chunk.isWellFormed()));
});

test('the upstream event size guard still rejects a single oversized frame', async () => {
  const events = await run({ fetchImpl: async () => response(textEvents('x'.repeat(2_097_152))) });
  assert.equal(events.at(-1).type, 'error');
  assert.ok(!events.some(event => event.type === 'finish'));
});

test('only shared changes can affect whether the model gets another tool step', async () => {
  for (const shareResults of [false, true]) {
    const requests = [];
    const events = await run({
      fetchImpl: async (_, init) => {
        const request = JSON.parse(init.body);
        requests.push(request);
        return response(request.tool_choice === 'none' || requests.length > 3
          ? textEvents('检查完毕。') : toolEvents(undefined, 'call-' + requests.length));
      },
      projectToolRunner: async () => ({ ...output, projectRevision: requests.length }),
    }, { ...body, agent: { ...body.agent, shareResults } });
    assert.equal(requests.length, shareResults ? 4 : 3);
    assert.equal(events.at(-1).type, 'finish');
    if (!shareResults) assert.ok(!JSON.stringify(requests).includes('projectRevision'));
  }
});

test('repeating an unchanged observation leaves a final answer step without tools', async () => {
  const requests = [];
  const events = await run({
    fetchImpl: async (_, init) => {
      requests.push(JSON.parse(init.body));
      return response(requests.length < 3 ? toolEvents(undefined, 'call-' + requests.length) : textEvents('检查没有变化。'));
    },
    projectToolRunner: async ({ toolCallId }) => ({ ...output, runId: toolCallId, artifactId: 'result-' + toolCallId }),
  }, { ...body, agent: { ...body.agent, shareResults: true } });
  assert.equal(requests.at(-1).tool_choice, 'none');
  assert.equal(events.at(-1).type, 'finish');
});

test('duplicate IDs and a tool call during finalization never execute further local work', async () => {
  for (const repeated of [true, false]) {
    let requests = 0, calls = 0;
    const events = await run({ fetchImpl: async () => response(toolEvents({ kind: 'check', query: '' }, repeated ? 'same-call' : `call-${++requests}`)), projectToolRunner: async () => { calls++; return output; } });
    assert.equal(calls, repeated ? 1 : 2); assert.ok(!events.some(event => event.type === 'finish'));
  }
});

test('versioned deterministic agent evaluation cases (protocol fixtures, not live model quality)', async () => {
  const dataset = JSON.parse(readFileSync(new URL('./fixtures/agent-eval-v1.json', import.meta.url), 'utf8'));
  assert.equal(dataset.version, 1);
  for (const entry of dataset.cases) {
    let requests = 0, calls = 0;
    const controller = new AbortController();
    const events = await run({ signal: controller.signal,
      fetchImpl: async () => { requests++; return response(entry.tool && requests === 1 ? toolEvents(entry.tool) : textEvents(entry.reply || '结果已保存')); },
      projectToolRunner: async () => { calls++; if (entry.failure) throw new Error('sensitive native failure'); if (entry.cancel) { controller.abort(); return new Promise(() => {}); } return output; },
    }, { ...body, messages: [{ role: 'user', content: entry.prompt }] });
    assert.equal(calls, entry.expectedCalls, entry.id);
    assert.equal(events.some(event => event.type === 'finish'), entry.expectedSuccess, entry.id);
    assert.ok(!JSON.stringify(events).includes('sensitive native failure'), entry.id);
  }
});

const trajectories = JSON.parse(readFileSync(new URL('./fixtures/agent-trajectories-v1.json', import.meta.url), 'utf8'));
assert.equal(trajectories.version, 1);
const providers = {
  openai: { model: body.model, stream: ({ input, callId, text }) => input ? toolEvents(input, callId) : textEvents(text) },
  ...agentProviderFixtures,
};
for (const [providerId, fixture] of Object.entries(providers)) {
  for (const scenario of trajectories.cases) {
    test(`${providerId}: agent trajectory v1 / ${scenario.id}`, async () => {
      const controller = new AbortController();
      const steps = trajectories.inputs.map((input, index) => ({ input, callId: `call-${index + 1}` }));
      const results = steps.map(({ input, callId }) => ({
        ...output, kind: input.kind, runId: `run-${callId}`, artifactId: `report-${callId}`,
        scopeComplete: null, summary: `LOCAL_ONLY_${input.kind}`,
      }));
      const calls = [], visibleToModel = [];
      // The SDK can begin local execution before its input reaches the public stream.
      // Reproduce stopping with the second request visible, regardless of microtask order.
      let markSubmitted;
      const submitted = new Promise(resolve => { markSubmitted = resolve; });
      const stream = await runStream({
        providerId, signal: controller.signal, timeoutMs: 5000,
        onEvent(event) {
          if (event.type === 'tool-input-available' && event.toolCallId === steps[1].callId) markSubmitted();
        },
        fetchImpl: async (_, init) => {
          const step = steps[visibleToModel.length];
          visibleToModel.push(results.filter(result => init.body.includes(result.summary)).map(result => result.kind));
          return response(fixture.stream({ ...step, text: '任务完成' }));
        },
        projectToolRunner: async ({ input, toolCallId }) => {
          calls.push({ input, callId: toolCallId });
          if (calls.length === 2 && scenario.secondTool === 'fail') throw Object.assign(new Error('PRIVATE_TOOL_FAILURE'), { code: 'tool_failed' });
          if (calls.length === 2 && scenario.secondTool === 'stop') {
            await submitted;
            controller.abort();
            return new Promise(() => {});
          }
          return results[calls.length - 1];
        },
      }, { model: fixture.model, messages: [{ role: 'user', content: trajectories.prompt }], agent: { ...body.agent, shareResults: scenario.shareResults } });
      assert.deepEqual(calls, steps);
      assert.deepEqual(visibleToModel, scenario.visibleToModel);
      assert.doesNotMatch(stream, /PRIVATE_TOOL_FAILURE/);

      // Read the actual SSE envelope, including the terminal event after a server-side abort.
      const tools = [], text = [];
      const read = readAgentStream(new Response(stream).body, new AbortController().signal, delta => text.push(delta), event => tools.push(event));
      if (scenario.terminal === 'finish') await read;
      else {
        await assert.rejects(read, scenario.terminal === 'stopped' ? /已停止项目助手/ : /本地项目工具未完成/);
        assert.doesNotMatch(stream, /"type":"finish"/);
      }
      assert.equal(text.join(''), scenario.terminal === 'finish' ? '任务完成' : '');
      assert.deepEqual(tools.filter(e => e.type === 'tool-input-available').map(e => ({ input: e.input, callId: e.toolCallId })), steps);
      assert.deepEqual(tools.filter(e => e.type === 'tool-output-available').map(e => e.output), results.slice(0, scenario.resultCount));
      assert.deepEqual(tools.filter(e => e.type === 'tool-output-error').map(e => e.toolCallId), scenario.terminal === 'failed' ? [steps[1].callId] : []);
    });
  }
}
