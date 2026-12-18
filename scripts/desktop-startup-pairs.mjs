// Offline only. Run node scripts/desktop-startup-pairs.mjs <runs.json>.
// Supply untraced cold launches in chronological order, with equal numbers
// of before/after and after/before pairs. Deltas are after minus before.
// Each row has variant ("before" or "after") and three durations in ms:
// processToBrowserMs, browserToNavigationMs and navigationToFcpMs.
// Optional startedMs is the process start on one common clock, never file mtime.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const durations = ['processToBrowserMs', 'browserToNavigationMs', 'navigationToFcpMs'];
const valid = n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER;
const round = n => Math.round(n * 1000) / 1000;

class SampleError extends Error {}

function median(values) {
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return round(values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2);
}

function measure(row) {
  if (!['before', 'after'].includes(row?.variant) || !durations.every(k => valid(row[k]))) {
    throw new SampleError('Invalid startup sample');
  }
  const processToNavigationMs = row.processToBrowserMs + row.browserToNavigationMs;
  return { ...row, processToNavigationMs, processToFcpMs: processToNavigationMs + row.navigationToFcpMs };
}

// Use the same central two launches for every phase of each total median.
// Ties retain input order. Contributions describe those runs, not causation.
function central(rows) {
  const mid = rows.length / 2;
  return rows.sort((a, b) => a.processToFcpMs - b.processToFcpMs).slice(mid - 1, mid + 1);
}

export function compareStartupPairs(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length % 4) throw new SampleError('Expected complete balanced pairs');
  const pairs = [];
  const first = [], second = [];
  const timed = rows.some(r => r?.startedMs !== undefined);
  for (let i = 0; i < rows.length; i++) {
    const run = measure(rows[i]);
    if (timed) {
      if (!valid(run.startedMs) || (i && run.startedMs <= rows[i - 1].startedMs)) {
        throw new SampleError('Expected increasing process start times');
      }
      if (i) (i % 2 ? second : first).push(run.startedMs - rows[i - 1].startedMs);
    }
    if (i % 2 === 0) pairs.push({ afterFirst: run.variant === 'after' });
    const pair = pairs.at(-1);
    if (pair[run.variant]) throw new SampleError('Repeated variant in a pair');
    pair[run.variant] = run;
  }
  const ab = pairs.filter(p => !p.afterFirst);
  const ba = pairs.filter(p => p.afterFirst);
  if (ab.length !== ba.length) throw new SampleError('Unbalanced launch order');

  const before = central(pairs.map(p => p.before));
  const after = central(pairs.map(p => p.after));
  const result = {
    pairs: pairs.length,
    precedingIntervalMs: timed ? { first: median(first), second: median(second) } : null,
    secondSlowerPairs: pairs.filter(p => p.afterFirst
      ? p.before.processToFcpMs > p.after.processToFcpMs : p.after.processToFcpMs > p.before.processToFcpMs).length,
  };
  for (const key of [...durations, 'processToNavigationMs', 'processToFcpMs']) {
    const delta = p => p.after[key] - p.before[key];
    result[key] = {
      before: median(pairs.map(p => p.before[key])),
      after: median(pairs.map(p => p.after[key])),
      pairedDelta: median(pairs.map(delta)),
      afterFirstDelta: median(ba.map(delta)),
      afterSecondDelta: median(ab.map(delta)),
      secondMinusFirst: median(pairs.map(p => p.afterFirst ? -delta(p) : delta(p))),
      medianContribution: round(((after[0][key] - before[0][key]) + (after[1][key] - before[1][key])) / 2),
    };
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failure = 'Could not read startup pairs JSON file';
  try {
    const contents = readFileSync(process.argv[2], 'utf8');
    failure = 'Invalid startup pairs JSON';
    const rows = JSON.parse(contents);
    failure = 'Could not compare startup pairs';
    console.log(JSON.stringify(compareStartupPairs(rows), null, 2));
  } catch (error) {
    // File and JSON errors can include private paths or input excerpts.
    console.error(error instanceof SampleError ? error.message : failure);
    process.exitCode = 1;
  }
}
