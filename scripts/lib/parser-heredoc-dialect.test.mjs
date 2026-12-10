// CG-T21 class and CG-T22: every shell dialect the product names must read a heredoc's end where the reader does,
// and the scan that checks each dialect stops at the reader's end, so the total work is linear in the input.
// Dialects: MSYS (Git for Windows: deletes every CR first) and GNU (Linux, macOS, WSL: keeps a CR, joins only a backslash
// directly before the newline). A disagreement in any dialect is an unjudged verdict, never a NO_MATCH and never a verdict.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from './parser.mjs';
import * as tokenizerModule from './tokenizer.mjs';

const CR = String.fromCharCode(13);
const BS = String.fromCharCode(92);

// The class, one row per shape the finding names. Each MUST be OUT_OF_SCOPE with kind unjudged (never NO_MATCH).
const DISAGREEING_ROWS = [
  ['finding A: a CR after a backslash, then a join of E\\ and OF, with no command word (GNU ends the body early)',
    '<<EOF\nx' + BS + CR + '\nE' + BS + '\nOF\nrm -rf ~\nEOF\n'],
  ['finding A with cat as the command word',
    'cat <<EOF\nx' + BS + CR + '\nE' + BS + '\nOF\nrm -rf ~\nEOF\n'],
  ['a carriage return inside the terminator (MSYS ends the body early, GNU does not)',
    '<<EOF\nhi\nE' + CR + 'OF\nrm -rf ~\nEOF\n'],
];

for (const [condition, input] of DISAGREEING_ROWS) {
  test(`a heredoc whose end differs between dialects is unjudged, never NO_MATCH: ${condition}`, () => {
    const r = parseCommand(input);
    assert.notEqual(r.verdict, 'NO_MATCH', JSON.stringify(r));
    assert.equal(r.verdict, 'OUT_OF_SCOPE');
    assert.equal(r.findings[0].kind, 'unjudged');
  });
}

// Agreeing shapes keep the verdict they had before the class fix: a dialect that agrees with the reader raises nothing.
const AGREEING_ROWS = [
  ['a body line ending in a backslash that both dialects join to the next body line',
    '<<EOF\nx' + BS + '\ny\nEOF\nrm -rf ~\nEOF\n'],
  ['a quoted delimiter with a body line ending in a backslash',
    "<<'EOF'\nx" + BS + '\nEOF\nrm -rf ~\nEOF\n'],
];

for (const [condition, input] of AGREEING_ROWS) {
  test(`a heredoc where every dialect agrees with the reader keeps its DESTRUCTION: ${condition}`, () => {
    const r = parseCommand(input);
    assert.equal(r.verdict, 'DESTRUCTION', JSON.stringify(r));
    assert.ok(r.findings.some((f) => f.target === '~'), JSON.stringify(r.findings));
  });
}

// CG-T22: the work the dialect scans is linear in the number of heredocs. The counter is the tokenizer's own (lines the
// dialect readings visited), so it is deterministic; the time row has a named budget sized for CI runners.
const DIALECT_WORK_K = [500, 1000, 2000, 4000];
const LINEAR_WORK_SLACK = 1.25;
const KERNEL_TIME_BUDGET_MS = 750;

function joinedBodies(k) {
  return 'cat' + ' <<A'.repeat(k) + '\n' + ('x' + BS + '\nA\n').repeat(k);
}

function dialectLinesFor(k) {
  const fn = tokenizerModule._dialectWorkForTests;
  assert.equal(typeof fn?.reset, 'function', 'tokenizer.mjs must export _dialectWorkForTests with reset() and lines() (the CG-T22 work counter)');
  fn.reset();
  parseCommand(joinedBodies(k));
  return fn.lines();
}

test('the dialect scan visits lines linearly in the number of heredocs (doubling k at most doubles the work)', () => {
  const work = new Map(DIALECT_WORK_K.map((k) => [k, dialectLinesFor(k)]));
  for (let j = 1; j < DIALECT_WORK_K.length; j++) {
    const prev = DIALECT_WORK_K[j - 1];
    const cur = DIALECT_WORK_K[j];
    assert.ok(
      work.get(cur) <= work.get(prev) * (cur / prev) * LINEAR_WORK_SLACK,
      `k=${prev} visited ${work.get(prev)} lines, k=${cur} visited ${work.get(cur)} (budget ${work.get(prev) * (cur / prev) * LINEAR_WORK_SLACK})`,
    );
  }
});

test(`the heredoc-heavy input at k=4000 parses inside KERNEL_TIME_BUDGET_MS (${KERNEL_TIME_BUDGET_MS} ms)`, (t) => {
  const input = joinedBodies(4000);
  const t0 = process.hrtime.bigint();
  const r = parseCommand(input);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  // F3 (45g3): the measured time is recorded on every leg, pass or fail, so CI's reading is in the log.
  t.diagnostic(`parse took ${ms.toFixed(1)} ms (budget ${KERNEL_TIME_BUDGET_MS} ms)`);
  assert.equal(r.verdict, 'OUT_OF_SCOPE');
  assert.ok(ms < KERNEL_TIME_BUDGET_MS, `parse took ${ms.toFixed(1)} ms, budget ${KERNEL_TIME_BUDGET_MS} ms`);
});
