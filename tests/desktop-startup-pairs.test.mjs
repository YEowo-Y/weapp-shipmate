import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compareStartupPairs } from '../scripts/desktop-startup-pairs.mjs';

const row = (variant, browser, webView, paint) => ({
  variant, processToBrowserMs: browser, browserToNavigationMs: webView, navigationToFcpMs: paint,
});
const runs = [
  row('before', 10, 30, 60), row('after', 40, 40, 80),
  row('after', 10, 20, 50), row('before', 10, 40, 60),
  row('after', 30, 30, 70), row('before', 30, 50, 90),
  row('before', 20, 70, 30), row('after', 20, 60, 70),
];

test('startup comparison separates paired change, launch position and actual start intervals', () => {
  const offsets = [0, 5100, 13000, 18000, 26000, 31000, 39100, 44300];
  const result = compareStartupPairs(runs.map((r, i) => ({ ...r, startedMs: offsets[i] })));
  assert.equal(result.pairs, 4);
  assert.deepEqual(result.precedingIntervalMs, { first: 8000, second: 5050 });
  assert.deepEqual(result.processToFcpMs, {
    before: 115, after: 140, pairedDelta: 0, afterFirstDelta: -35, afterSecondDelta: 45,
    secondMinusFirst: 35, medianContribution: 25,
  });
  assert.equal(result.secondSlowerPairs, 4);
  assert.equal(result.processToNavigationMs.pairedDelta, -15);
});

test('the median gap uses stages from the middle launches, not independent phase medians', () => {
  const result = compareStartupPairs(runs);
  assert.equal(result.precedingIntervalMs, null);
  // The middle launches total 110 and 120 before, 130 and 150 after.
  assert.equal(result.processToBrowserMs.medianContribution, 10);
  assert.equal(result.browserToNavigationMs.medianContribution, -10);
  assert.equal(result.navigationToFcpMs.medianContribution, 25);
  assert.equal(result.navigationToFcpMs.after - result.navigationToFcpMs.before, 10);
});

test('startup comparison rejects missing, unbalanced or malformed pairs and ambiguous clocks', () => {
  const malformed = [null, [], runs.slice(1), runs.slice(2), [...runs.slice(0, 2), ...runs.slice(6)],
    [runs[0], runs[3], runs[2], runs[1]], [null, ...runs.slice(1)]];
  for (const patch of [{ variant: 'other' }, { processToBrowserMs: -1 }, { browserToNavigationMs: '0' },
    { navigationToFcpMs: NaN }, { navigationToFcpMs: Infinity }, { startedMs: 10 }]) {
    malformed.push([{ ...runs[0], ...patch }, ...runs.slice(1)]);
  }
  for (const startedMs of [0, -1, null]) malformed.push(runs.map(r => ({ ...r, startedMs })));
  for (const input of malformed) assert.throws(() => compareStartupPairs(input));
});

test('CLI distinguishes invalid input without printing data or local paths', t => {
  const script = fileURLToPath(new URL('../scripts/desktop-startup-pairs.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'startup-pairs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'private-startup-path.json');
  const run = () => spawnSync(process.execPath, [script, file], { encoding: 'utf8' });
  function fails(message) {
    const result = run();
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), message);
  }
  fails('Could not read startup pairs JSON file');
  writeFileSync(file, 'private content');
  fails('Invalid startup pairs JSON');
  writeFileSync(file, JSON.stringify([...runs.slice(0, 2), ...runs.slice(6)]));
  fails('Unbalanced launch order');
  writeFileSync(file, JSON.stringify(runs));
  const result = run();
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout), compareStartupPairs(runs));
});
