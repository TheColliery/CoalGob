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

test('a long run of backslashes in a heredoc body line is timed on every leg (CG-T24 reading)', async (t) => {
  const readings = [];
  let prevMs = null;
  for (const m of READING_M) {
    const { ms, verdict } = bestMs(shape(m));
    const ratio = prevMs === null ? 'n/a' : (ms / prevMs).toFixed(2);
    readings.push({ m, ms, ratio, verdict });
    t.diagnostic(`CG-T24 reading: m=${m} ms=${ms.toFixed(1)} ratio=${ratio} verdict=${verdict}`);
    prevMs = ms;
  }
  for (const r of readings) {
    await t.test(`CG-T24 reading: m=${r.m} ms=${r.ms.toFixed(1)} ratio=${r.ratio}`, (st) => {
      st.skip('reading only');
    });
  }
  assert.ok(readings.every((r) => typeof r.verdict === 'string' && r.verdict.length > 0), JSON.stringify(readings));
});
