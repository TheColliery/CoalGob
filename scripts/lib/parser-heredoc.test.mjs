// A heredoc whose body the shell may end at a different line than the parser does is an unjudged verdict, never NO_MATCH.
// MSYS bash (Git for Windows) deletes every carriage return before it compares a line with the delimiter, and joins a
// body line that ends in a backslash with the line after it; the line-based body reader in tokenizer.mjs does neither.
// Each row below was RUN under Git bash: the marker line after the heredoc executed, so the shell ended the body early.
// With a command word the heredoc is unjudged only when no destroyer follows it (the fallback reads "heredoc present"); a destroyer
// after the heredoc keeps its DESTRUCTION. The rows below pin the case with no command word.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from './parser.mjs';

const CR = '\r';

const DIALECT_ROWS = [
  ['an interior carriage return in the terminator line', `<<EOF\nhi\nE${CR}OF\nrm -rf ~\nEOF\n`],
  ['a leading carriage return in the terminator line', `<<EOF\nhi\n${CR}EOF\nrm -rf ~\nEOF\n`],
  ['several interior carriage returns in the terminator line', `<<EOF\nhi\nE${CR}O${CR}F\nrm -rf ~\nEOF\n`],
  ['an interior carriage return under <<- with a leading tab', `<<-EOF\n\thi\n\tE${CR}OF\nrm -rf ~\nEOF\n`],
  ['an interior carriage return under a single-quoted delimiter', `<<'EOF'\nhi\nE${CR}OF\nrm -rf ~\nEOF\n`],
  ['an interior carriage return under a double-quoted delimiter', `<<"EOF"\nhi\nE${CR}OF\nrm -rf ~\nEOF\n`],
  ['an interior carriage return in the terminator of a second heredoc', `<<A <<EOF\nx\nA\nE${CR}OF\nrm -rf ~\nEOF\n`],
  ['a body line ending in a backslash that the shell joins to the delimiter', `<<EOF\nE\\\nOF\nrm -rf ~\nEOF\n`],
];

for (const [condition, input] of DIALECT_ROWS) {
  test(`a heredoc with no command word and ${condition} is unjudged, never NO_MATCH`, () => {
    const r = parseCommand(input);
    assert.notEqual(r.verdict, 'NO_MATCH');
    assert.equal(r.verdict, 'OUT_OF_SCOPE');
    assert.equal(r.findings[0].kind, 'unjudged');
  });
}

test('a heredoc with no command word and a plain terminator keeps its verdict (the control)', () => {
  assert.equal(parseCommand('<<EOF\nhi\nEOF\nrm -rf ~\nEOF\n').verdict, 'DESTRUCTION');
});

// The shell ends the body at a line the reader does not (the reader's own compare sees the raw line): unjudged.
const SHELL_ENDS_EARLIER_ROWS = [
  ['a carriage return after a backslash-joined body line', `<<EOF\nhi\nE\\\r\nOF\nrm -rf ~\nEOF\n`],
  ['a carriage return before a tab under <<-', `<<-EOF\nhi\n\r\tEOF\nrm -rf ~\nEOF\n`],
  ['a tab, a carriage return and a tab under <<-', `<<-EOF\nhi\n\t\r\tEOF\nrm -rf ~\nEOF\n`],
];
for (const [condition, input] of SHELL_ENDS_EARLIER_ROWS) {
  test(`a heredoc with no command word and ${condition} is unjudged, never NO_MATCH`, () => {
    const r = parseCommand(input);
    assert.equal(r.verdict, 'OUT_OF_SCOPE');
    assert.equal(r.findings[0].kind, 'unjudged');
  });
}

// Where the shell and the reader agree on the body's end, the verdict is the one the delete after it had before the heredoc
// rule: a DESTRUCTION with its targets.
test('a quoted delimiter with a body line ending in a backslash keeps the DESTRUCTION after it', () => {
  const r = parseCommand("<<'EOF'\nx\\\nEOF\nrm -rf ~\nEOF\n");
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.ok(r.findings.some((f) => f.target === '~'), JSON.stringify(r.findings));
});

test('a double-quoted delimiter with a body line ending in a backslash keeps the DESTRUCTION after it', () => {
  const r = parseCommand('<<"EOF"\nx\\\nEOF\nrm -rf ~\nEOF\n');
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.ok(r.findings.some((f) => f.target === '~'), JSON.stringify(r.findings));
});

test('a body line ending in an even run of backslashes is not joined and keeps the DESTRUCTION after it', () => {
  const r = parseCommand('<<EOF\nx\\\\\nEOF\nrm -rf ~\nEOF\n');
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.ok(r.findings.some((f) => f.target === '~'), JSON.stringify(r.findings));
});

test('a command-word script written through a quoted heredoc with a continuation keeps its DESTRUCTION and targets', () => {
  const r = parseCommand("cat > x.sh <<'EOF'\nfoo \\\n  --bar\nEOF\nrm -rf build\n");
  assert.equal(r.verdict, 'DESTRUCTION');
  for (const target of ['x.sh', 'build']) {
    assert.ok(r.findings.some((f) => f.target === target), JSON.stringify(r.findings));
  }
});

test('a heredoc with a command word and an interior carriage return stays unjudged (no regression)', () => {
  const r = parseCommand(`cat <<EOF\nhi\nE${CR}OF\nrm -rf ~\nEOF\n`);
  assert.equal(r.verdict, 'OUT_OF_SCOPE');
  assert.equal(r.findings[0].kind, 'unjudged');
});
