// CG-T21 witness: a REAL shell says where each heredoc body ends, and the parser's verdict must agree with it.
// The shell side writes a script file holding the shape with `echo MARKER` where the destroyer would be, and runs it with bash.
// If the marker line executes, the shell ended the body early, so the parser must not answer NO_MATCH for that shape.
// Nothing here ever runs a destroyer: the shell runs only the echo, and the parser reads only a string.
// The probe that decides whether a bash exists is a visible skip, never a platform-name check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseCommand } from './parser.mjs';

const CR = String.fromCharCode(13);
const BS = String.fromCharCode(92);
const SHELL_TIMEOUT_MS = 10000;

// The capability probe: a bash that prints "ok" for `bash -c "echo ok"`. Decided once, by probing.
const PROBE = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8', timeout: SHELL_TIMEOUT_MS });
const BASH_OK = !PROBE.error && PROBE.status === 0 && String(PROBE.stdout).trim() === 'ok';
const BASH_SKIP_REASON = 'no bash on this box answers `bash -c "echo ok"` with ok';
const VERSION = BASH_OK
  ? String(spawnSync('bash', ['--version'], { encoding: 'utf8', timeout: SHELL_TIMEOUT_MS }).stdout).split(/\r?\n/)[0]
  : '(no bash)';

// Each shape: the text before the command line, and whether a command word precedes the heredoc.
// The shell line is `echo MARKER`; the parser line is `rm -rf x` at the same place.
const SHAPES = [
  {
    id: 'finding-A (no command word)',
    head: '<<EOF\nx' + BS + CR + '\nE' + BS + '\nOF\n',
  },
  {
    id: 'finding-A (cat as command word)',
    head: 'cat <<EOF\nx' + BS + CR + '\nE' + BS + '\nOF\n',
  },
  {
    id: 'control: the plain backslash-newline join, no CR',
    head: '<<EOF\nE' + BS + '\nOF\n',
  },
  {
    id: 'control: no backslash at all',
    head: '<<EOF\nhi\nEOF\n',
  },
];

function shapeText(head, command) {
  return head + command + '\nEOF\n';
}

// Writes the shape to a fresh temp folder, runs bash on it with argv only, and reports whether the marker line ran.
// The folder is made with mkdtemp; its teardown is registered at once, and it is removed only if its realpath lies under the temp root.
function runShell(t, shapeHead, marker) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-heredoc-shell-'));
  t.after(() => {
    const real = fs.realpathSync.native(dir);
    const root = fs.realpathSync.native(os.tmpdir());
    if (real.startsWith(root + path.sep)) {
      fs.rmSync(real, { recursive: true, force: true });
    } else {
      t.diagnostic(`teardown refused: ${real} is not under ${root}`);
    }
  });
  const file = path.join(dir, 'probe.sh');
  fs.writeFileSync(file, shapeText(shapeHead, `echo ${marker}`));
  const run = spawnSync('bash', [file], { encoding: 'utf8', timeout: SHELL_TIMEOUT_MS });
  const lines = String(run.stdout).split(/\r?\n/);
  return { ranMarker: lines.includes(marker), status: run.status, error: run.error ? String(run.error.message) : null };
}

for (const shape of SHAPES) {
  test(`a real shell and the parser agree on where the heredoc ends: ${shape.id}`, (t) => {
    if (!BASH_OK) {
      t.skip(BASH_SKIP_REASON);
      return;
    }
    const marker = 'MARKER-' + shape.id.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    t.diagnostic(`bash: ${VERSION}`);
    const shell = runShell(t, shape.head, marker);
    const parserVerdict = parseCommand(shapeText(shape.head, 'rm -rf x'));
    t.diagnostic(`shape: ${shape.id}`);
    t.diagnostic(`marker ran in bash: ${shell.ranMarker} (bash exit ${shell.status}${shell.error ? ', error ' + shell.error : ''})`);
    t.diagnostic(`parser verdict: ${parserVerdict.verdict}${parserVerdict.findings?.[0]?.kind ? ' ' + parserVerdict.findings[0].kind : ''}`);
    if (shell.ranMarker) {
      assert.notEqual(parserVerdict.verdict, 'NO_MATCH', `bash ran the marker, so the parser must not answer NO_MATCH for: ${shape.id}`);
    }
  });
}
