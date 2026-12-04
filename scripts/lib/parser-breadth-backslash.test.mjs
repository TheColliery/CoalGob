// 35a item 1 (CWK-161, breadth ruling row D3): a PowerShell or cmd target keeps its backslashes. The reading is chosen by the
// command's own verb (Remove-Item, del, erase, rd, rmdir with a cmd switch, rmdir with a -Recurse flag), never by process.platform.
// A POSIX verb keeps the POSIX reading. Backslash strings below are written with doubled backslashes (JS string literals).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand } from './parser.mjs';

const UNC_ROOT = '\\\\server\\share\\';
const UNC_FILE = '\\\\server\\share\\a.txt';
const UNC_FOLDER = '\\\\server\\share\\folder';

test('D3: a PowerShell UNC share root keeps its backslashes and its trailing separator', () => {
  const r = parseCommand('Remove-Item -Recurse ' + UNC_ROOT);
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings[0].target, UNC_ROOT);
});

test('D3: a cmd UNC share root (rd /s /q) keeps its backslashes and its trailing separator', () => {
  const r = parseCommand('rd /s /q ' + UNC_ROOT);
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings[0].target, UNC_ROOT);
});

test('D3: a cmd del of a UNC file keeps its backslashes', () => {
  const r = parseCommand('del ' + UNC_FILE);
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings[0].target, UNC_FILE);
});

test('D3: a PowerShell UNC folder under a share keeps its backslashes', () => {
  const r = parseCommand('Remove-Item -Recurse ' + UNC_FOLDER);
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings[0].target, UNC_FOLDER);
});

test('D3: a drive-letter target keeps its backslashes under a PowerShell and a cmd verb (pinned)', () => {
  assert.equal(parseCommand('Remove-Item -Recurse C:\\temp\\x').findings[0].target, 'C:\\temp\\x');
  assert.equal(parseCommand('rd /s /q C:\\temp\\x').findings[0].target, 'C:\\temp\\x');
  assert.equal(parseCommand('del C:\\temp\\a.txt').findings[0].target, 'C:\\temp\\a.txt');
});

test('D3: a POSIX rm of a UNC-shaped word keeps the POSIX reading: a trailing backslash stays unjudged', () => {
  const r = parseCommand('rm ' + UNC_ROOT);
  assert.equal(r.verdict, 'OUT_OF_SCOPE');
  assert.equal(r.findings[0].kind, 'unjudged');
});

test('D3: a POSIX command with a UNC-shaped word and no trailing separator keeps the POSIX reading (unchanged)', () => {
  // POSIX quoting eats the backslashes; this test pins that the Windows reading is NOT applied to a POSIX verb.
  const r = parseCommand('rm \\\\server\\share\\folder');
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings[0].target, '\\serversharefolder');
});

// 35a C4 (CodeRabbit t432 #27): a secondary candidate after a prefix chain must run the trailing-backslash check before it is
// admitted as NO_MATCH. At b06f7a1 this line was unjudged (the tokenizer refused it); it must read so again.
test('D3 (#27): sudo rd /? x with a trailing-backslash UNC word reads OUT_OF_SCOPE unjudged, as at b06f7a1', () => {
  const r = parseCommand('sudo rd /? x ' + UNC_ROOT);
  assert.equal(r.verdict, 'OUT_OF_SCOPE');
  assert.equal(r.findings[0].kind, 'unjudged');
});

test('D3 (#27): the same chain with no trailing backslash still reads NO_MATCH (rd /? prints help and deletes nothing)', () => {
  assert.equal(parseCommand('sudo rd /? x').verdict, 'NO_MATCH');
});

test('D3 (#27, pinned): a Windows-shell primary after a prefix keeps its DESTRUCTION reading with the UNC target', () => {
  const r = parseCommand('sudo rd /s /q ' + UNC_ROOT);
  assert.equal(r.verdict, 'DESTRUCTION');
  assert.equal(r.findings[0].target, UNC_ROOT);
});
