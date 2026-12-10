// CG-T24 reading: how long the engine takes on a heredoc body line that holds a long run of backslashes and then a character.
// The readings are RECORDED on every CI leg as skipped subtests named with the numbers (the runner prints one SKIPPED line for
// each), and asserted for nothing but a verdict. A reading is a fact about this runner, never a pass or a fail.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from './parser.mjs';
import { _dialectWorkForTests } from './tokenizer.mjs';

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

// The time budget, the outer bound. The fixed engine reads 0.0 to 0.3 ms at m = 40,000 on this box, so 750 ms is far above its
// noise. The unfixed engine (fa9c5a6) read 1,377 to 5,195 ms at m = 40,000 on the six CI legs (scratchpad/46g/ci-A.txt), so
// 750 ms still fails it on every leg with headroom to spare. A timer ratio is not asserted: sub-millisecond readings are noise.
const CG_T24_BUDGET_MS = 750;
test('CG-T24: a long backslash run fits the time budget', () => {
  const big = readings.find((r) => r.m === 40000);
  assert.ok(big.ms <= CG_T24_BUDGET_MS, `m=40000 took ${big.ms.toFixed(1)} ms, budget ${CG_T24_BUDGET_MS} ms`);
});

// The work, not the time: the backward walk counts the backslashes it steps over (_dialectWorkForTests). Each heredoc
// is read by two dialects, so a line that ends in m backslashes is walked twice: at most 2m steps. Doubling m at most
// doubles the steps (linear), and a line that ends in x is never walked. WALK_SLACK covers fixed per-parse steps.
const WALK_STEPS_PER_BACKSLASH = 2;
const WALK_SLACK = 16;
test('CG-T24: the backward walk costs work linear in the run, and a line ending in x costs none', () => {
  const steps = (input) => {
    _dialectWorkForTests.reset();
    parseCommand(input);
    return _dialectWorkForTests.backslashSteps();
  };
  let prev = null;
  for (const m of READING_M) {
    const endsInRun = steps('<<EOF\n' + BS.repeat(m) + '\nEOF\nrm -rf x\nEOF\n');
    assert.ok(endsInRun <= WALK_STEPS_PER_BACKSLASH * m + WALK_SLACK, `m=${m}: ${endsInRun} steps > ${WALK_STEPS_PER_BACKSLASH * m + WALK_SLACK}`);
    if (prev !== null) {
      assert.ok(endsInRun <= 2 * prev + WALK_SLACK, `m=${m}: steps ${prev} -> ${endsInRun}, more than double`);
    }
    assert.equal(steps('<<EOF\n' + BS.repeat(m) + 'x\nEOF\nrm -rf x\nEOF\n'), 0, `m=${m}: a line that ends in x was walked`);
    prev = endsInRun;
  }
});
