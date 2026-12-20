/* global Response */
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import test from 'node:test';
import { streamAgentResponse } from '../desktop/server/agent-stream.mjs';
import { agentProviderFixtures } from './fixtures/provider-agent-streams.mjs';
import { pinProviderEndpoints } from './helpers/provider-env.mjs';

pinProviderEndpoints();
const runs = channel('weapp-shipmate.agent.run');
const fixture = agentProviderFixtures.anthropic;
const request = {
  model: fixture.model, messages: [{ role: 'user', content: 'PRIVATE_PROMPT' }],
  agent: { projectId: 'private-project', sessionId: 'private-session', allowRead: true, shareResults: false },
};
const tool = { input: { kind: 'explain', query: 'PRIVATE_QUERY' }, callId: 'private-call' };
const result = {
  schemaVersion: 1, kind: 'explain', runId: 'private-run', artifactId: 'private-report',
  title: '本机报告', summary: 'PRIVATE_SUMMARY', itemCount: 0, items: [], truncated: false,
  scopeComplete: null, projectRevision: 1, contextRevision: 1,
};
function response(step) {
  return new Response(fixture.stream(step).map(event => `data: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'content-type': 'text/event-stream' } });
}
async function run(options = {}) {
  let stream = '', calls = 0;
  const sink = { writeHead() {}, write(chunk) { stream += chunk; }, end() {} };
  await streamAgentResponse(sink, 'fixture-key', request, {
    providerId: 'anthropic', requestId: 'private-request',
    fetchImpl: async () => response(++calls === 1 ? tool : { text: 'PRIVATE_REPLY' }),
    projectToolRunner: async () => result, ...options,
  });
  assert.ok(!stream.includes('toolDurationsMs'));
  return stream;
}

async function measure(options) {
  const events = [];
  const record = event => events.push(event);
  runs.subscribe(record);
  try { await run(options); } finally { runs.unsubscribe(record); }
  assert.equal(events.length, 1);
  const [event] = events;
  assert.deepEqual(Object.keys(event).sort(),
    ['durationMs', 'errorCode', 'firstTextMs', 'requestCount', 'state', 'toolCount', 'toolDurationsMs']);
  assert.ok(Number.isFinite(event.durationMs) && event.durationMs >= 0);
  assert.equal(event.toolDurationsMs.length, event.toolCount);
  for (const ms of event.toolDurationsMs) assert.ok(ms >= 0 && ms <= event.durationMs);
  assert.doesNotMatch(JSON.stringify(event), /private|fixture|claude|https:/i);
  return event;
}

test('a late subscriber cannot start collecting an in-flight run', async () => {
  const events = [];
  const record = event => events.push(event);
  assert.equal(runs.hasSubscribers, false);
  try {
    const stream = await run({ fetchImpl: async () => {
      runs.subscribe(record);
      return response({ text: 'PRIVATE_REPLY' });
    } });
    assert.match(stream, /"type":"finish"/);
    assert.equal(runs.hasSubscribers, true);
    assert.deepEqual(events, []);
  } finally { runs.unsubscribe(record); }
});

test('one content-free summary measures actual requests, tool execution and first nonblank text', async () => {
  const event = await measure();
  assert.equal(event.state, 'complete');
  assert.equal(event.errorCode, null);
  assert.equal(event.requestCount, 2);
  assert.equal(event.toolCount, 1);
  assert.ok(Number.isFinite(event.firstTextMs) && event.firstTextMs >= event.toolDurationsMs[0] && event.firstTextMs <= event.durationMs);
  const blank = await measure({ fetchImpl: async () => response({ text: '  ' }) });
  assert.equal(blank.firstTextMs, null);
});

test('diagnostics expose only bounded error categories for rejected and failing runs', async () => {
  const limited = await measure({ fetchImpl: async () => new Response('PRIVATE_PROVIDER', { status: 429 }) });
  assert.deepEqual([limited.state, limited.errorCode, limited.requestCount, limited.toolCount], ['error', 'rate_limited', 1, 0]);
  const failed = await measure({ projectToolRunner: async () => { throw Object.assign(new Error('PRIVATE_PATH'), { code: 'PRIVATE_ERROR' }); } });
  assert.deepEqual([failed.state, failed.errorCode, failed.requestCount, failed.toolCount], ['error', 'tool_failed', 1, 1]);
  assert.equal(failed.firstTextMs, null);
});

test('an interrupted tool is timed up to the stop and a deadline has a distinct terminal reason', async () => {
  const controller = new AbortController();
  const stopped = await measure({ signal: controller.signal, projectToolRunner: () => { controller.abort(); return new Promise(() => {}); } });
  assert.deepEqual([stopped.state, stopped.errorCode, stopped.toolCount], ['stopped', 'canceled', 1]);
  const timedOut = await measure({ timeoutMs: 10, fetchImpl: () => new Promise(() => {}) });
  assert.deepEqual([timedOut.state, timedOut.errorCode, timedOut.toolCount], ['error', 'timeout', 0]);
});
