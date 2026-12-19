// Provenance: ported from CoalBoard's scripts/lib/test-teardown.test.mjs (commit a80d2b3). Ticket labels in the body (16e, 29gl, T-16e-2, CWK2-041) are CoalBoard's.
// Zero-dep tests for scripts/lib/test-teardown.mjs (16e, CWK2-041). The held-cwd test is the red the helper exists for: on Windows a plain fs.rmSync of a
// directory a live child holds as its cwd raises EPERM/EBUSY, and removeTree clears it once the child lets go. On POSIX the removal succeeds either way, so
// the held-cwd leg passes there without proving the cure; the budget and the code split are proved on every platform through the injected rm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { removeTree } from './test-teardown.mjs';

const hold = (code) => Object.assign(new Error(`${code}: held`), { code });
// 29gl: the guard accepts only a target under the OS temp folder, so the injected-rm legs name a path there (the target string is the only change).
const UNUSED = path.join(os.tmpdir(), 'cb-teardown-unused');

// T-16e-2 (CodeRabbit t126): whether a live child's cwd blocks a plain removal is a property of the volume, so the leg PROBES it with one plain rmSync and skips visibly where it
// does not block (POSIX, usually). The injected-clock legs below prove the loop on every platform; this is the one skippable leg and it stands alone.
test('removeTree removes a temp project while a child process still holds it as its cwd', async (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cb-teardown-held-')));
  const child = spawn(process.execPath, ['-e', "process.stdout.write('ready\\n'); setTimeout(() => {}, 2000);"], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
  // hooks run in registration order: the child is stopped first, then the directory goes (removeTree waits out the exit lag; a failed run leaves nothing behind)
  t.after(() => child.kill());
  t.after(() => removeTree(dir));
  await new Promise((resolve, reject) => { child.once('error', reject); child.stdout.once('data', resolve); });
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* blocked: the case removeTree exists for */ }
  if (!fs.existsSync(dir)) { t.skip('a live child cwd does not block a plain removal on this volume (capability probe), so the held-cwd case cannot be built here'); return; }
  removeTree(dir); // synchronous: the child's own timer lets go while this waits
  assert.equal(fs.existsSync(dir), false, 'the held directory is gone once the child exits');
});

test('removeTree retries a hold code with fresh calls and returns when one succeeds', () => {
  let calls = 0;
  const rm = () => { calls += 1; if (calls < 3) throw hold(calls === 1 ? 'EBUSY' : 'ENOTEMPTY'); };
  removeTree(UNUSED, { rm, pollMs: 1, budgetMs: 5000 });
  assert.equal(calls, 3);
});

// T-16e-2: the budget is judged on an INJECTED clock (now) that only the injected wait advances, so the test asserts exact retries and the deadline with no wall time.
test('removeTree gives up at the budget with the hold error, so a real leak stays loud', () => {
  let calls = 0;
  let clock = 0;
  const rm = () => { calls += 1; throw hold('EPERM'); };
  assert.throws(() => removeTree(UNUSED, { rm, pollMs: 50, budgetMs: 200, now: () => clock, wait: (ms) => { clock += ms; } }), (e) => e.code === 'EPERM');
  assert.equal(calls, 5, 'one call at each of clock 0, 50, 100, 150 and 200, then the deadline');
  assert.equal(clock, 200, 'it kept trying exactly until the budget, and did not wait past it');
});

test('removeTree before the deadline keeps retrying: one poll short of the budget it is still trying', () => {
  let calls = 0;
  let clock = 0;
  const rm = () => { calls += 1; if (clock < 150) throw hold('EBUSY'); };
  removeTree(UNUSED, { rm, pollMs: 50, budgetMs: 200, now: () => clock, wait: (ms) => { clock += ms; } });
  assert.equal(calls, 4, 'it succeeded on the call at clock 150, inside the budget');
});

test('removeTree never retries a code that is not a hold: it throws at once', () => {
  let calls = 0;
  const rm = () => { calls += 1; throw hold('EACCES'); };
  assert.throws(() => removeTree(UNUSED, { rm, pollMs: 1, budgetMs: 5000 }), (e) => e.code === 'EACCES');
  assert.equal(calls, 1);
});

test('removeTree on a path that is already gone is a no-op (force)', () => {
  const gone = path.join(os.tmpdir(), 'cb-teardown-never-made-' + process.pid);
  assert.doesNotThrow(() => removeTree(gone));
});

// 29gl: containment before any delete. Every leg below either deletes a folder it owns under os.tmpdir() or uses an injected rm that must never be called.
test('removeTree refuses a folder outside its root and deletes nothing', (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cb-teardown-sibling-')));
  t.after(() => removeTree(parent));
  const rootA = path.join(parent, 'a');
  const folderB = path.join(parent, 'b');
  fs.mkdirSync(rootA);
  fs.mkdirSync(folderB);
  const marker = path.join(folderB, 'marker.txt');
  fs.writeFileSync(marker, 'x');
  assert.throws(() => removeTree(folderB, { root: rootA }), (e) => e instanceof Error && e.message.includes(folderB) && e.message.includes(rootA));
  assert.equal(fs.existsSync(marker), true, 'the marker in the refused folder survives');
});

test('removeTree refuses an empty target before any delete', () => {
  let calls = 0;
  const rm = () => { calls += 1; };
  assert.throws(() => removeTree('', { rm }), (e) => e instanceof Error);
  assert.equal(calls, 0);
});

test('removeTree refuses the root itself as a target', () => {
  let calls = 0;
  const rm = () => { calls += 1; };
  assert.throws(() => removeTree(os.tmpdir(), { rm }), (e) => e instanceof Error);
  assert.equal(calls, 0);
});

test('removeTree with no root option refuses a target outside the OS temp folder', () => {
  let calls = 0;
  const rm = () => { calls += 1; };
  assert.throws(() => removeTree(path.join(os.tmpdir(), '..', 'cb-teardown-outside'), { rm }), (e) => e instanceof Error);
  assert.equal(calls, 0);
});

test('removeTree removes a folder inside its root', (t) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cb-teardown-inside-')));
  t.after(() => removeTree(parent));
  const rootA = path.join(parent, 'a');
  const inner = path.join(rootA, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  fs.writeFileSync(path.join(inner, 'marker.txt'), 'x');
  removeTree(inner, { root: rootA });
  assert.equal(fs.existsSync(inner), false, 'the folder inside the root is removed as before');
});

// 61g1: THE PATH THAT IS CHECKED IS THE PATH THAT IS DELETED. Each cell names a spelling the teardown must judge the way the system reads it. A link is a
// Windows junction (a POSIX symlink on the other legs). A link that cannot be made skips visibly in its own test, never a bare return.
const spell = (...parts) => parts.join(path.sep); // a plain join: no normalising, so a '..' stays in the string the teardown is handed
function makeLink(target, link) {
  try { fs.symlinkSync(target, link, 'junction'); return true; } catch { return false; }
}
function parentFolder(t, tag) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `cb-teardown-${tag}-`)));
  t.after(() => removeTree(parent));
  return parent;
}
function markedFolder(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const marker = path.join(dir, 'marker.txt');
  fs.writeFileSync(marker, 'x');
  return marker;
}

// The spelling reaches the folder outside the root through a link and a '..': the teardown must refuse it, not judge the text and delete through the link.
test('removeTree refuses a link then .. spelling that reaches a folder outside the root, and keeps that folder', (t) => {
  const parent = parentFolder(t, 'dotdot-link');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const outsideMarker = markedFolder(path.join(parent, 'outside'));
  if (!makeLink(path.join(parent, 'outside'), path.join(root, 'link'))) { t.skip('a link cannot be made on this account, so the link-then-.. cell cannot be built here'); return; }
  assert.throws(() => removeTree(spell(root, 'link', '..', 'outside'), { root }), (e) => e instanceof Error && e.message.includes('..'));
  assert.equal(fs.existsSync(outsideMarker), true, 'the folder the spelling reaches outside the root survives');
});

test('removeTree refuses a link then .. spelling to a folder that does not exist yet, and deletes nothing', (t) => {
  const parent = parentFolder(t, 'dotdot-missing');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const outsideMarker = markedFolder(path.join(parent, 'outside'));
  if (!makeLink(path.join(parent, 'outside'), path.join(root, 'link'))) { t.skip('a link cannot be made on this account, so the link-then-.. missing cell cannot be built here'); return; }
  assert.throws(() => removeTree(spell(root, 'link', '..', 'missing'), { root }), (e) => e instanceof Error);
  assert.equal(fs.existsSync(outsideMarker), true, 'the folder outside the root survives');
});

test('removeTree refuses a .. after a folder that does not exist, and keeps the folder the spelling names', (t) => {
  const parent = parentFolder(t, 'missing-dotdot');
  const root = path.join(parent, 'root');
  const kept = markedFolder(path.join(root, 'kept'));
  assert.throws(() => removeTree(spell(root, 'missing', '..', 'kept'), { root }), (e) => e instanceof Error);
  assert.equal(fs.existsSync(kept), true, 'the folder kept inside the root survives');
});

test('removeTree refuses a link inside the root that points outside it, and keeps the folder it points to', (t) => {
  const parent = parentFolder(t, 'escape-link');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const outsideMarker = markedFolder(path.join(parent, 'outside'));
  if (!makeLink(path.join(parent, 'outside'), path.join(root, 'escape'))) { t.skip('a link cannot be made on this account, so the escaping-link cell cannot be built here'); return; }
  assert.throws(() => removeTree(path.join(root, 'escape'), { root }), (e) => e instanceof Error);
  assert.equal(fs.existsSync(outsideMarker), true, 'the folder the link points to outside the root survives');
});

// A trailing separator names a folder. Windows reads the spelling as the file, and macOS's realpath accepts it, so the teardown must refuse it on every platform
// whatever the system's stat says; the stat result is only a diagnostic here.
test('removeTree refuses a file spelled with a trailing separator on every platform, and deletes nothing', (t) => {
  const parent = parentFolder(t, 'trailing-sep');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const file = path.join(root, 'file.txt');
  fs.writeFileSync(file, 'x');
  const spelled = file + path.sep;
  let reading = 'file';
  try { fs.statSync(spelled); } catch (e) { reading = e.code; }
  t.diagnostic(`the system's own reading (stat) of the trailing-separator spelling: ${reading}`);
  // On every platform the spelling names a folder, so the teardown refuses it before rm is reached, whatever the system reads.
  let calls = 0;
  assert.throws(() => removeTree(spelled, { root, rm: () => { calls += 1; } }), (e) => e instanceof Error);
  assert.equal(calls, 0, 'rm was never called for a file spelled as a folder');
  assert.equal(fs.existsSync(file), true, 'the file survives');
});

// A final '.' segment names a folder as a trailing separator does, but it ends in no separator, so the trailing-separator check never sees it. The teardown
// refuses the segment before anything resolves, on every platform, and the spy is never called.
test('removeTree refuses a file spelled with a final . segment on every platform, and deletes nothing', (t) => {
  const parent = parentFolder(t, 'dot-segment');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root);
  const file = path.join(root, 'file.txt');
  fs.writeFileSync(file, 'x');
  let calls = 0;
  const rm = () => { calls += 1; };
  for (const spelled of [file + path.sep + '.', file + '/.', file + '\\.']) {
    assert.throws(() => removeTree(spelled, { root, rm }), (e) => e instanceof Error, `refused: ${JSON.stringify(spelled)}`);
  }
  assert.equal(calls, 0, 'rm was never called for a file spelled with a . segment');
  assert.equal(fs.existsSync(file), true, 'the file survives');
});

// The real path is the one rm receives. The spy never deletes, so this cell is safe on every platform and is the cell that kills mutant A.
test('removeTree hands rm the real path of a link inside the root that points to a folder inside the root', (t) => {
  const parent = parentFolder(t, 'real-path');
  const root = path.join(parent, 'root');
  const inner = path.join(root, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  if (!makeLink(inner, path.join(root, 'alias'))) { t.skip('a link cannot be made on this account, so the real-path cell cannot be built here'); return; }
  const seen = [];
  removeTree(path.join(root, 'alias'), { root, rm: (p) => { seen.push(p); } });
  assert.deepEqual(seen, [fs.realpathSync.native(inner)], 'rm received the real path, not the link spelling');
});

test('removeTree hands rm the real path when the target is spelled relative to the working folder', (t) => {
  const parent = parentFolder(t, 'relative-real');
  const root = path.join(parent, 'root');
  const inner = path.join(root, 'inner');
  fs.mkdirSync(inner, { recursive: true });
  const before = process.cwd();
  const seen = [];
  process.chdir(root);
  try {
    removeTree('inner', { root, rm: (p) => { seen.push(p); } });
  } finally {
    process.chdir(before); // restored before the parent folder is removed in t.after, so no live cwd blocks it
  }
  assert.deepEqual(seen, [fs.realpathSync.native(inner)], 'rm received the real path of the relative target');
});

// Mutant B: with the empty-target refusal removed, the working folder (inside the root) would be judged and handed to rm. The spy must never be called.
test('removeTree refuses an empty target even when the working folder sits inside the root', (t) => {
  const parent = parentFolder(t, 'empty-cwd');
  const work = path.join(parent, 'work');
  fs.mkdirSync(work);
  const before = process.cwd();
  let calls = 0;
  process.chdir(work);
  try {
    assert.throws(() => removeTree('', { root: parent, rm: () => { calls += 1; } }), (e) => e instanceof Error);
  } finally {
    process.chdir(before);
  }
  assert.equal(calls, 0, 'rm was never called for the empty target');
});
