// Tests for scripts/lib/git-probes.mjs: the deadline cap. An environment override may only SHORTEN the named 30 s default (LOW-1, 30a-rev2 in CoalBoard).
// Without the cap, a huge override lifts the git deadline in practice; this file pins it, so a mutant that drops the Math.min goes red.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gitDeadlineMs } from './git-probes.mjs';

test('gitDeadlineMs: an override larger than the named default yields the default', () => {
  assert.equal(gitDeadlineMs('999999'), 30000);
});

test('gitDeadlineMs: an override smaller than the named default yields itself', () => {
  assert.equal(gitDeadlineMs('5000'), 5000);
});

test('gitDeadlineMs: no override, or one that is not a positive number, yields the named default', () => {
  assert.equal(gitDeadlineMs(undefined), 30000);
  assert.equal(gitDeadlineMs('0'), 30000);
  assert.equal(gitDeadlineMs('-5'), 30000);
  assert.equal(gitDeadlineMs('abc'), 30000);
});
