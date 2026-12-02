// 35a item 4 (card BB-678 (d); breadth rows W1, W1b, W2): wsl and wsl.exe are opened. A command passed straight through wsl is judged
// with its inner target; a wsl call that runs no delete reads NO_MATCH. The option grammar is the one `wsl.exe --help` prints on this
// box (read there; Microsoft Learn was not read): --exec/-e and -- end the options, --cd/--distribution/-d/--user/-u
// /--distribution-id/--shell-type take a value, and everything else is a flag. The loss shape of 2026-09-24 (wsl.exe bash -lc '...') is
// answered exactly as bash -lc run directly is: a shell string is a wrapper, so the engine does not open it. This stays UNGUARDED, and
// the test below says so by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from './parser.mjs';

test('W1: a delete passed straight through wsl is judged with its inner target (wsl rm -rf ~)', () => {
  const r = parseCommand('wsl rm -rf ~');
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings[0].verb, 'rm');
  assert.equal(r.findings[0].target, '~');
  assert.equal(r.findings[0].recursive, true);
});

test('W1: wsl.exe -e and wsl -- pass the command line through, and the inner target is read', () => {
  assert.equal(parseCommand('wsl.exe -e rm -rf "$HOME"').findings[0].target, '$HOME');
  assert.equal(parseCommand('wsl -- rm -rf ~').findings[0].target, '~');
});

test('W1: the value-taking options of wsl (-d, -u, --cd) are skipped, so the command after them is the one read', () => {
  assert.equal(parseCommand('wsl -d Ubuntu rm -rf ~').findings[0].target, '~');
  assert.equal(parseCommand('wsl -u root rm -rf ~').findings[0].target, '~');
  assert.equal(parseCommand('wsl --cd /tmp rm -rf build').findings[0].target, 'build');
  assert.equal(parseCommand('wsl --distribution Ubuntu rm -rf ~').findings[0].target, '~');
});

test('W2: a wsl call that runs no delete is NO_MATCH, not refused', () => {
  assert.equal(parseCommand('wsl ls ~').verdict, 'NO_MATCH');
  assert.equal(parseCommand('wsl.exe --list').verdict, 'NO_MATCH');
  assert.equal(parseCommand('wsl').verdict, 'NO_MATCH');
});

test('W1b (pinned, unguarded): wsl.exe bash -lc a shell string is answered as bash -lc run directly, the 2026-09-24 loss shape', () => {
  const viaWsl = "wsl.exe bash -lc 'export HOME=$(mktemp -d) && rm -rf \"$HOME\"'";
  const direct = "bash -lc 'export HOME=$(mktemp -d) && rm -rf \"$HOME\"'";
  assert.deepEqual(parseCommand(viaWsl), parseCommand(direct));
  assert.equal(parseCommand(viaWsl).verdict, 'OUT_OF_SCOPE');
});
