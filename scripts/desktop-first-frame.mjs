// Offline only. Use a single-window test profile and a WebView2 JSON startup
// trace with loading,cc,benchmark,viz,gpu,gpu.dawn. Never publish raw traces.
// Run: node scripts/desktop-first-frame.mjs <trace.json>
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ms = us => Math.round(us) / 1000;

class TraceError extends Error {}

function only(items, label) {
  if (items.length !== 1) throw new TraceError(`Expected one ${label}`);
  return items[0];
}

// A reporter ID can be reused. Pair the end at FCP with its own preceding
// begin, even if a different frame has already been submitted on this thread.
function submission(events, fcp) {
  const spans = events.filter(e => e.pid === fcp.pid && e.ts <= fcp.ts
    && e.name === 'SubmitCompositorFrameToPresentationCompositorFrame')
    .sort((a, b) => a.ts - b.ts);
  const open = new Map();
  const times = new Set();
  for (const e of spans) {
    if (typeof e.id2?.local !== 'string' || !Number.isFinite(e.ts)) throw new TraceError('Invalid submission');
    const key = `${e.tid}/${e.id2.local}`;
    if (e.ph === 'b') {
      if (open.has(key)) throw new TraceError('Ambiguous submission begin');
      open.set(key, e.ts);
    }
    if (e.ph === 'e') {
      if (e.ts === fcp.ts) times.add(open.get(key));
      open.delete(key);
    }
  }
  // Main and compositor reporters can describe the same presentation.
  const start = only([...times], 'submission time');
  if (!Number.isFinite(start)) throw new TraceError('Missing submission begin');
  return start;
}

// Counting nested or duplicated records on the same thread would overstate work.
function checkThreads(events) {
  const ends = new Map();
  for (const e of events) {
    if (!Number.isSafeInteger(e.tid)) throw new TraceError('Missing or invalid GPU thread ID');
    if (e.ts < ends.get(e.tid)) throw new TraceError('Unexpected same-thread overlap');
    ends.set(e.tid, e.ts + e.dur);
  }
}

// Clip before merging. Concurrent CPU threads must not inflate elapsed time.
function duration(spans, start, end) {
  let cursor = start;
  let elapsed = 0;
  for (const { ts, dur } of spans) {
    const stop = Math.min(end, ts + dur);
    elapsed += Math.max(0, stop - Math.max(cursor, ts));
    cursor = Math.max(cursor, stop);
  }
  return elapsed;
}

// Only attribute a compiler slice to its enclosing quad initialization on
// the same GPU-process thread. Concurrent work can overlap both raster and
// compositor work. Neither overlap measures time spent waiting for a shader.
function quadTiming(slices, gpu, raster, compiles, start, end) {
  const inFrame = e => e.ts < end && e.ts + e.dur > start;
  const init = slices.filter(e => e.name === 'CreatePipelineAsyncEvent::InitializeImpl'
    && inFrame(e) && typeof e.args?.label === 'string' && /\bPerEdgeAAQuadRenderStep\b/.test(e.args.label));
  if (!init.length) return null;
  checkThreads(init);
  const nested = compiles.filter(e => inFrame(e) && init.some(p => p.tid === e.tid
    && p.ts <= e.ts && e.ts + e.dur <= p.ts + p.dur));
  const paint = slices.filter(e => e.tid === gpu.tid && inFrame(e)
    && (e.name === 'SkiaOutputSurfaceImplOnGpu::FinishPaintRenderPass'
      || e.name === 'SkiaOutputSurfaceImplOnGpu::FinishPaintCurrentFrame'));
  const elapsed = items => duration(items, start, end);
  const overlap = (a, b) => elapsed(a) + elapsed(b) - elapsed([...a, ...b].sort((x, y) => x.ts - y.ts));
  return {
    initCount: init.length,
    compileCount: nested.length,
    compileMs: ms(elapsed(nested)),
    compileInFlushMs: ms(overlap(nested, raster)),
    initInFinishPaintMs: paint.length ? ms(overlap(init, paint)) : null,
  };
}

export function measureFirstFrame(events) {
  const fcp = only(events.filter(e => e.name === 'firstContentfulPaint'), 'firstContentfulPaint');
  const nav = only(events.filter(e => e.name === 'navigationStart' && e.pid === fcp.pid
    && e.args?.data?.isOutermostMainFrame && e.args.frame === fcp.args?.frame
    && e.args.data.navigationId && e.args.data.navigationId === fcp.args?.data?.navigationId), 'main navigation');
  const start = submission(events, fcp);
  if (!Number.isFinite(nav.ts) || !Number.isFinite(fcp.ts) || nav.ts > start || start >= fcp.ts) {
    throw new TraceError('Invalid submission interval');
  }
  const end = nav.ts + 1_000_000;
  const gpu = only(events.filter(e => e.name === 'thread_name' && e.args?.name === 'CrGpuMain'), 'GPU main thread');
  const until = Math.max(end, fcp.ts);
  if (!events.some(e => e.pid === gpu.pid && Number.isFinite(e.ts) && e.ts >= until)) {
    throw new TraceError('Trace must cover the first second and first presentation');
  }
  const slices = events.filter(e => {
    if (e.pid !== gpu.pid || e.ph !== 'X') return false;
    if (!Number.isFinite(e.ts) || !Number.isFinite(e.dur) || e.dur < 0) throw new TraceError('Invalid GPU timestamp or duration');
    return e.dur > 0 && e.ts < until && e.ts + e.dur > nav.ts;
  }).sort((a, b) => a.ts - b.ts);
  const flush = e => e.tid === gpu.tid && e.name === 'RasterDecoderImpl::DoEndRasterCHROMIUM::Flush';
  const compile = e => e.name === 'CompileShaderFXC' || e.name === 'CompileShaderDXC';
  const raster = slices.filter(flush);
  const compiles = slices.filter(compile);
  const workers = slices.filter(e => e.name === 'DawnPlatformImpl::RunWorkerTask' && e.ts < end);
  if (!raster.length || !workers.length || !slices.some(e => e.cat?.split(',').includes('gpu.dawn'))) {
    throw new TraceError('Missing raster or Dawn events. Include gpu and gpu.dawn');
  }
  checkThreads(compiles);
  checkThreads(workers);

  // Count intersecting compiles. Intersect their union with the raster union.
  const flushTime = duration(raster, start, fcp.ts);
  const compileTime = duration(compiles, start, fcp.ts);
  const combined = duration(slices.filter(e => flush(e) || compile(e)), start, fcp.ts);
  const count = (lo, hi) => compiles.filter(e => e.ts < hi && e.ts + e.dur > lo).length;

  // Only whole-task CPU is known. A task straddling either boundary supplies
  // bounds, not an assumed uniform rate. CPU sums across threads can exceed 1 s.
  let lower = 0;
  let upper = 0;
  for (const e of workers) {
    if (!Number.isFinite(e.tdur) || e.tdur < 0) throw new TraceError('Missing Dawn thread CPU time');
    const inside = Math.min(e.ts + e.dur, end) - Math.max(e.ts, nav.ts);
    const cpu = Math.min(e.tdur, e.dur);
    lower += Math.max(0, cpu - (e.dur - inside));
    upper += Math.min(inside, cpu);
  }
  return {
    navigationToFcpMs: ms(fcp.ts - nav.ts),
    firstFrame: {
      submitToFcpMs: ms(fcp.ts - start),
      flushMs: ms(flushTime),
      compileInFlushMs: ms(flushTime + compileTime - combined),
      compileCount: count(start, fcp.ts),
      quad: quadTiming(slices, gpu, raster, compiles, start, fcp.ts),
    },
    firstSecond: {
      flushMs: ms(duration(raster, nav.ts, end)),
      compileCount: count(nav.ts, end),
      workerCpuMinMs: ms(lower),
      workerCpuMaxMs: ms(upper),
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { traceEvents } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    console.log(JSON.stringify(measureFirstFrame(traceEvents), null, 2));
  } catch (error) {
    // Parser and file errors can contain profile paths or snippets of the trace.
    console.error(error instanceof TraceError ? error.message : 'Expected a WebView2 startup trace JSON file');
    process.exitCode = 1;
  }
}
