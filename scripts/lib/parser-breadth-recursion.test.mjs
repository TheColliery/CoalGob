// 35a item 2 (breadth rows P3, H6, F6): every DESTRUCTION finding carries a boolean `recursive` field. It is true when the removal
// takes the folder's contents: rm -r/-R/-rf/-fr/--recursive; rmdir with a cmd /s switch; rd /s; del /s; Remove-Item and rmdir with a
// PowerShell -Recurse flag (unique-prefix abbreviations included; -Recurse:$false is not one). A POSIX rmdir removes only an empty
// folder, so it reads false. Redirect truncation, truncate and unlink read false.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from './parser.mjs';

const recursiveOf = (cmd) => {
  const r = parseCommand(cmd);
  assert.equal(r.verdict, 'DESTRUCTION', `expected DESTRUCTION for: ${cmd}`);
  return r.findings[0].recursive;
};

test('recursion flag: rm -r, -R, -rf, -fr, and --recursive read true', () => {
  assert.equal(recursiveOf('rm -r build'), true);
  assert.equal(recursiveOf('rm -R build'), true);
  assert.equal(recursiveOf('rm -rf build'), true);
  assert.equal(recursiveOf('rm -fr build'), true);
  assert.equal(recursiveOf('rm --recursive build'), true);
});

test('recursion flag: a plain rm of a file reads false, and so do the non-recursive short flags', () => {
  assert.equal(recursiveOf('rm a.txt'), false);
  assert.equal(recursiveOf('rm -f build'), false);
  assert.equal(recursiveOf('rm -i build'), false);
});

test('recursion flag: a POSIX rmdir removes only an empty folder, so it reads false', () => {
  assert.equal(recursiveOf('rmdir x'), false);
  assert.equal(recursiveOf('rmdir emptied-folder'), false);
});

test('recursion flag: a cmd rmdir /s, rd /s, and a PowerShell rmdir -Recurse read true', () => {
  assert.equal(recursiveOf('rmdir /s /q x'), true);
  assert.equal(recursiveOf('rd /s /q ..'), true);
  assert.equal(recursiveOf('rmdir -Recurse ..'), true);
});

test('recursion flag: Remove-Item -Recurse (and its unique prefix) reads true; the bare cmdlet and -Recurse:$false read false', () => {
  assert.equal(recursiveOf('Remove-Item -Recurse ..'), true);
  assert.equal(recursiveOf('Remove-Item -Rec ..'), true);
  assert.equal(recursiveOf('Remove-Item -Recurse:$true ..'), true);
  assert.equal(recursiveOf('Remove-Item ..'), false);
  assert.equal(recursiveOf('Remove-Item -Recurse:$false x'), false);
});

test('recursion flag: del /s reads true, and a plain del and unlink read false', () => {
  assert.equal(recursiveOf('del /s /q x'), true);
  assert.equal(recursiveOf('del x'), false);
  assert.equal(recursiveOf('unlink x'), false);
});

test('recursion flag: truncate reads false', () => {
  assert.equal(recursiveOf('truncate -s 0 x'), false);
});

test('recursion flag: every DESTRUCTION finding carries the field, including a redirect truncation', () => {
  const r = parseCommand('echo hi > out.txt');
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(typeof r.findings[0].recursive, 'boolean');
  assert.equal(r.findings[0].recursive, false);
});

test('recursion flag: a multi-target rm -rf reads true on every finding', () => {
  const r = parseCommand('rm -rf a b');
  assert.equal(r.findings.length, 2);
  assert.ok(r.findings.every((f) => f.recursive === true));
});

// 35a item 2 follow-up (A3): GNU long options accept any unique prefix. rm's long options that start with r: only --recursive.
test('recursion flag (A3): rm --r (a unique prefix of --recursive) reads true', () => {
  assert.equal(recursiveOf('rm --r build'), true);
});

test('recursion flag (A3): rm --re (a unique prefix of --recursive) reads true', () => {
  assert.equal(recursiveOf('rm --re build'), true);
});

test('recursion flag (A3): rm --rec (a unique prefix of --recursive) reads true', () => {
  assert.equal(recursiveOf('rm --rec build'), true);
});

test('recursion flag (A3): rm --recur (a unique prefix of --recursive) reads true', () => {
  assert.equal(recursiveOf('rm --recur build'), true);
});

test('recursion flag (A3): rm --recursiv (a unique prefix of --recursive) reads true', () => {
  assert.equal(recursiveOf('rm --recursiv build'), true);
});

test('recursion flag (A3): rm --d (a prefix of --dir, which removes only an empty folder) reads false', () => {
  assert.equal(recursiveOf('rm --d build'), false);
});

// 35a item 2 follow-up (A3): del is the PowerShell alias of Remove-Item, so its -Recurse switch and unique prefixes count as a recursion.
test('recursion flag (A3): del -Recurse (PowerShell -Recurse on the del alias) reads true, and the inner target is kept', () => {
  const full = parseCommand('del -Recurse build');
  assert.equal(full.verdict, 'DESTRUCTION');
  assert.equal(full.findings[0].target, 'build');
  assert.equal(full.findings[0].recursive, true);
});

test('recursion flag (A3): del -Rec (a unique prefix of -Recurse) reads true', () => {
  assert.equal(recursiveOf('del -Rec build'), true);
});

test('recursion flag (A3): del -r (a unique prefix of -Recurse) reads true', () => {
  assert.equal(recursiveOf('del -r build'), true);
});

test('recursion flag (A3): del -Recurse:$false is not a recursion and reads false', () => {
  assert.equal(recursiveOf('del -Recurse:$false build'), false);
});
