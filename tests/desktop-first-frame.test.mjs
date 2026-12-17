import test from 'node:test';
import assert from 'node:assert/strict';
import { measureFirstFrame } from '../scripts/desktop-first-frame.mjs';

const submit = 'SubmitCompositorFrameToPresentationCompositorFrame';
const flush = 'RasterDecoderImpl::DoEndRasterCHROMIUM::Flush';
const worker = 'DawnPlatformImpl::RunWorkerTask';

function trace() {
  const args = { frame: 'main', data: { navigationId: 'home', isOutermostMainFrame: true } };
  const mark = (ph, ts, local = '0x1') => ({ name: submit, pid: 1, tid: 2, ph, ts, id2: { local } });
  const slice = (name, tid, ts, dur, tdur) => ({ name, pid: 3, tid, ts, dur, tdur, ph: 'X', cat: 'gpu.dawn' });
  return [
    { name: 'navigationStart', pid: 1, ts: 1000, args },
    { name: 'navigationStart', pid: 1, ts: 1500, args: { frame: 'other', data: { navigationId: 'other' } } },
    { name: 'firstContentfulPaint', pid: 1, ts: 12000, args },
    // One reused reporter, two tracks for the same presentation and a later pending frame.
    mark('b', 1100), mark('e', 1700), mark('b', 2000), mark('e', 12000),
    mark('b', 2000, '0x2'), mark('e', 12000, '0x2'), mark('b', 11000, '0x3'),
    { name: 'thread_name', pid: 3, tid: 4, args: { name: 'CrGpuMain' } },
    slice(flush, 4, 1500, 6000), slice(flush, 4, 9000, 6000), slice(flush, 5, 2000, 10000),
    slice('CompileShaderFXC', 5, 3000, 4000), slice('CompileShaderDXC', 6, 5000, 5000),
    slice(worker, 5, 2400, 5000, 4500), slice(worker, 6, 3900, 6300, 5200),
    slice('CompileShaderFXC', 6, 16000, 2000), slice(worker, 6, 1000000, 4000, 2500),
    { name: 'end', pid: 3, ts: 1020000 },
  ].reverse();
}

test('desktop frame trace separates elapsed GPU work from CPU time on overlapping workers', () => {
  const result = measureFirstFrame(trace());
  assert.equal(result.navigationToFcpMs, 11);
  assert.deepEqual(result.firstFrame, { submitToFcpMs: 10, flushMs: 8.5, compileInFlushMs: 5.5, compileCount: 2, quad: null });
  assert.deepEqual(result.firstSecond, { flushMs: 12, compileCount: 3, workerCpuMinMs: 9.7, workerCpuMaxMs: 10.7 });
});

const init = 'CreatePipelineAsyncEvent::InitializeImpl';
const finish = 'SkiaOutputSurfaceImplOnGpu::FinishPaintRenderPass';
const quad = 'RP((BGRA8+D16 x1).rgba) + PerEdgeAAQuadRenderStep + LocalMatrix[ImageShaderClamp(0)+PreAlpha] SrcOver';

test('first-frame quad overlap counts only nested compiles and merges concurrent intervals', () => {
  const rows = trace();
  const add = (name, tid, ts, dur, label, pid = 3) => rows.push({ name, pid, tid, ts, dur, ph: 'X', args: { label } });
  add(init, 5, 1500, 6500, quad);
  add(init, 6, 4500, 8500, quad.replace('ImageShaderClamp', 'HardwareImage'));
  add(init, 7, 8000, 4000, 'BitmapTextRenderStep[Mask]');
  add('CompileShaderDXC', 7, 10000, 1000);
  add(finish, 4, 7500, 1500);
  add('SkiaOutputSurfaceImplOnGpu::FinishPaintCurrentFrame', 4, 11500, 1500);
  add(finish, 5, 2000, 10000);
  add(finish, 4, 2000, 10000, undefined, 9);
  // Compiles span 3–7 and 5–10. Flushes cover 2–7.5 and 9–12.
  assert.deepEqual(measureFirstFrame(rows).firstFrame.quad, {
    initCount: 2, compileCount: 2, compileMs: 7, compileInFlushMs: 5.5, initInFinishPaintMs: 2,
  });
});

test('first-frame quad measurement distinguishes missing evidence from zero overlap', () => {
  const rows = trace();
  const parent = { name: init, pid: 3, tid: 5, ts: 3100, dur: 5000, ph: 'X', args: { label: quad } };
  const paint = { name: finish, pid: 3, tid: 4, ts: 9000, dur: 500, ph: 'X' };
  const measure = (...extra) => measureFirstFrame([...rows, ...extra]).firstFrame.quad;
  assert.equal(measure(), null);
  assert.equal(measure({ ...parent, pid: 8 }), null);
  assert.equal(measure({ ...parent, args: { label: 'OtherPerEdgeAAQuadRenderStep' } }), null);
  assert.equal(measure({ ...parent, ts: 15000 }), null);
  assert.equal(measure(parent).initInFinishPaintMs, null);
  // The compile starts before its possible parent. Do not guess from overlap.
  assert.deepEqual(measure(parent, paint), {
    initCount: 1, compileCount: 0, compileMs: 0, compileInFlushMs: 0, initInFinishPaintMs: 0,
  });
  assert.throws(() => measure(parent, { ...parent }), /overlap/);
  const missingThread = { ...parent, tid: undefined, ts: 2900 };
  assert.throws(() => measure(missingThread), /thread ID/);
  assert.throws(() => measure(parent, { ...missingThread, name: 'CompileShaderFXC' }), /thread ID/);
});

test('desktop frame trace distinguishes a warm cache from missing instrumentation', () => {
  const warm = trace().filter(e => !e.name.startsWith('CompileShader'));
  assert.equal(measureFirstFrame(warm).firstFrame.compileCount, 0);
  assert.throws(() => measureFirstFrame(warm.map(e => ({ ...e, cat: 'gpu' }))), /gpu.dawn/);
  assert.throws(() => measureFirstFrame(warm.filter(e => e.name !== 'end')), /second/);
});

test('desktop frame trace rejects missing or conflicting frame evidence', () => {
  const rows = trace();
  const without = name => rows.filter(e => e.name !== name);
  for (const name of ['navigationStart', 'firstContentfulPaint', submit, 'thread_name', flush, worker]) {
    assert.throws(() => measureFirstFrame(without(name)), undefined, name);
  }
  const conflicting = rows.map(e => e.ph === 'b' && e.id2.local === '0x2' ? { ...e, ts: 3000 } : e);
  assert.throws(() => measureFirstFrame(conflicting), /submission/);
  assert.throws(() => measureFirstFrame(rows.filter(e => e.ts !== 2000)), /submission/);
});

test('desktop frame trace refuses to guess across duplicate or malformed events', () => {
  const rows = trace();
  const start = rows.find(e => e.ts === 2000 && e.id2?.local === '0x1');
  const single = rows.filter(e => e.id2?.local !== '0x2');
  assert.throws(() => measureFirstFrame([...single, { ...start, ts: 11000 }]), /submission/);
  for (const name of [worker, 'CompileShaderFXC']) {
    const event = rows.find(e => e.name === name && e.ts < 5000);
    assert.throws(() => measureFirstFrame([...rows, { ...event }]), /overlap/);
    assert.throws(() => measureFirstFrame([...rows, { ...event, ts: event.ts + 1 }]), /overlap/);
    assert.throws(() => measureFirstFrame([...rows, { ...event, dur: '4000' }]), /duration/);
  }
});
