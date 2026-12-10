// CG-T24 reading: how long the engine takes on a heredoc body line that holds a long run of backslashes and then a character.
// The readings are RECORDED on every CI leg as skipped subtests named with the numbers (the runner prints one SKIPPED line for
// each), and asserted for nothing but a verdict. A reading is a fact about this runner, never a pass or a fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from './parser.mjs';

const BS = String.fromCharCode(92);
const READING_M = [5000, 10000, 20000, 40000];
const BEST_OF = 3;

// One heredoc whose body line is m backslashes then x: the scan of each dialect reads that whole run per line.
function shape(m) {
  return '<<EOF\n' + BS.repeat(m) + 'x\nEOF\nrm -rf x\nEOF\n';
}

function bestMs(input) {
  let best = Infinity;
  let verdict = '';
  for (let r = 0; r < BEST_OF; r++) {
    const t0 = process.hrtime.bigint();
    const v = parseCommand(input);
    best = Math.min(best, Number(process.hrtime.bigint() - t0) / 1e6);
    verdict = v.verdict;
  }
  return { ms: best, verdict };
}

// The readings are measured when the file loads, so each one is a TOP-LEVEL skipped test. The runner reads top-level results
// only (wave-run.mjs parseTap: "a nested subtest is not a top-level result"), so a skipped subtest would never print a
// SKIPPED line; a top-level skip prints one on every leg, with its name carrying the numbers.
let prevMs = null;
const readings = READING_M.map((m) => {
  const { ms, verdict } = bestMs(shape(m));
  const ratio = prevMs === null ? 'n/a' : (ms / prevMs).toFixed(2);
  prevMs = ms;
  return { m, ms, ratio, verdict };
});

for (const r of readings) {
  test(`CG-T24 reading: m=${r.m} ms=${r.ms.toFixed(1)} ratio=${r.ratio}`, { skip: 'reading only' }, () => {});
}

test('every CG-T24 reading returned a verdict, so the file is never VACUOUS', () => {
  assert.ok(readings.every((r) => typeof r.verdict === 'string' && r.verdict.length > 0), JSON.stringify(readings));
});

// CG-T24 red row: linear work, named budgets. A run of m backslashes must cost about m, not m squared, so a doubling of m
// may cost at most DOUBLING_RATIO_MAX (linear doubles by ~2, quadratic by ~4), and the largest reading must fit the budget.
const CG_T24_BUDGET_MS = 750;
const DOUBLING_RATIO_MAX = 3;
test('CG-T24: the time for a long backslash run grows linearly and fits the budget', () => {
  const big = readings.find((r) => r.m === 40000);
  assert.ok(big.ms <= CG_T24_BUDGET_MS, `m=40000 took ${big.ms.toFixed(1)} ms, budget ${CG_T24_BUDGET_MS} ms`);
  for (let i = 1; i < readings.length; i++) {
    const ratio = readings[i].ms / readings[i - 1].ms;
    assert.ok(ratio <= DOUBLING_RATIO_MAX, `m=${readings[i - 1].m}->${readings[i].m} ratio ${ratio.toFixed(2)} > ${DOUBLING_RATIO_MAX}`);
  }
});
