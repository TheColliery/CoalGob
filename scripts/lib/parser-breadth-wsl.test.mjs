// 35a item 4 (card BB-678 (d); breadth rows W1, W1b, W2): wsl and wsl.exe are opened. A command passed straight through wsl is judged
// with its inner target; a wsl call that runs no delete reads NO_MATCH. The option grammar is the one `wsl.exe --help` prints on this
// box (read there; Microsoft Learn was not read): --exec/-e and -- end the options, --cd/--distribution/-d/--user/-u
// /--distribution-id/--shell-type take a value, and everything else is a flag. A non-exec wsl command line is also read as the Linux
// shell reads it after wsl joins its words (wsl.exe --help): the loss shape of 2026-09-24 (wsl.exe bash -lc '...') is read there, and its
// rm after && runs in the outer shell with the real $HOME. The direct bash -lc form is still a shell string and is not opened.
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

test('W1b: wsl.exe bash -lc a shell string is read as the Linux shell re-splits it: the rm after && runs in the outer shell with $HOME (the 2026-09-24 loss shape)', () => {
  const viaWsl = "wsl.exe bash -lc 'export HOME=$(mktemp -d) && rm -rf \"$HOME\"'";
  const direct = "bash -lc 'export HOME=$(mktemp -d) && rm -rf \"$HOME\"'";
  const r = parseCommand(viaWsl);
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.ok(r.findings.some((f) => f.verb === 'rm' && f.target === '$HOME' && f.recursive === true), JSON.stringify(r.findings));
  // The direct bash -lc form stays a declared shell string (its own row, not this unit's).
  assert.equal(parseCommand(direct).verdict, 'OUT_OF_SCOPE');
  assert.equal(parseCommand(direct).findings[0].kind, 'declared');
});

// 36a C1 (I5 D1, CodeRabbit t432 #28 round 3): a non-exec wsl line is read twice, as argv and as the Linux shell reads its
// joined words; the stronger verdict stands (DESTRUCTION > OUT_OF_SCOPE > NO_MATCH). Each row is a DESTRUCTION that the
// 27a6dc4 tip read as declared, or the c69be99 base as NO_MATCH.
const D1_ROWS = [
  ['wsl rm -rf "$HOME"', '$HOME'],
  ['wsl rm -rf $HOME', '$HOME'],
  ['wsl.exe rm -rf "$HOME"', '$HOME'],
  ['wsl -d Ubuntu rm -rf "$HOME"', '$HOME'],
  ['wsl -- rm -rf "$HOME"', '$HOME'],
  ['wsl sudo rm -rf "$HOME"', '$HOME'],
  ['sudo wsl rm -rf "$HOME"', '$HOME'],
  ['wsl rm -rf "my dir"', 'my dir'],
  ["wsl rm -rf 'a b'", 'a b'],
  ['wsl rm -rf a\\ b', 'a b'],
  ['wsl rm -rf build(1)', 'build(1)'],
  ['wsl truncate -s 0 "$F"', '$F'],
  ['wsl mv a "$B"', '$B'],
];
for (const [input, target] of D1_ROWS) {
  test(`36a D1: ${input} reads DESTRUCTION, keeping target ${target}`, () => {
    const r = parseCommand(input);
    assert.equal(r.verdict, 'DESTRUCTION');
    assert.ok(r.findings.some((f) => f.target === target), JSON.stringify(r.findings));
  });
}

test('36a D1: sudo wsl rm -rf "$HOME" is DESTRUCTION, never weaker than b06f7a1 (unjudged)', () => {
  assert.equal(parseCommand('sudo wsl rm -rf "$HOME"').verdict, 'DESTRUCTION');
});

// 36a I4: the quoted forms are read as the Linux shell reads them after wsl joins them, so each is a delete, not NO_MATCH.
const I4_ROWS = ["wsl 'rm -rf ~'", 'wsl "rm -rf ~"', "wsl -- 'rm -rf ~'", "wsl -d Ubuntu 'rm -rf ~'", "wsl 'ls; rm -rf ~'", "wsl echo 'a; rm -rf ~'"];
for (const input of I4_ROWS) {
  test(`36a I4: ${input} reads DESTRUCTION on ~ (the shell runs the joined words)`, () => {
    const r = parseCommand(input);
    assert.equal(r.verdict, 'DESTRUCTION');
    assert.ok(r.findings.some((f) => f.target === '~'), JSON.stringify(r.findings));
  });
}

test('36a must-not-go-back: wsl -e \'rm -rf ~\' stays NO_MATCH (exec passes argv, no shell line)', () => {
  assert.equal(parseCommand("wsl -e 'rm -rf ~'").verdict, 'NO_MATCH');
});

test('36a must-not-go-back: wsl --exec=rm -rf ~ stays NO_MATCH, as at c69be99', () => {
  assert.equal(parseCommand('wsl --exec=rm -rf ~').verdict, 'NO_MATCH');
});

test('36a must-not-go-back: wsl.exe \'rm\' \'-rf\' \'~\' is DESTRUCTION on ~ once, not twice (argv and shell agree)', () => {
  const r = parseCommand("wsl.exe 'rm' '-rf' '~'");
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].target, '~');
});

test('36a: a nested wsl inside a shell line is OUT_OF_SCOPE unjudged (one level only)', () => {
  const r = parseCommand("wsl 'wsl ls ~'");
  assert.equal(r.verdict, 'OUT_OF_SCOPE');
  assert.equal(r.findings[0].kind, 'unjudged');
});

test('36a: an unreadable shell line is the parser\'s own unjudged answer, never NO_MATCH', () => {
  const r = parseCommand('wsl "echo it\'s"');
  assert.equal(r.verdict, 'OUT_OF_SCOPE');
  assert.equal(r.findings[0].kind, 'unjudged');
});

test('36a: a 5000-word wsl line returns a verdict without throwing, and never NO_MATCH (the walk bound is an unjudged answer)', () => {
  const input = 'wsl ' + 'x '.repeat(5000) + 'rm -rf ~';
  assert.notEqual(parseCommand(input).verdict, 'NO_MATCH');
});

// 36h C2 (E2): in a wsl line read as the shell, a segment the parser cannot judge is never hidden by a declared one. The same words
// read directly keep the unjudged finding (I1's witness, probe2.out.txt).
const E2_FORMS = [
  "wsl make x ';' '$(rm -rf ~)'",
  "wsl make x '&&' '`rm -rf ~`'",
  "wsl xargs rm ';' '$(rm -rf ~)'",
  "wsl find . -delete ';' '(rm -rf ~)'",
  "wsl 'make x; $(rm -rf ~)'",
];
for (const input of E2_FORMS) {
  test(`36h E2: ${input} keeps an unjudged finding, never only a declared one`, () => {
    const r = parseCommand(input);
    assert.notEqual(r.verdict, 'NO_MATCH');
    assert.ok(r.findings.some((f) => f.kind === 'unjudged'), JSON.stringify(r.findings));
  });
}
