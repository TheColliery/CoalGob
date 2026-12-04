// ponytail: 911 lines at declaration (defence round 3, Set S6) - over the
// 800-line file-length signal. SPLIT (defence round 10): the deferral
// ("split after the dry-round count is measured") was correct while
// waves kept running, but as written it deferred forever - this room
// has never had a dry round and may never. Wave 8's own result forced
// the question: in five of seven root causes the correct behaviour was
// already implemented elsewhere in this file - the defect was which
// door the construct walked through. The tokenizer (`tokenize`,
// `isCommandPosition`, and the two consts they alone need) moved to
// `tokenizer.mjs` via `git mv` + trim, byte-identical, zero logic
// changed - see tokenizer.mjs's own header. The walk mechanism
// (`resolveVerb`/`walkCandidates`/`skip*Flags`/the primary-secondary
// dispatch) stays here on purpose - Group A's whole point was proving
// these are one conceptual unit, and a file boundary is exactly the
// seam a future editor would mistake for a real one.
//
// Pure Bash-command classifier. No filesystem access (ruling 3): a caller
// that needs a runtime fact (does mv's target exist?) gets a `conditional`
// flag and does its own stat. In scope: rm, rmdir, unlink, truncate,
// `> file` truncation, mv-over-an-existing-target, Remove-Item, del.
//
// Three-valued verdict, never boolean:
//   DESTRUCTION  - one of the in-scope verbs/redirects, here is what/where
//   OUT_OF_SCOPE - something here COULD destroy (a wrapper, a named direct
//                  destroyer not on the in-scope list, a construct this
//                  parser cannot see into) and this parser deliberately
//                  does not judge it
//   NO_MATCH     - no in-scope verb/redirect recognized. NOT a safety
//                  claim: it means "this parser's closed verb list did not
//                  match", nothing more. A caller must never read NO_MATCH
//                  as "safe" - a boolean "no destruction found" here is
//                  indistinguishable from "this command is safe", which is
//                  the exact failure class this room exists to name.
//
// Known limits (grammar this parser does not model - each degrades to
// OUT_OF_SCOPE or a tokenizer error, never a silent NO_MATCH, EXCEPT where
// noted):
//   - The verb is resolved past a fixed prefix chain (VAR=value assignments,
//     sudo/env/nice/time/command, timeout <duration>), then a GENERIC
//     candidate walk (never a per-tool flag table) finds the real verb:
//     every flag-shaped token (short, long, `=`-joined, clustered - all
//     boolean by default) and every assignment is skipped; every other
//     token is a candidate, in order. The first candidate gets full
//     classification (can reach DESTRUCTION, and gets a resolved verb's
//     own precise logic - e.g. git's subcommand check). If that is
//     NO_MATCH, the walk keeps looking: every later candidate is checked
//     by NAME only and can only ever admit OUT_OF_SCOPE (never a false
//     DESTRUCTION on what may be an earlier command's own argument - see
//     `sudo -u root cat rm`, a documented trade-off, not a regression).
//     A per-tool table (sudo's own flags, short and long form), where one
//     exists, is an OPTIMIZATION that sharpens WHICH token the walk starts
//     from - full DESTRUCTION precision where it is complete, the same
//     generic backstop where it is not. The walk never returns early
//     because one token could not be classified; that is the structural
//     property this design exists for. Path-qualified verbs (basename)
//     and Windows executable extensions are stripped at every candidate.
//   - A subshell `( )`, brace group `{ }`, or command substitution `$( )`/
//     backtick form is recognized ONLY when it opens the segment (word 0);
//     the same construct appearing later in an argument is invisible.
//   - `eval` is recognized as a verb; its argument string is never parsed.
//   - Redirect input (`<`) consumes its target word (so a leading `< file
//     cmd` cannot displace `cmd` into becoming the resolved verb) but is
//     never itself treated as destructive - an input redirect only reads.
//   - fd-duplication/close (`>&N`, `>&-`) is recognized only in the `>&`
//     spelling, not `<&`.
//   - A non-file sink is verified by name against a fixed list (/dev/null,
//     /dev/zero, /dev/full, /dev/tty, /dev/stdout, /dev/stderr, /dev/random,
//     /dev/urandom, /dev/console, /dev/fd/N, /proc/self/fd/N, a numbered
//     tty (/dev/ttyN) or pseudo-terminal (/dev/pts/N), Windows NUL) - a
//     symlink or bind-mount that resolves to one of these under a
//     different name is not caught, because this parser never touches the
//     filesystem (ruling 3).

import { posix } from 'node:path';

import { tokenize, SEGMENT_SEPARATORS } from './tokenizer.mjs';

// Partition of every OUT_OF_SCOPE site, set explicitly at each return - never
// re-derived from the `reason` prose (a prose grouping mis-files the next
// reason string somebody adds, silently). 'declared' = the owner's own scope
// boundary working as designed (wrappers: make/xargs/find/npm run/interpreter
// one-liners/cmd.exe/script files). 'unrouted' = a named direct destroyer
// this room knowingly does not route. 'unjudged' = the parser could not read
// the construct at all (heredoc, subshell, a redirect it cannot classify,
// an unresolved prefix chain, a tokenizer error) - the ceiling metric for
// whether this guard is degrading into a shrug. `:575`'s non-string-input
// admission carries NO kind: no shell was parsed, so it is a caller contract
// violation, not a command-construct judgment, and does not belong in this
// partition at all.
const KIND_DECLARED = 'declared';
const KIND_UNROUTED = 'unrouted';
const KIND_UNJUDGED = 'unjudged';

const DESTRUCTION_VERBS = new Set([
  'rm', 'rmdir', 'unlink', 'truncate', 'del', 'remove-item',
]);

const PREFIX_VERBS = new Set([
  'sudo', 'env', 'nice', 'time', 'command', 'nohup', 'setsid', 'stdbuf', 'doas', 'ionice', 'exec', 'wsl',
]);
// CITED SOURCE: `compgen -k`, RUN live on this host's bash (board #28
// residue, defence round 10) - bash's reserved-word list in full: if,
// then, else, elif, fi, case, esac, for, select, while, until, do, done,
// in, function, time, {, }, !, [[, ]], coproc. The source answers "what
// IS a reserved word"; it does not say which of them belong in THIS set,
// and that boundary is judgment, stated per member:
// - Included (single-token skip, real command follows immediately): do,
//   then, else, elif, !, if, while, until, coproc (added this round - see
//   below).
// - `case` deliberately EXCLUDED - its pattern label (`a)`) sits between
//   the keyword and the command, which a single-token skip cannot
//   resolve; handled at classifyVerb instead, where it declares
//   OUT_OF_SCOPE/unjudged rather than joining this set.
// - `for`/`select`/`in` EXCLUDED - not skippable one token at a time
//   (their own next tokens are a loop variable or `((`, never the
//   command); `for` gets its own forward-scan branch in resolveVerb
//   instead (see the `for` branch below).
// - `fi`/`esac`/`done` EXCLUDED - block TERMINATORS, never precede a
//   command.
// - `{`/`}` EXCLUDED - block delimiters, not word-0 constructs this walk
//   resolves through.
// - `[[`/`]]` EXCLUDED - test operators, handled by the tokenizer's own
//   bracketDepth (see tokenizer.mjs), not this word-level walk.
// - `time` EXCLUDED from here - already in PREFIX_VERBS (it takes no
//   flags of its own before the real command either, but the room's
//   existing PREFIX_VERBS/SHELL_KEYWORDS split predates this citation
//   pass and moving it is a needless churn for zero behavior change).
// - `coproc` ADDED this round: `coproc [NAME] command [redirections]`
//   (CITED SOURCE: `help coproc`, RUN live this round) - the common,
//   NAME-omitted form (`coproc rm -rf build`) is a plain single-token
//   skip and was a SILENT NO_MATCH before this fix (found via this exact
//   citation sweep, same shape as MEMORY.md's bracketDepth precedent).
//   The NAME-bearing form (`coproc MYPROC rm -rf build`) is NOT resolved
//   by a single-token skip - it now falls through to the existing
//   secondary-candidate scan and reports OUT_OF_SCOPE/unjudged (upgraded
//   from silent NO_MATCH), a declared residual gap, not a silent one.
const SHELL_KEYWORDS = new Set(['do', 'then', 'else', 'elif', '!', 'if', 'while', 'until', 'coproc']);
const TIMEOUT_VERB = 'timeout';
// CITED SOURCE: RUN live on this host's bash 5.3.15 (CWK-177; harmless
// commands only). An assignment word before a command is `NAME=value`,
// `NAME+=value` (append) or `NAME[sub]=value`: `FOO=a; FOO+=b printenv FOO`
// prints `FOO=ab`, and `FOO+=1 true` and `a[0]=1 true` both run `true`
// (exit 0); the control `FOO-x=1 true` is `command not found`, i.e. a word
// that is not an assignment is the command NAME. The source answers "is
// this word an assignment prefix"; judgment still enters at the subscript:
// `[^\]]*` accepts any subscript text without modelling bash's own
// arithmetic-subscript grammar, which only widens WHICH words are skipped
// as prefix (never what is reported), and the walk still classifies the
// real verb behind them.
const ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;
const DURATION_RE = /^[\d.]+[smhd]?$/;
// Genuinely raw-binary executable extensions ONLY - stripping these is a
// real precision gain (`rm.exe` really is the same program as `rm`,
// modulo PATH resolution), nothing to read. `.cmd`/`.bat` are batch
// SCRIPT FILES, not binaries - moved to SCRIPT_EXTENSION below (Set W5,
// defence round 7): the set that gets stripped and the set recognised
// as a script must stay different.
const EXECUTABLE_EXTENSION_RE = /\.(exe|com)$/i;

function stripExeExtension(value) {
  return value.replace(EXECUTABLE_EXTENSION_RE, '');
}

function basenameOf(value) {
  return /[\\/]/.test(value) ? value.split(/[\\/]/).pop() : value;
}

// Axis-7 census row 1 (defence round 10): analyzeMv/analyzeMoveItem/
// analyzeDestructionVerb each re-derived this exact test inline instead
// of calling it - identical logic, zero behaviour change from closing
// it (all three already agreed with this definition), but three
// unmonitored copies is the SITE-duplication risk this census exists to
// find: a future fix to what "flag-shaped" means could silently reach
// zero, one, or all of them.
function isFlagShaped(w) {
  return w.length > 1 && w.startsWith('-');
}

// The first non-flag argument - a verb's own SOURCE/positional operand,
// wherever a boolean flag may sit in front of it. Deliberately narrower
// than a full option-grammar walk: it skips any flag-shaped token but
// never a flag's OWN value (a caller with a value-taking flag ahead of
// its positional needs its own table, the same boundary sudo/truncate/mv
// already state for their own grammars).
function firstPositional(args) {
  return args.find((w) => !isFlagShaped(w.value))?.value;
}

// Value-taking sudo SHORT flags: the token right after one is an argument
// (a user/group/prompt/etc.), never a command word. `-h` is NOT here - it
// is boolean (--help), not value-taking; putting it here swallowed the
// real command behind it.
const SUDO_VALUE_FLAGS = new Set(['-u', '-g', '-p', '-t', '-U', '-C', '-D', '-R', '-r', '-T', '-a']);
// The same, LONG form (`--flag value`, space-separated - `--flag=value` is
// one self-contained token and needs no table at all, see isFlagShaped).
const SUDO_LONG_VALUE_FLAGS = new Set([
  '--user', '--group', '--prompt', '--type', '--other-user',
  '--close-from', '--chdir', '--chroot', '--role', '--command-timeout', '--auth-type',
]);

// OPTIMIZATION over the generic walk below, scoped to sudo alone (never
// applied to another prefix's remainder - that misapplication was itself
// a defence-round finding). Sharpens the PRIMARY candidate to the exact
// token past sudo's own flags, reaching full DESTRUCTION precision where
// this table is complete. Where it is not (an unrecognized sudo flag), it
// degrades to boolean-skip-alone, and the generic walk's SECONDARY-
// candidate backstop still finds a listed verb one token further on - the
// table is an accelerant, never a requirement for correctness.
function skipSudoFlags(words, startIdx) {
  let i = startIdx;
  while (i < words.length) {
    const w = words[i].value;
    if (w === '--') { i += 1; break; }
    if (SUDO_VALUE_FLAGS.has(w) || SUDO_LONG_VALUE_FLAGS.has(w)) { i += 2; continue; }
    if (isFlagShaped(w)) { i += 1; continue; }
    break;
  }
  return i;
}

// AXIS 7 (SITE), wave 10 (blind): sudo is not the only PREFIX_VERBS member
// with its own value-taking flags - the comment above claimed the generic
// walk finds a listed verb "regardless of whether one exists for this
// prefix", which is FALSE whenever the flag's value is a SEPARATE token
// that is not itself flag-shaped: that value token (a bare number, a
// signal name) becomes a spurious PRIMARY candidate ahead of the real
// verb, demoting the real verb to a SECONDARY candidate - and this room's
// own rows 8-13 ruling never promotes a secondary candidate past
// OUT_OF_SCOPE, even for a plain `rm -rf x`. DECLINED to generalize
// `skipSudoFlags` into one shared parameterized walker (rot-canary
// finding #7, defence round 3, "two flag vocabularies that happen to
// share a walk shape; merging couples two grammars that will diverge...
// do not re-raise") - kept as separate per-tool functions on the same
// precedent `skipGitGlobalFlags` already set.

// nice's own value-taking flag, CITED SOURCE `nice --help`, RUN live this
// round: "-n, --adjustment=N   add integer N to the niceness". Nothing
// else nice takes is value-taking.
const NICE_VALUE_FLAGS = new Set(['-n']);
const NICE_LONG_VALUE_FLAGS = new Set(['--adjustment']);

function skipNiceFlags(words, startIdx) {
  let i = startIdx;
  while (i < words.length) {
    const w = words[i].value;
    if (w === '--') { i += 1; break; }
    if (NICE_VALUE_FLAGS.has(w) || NICE_LONG_VALUE_FLAGS.has(w)) { i += 2; continue; }
    if (isFlagShaped(w)) { i += 1; continue; }
    break;
  }
  return i;
}

// timeout's own value-taking flags, CITED SOURCE `timeout --help`, RUN
// live this round: "-k, --kill-after=DURATION" / "-s, --signal=SIGNAL".
// --preserve-status/--foreground/-v/--verbose are boolean and fall
// through to the generic isFlagShaped skip below, same as any unlisted
// flag.
const TIMEOUT_VALUE_FLAGS = new Set(['-k', '-s']);
const TIMEOUT_LONG_VALUE_FLAGS = new Set(['--kill-after', '--signal']);

function skipTimeoutFlags(words, startIdx) {
  let i = startIdx;
  while (i < words.length) {
    const w = words[i].value;
    if (w === '--') { i += 1; break; }
    if (TIMEOUT_VALUE_FLAGS.has(w) || TIMEOUT_LONG_VALUE_FLAGS.has(w)) { i += 2; continue; }
    if (isFlagShaped(w)) { i += 1; continue; }
    break;
  }
  return i;
}

// env's own value-taking flags, CITED SOURCE `env --help`, RUN live this
// round: "-u, --unset=NAME" / "-C, --chdir=DIR" / "-S, --split-string=S".
// `--block-signal[=SIG]` and its siblings take an OPTIONAL value valid
// only in the joined `=` form (GNU getopt_long never binds a space-
// separated token to an optional-argument long option) - a bare
// `--block-signal SIG` does not consume SIG as env's own value at all
// (env would read SIG itself as the COMMAND), so no table entry is
// needed or correct for those.
const ENV_VALUE_FLAGS = new Set(['-u', '-C', '-S']);
const ENV_LONG_VALUE_FLAGS = new Set(['--unset', '--chdir', '--split-string']);

function skipEnvFlags(words, startIdx) {
  let i = startIdx;
  while (i < words.length) {
    const w = words[i].value;
    if (w === '--') { i += 1; break; }
    if (ENV_VALUE_FLAGS.has(w) || ENV_LONG_VALUE_FLAGS.has(w)) { i += 2; continue; }
    if (isFlagShaped(w)) { i += 1; continue; }
    break;
  }
  return i;
}

// Census row CG-6 (16f, Group 108): `env -S`/`--split-string` hands env a
// STRING that env splits and RUNS as the command, so the string is a
// command line this stateless parser does not read - the same class as
// `sh -c`, answered the same way (OUT_OF_SCOPE, kind `declared`) instead
// of the silent NO_MATCH skipEnvFlags gave it by skipping the flag with
// its value. CITED SOURCE, `env --help` of GNU coreutils 8.32, RUN live,
// and every spelling below RUN with `echo` as the string:
//   short: `-S str`, `-Sstr`, and any cluster read left to right that
//   reaches `S` before a value-taking letter (`-iS`, `-vS`, `-iSstr`);
//   `-uS` / `-CS` are `-u` / `-C` with the VALUE `S`, not -S.
//   long: `--split-string str`, `--split-string=str` and every
//   unambiguous getopt_long prefix (`--s` ... `--split`), judged against
//   this full long-option list from the same `--help`. `-a/--argv0` is
//   not in 8.32 and is not modelled: on a newer env `-aS x` is
//   over-admitted, the safe direction. Scans only env's own flag region
//   (it ends at `--` or the first non-flag word, as env's getopt does).
const ENV_ALL_LONG_OPTIONS = [
  '--ignore-environment', '--null', '--unset', '--chdir', '--split-string', '--block-signal',
  '--default-signal', '--ignore-signal', '--list-signal-handling', '--debug', '--help', '--version',
];

// One env flag word -> { split, takesNext }: does it spell -S, and does it
// leave its value to the NEXT word (so that word is not env's COMMAND).
function classifyEnvFlag(w) {
  if (w.startsWith('--')) {
    const name = w.split('=')[0];
    if (isLongOptionMatch(name, '--split-string', ENV_ALL_LONG_OPTIONS)) return { split: true, takesNext: false };
    const takesNext = !w.includes('=')
      && (isLongOptionMatch(name, '--unset', ENV_ALL_LONG_OPTIONS) || isLongOptionMatch(name, '--chdir', ENV_ALL_LONG_OPTIONS));
    return { split: false, takesNext };
  }
  for (let k = 1; k < w.length; k++) {
    const ch = w[k];
    if (ch === 'S') return { split: true, takesNext: false };
    if (ch === 'u' || ch === 'C') return { split: false, takesNext: k === w.length - 1 };
  }
  return { split: false, takesNext: false };
}

function envFlagsHaveSplitString(words, startIdx) {
  let i = startIdx;
  while (i < words.length) {
    const w = words[i].value;
    if (w === '--' || !isFlagShaped(w)) return false;
    const { split, takesNext } = classifyEnvFlag(w);
    if (split) return true;
    i += takesNext ? 2 : 1;
  }
  return false;
}

// stdbuf's own value-taking flags, CITED SOURCE `stdbuf --help`, RUN live
// this round: "-i, --input=MODE" / "-o, --output=MODE" / "-e, --error=
// MODE" - all three mandatory-argument, all three real flags stdbuf has.
const STDBUF_VALUE_FLAGS = new Set(['-i', '-o', '-e']);
const STDBUF_LONG_VALUE_FLAGS = new Set(['--input', '--output', '--error']);

function skipStdbufFlags(words, startIdx) {
  let i = startIdx;
  while (i < words.length) {
    const w = words[i].value;
    if (w === '--') { i += 1; break; }
    if (STDBUF_VALUE_FLAGS.has(w) || STDBUF_LONG_VALUE_FLAGS.has(w)) { i += 2; continue; }
    if (isFlagShaped(w)) { i += 1; continue; }
    break;
  }
  return i;
}

// Group 103 (wave 10, blind): ONE dispatch, consulted from TWO call
// sites (resolveVerb's own chain-walk, inline, and resolveSegmentVerb's
// final candidateStart sharpening below) - not two independently
// drifting copies of "which skipper for which prefix". Deliberately a
// plain lookup table, not a merge of the skippers themselves: each named
// function (and its own value-flag vocabulary) stays exactly as separate
// as `skipGitGlobalFlags` already is from `skipSudoFlags` (rot-canary
// finding #7, defence round 3) - only the DISPATCH is shared. `timeout`
// is deliberately not here: its own branch in resolveVerb already runs
// `skipTimeoutFlags` inline for a different reason (it also needs to
// look for DURATION_RE immediately after), so it never reaches this
// table at all.
// wsl's own option grammar, read from `wsl.exe --help` on this box (the only source read for it; Microsoft
// Learn's `wsl` reference was NOT read). --exec/-e and -- end the options, and the command line starts after them; the value-taking options take the next word; every
// other option is a flag. The first word that is none of these starts the command line, which the walk then judges like any command.
// A non-exec command line is also read as the Linux shell reads its joined words (wslShellReading); the stronger reading stands.
const WSL_VALUE_FLAGS = new Set(['--cd', '--distribution', '-d', '--distribution-id', '--user', '-u', '--shell-type']);

// 36a C1 (I5 D1): `exec` is true only for --exec/-e, whose remaining words are argv. A `--` line, and a line with no
// option, is a command line the default Linux shell reads again after wsl joins it (wsl.exe --help), so it is `exec: false`.
function wslCommandLine(words, startIdx) {
  let i = startIdx;
  while (i < words.length) {
    const w = words[i].value;
    if (w === '--exec' || w === '-e') return { exec: true, index: i + 1 };
    if (w === '--') return { exec: false, index: i + 1 };
    if (WSL_VALUE_FLAGS.has(w)) { i += 2; continue; }
    if (isFlagShaped(w)) { i += 1; continue; }
    break;
  }
  return { exec: false, index: i };
}

function skipWslFlags(words, startIdx) { return wslCommandLine(words, startIdx).index; }

const PREFIX_FLAG_SKIPPERS = {
  sudo: skipSudoFlags,
  nice: skipNiceFlags,
  env: skipEnvFlags,
  stdbuf: skipStdbufFlags,
  wsl: skipWslFlags,
};

// The structural fix: a walk that keeps advancing until it finds a token
// in COMMAND position or runs out - it never returns early because one
// token was unclassifiable. Flag-shaped tokens (short, long, `=`-joined,
// clustered - all boolean by default) and assignments are excluded from
// candidacy; every other token is a candidate, in order. Per-tool flag
// knowledge (skipSudoFlags above), where it exists, only changes WHICH
// token becomes the walk's starting point - it is never required for the
// walk itself to find a listed verb.
function walkCandidates(words, startIdx) {
  const out = [];
  for (let i = startIdx; i < words.length; i++) {
    const w = words[i].value;
    if (ASSIGNMENT_RE.test(w)) continue;
    if (isFlagShaped(w)) continue;
    out.push(i);
  }
  return out;
}

// Value-taking git global SHORT flags (`--git-dir=path` is one self-
// contained joined token and needs no table, same as sudo's long flags).
const GIT_GLOBAL_VALUE_FLAGS = new Set(['-C', '-c']);

// OPTIMIZATION mirroring skipSudoFlags: sharpens which token is the git
// SUBCOMMAND when a global flag precedes it. An unrecognized flag still
// defaults to boolean-skip-alone (the same safe default sudo's table uses).
// DECLINED to merge with skipSudoFlags (rot-canary finding #7, defence
// round 3): two flag vocabularies that happen to share a walk shape;
// merging couples two grammars that will diverge. Left as two functions
// on purpose - do not re-raise.
function skipGitGlobalFlags(args) {
  let i = 0;
  while (i < args.length) {
    const w = args[i].value;
    if (GIT_GLOBAL_VALUE_FLAGS.has(w)) { i += 2; continue; }
    if (isFlagShaped(w)) { i += 1; continue; }
    break;
  }
  return i;
}

const WRAPPER_SCRIPT_VERBS = new Set(['bash', 'sh', 'zsh', 'ksh', 'dash', 'source', '.']);
const POSIX_INTERPRETER_VERBS = new Set(['node', 'python', 'python3', 'perl', 'ruby']);
const POSIX_ONE_LINER_FLAGS = new Set(['-e', '-c', '--eval']);
const WINDOWS_ONE_LINER_VERBS = new Set(['pwsh', 'powershell']);
const PKG_MANAGERS = new Set(['npm', 'yarn', 'pnpm', 'bun']);
const GIT_DESTRUCTIVE_SUBCOMMANDS = new Set(['clean', 'rm', 'checkout', 'restore']);
// `rd` removed (Set Z3, wave 8, defence round 9): CITED `rmdir /?`, RUN
// live - RD and RMDIR print as ONE command with two names, so listing
// `rd` here routed it AWAY from the same analyzer its own citation says
// it shares. It now resolves through VERB_ALIASES to `rmdir` before this
// set is ever consulted - the raw spelling `rd` can no longer reach this
// check at all, so leaving it here would be dead, misleading data.
const NAMED_DESTROYER_VERBS = new Set(['shred', 'dd', 'eval', 'erase']);
// `.cmd`/`.bat` added (Set W5, defence round 7): batch SCRIPT FILES, not
// binaries - previously stripped by EXECUTABLE_EXTENSION_RE above and so
// classified as the coreutil they happened to be named after (`rm.cmd`
// reaching full `rm` precision) instead of landing here, unread, like
// every other script extension.
const SCRIPT_EXTENSION = /\.(sh|ps1|py|pl|rb|cmd|bat)$/i;

const NULL_SINKS = new Set([
  '/dev/null', '/dev/zero', '/dev/full', '/dev/tty', '/dev/stdout', '/dev/stderr',
  '/dev/random', '/dev/urandom', '/dev/console',
]);
const FD_SINK_RE = /^\/(dev\/fd|proc\/self\/fd)\/\d+$/;
// A numbered tty (/dev/ttyN) or pseudo-terminal (/dev/pts/N) - a character
// device, never a file; a redirect to one truncates nothing.
const TTY_SINK_RE = /^\/dev\/(tty|pts\/)\d+$/;
const WINDOWS_UNC_NUL_PREFIX = '\\\\.\\';

// A REAL device sink by name (/dev/null, a numbered fd/tty, Windows
// NUL) - the ONE question both callers below agree on. `target` is
// often the result of a positional-argument LOOKUP (firstPositional,
// args[0]?.value, a redirect's own target word) - "no argument found"
// is a real, reachable shape (`cp` with no operand at all), and
// `undefined`/non-string must never reach `posix.normalize`, which
// throws on anything but a string - absence of a target is not a sink,
// the same "not a sink" answer a real ordinary path would get.
function isRealDeviceSink(target) {
  if (typeof target !== 'string') return false;
  // Lexical normalization only (pure string op, no filesystem access -
  // ruling 3 holds) - collapses a trivially different spelling of the same
  // POSIX device path (`/dev/./null`, `/dev/../dev/null`) before comparing.
  const normalized = posix.normalize(target);
  if (NULL_SINKS.has(normalized)) return true;
  if (FD_SINK_RE.test(normalized)) return true;
  if (TTY_SINK_RE.test(normalized)) return true;
  const stripped = target.startsWith(WINDOWS_UNC_NUL_PREFIX) ? target.slice(WINDOWS_UNC_NUL_PREFIX.length) : target;
  return stripped.toLowerCase() === 'nul';
}

// For a redirect TARGET: an empty string is ALSO inert, though it is not
// a device by name - CITED, RUN live: `echo hi > ""` errors "No such
// file or directory" and creates NOTHING, the same "not a real
// destructible target" conclusion a device sink already gets.
function isNonFileSink(target) {
  if (typeof target !== 'string') return false;
  if (target === '') return true;
  return isRealDeviceSink(target);
}

// For cp's SOURCE (Set Z4, wave 8, defence round 9): an empty string is
// a DIFFERENT failure, not the same exemption. CITED, RUN live this
// round: `cp "" dest.txt` errors "cannot stat '': No such file or
// directory" and dest.txt is UNTOUCHED - cp never reaches its
// destination at all, which is not "source is /dev/null-like, so the
// destination truncates" (isNonFileSink's own question) but "cp itself
// does nothing". Deliberately does NOT exempt '' - only a REAL device
// sink counts here; isNonFileSink's shared '' exemption was answering
// the wrong question when reused for this caller.
function isNullDeviceSource(source) {
  return isRealDeviceSink(source);
}

// --- segmentation ----------------------------------------------------------

// Each segment carries whether it was reached via a `|` PIPE specifically
// (never `||`, `;`, `&&`, `&`, or a newline) - AXIS 6 (invocation
// channel, Set W6 defence round 7): PowerShell's Remove-Item binds its
// `-Path` parameter FROM the pipeline, a real binding mechanism this
// parser must be able to see past the per-segment split.
function splitSegments(tokens) {
  const segments = [];
  let current = [];
  let precededByPipe = false;
  for (const t of tokens) {
    if (t.type === 'op' && SEGMENT_SEPARATORS.has(t.value)) {
      segments.push({ tokens: current, precededByPipe });
      current = [];
      precededByPipe = t.value === '|';
    } else {
      current.push(t);
    }
  }
  segments.push({ tokens: current, precededByPipe });
  return segments.filter((seg) => seg.tokens.length > 0);
}

// --- redirect classification -----------------------------------------------

function fdDigitsOf(op) {
  const m = op.match(/^\d+/);
  return m ? m[0] : '1';
}

function classifyRedirectOp(op) {
  if (op.endsWith('>>')) return 'append';
  if (op.endsWith('>|') || op.endsWith('>')) {
    return fdDigitsOf(op) === '1' ? 'truncate' : 'fd-out-of-scope';
  }
  return 'other';
}

// --- verb resolution (ruling: the verb can be prefixed) ---------------------

// CITED SOURCE: RUN live on this host's Windows PowerShell 5.1.26100.9549
// (CWK-177; harmless bodies only). The `foreach` STATEMENT takes a
// parenthesised head (`foreach ($i in 1..2) { $i }`); `foreach { 1 }` at the
// start of a statement is a parse error (the head is mandatory there); and
// `foreach` with braces directly, after a pipe, is the alias of
// ForEach-Object (`Get-Alias foreach` -> ForEach-Object). The source answers
// "is this `foreach` the statement keyword or the cmdlet alias"; the
// parenthesised head is the discriminator: that form is the statement
// keyword, a different construct from the cmdlet. Judgment still enters at
// the glued spelling `foreach(`, accepted because PowerShell allows no
// space before the head.
function isPsForeachStatement(words, idx) {
  const w = words[idx].value.toLowerCase();
  if (w.startsWith('foreach(')) return true;
  return w === 'foreach' && idx + 1 < words.length && words[idx + 1].value.startsWith('(');
}

// Consumes ONLY the recognized prefix chain (leading assignments, then a
// run of PREFIX_VERBS/timeout) and stops - it never tries to classify what
// comes after. What comes after (flags, more assignments, the real verb)
// is the generic walk's job in analyzeSegment, not this function's.
// ponytail: 59 lines at declaration (defence round 7, grown by W1's `for`
// forward-scan branch) - over the 50-line function-length signal. The
// `for` branch is a self-contained lookahead that belongs beside the
// other prefix-consuming branches it shares a loop with; splitting it out
// would separate one branch of one dispatch from its siblings for no
// cohesion gain. Extraction, if ever warranted, rides the same future
// unit as the file-header's own deferred split - not done piecemeal here.
function resolveVerb(words) {
  let idx = 0;
  while (idx < words.length && ASSIGNMENT_RE.test(words[idx].value)) idx++;
  let consumedPrefix = idx > 0;
  let lastPrefixVerb = null;
  let envSplitString = false;
  // 36a C1: the word index where the last wsl's shell command line starts, or -1 (no wsl, or an --exec/-e argv line).
  let wslShellFrom = -1;
  while (idx < words.length) {
    // Normalized the SAME way `verbAt` already normalizes every
    // CANDIDATE verb (basenameOf + stripExeExtension) - a path-
    // qualified (`/usr/bin/time`) or `.exe`-suffixed (`sudo.exe`)
    // prefix is the ordinary way a script pins a binary, and before
    // this fix it defeated the WHOLE prefix chain, not just precision.
    const wLower = stripExeExtension(basenameOf(words[idx].value)).toLowerCase();
    if (wLower === TIMEOUT_VERB) {
      idx++;
      // Wave 10 (blind): timeout's own flags (`-k`/`--kill-after`,
      // `-s`/`--signal`, `--foreground`, etc.) may sit BEFORE its
      // DURATION positional (`timeout -k 10 5 cmd`, `timeout --foreground
      // 5 cmd`) - skip them first, or DURATION_RE never even sees the
      // duration token and the real verb behind it demotes to a
      // secondary candidate the same way Group 101 names for nice/env/
      // stdbuf.
      idx = skipTimeoutFlags(words, idx);
      if (idx < words.length && DURATION_RE.test(words[idx].value)) idx++;
      lastPrefixVerb = TIMEOUT_VERB;
      consumedPrefix = true;
      continue;
    }
    if (PREFIX_VERBS.has(wLower)) {
      idx++;
      lastPrefixVerb = wLower;
      consumedPrefix = true;
      // Group 103 (wave 10, blind): run THIS prefix's own flag-skip
      // immediately, in the same loop iteration that consumed it - not
      // only as a final dispatch after the loop gives up. Without this,
      // a prefix's own flag (`env -i ...`, `sudo -u root ...`) sitting
      // between it and a FURTHER chained prefix verb broke the chain
      // before this loop ever got a chance to see the next prefix.
      if (wLower === 'env' && envFlagsHaveSplitString(words, idx)) envSplitString = true;
      if (wLower === 'wsl') {
        const line = wslCommandLine(words, idx);
        wslShellFrom = line.exec ? -1 : line.index;
      }
      const skipper = PREFIX_FLAG_SKIPPERS[wLower];
      if (skipper) idx = skipper(words, idx);
      continue;
    }
    // Wave 10 (blind), AXIS 5 (structural context), Group 102: the
    // LEADING while loop above this one only consumes an assignment
    // BEFORE the first prefix verb - a real idiom like `env FOO=bar nice
    // -n5 rm -rf x` puts a further assignment BETWEEN two chained prefix
    // verbs (env's own grammar is `env NAME=VALUE... COMMAND`, and
    // COMMAND can itself be another prefix verb), and without this
    // branch the chain broke here, leaving `nice` to be walked as an
    // ordinary (non-destructive) candidate instead of a further prefix.
    if (ASSIGNMENT_RE.test(words[idx].value)) {
      idx++;
      consumedPrefix = true;
      continue;
    }
    // Axis-7 census row 7 (defence round 10): quoting/escaping a
    // reserved word strips its keyword-hood (POSIX shell grammar,
    // already this file's own rule for `[[`/`]]` in the tokenizer and
    // for backslash-escapes) - a quoted "if" is a LITERAL WORD (the
    // program name itself), never the keyword, so real bash never skips
    // past it. The `for` branch below already checks `.quoted` on its
    // own `do` lookahead; this branch, four lines above it, did not.
    if (!words[idx].quoted && SHELL_KEYWORDS.has(wLower)) {
      idx++;
      consumedPrefix = true;
      continue;
    }
    // CWK-177: the PowerShell `foreach` STATEMENT is a keyword like `if`
    // (see isPsForeachStatement for the source), so it is skipped the same
    // way and a listed verb in its body is reached by the generic walk.
    if (!words[idx].quoted && isPsForeachStatement(words, idx)) {
      idx++;
      consumedPrefix = true;
      continue;
    }
    if (wLower === 'for') {
      // bash's C-style for-loop may omit the `;` before `do` (AXIS 5,
      // structural context / separator-elision - CITED, verified live
      // on this host's bash this round: `for ((i=0;i<2;i++)) do echo
      // hi; done` runs; the plain-list form `while true do ... done`,
      // with no `))`/`]]` header immediately before `do`, is a syntax
      // error - the free pass is keyed to the CLOSING TOKEN, not to
      // `for` specially). `for` is not itself skippable one token at a
      // time the way if/while/until/do are - its own next tokens are a
      // loop variable or `((`, never the command - so this scans
      // FORWARD for the segment's own `do` and resumes the walk
      // immediately after it. No match: fall through unresolved, same
      // as any other unrecognized word (the `for x in a b; do ...`
      // canonical form already works via ordinary segmentation - the
      // `;` there is a real separator, so `do` starts its OWN segment
      // and never reaches this branch at all).
      // The scan starts after `for`: from word 0 it rescanned every consumed word, quadratic over a chain (CG-17).
      let doIdx = -1;
      for (let i = idx + 1; i < words.length; i++) {
        work.forLookaheadWords++;
        if (!words[i].quoted && words[i].value.toLowerCase() === 'do') { doIdx = i; break; }
      }
      if (doIdx !== -1) {
        idx = doIdx + 1;
        consumedPrefix = true;
        continue;
      }
      break;
    }
    break;
  }
  // `exhausted`: the prefix chain consumed every word (`exec` with nothing after it).
  if (idx >= words.length) return { index: words.length, consumedPrefix, lastPrefixVerb, envSplitString, wslShellFrom, exhausted: true };
  return { index: idx, consumedPrefix, lastPrefixVerb, envSplitString, wslShellFrom, exhausted: false };
}

// GNU getopt_long resolves any UNAMBIGUOUS PREFIX of a long option as
// that option (Set Z5, wave 8, defence round 9 - CITED, RUN live this
// round: `ls --hel` printed ls's full --help text). Every long-option
// check in this file, until now, required an EXACT spelling. Ambiguity
// is judged against the TOOL's own full long-option list (`allLongOptions`,
// each cited at its own declaration below), never just the subset this
// parser happens to model - the same "a fact must be checked against
// the tool's real grammar, not the piece we already know" axiom
// DUAL_PLATFORM_CMD_EXE_VERBS already established. `name` is the bare
// `--word` form with any `=value` already split off by the caller
// (splitLongOption below) - this function never sees the value half.
function isLongOptionMatch(name, canonical, allLongOptions) {
  if (!name.startsWith('--') || name.length <= 2) return false;
  const body = name.slice(2);
  const canonicalBody = canonical.slice(2);
  if (body === canonicalBody) return true;
  if (body.length === 0 || !canonicalBody.startsWith(body)) return false;
  return !allLongOptions.some((opt) => opt !== canonical && opt.slice(2).startsWith(body));
}

// Splits a `--name` or `--name=value` token into its bare NAME (fed to
// isLongOptionMatch) and its VALUE (`undefined` when there was no `=` -
// a caller needing a space-separated form's value looks at the NEXT
// token instead, same as every exact-match version of this check
// already did).
function splitLongOption(value) {
  const eq = value.indexOf('=');
  return eq === -1 ? { name: value, flagValue: undefined } : { name: value.slice(0, eq), flagValue: value.slice(eq + 1) };
}

// --- mv (ruling 3: conditional on the runtime existence of its target) -----

// mv's FULL long-option list, CITED SOURCE `mv --help` RUN live this
// round - the set `isLongOptionMatch` judges every mv abbreviation's
// ambiguity against, not just the subset (backup/force/interactive/
// no-clobber/target-directory) this parser happens to act on.
const MV_LONG_OPTIONS = [
  '--backup', '--force', '--interactive', '--no-clobber',
  '--strip-trailing-slashes', '--suffix', '--target-directory',
  '--no-target-directory', '--update', '--verbose', '--context',
  '--help', '--version',
];

// The set: GNU mv's -f/-i/-n override grammar. -f/--force, -i/--interactive
// and -n/--no-clobber override EACH OTHER - the LAST one, by argument
// order, wins, and any of the three short forms may appear inside a
// clustered token (-vn, -nv) alongside unrelated flags. Boundary, stated:
// only -n's WINNING makes the command provably safe; -i winning does not
// exempt it (a prompt is not a guaranteed no-op in an unattended context,
// so the safe direction is to still treat it as a possible destruction).
const MV_OVERRIDE_SHORT = new Set(['f', 'i', 'n']);
const MV_OVERRIDE_LONG = { '--force': 'f', '--interactive': 'i', '--no-clobber': 'n' };

function lastMvOverride(args) {
  let last;
  for (const w of args) {
    const v = w.value;
    // `--` ends option parsing (the same rule analyzeMv's own positional
    // loop already honours) - a flag-shaped word after it is a filename,
    // never an override.
    if (v === '--') break;
    if (v in MV_OVERRIDE_LONG) { last = MV_OVERRIDE_LONG[v]; continue; }
    if (v.startsWith('--')) {
      // Set Z5: an unambiguous PREFIX of --force/--interactive/
      // --no-clobber (e.g. `--no-clob`) is the SAME flag, not a
      // different one - boolean overrides, so `=value` is never
      // expected; a spurious `--forc=x` simply fails to match.
      const canonical = Object.keys(MV_OVERRIDE_LONG).find((c) => isLongOptionMatch(v, c, MV_LONG_OPTIONS));
      if (canonical) { last = MV_OVERRIDE_LONG[canonical]; continue; }
    }
    if (v.length > 1 && v[0] === '-' && v[1] !== '-') {
      for (const ch of v.slice(1)) {
        if (MV_OVERRIDE_SHORT.has(ch)) last = ch;
      }
    }
  }
  return last;
}

// GNU mv's OWN recoverability switch, CITED SOURCE `mv --help` RUN live:
// "--backup[=CONTROL] make a backup of each existing destination file"
// and "-b (like --backup but does not accept an argument)" - the
// existing target is RENAMED, never lost. Under this room's own founding
// ruling (recoverability is per-OPERATION), the one mv spelling that is
// PROVABLY recoverable must not be flagged - the exact inversion of the
// design otherwise. Scoped to the exact spellings cited: a clustered `-b`
// (e.g. `-vb`) is a named, uncited boundary, not attempted here. An
// unambiguous PREFIX of --backup (e.g. `--backu`) is the same flag
// (Set Z5, wave 8) - `isLongOptionMatch` covers the exact spelling too.
function isMvBackupFlag(v) {
  if (v === '-b') return true;
  if (!v.startsWith('--')) return false;
  return isLongOptionMatch(splitLongOption(v).name, '--backup', MV_LONG_OPTIONS);
}

// Census row CG-7 (16f, Group 109): `--backup[=CONTROL]` backs the
// destination up only for a CONTROL that makes a backup. GNU
// `xget_version` resolves the value with argmatch: an exact name wins,
// else an unambiguous PREFIX, where several names of the SAME type are not
// ambiguous. CITED SOURCE: the backup-type table of GNU coreutils 8.32
// (`mv --help`: "none, off  never make backups; numbered, t; existing,
// nil; simple, never"), every value RUN live (scratchpad/16f/mv-probe.out):
// `no` `non` `o` `of` make NO backup, `n` is ambiguous (mv refuses,
// rc 1), `ne` is `never`, `nu` is `numbered`, case matters, an unknown
// value is refused. Returns 'none' | 'backup' | 'invalid'.
const MV_BACKUP_CONTROLS = [
  ['none', 'none'], ['off', 'none'], ['simple', 'simple'], ['never', 'simple'],
  ['existing', 'existing'], ['nil', 'existing'], ['numbered', 'numbered'], ['t', 'numbered'],
];
function mvControlType(value) {
  const exact = MV_BACKUP_CONTROLS.find(([name]) => name === value);
  if (exact) return exact[1] === 'none' ? 'none' : 'backup';
  const types = new Set(MV_BACKUP_CONTROLS.filter(([name]) => name.startsWith(value)).map(([, type]) => type));
  if (types.size !== 1) return 'invalid';
  return types.has('none') ? 'none' : 'backup';
}

// The CONTROL in force: the LAST `--backup=VALUE` before `--` (GNU keeps
// the last optarg; a bare `-b` / `--backup` sets none and never resets
// it - RUN: `--backup=none -b` is none), else the inline
// `VERSION_CONTROL=` assignment of the command's own prefix (passed in),
// else UNKNOWN: the real environment is invisible to a stateless parser,
// so the answer is "backs up" (STATED LIMIT: `VERSION_CONTROL=none`
// exported earlier makes a bare `mv -b a b` read exempt). An empty value
// counts as none given (RUN: `--backup=` backed up). Only a CONTROL that
// resolves to 'none' lets the move overwrite with no backup.
function mvBackupWillBackUp(args, inlineVersionControl) {
  let flagSeen = false;
  let value;
  for (const w of args) {
    if (w.value === '--') break;
    if (!isMvBackupFlag(w.value)) continue;
    flagSeen = true;
    const { name, flagValue } = splitLongOption(w.value);
    if (w.value.startsWith('--') && isLongOptionMatch(name, '--backup', MV_LONG_OPTIONS) && flagValue) value = flagValue;
  }
  if (!flagSeen) return false;
  const control = value || inlineVersionControl;
  if (!control) return true;
  return mvControlType(control) !== 'none';
}

// The last `VERSION_CONTROL=value` among the words BEFORE the verb (its
// own prefix: leading assignments, or the ones an `env` carries).
function inlineVersionControlOf(words, verbIdx) {
  let value;
  for (let i = 0; i < verbIdx; i++) {
    const m = /^VERSION_CONTROL=(.*)$/s.exec(words[i].value);
    if (m) value = m[1];
  }
  return value;
}

// mv's DESTINATION-selection option, CITED SOURCE `mv --help` RUN live:
// "-t, --target-directory=DIRECTORY move all SOURCE arguments into
// DIRECTORY" - short form, `=`-joined long form, and space-separated
// long form all name a DIRECTORY, never a SOURCE. AXIS 1 (spelling): the
// long form was entirely unrecognized before this fix, so its own value
// word was miscounted as a SOURCE. Returns the directory value and,
// for the space-separated forms, the array index of that value word so
// the caller can exclude it from the source list. An unambiguous PREFIX
// of --target-directory (e.g. `--targ`) is the same flag (Set Z5, wave 8).
function mvTargetDirectory(args) {
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value;
    // `--` ends option parsing (the same rule `analyzeMv`'s own
    // positional loop and `lastMvOverride` already honour, Set U4/W7's
    // own SITE fix) - a `--target-directory`-shaped word after it is a
    // FILENAME, never the flag (Set X2, defence round 8).
    if (v === '--') break;
    if (v === '-t') return { dir: args[i + 1]?.value, skipIdx: i + 1 };
    if (v.startsWith('--')) {
      const { name, flagValue } = splitLongOption(v);
      if (isLongOptionMatch(name, '--target-directory', MV_LONG_OPTIONS)) {
        return flagValue !== undefined ? { dir: flagValue, skipIdx: -1 } : { dir: args[i + 1]?.value, skipIdx: i + 1 };
      }
    }
  }
  return null;
}

// mv's OWN recoverability-adjacent option, CITED SOURCE `mv --help` RUN
// live: "-S, --suffix=SUFFIX  override the usual backup suffix" - the
// suffix VALUE is never a SOURCE. Axis-7 census row 14 (defence round
// 10): already enumerated in MV_LONG_OPTIONS (so its abbreviations
// already resolved, Set Z5) but had no "skip the flag AND its own value
// token" site the way `-t`/`--target-directory` above already gets -
// its space-separated value was miscounted as a SOURCE, corrupting the
// 3+-operand arity rule (Set X1) into inventing sources that do not
// exist. Mirrors mvTargetDirectory's own shape exactly.
function mvSuffixSkipIdx(args) {
  for (let i = 0; i < args.length; i++) {
    const v = args[i].value;
    if (v === '--') break;
    if (v === '-S') return i + 1;
    if (v.startsWith('--')) {
      const { name, flagValue } = splitLongOption(v);
      if (isLongOptionMatch(name, '--suffix', MV_LONG_OPTIONS)) {
        return flagValue !== undefined ? -1 : i + 1;
      }
    }
  }
  return -1;
}

// Work bound for mv's destination join (29a). Each finding's target is
// posix.join(dir, basename(source)), so one long directory repeated over many
// sources expands to sources * dirLength characters. The budget is the
// command's own operand length times this factor: a realistic `mv -t DIR a b`
// sits far inside it, and a destination set past it is admitted as unjudged
// rather than expanded. Eight, because the operands already carry the
// directory and each source once, so eight times that covers a handful of
// sources under one directory and still caps the expansion at a fixed
// multiple of the input.
const MV_DESTINATION_BUDGET_FACTOR = 8;

// Floor on that budget, in destination characters (29a bounce 1, the head's
// ruling). 64 KiB of destination text costs nothing to build, and it keeps
// realistic batches exact (hundreds of files into a long absolute path). Above
// the floor the bound stays linear: the output is at most the floor plus the
// factor times the input.
const MV_DESTINATION_BUDGET_FLOOR = 65536;

// Characters the destination join would produce for these sources, summed
// without building any joined string (only each basename's length is read).
function mvDestinationChars(directory, sources) {
  let total = 0;
  for (const source of sources) total += directory.length + posix.basename(source).length + 1;
  return total;
}

function mvDestinationBudget(args) {
  let inputChars = 0;
  for (const w of args) inputChars += w.value.length;
  return Math.max(MV_DESTINATION_BUDGET_FACTOR * inputChars, MV_DESTINATION_BUDGET_FLOOR);
}

// ponytail: 62 lines at declaration (defence round 7, grown by W2's
// target-directory recognition + --backup exemption) - over the 50-line
// function-length signal. The target-directory branch and the backup
// exemption are both single early-return checks on the SAME `args` this
// function already owns end-to-end (override flags, positional counting,
// the final verdict) - splitting either out would hand a caller half of
// mv's own decision and the other half back, for no cohesion gain.
// Extraction, if ever warranted, rides the same future unit as the file-
// header's own deferred split - not done piecemeal here.
function analyzeMv(args, inlineVersionControl) {
  // A bare invocation (no operands at all) touches nothing - the same
  // "no positional argument" exemption class analyzeDestructionVerb
  // already grants rm/truncate/del, applied here for mv's own missing-
  // operand usage error. `--help`/`--version` reuse the SAME GNU no-op
  // rule isNoOpFlag already applies to those verbs - mv is a GNU
  // coreutils tool too, not a new claim. Both previously fell through to
  // the generic "argument shape not recognized" `unjudged` admission,
  // inflating the room's own ceiling metric with commands this parser
  // reads perfectly (the Group K class again).
  if (args.length === 0 || args.some((w) => isNoOpFlag('mv', w.value))) {
    return { verdict: 'NO_MATCH' };
  }
  if (mvBackupWillBackUp(args, inlineVersionControl)) {
    return { verdict: 'NO_MATCH' };
  }
  if (lastMvOverride(args) === 'n') {
    // -n winning (by argument order, across every spelling and cluster)
    // guarantees mv never overwrites an existing target - the one mv
    // shape provably safe without a runtime stat, the same class of
    // exemption truncate's grow already gets.
    return { verdict: 'NO_MATCH' };
  }

  const targetDirectory = mvTargetDirectory(args);
  const suffixSkipIdx = mvSuffixSkipIdx(args);
  let endOptions = false;
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i];
    if (!endOptions && w.value === '--') { endOptions = true; continue; }
    if (targetDirectory && i === targetDirectory.skipIdx) continue;
    if (i === suffixSkipIdx) continue;
    if (!endOptions && isFlagShaped(w.value)) continue;
    positional.push(w.value);
  }

  if (targetDirectory) {
    if (positional.length === 0 || targetDirectory.dir === undefined) {
      return { verdict: 'OUT_OF_SCOPE', reason: 'mv argument shape not recognized', kind: KIND_UNJUDGED };
    }
    if (mvDestinationChars(targetDirectory.dir, positional) > mvDestinationBudget(args)) {
      return { verdict: 'OUT_OF_SCOPE', reason: 'mv destination set exceeds the command length budget', kind: KIND_UNJUDGED };
    }
    // Every SOURCE moves into DIRECTORY (pure string join, no filesystem
    // access - ruling 3 holds) - not the directory itself, which must
    // already exist for the command to run at all and so would always
    // "block" if reported. Set Y2a (defence round 8, ALL-OUTPUTS
    // re-check, SITE): W2/X1 already computed this join correctly but
    // only for the LAST source - `mv -t /tmp a b` moves BOTH a and b;
    // one finding per source now, matching every source actually at risk.
    return {
      verdict: 'DESTRUCTION',
      findings: positional.map((source) => ({
        verb: 'mv',
        target: posix.join(targetDirectory.dir, posix.basename(source)),
        conditional: true,
      })),
    };
  }

  if (positional.length >= 3) {
    // GNU mv's OWN "SOURCE... DIRECTORY" form, CITED SOURCE `mv --help`
    // RUN live: "mv [OPTION]... SOURCE... DIRECTORY" - three or more
    // operands with no -t/--target-directory means the LAST operand IS
    // the destination DIRECTORY, the same concept -t names explicitly,
    // triggered by ARITY instead of a flag (Set X1, defence round 8).
    // Set Y2a: every source before the directory is its own at-risk
    // path, not just the last.
    //
    // DECLINED to extract a shared `mvFinding(dir, source)` helper for
    // this and the -t branch above, despite the identical
    // `posix.join(dir, posix.basename(source))` shape (rot-canary QUICK
    // scan, defence round 8) - the same call this room already made for
    // `skipSudoFlags`/`skipGitGlobalFlags` (defence round 3, rot-canary
    // finding #7): two option grammars that happen to share a walk shape
    // today. -t's DIRECTORY is user-declared and its whole positional
    // list is sources; this branch's DIRECTORY is inferred from arity
    // and excludes itself from the source list - one already differs
    // from the other in what counts as `dir` vs `source`, and a shared
    // helper would couple two computations that can diverge independently
    // as either branch's own grammar grows. Left as two sites on purpose;
    // do not re-raise without a THIRD site forcing the question.
    const directory = positional[positional.length - 1];
    const sources = positional.slice(0, -1);
    if (mvDestinationChars(directory, sources) > mvDestinationBudget(args)) {
      return { verdict: 'OUT_OF_SCOPE', reason: 'mv destination set exceeds the command length budget', kind: KIND_UNJUDGED };
    }
    return {
      verdict: 'DESTRUCTION',
      findings: sources.map((source) => ({
        verb: 'mv',
        target: posix.join(directory, posix.basename(source)),
        conditional: true,
      })),
    };
  }

  if (positional.length === 2) {
    return {
      verdict: 'DESTRUCTION',
      findings: [{ verb: 'mv', target: positional[1], conditional: true }],
    };
  }

  return { verdict: 'OUT_OF_SCOPE', reason: 'mv argument shape not recognized', kind: KIND_UNJUDGED };
}

// Move-Item's OWN semantics - NOT mv's. CITED SOURCE: VERIFIED empirically
// on this host's PowerShell 5.1 this session: bare `Move-Item a b` onto an
// existing b throws "Cannot create a file when that file already exists,"
// touching neither file - provably safe regardless of runtime state,
// unlike mv's unconditional-by-default overwrite. `Move-Item -Force a b`
// onto an existing b succeeds and overwrites it - conditional on b
// existing at runtime, the same model mv already has. `-Force`'s own
// switch-value form (`-Force:$false` turns it OFF) is resolved by
// isSwitchOn below - the same binding rule -WhatIf already gets.
//
// AXIS 8 (BEHAVIOUR EQUIVALENCE), Set Y2b (defence round 8, ALL-OUTPUTS
// re-check): Y2a's dispatch asked to give Move-Item the SAME "3+
// positionals, last is a directory" treatment mv's own -t/arity branches
// just got, on the strength of `(Get-Command Move-Item).Parameters['Path']
// .ParameterType` being `System.String[]` (array-typed - RUN live, this
// session). RAN before building it, per this room's own T4 precedent - and
// the two commands do NOT share this behaviour: `Move-Item -Force a b c`
// (space-separated, real command-line binding - RUN live, this session,
// PowerShell 5.1.26100.8972) THROWS "A positional parameter cannot be
// found that accepts argument 'dest'" and moves nothing. PowerShell's
// positional binder fills Path with exactly ONE bare token (array-typed
// does not mean array-GREEDY for positional binding), Destination with
// the next, and has no third slot - unlike mv's own SOURCE... DIRECTORY
// grammar, which is arity-greedy by design. Classified NO_MATCH, not
// DESTRUCTION: this is not an unrecognized shape, it is a CITED, RUN-
// verified no-op.
function analyzeMoveItem(args) {
  const hasForce = args.some((w) => isSwitchOn(w.value, '-force'));
  if (!hasForce) {
    return { verdict: 'NO_MATCH' };
  }
  const positional = args.filter((w) => !isFlagShaped(w.value)).map((w) => w.value);
  if (positional.length === 0) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'Move-Item argument shape not recognized', kind: KIND_UNJUDGED };
  }
  if (positional.length >= 3) {
    return { verdict: 'NO_MATCH' };
  }
  return {
    verdict: 'DESTRUCTION',
    findings: [{ verb: 'move-item', target: positional[positional.length - 1], conditional: true }],
  };
}

// --- a listed destruction verb (rm/rmdir/unlink/truncate/del/Remove-Item) --

// CITED SOURCE: RUN live on this host (Windows PowerShell 5.1.26100.9168,
// `[switch]$WhatIf` test parameter bound directly - board #28 residue,
// defence round 10). Live result, and it CORRECTS this set's own prior
// comment: only `-WhatIf:$true`/`-WhatIf:$false` (and bare `-WhatIf`
// presence) actually BIND. `-WhatIf:1`, `-WhatIf:0`, `-WhatIf:'true'`,
// `-WhatIf:'1'` (bareword or quoted, int or string) all THROW a
// ParameterBindingArgumentTransformationException and the cmdlet never
// executes AT ALL - PowerShell binds every parameter before any cmdlet
// body runs, so a value that fails to bind has zero destructive effect
// either way this parser classifies it. `'true'`/`'1'` in this set are
// therefore DEAD ENTRIES against everything verified live: no input that
// matches them ever reaches a real Remove-Item/Move-Item execution.
// NOT removed - PowerShell Core/7+ is UNVERIFIED here (`pwsh` absent on
// this host) and may bind more permissively than 5.1; keeping them is a
// no-cost defense-in-depth against an edition difference this citation
// pass could not check, not a claim they correspond to real syntax on
// the verified host. Boundary, stated: an explicit value outside this
// set (a variable reference like `-WhatIf:$SomeVar`) is NOT resolved -
// it defaults to NOT exempt, the safe direction when this parser cannot
// tell which way the switch actually resolves at runtime. Shared across
// every switch this parser binds (-WhatIf, -Force) - the value grammar
// is PowerShell's, not the individual switch's.
const SWITCH_TRUE_VALUES = new Set(['$true', 'true', '1']);

// CITED SOURCE: `(Get-Command Remove-Item).Parameters.Keys`, RUN live on
// this host (PowerShell 5.1.26100.8972) - only three parameters start
// with `W`: WarningAction, WarningVariable, WhatIf. `-W` is ambiguous
// (matches all three); `-Wh` is unique (the other two continue `Wa`), so
// PowerShell's own shortest-unambiguous-prefix rule sets the floor at 3
// (`-Wh`), not a hand-drawn 4 - axis: every parameter Remove-Item
// actually exposes, not just the one abbreviation this room had a name
// for.
function isWhatIfName(base) {
  return base.length >= 3 && base.startsWith('-') && '-whatif'.startsWith(base);
}

function isRemoveItemWhatIf(value) {
  const lower = value.toLowerCase();
  const colonIdx = lower.indexOf(':');
  const base = colonIdx === -1 ? lower : lower.slice(0, colonIdx);
  if (!isWhatIfName(base)) return false;
  if (colonIdx === -1) return true;
  return SWITCH_TRUE_VALUES.has(lower.slice(colonIdx + 1));
}

// Generic PowerShell switch-value binding for a switch's OWN exact
// spelling (no abbreviation - Move-Item's -Force has no reported
// abbreviation defect, and adding one would be an unreported, hand-drawn
// claim). Bare presence means true; an explicit `:value` resolves the
// same SWITCH_TRUE_VALUES grammar -WhatIf's colon-form already uses.
function isSwitchOn(value, switchNameLower) {
  const lower = value.toLowerCase();
  const colonIdx = lower.indexOf(':');
  const base = colonIdx === -1 ? lower : lower.slice(0, colonIdx);
  if (base !== switchNameLower) return false;
  if (colonIdx === -1) return true;
  return SWITCH_TRUE_VALUES.has(lower.slice(colonIdx + 1));
}

// The set: PowerShell's `-Name:Value` colon-binding syntax, CITED SOURCE
// PowerShell's parameter-binding syntax - VERIFIED empirically on this
// host's PowerShell 5.1 this session (a [string] parameter bound
// correctly via `-Path:foo.txt`, proving the form is not switch-
// specific). A colon-joined flag on remove-item therefore supplies a
// real operand UNLESS its name is -WhatIf (a switch, handled separately
// by isRemoveItemWhatIf - its value means dry-run on/off, not a file),
// one of REMOVE_ITEM_VALUE_FLAGS (axis-7 census row 4, defence round 10
// - Set Z1 already named these as non-target value-taking parameters
// for the SPACE-separated form; the colon-bound form had the identical
// gap at a sibling site), or one of REMOVE_ITEM_SWITCH_FLAGS (row 5 -
// no set existed at all, so e.g. `-Force:$true` miscounted "$true" as a
// target). Boundary: scoped to remove-item, the only PowerShell cmdlet
// among DESTRUCTION_VERBS.
function isColonValueFlag(verbLower, value) {
  if (verbLower !== 'remove-item' || !value.startsWith('-')) return false;
  const idx = value.indexOf(':');
  if (idx <= 0 || idx >= value.length - 1) return false;
  const base = value.slice(0, idx).toLowerCase();
  if (isWhatIfName(base)) return false;
  if (REMOVE_ITEM_VALUE_FLAGS.has(base) || REMOVE_ITEM_SWITCH_FLAGS.has(base)) return false;
  return true;
}

// The real operand behind a colon-bound flag (`-Path:foo.txt` ->
// `foo.txt`) - isColonValueFlag has already confirmed this shape; this
// only extracts the value half for reporting as a target (Set Y1).
function colonFlagValue(value) {
  return value.slice(value.indexOf(':') + 1);
}

// A dry-run/help flag that means "destroys nothing", scoped to the one verb
// each spelling actually belongs to - a Windows-only or PowerShell-only
// switch has no meaning for the other listed verbs. `/?` is a no-op for
// every CMD_EXE_VERBS member; `--help`/`--version` (GNU getopt
// convention) are a no-op for every verb EXCEPT a Windows-only one with
// no GNU form at all (`del` - see DUAL_PLATFORM_CMD_EXE_VERBS) - additive
// for a dual-platform verb like `rmdir`, never exclusive of its GNU form.
function isNoOpFlag(verbLower, value) {
  if (CMD_EXE_VERBS.has(verbLower) && value === '/?') return true;
  if (CMD_EXE_VERBS.has(verbLower) && !DUAL_PLATFORM_CMD_EXE_VERBS.has(verbLower)) return false;
  if (value === '--help' || value === '--version') return true;
  const longOptions = GNU_HELP_VERSION_OPTIONS[verbLower];
  if (longOptions && value.startsWith('--')) {
    const { name } = splitLongOption(value);
    if (isLongOptionMatch(name, '--help', longOptions) || isLongOptionMatch(name, '--version', longOptions)) return true;
  }
  if (verbLower === 'remove-item' && isRemoveItemWhatIf(value)) return true;
  return false;
}

// truncate's FULL long-option list, CITED SOURCE `truncate --help` RUN
// live this round - the set `isLongOptionMatch` (Set Z5, wave 8) judges
// every truncate abbreviation's ambiguity against.
const TRUNCATE_LONG_OPTIONS = ['--no-create', '--io-blocks', '--reference', '--size', '--help', '--version'];

// Each GNU verb's OWN full long-option list, CITED SOURCE (each RUN
// live this round, except mv/truncate already cited above): `rm
// --help`, `rmdir --help`, `unlink --help`. Axis-7 census row 2
// (defence round 10): `isLongOptionMatch` (Set Z5, wave 8) was never
// wired into the shared `--help`/`--version` no-op check every
// DESTRUCTION_VERBS member and `mv` route through - ambiguity is judged
// against what EACH verb actually exposes, never a shared guess.
const RM_LONG_OPTIONS = [
  '--force', '--interactive', '--one-file-system', '--no-preserve-root',
  '--preserve-root', '--recursive', '--verbose', '--help', '--version',
];
const RMDIR_LONG_OPTIONS = ['--ignore-fail-on-non-empty', '--parents', '--verbose', '--help', '--version'];
const UNLINK_LONG_OPTIONS = ['--help', '--version'];
const GNU_HELP_VERSION_OPTIONS = {
  rm: RM_LONG_OPTIONS,
  rmdir: RMDIR_LONG_OPTIONS,
  unlink: UNLINK_LONG_OPTIONS,
  truncate: TRUNCATE_LONG_OPTIONS,
  mv: MV_LONG_OPTIONS,
};

// The set: truncate's -s/--size grammar. GNU getopt semantics - when the
// option repeats, the LAST occurrence wins regardless of spelling (-s,
// --size, --size=, the joined short form -s+10, or -s clustered with
// other boolean short flags like -cs/-cs+10) - so this walks args once in
// order and keeps overwriting, never checking one spelling in priority
// order over another. Boundary, stated: -c/-o never affect grow-safety,
// clustered or not - but -r DOES (see truncateClusterFlag below): a
// CORRECTED claim (wave 10, blind) - the old boundary here read "-c/-o/-r
// never affect grow-safety", which was FALSE whenever -r's own joined
// value happened to contain the letter 's' (`-rs+10` is `--reference=
// s+10`, not `--size=+10`), a real bypass this file's own regex-based
// scan could not see because it searched for 's' anywhere in the token
// rather than asking which value-taking flag reaches it FIRST.

// GNU getopt clustering: the FIRST value-taking short option encountered
// in a cluster consumes EVERYTHING after it in the SAME token as its own
// joined value - a later character is never a separate flag, even when it
// spells another value-taking option's letter. truncate has exactly two
// value-taking short options, -r/--reference and -s/--size (CITED SOURCE
// `truncate --help`, RUN live this round: "-r, --reference=RFILE  base
// size on RFILE" / "-s, --size=SIZE"); -c/-o are boolean and never
// interrupt the scan. Single source of truth for BOTH call sites below
// (isValueTakingFlag's bare-cluster check and truncateGrowSize's joined-
// value extraction) - the two previously used INDEPENDENT regexes that
// each searched for 's' alone, oblivious to an earlier 'r' already having
// claimed the remainder (wave 10, blind, the site-duplication risk row 1
// closed for isFlagShaped, recurring here with a real behavioural bug
// riding on top). Returns null for a long option or a bare `-`/`--`.
function truncateClusterFlag(token) {
  if (!token.startsWith('-') || token.startsWith('--') || token.length < 2) return null;
  const body = token.slice(1);
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === 's' || c === 'r') {
      const rest = body.slice(i + 1);
      return { flag: c, value: rest.length > 0 ? rest : undefined };
    }
  }
  return null;
}

// The set: GNU truncate's SIZE modifier prefixes. CITED SOURCE:
// `truncate --help`, RUN live on this host - "SIZE may also be prefixed
// by one of the following modifying characters: '+' extend by, '-'
// reduce by, '<' at most, '>' at least, '/' round down to multiple of,
// '%' round up to multiple of." Axes, all six covered: '+' (extend),
// '>' (at least - grows only if smaller) and '%' (round UP) can never
// shrink the file - the same provable-grow class defence round 4
// exempted for '+' alone. '-' (reduce), '<' (at most - shrinks only if
// larger) and '/' (round DOWN) can shrink and stay DESTRUCTION.
const TRUNCATE_GROW_ONLY_PREFIXES = new Set(['+', '>', '%']);

function truncateGrowSize(args) {
  // AXIS 5+7 (Set W7, defence round 7): `analyzeDestructionVerb`'s own
  // main loop already honours `--` end-of-options (the SAME site-
  // consistency gap U4 closed for `lastMvOverride` vs `analyzeMv`) -
  // this sibling helper scans the SAME args array for a different
  // purpose and had no `--` awareness at all, so a FILE literally named
  // `--size=+10` after `--` would misread as the flag rather than a
  // positional operand.
  let endOptions = false;
  let size;
  for (let i = 0; i < args.length; i++) {
    const w = args[i].value;
    if (!endOptions && w === '--') { endOptions = true; continue; }
    if (endOptions) continue;
    if (w.startsWith('--')) {
      // Set Z5 (wave 8): an unambiguous PREFIX of --size (e.g. `--siz`,
      // joined or space-separated) is the SAME flag - `isLongOptionMatch`
      // covers the exact spelling too, replacing the two literal checks
      // this used to need. `--reference`'s own value is DELIBERATELY not
      // recognized HERE - this returns the SIZE operand only (Set Z1+Z6:
      // the reference value is skipped so it is never miscounted as a
      // target). The reference still decides the grow-only SAFETY check:
      // truncateHasReference, tested by the caller, withdraws the
      // exemption, because a relative size is taken against the
      // reference file (CG-8; this comment said the opposite until 16f).
      const { name, flagValue } = splitLongOption(w);
      if (isLongOptionMatch(name, '--size', TRUNCATE_LONG_OPTIONS)) {
        size = flagValue !== undefined ? flagValue : args[i + 1]?.value;
        continue;
      }
    }
    const cluster = truncateClusterFlag(w);
    if (cluster && cluster.flag === 's') { size = cluster.value !== undefined ? cluster.value : args[i + 1]?.value; continue; }
    // cluster.flag === 'r': this token belongs entirely to -r/--reference
    // (it claimed the rest first) - it is no SIZE operand; the caller's
    // truncateHasReference sees it and withdraws the grow-only exemption.
  }
  return size;
}

// Census row CG-8 (16f, Group 110): is a REFERENCE file named before `--`?
// With one, truncate takes a relative SIZE (`+`, `>`, `%`, `-`, ...)
// against the REFERENCE file's size, not the target's, so a "grow-only"
// modifier can shrink the target (RUN live, GNU coreutils 8.32:
// `truncate -r small.txt -s +0 big.txt` cut a 1000-byte file to the 4 bytes
// of small.txt). Spellings: `-r` (separate or joined value, alone or in a
// cluster - the cluster scan stops at the first value-taking letter, so the
// letter is a reference only when it is reached first), `--reference` and
// every unambiguous prefix, joined or separate.
function truncateHasReference(args) {
  for (const a of args) {
    const w = a.value;
    if (w === '--') return false;
    if (w.startsWith('--')) {
      if (isLongOptionMatch(splitLongOption(w).name, '--reference', TRUNCATE_LONG_OPTIONS)) return true;
      continue;
    }
    if (truncateClusterFlag(w)?.flag === 'r') return true;
  }
  return false;
}

// cmd.exe builtins sharing one grammar: `/`-prefixed switches. CITED
// SOURCE, both RUN live on this host: `del /?` -> "DEL [/P] [/F] [/S]
// [/Q] [/A[[:]attributes]] names"; `rmdir /?` -> "RMDIR [/S] [/Q]
// [drive:]path" / "RD [/S] [/Q] ...". Axes: both listed verbs sharing
// the family, not just the one queried.
const CMD_EXE_VERBS = new Set(['del', 'rmdir']);

// The axis U2 (this same round) never checked: platform membership is
// NOT uniform across CMD_EXE_VERBS. `del` has no POSIX/GNU equivalent
// anywhere - Windows-only, `/`-switches ONLY. `rmdir` is ALSO a real
// GNU coreutils tool - CITED SOURCE: `rmdir --help`, RUN live on this
// host (GNU coreutils via MSYS2) - supports `--help`/`--version` like
// any other GNU tool. So `/?` is ADDITIVE for rmdir, never exclusive of
// its GNU form; enumerated explicitly here rather than assumed uniform
// across the set above (the same one-fix-generalized-past-its-source
// mistake this constant's own sibling correction exists to name).
const DUAL_PLATFORM_CMD_EXE_VERBS = new Set(['rmdir']);

// The real switch spellings PER VERB, CITED SOURCE (already RUN live,
// the citation `DUAL_PLATFORM_CMD_EXE_VERBS` itself rests on): `del /?`
// -> "DEL [/P] [/F] [/S] [/Q] [/A[[:]attributes]]"; `rmdir /?` ->
// "RMDIR [/S] [/Q] [drive:]path". Axis-7 census row 3 (defence round
// 10), the worst finding in the census: the OLD generic pattern
// (`/^\/[A-Za-z]/`) never consulted DUAL_PLATFORM_CMD_EXE_VERBS at all -
// it matched ANY POSIX absolute path starting with a letter, not just a
// real switch, so `rmdir /tmp/olddir` (no switches, one ordinary
// operand) had its only argument eaten as a fake switch and fell
// through to a silent NO_MATCH. Enumerated per verb instead. del's own
// `/A[[:]attributes]` bare (no-colon) form, e.g. `/AH`, is a named,
// uncited boundary - not attempted (del is not dual-platform, and no
// wave has evidenced a defect there).
const CMD_EXE_SWITCHES = {
  del: new Set(['/p', '/f', '/s', '/q', '/a']),
  rmdir: new Set(['/s', '/q']),
};

function isWindowsSwitch(verbLower, value) {
  const switches = CMD_EXE_SWITCHES[verbLower];
  if (!switches) return false;
  const lower = value.toLowerCase();
  const colonIdx = lower.indexOf(':');
  const base = colonIdx === -1 ? lower : lower.slice(0, colonIdx);
  return switches.has(base);
}

// truncate's synopsis (`truncate --help`, this host, live): "Usage:
// truncate OPTION... FILE..." with "-s, --size=SIZE" and "-r, --reference
// =RFILE" as its two value-taking options - FILE is a separate required
// operand from either one's own value, so a bare `-s`/`-r`/`--size`/
// `--reference` or a clustered form ending in one of them (value in the
// NEXT token) must skip that token too, or the value miscounts as FILE.
// A bare/clustered check alone is not enough, though: whether a cluster
// is even WAITING for a next-token value at all depends on which of r/s
// it reaches FIRST (`truncateClusterFlag` above) - `-rs` is fully self-
// contained (-r's value is the joined "s"), never reaching for targetfile
// the way a lone `-s`/`-cs`/`-cor` genuinely does (wave 10, blind fix:
// the OLD pair of regexes here each matched "ends in bare r" / "ends in
// bare s" independently, so `-rs` matched the s-regex and wrongly
// consumed the real FILE operand as if it were -s's own value).
function isTruncateClusterWaitingForValue(value) {
  const cluster = truncateClusterFlag(value);
  return cluster !== null && cluster.value === undefined;
}

// Remove-Item's own value-taking parameters, CITED SOURCE
// `(Get-Command Remove-Item).Parameters`, RUN live on this host
// (PowerShell 5.1.26100.8972) this round (Set Z1, wave 8, the worst
// finding in the wave) - every parameter whose type is NOT
// SwitchParameter takes a value on the NEXT token when passed by name
// (`-Exclude keep.txt`), and that value is NEVER a destroy target.
// Path/LiteralPath are the one exception in the full parameter list -
// their own value legitimately IS the target, so they are deliberately
// NOT in this set; the generic positional push already gets them right.
// PowerShell parameter names are case-insensitive (isSwitchOn/
// isRemoveItemWhatIf already lowercase before comparing) - matched the
// same way here.
const REMOVE_ITEM_VALUE_FLAGS = new Set([
  '-filter', '-include', '-exclude', '-credential', '-erroraction',
  '-warningaction', '-informationaction', '-errorvariable',
  '-warningvariable', '-informationvariable', '-outvariable',
  '-outbuffer', '-pipelinevariable', '-stream',
]);

// Remove-Item's own OTHER boolean SWITCH parameters, same CITED SOURCE
// as REMOVE_ITEM_VALUE_FLAGS (SwitchParameter type in the same live
// enumeration) - axis-7 census row 5 (defence round 10): no set existed
// for these at all, so their colon-form value ($true/$false) was
// miscounted as a target the same way row 4's value-taking flags were.
// -WhatIf is deliberately NOT here - it already has its own dedicated
// abbreviation-aware check (isWhatIfName/isRemoveItemWhatIf).
const REMOVE_ITEM_SWITCH_FLAGS = new Set([
  '-recurse', '-force', '-verbose', '-debug', '-confirm', '-usetransaction',
]);

function isValueTakingFlag(verbLower, value) {
  if (verbLower === 'truncate') {
    if (value === '--size' || value === '--reference') return true;
    if (isTruncateClusterWaitingForValue(value)) return true;
    // Set Z5 (wave 8): an unambiguous PREFIX of --size/--reference in
    // the SPACE-SEPARATED bare-flag form (e.g. `--siz VALUE`) needs the
    // same "skip the flag AND its value token" treatment the exact
    // spelling already gets. A `=`-joined abbreviation (`--siz=+10`) is
    // NOT this shape - it is already self-contained (no separate value
    // token to skip) and reaches the generic dash-prefix skip on its
    // own; matching it here too would wrongly consume the NEXT token
    // as well.
    if (value.startsWith('--') && !value.includes('=')) {
      return isLongOptionMatch(value, '--size', TRUNCATE_LONG_OPTIONS)
        || isLongOptionMatch(value, '--reference', TRUNCATE_LONG_OPTIONS);
    }
    return false;
  }
  if (verbLower === 'remove-item') {
    return REMOVE_ITEM_VALUE_FLAGS.has(value.toLowerCase());
  }
  return false;
}

// ponytail: 56 lines at declaration (defence round 8, Set Y1 - the
// ALL-OUTPUTS re-check's target-collection rewrite grew this past the
// 50-line function-length signal). The collection loop, the no-op/
// grow-safe exemptions, and the final targets-to-findings map all read
// and narrow the SAME `targets` array end-to-end - splitting any one
// piece out would hand a caller half this verb's own decision and the
// rest back, the same cohesion argument `analyzeMv`'s own declaration
// makes for its own branches. Extraction, if ever warranted, rides the
// same future unit as the file-header's own deferred split - not done
// piecemeal here.
// Which verbs read a word as a Windows path. Decided by the command's own verb and its switches, never by
// process.platform: Remove-Item (PowerShell), del and erase (cmd only), rd (cmd only), and rmdir when it carries a cmd switch or a
// PowerShell -Recurse flag. Every other verb reads POSIX quoting, and a backslash there stays an escape.
function windowsShellVerb(verb, verbLower, args) {
  const original = stripExeExtension(basenameOf(verb)).toLowerCase();
  if (original === 'del' || original === 'erase' || original === 'rd' || verbLower === 'remove-item') return true;
  if (verbLower === 'rmdir') return args.some((w) => isWindowsSwitch('rmdir', w.value) || isPsRecurseFlag(w.value));
  return false;
}

// PowerShell's own -Recurse switch, by unique-prefix abbreviation (Remove-Item's only parameter starting with R), with an optional
// colon value. `-Recurse:$false` is not a recursion; that is judged by the caller, not here.
function isPsRecurseFlag(value) {
  const base = value.toLowerCase().split(':')[0];
  return base.length >= 2 && base.startsWith('-') && 'recurse'.startsWith(base.slice(1));
}

// A Windows reading of a word: its quoting removed, its backslashes kept. The raw source text is what the Windows reading starts from.
function stripQuotes(text) {
  return text.replace(/["']/g, '');
}

function analyzeDestructionVerb(verbLower, args, precededByPipe, winShell = false) {
  let endOptions = false;
  let sawNoOpFlag = false;
  // Set Y1 (defence round 8, ALL-OUTPUTS re-check, SITE): this loop used
  // to track a boolean (`hasPositional`) and discard every token it
  // examined - the single largest empty cell the re-check found, since
  // `analyzeMv`/`analyzeMoveItem`/the redirect-classification path all
  // already capture and report the real operand. Same push conditions as
  // the boolean version (nothing new is now counted as an operand that
  // was not already counted as "positional presence" before) - only the
  // VALUE is kept instead of thrown away.
  const targets = [];
  for (let i = 0; i < args.length; i++) {
    const w = args[i].value;
    if (!endOptions && w === '--') { endOptions = true; continue; }
    if (!endOptions && isNoOpFlag(verbLower, w)) { sawNoOpFlag = true; continue; }
    if (!endOptions && isWindowsSwitch(verbLower, w)) continue;
    if (!endOptions && isValueTakingFlag(verbLower, w)) { i++; continue; }
    if (!endOptions && isColonValueFlag(verbLower, w)) { targets.push(colonFlagValue(winShell ? stripQuotes(args[i].raw ?? w) : w)); continue; }
    if (!endOptions && isFlagShaped(w)) continue;
    targets.push(winShell ? stripQuotes(args[i].raw ?? w) : w);
  }
  if (sawNoOpFlag) {
    return { verdict: 'NO_MATCH' };
  }
  if (verbLower === 'truncate') {
    const sizeValue = truncateGrowSize(args);
    if (sizeValue && TRUNCATE_GROW_ONLY_PREFIXES.has(sizeValue[0]) && !truncateHasReference(args)) {
      // A grow-only modifier (-s/--size, joined or separated) can never
      // shrink the file, regardless of its current size - the class of
      // truncate shapes provably safe without a runtime stat. NOT with a
      // reference file (CG-8): the modifier is then relative to the
      // reference's size, so it can shrink the target.
      return { verdict: 'NO_MATCH' };
    }
  }
  if (targets.length === 0) {
    // AXIS 6 (invocation channel, Set W6 defence round 7): Remove-Item's
    // -Path parameter binds FROM THE PIPELINE, PowerShell's own
    // documented binding model - "no positional operand" is not "no
    // operand" for the one verb here that is a real PowerShell cmdlet.
    // Scoped to remove-item only: POSIX verbs (rm/rmdir/unlink/
    // truncate/del) read argv, not stdin, so a POSIX `cmd | rm` does
    // not feed rm an operand this way and this exemption must not
    // apply to them. No LEXICAL target exists here - the real path only
    // exists upstream of the pipe, outside this segment - so this finding
    // carries no `target` at all (unchanged from before Set Y1).
    if (verbLower === 'remove-item' && precededByPipe) {
      return { verdict: 'DESTRUCTION', findings: [{ verb: verbLower, conditional: true, recursive: isRecursiveRemoval(verbLower, args) }] };
    }
    // No operand at all - nothing for this verb to destroy.
    return { verdict: 'NO_MATCH' };
  }
  const recursive = isRecursiveRemoval(verbLower, args);
  return {
    verdict: 'DESTRUCTION',
    findings: targets.map((target) => ({ verb: verbLower, target, conditional: false, recursive })),
  };
}

// Does this removal take a folder's contents? Keyed on what the command asks for, never on the verb
// name: rm -r/-R/-rf/-fr/--recursive; a cmd /s switch (rmdir, rd, del); a PowerShell -Recurse flag (Remove-Item, rmdir), by unique-prefix
// abbreviation, true unless its colon value is false. A POSIX rmdir removes only an empty folder, so it reads false.
function isRecursiveRemoval(verbLower, args) {
  let endOptions = false;
  for (const w of args) {
    const v = w.value;
    if (!endOptions && v === '--') { endOptions = true; continue; }
    if (endOptions) continue;
    // GNU getopt takes any unique prefix of a long option; rm's only long option starting with r is --recursive.
    if (verbLower === 'rm' && ((v.length >= 3 && '--recursive'.startsWith(v)) || /^-[A-Za-z]*[rR][A-Za-z]*$/.test(v))) return true;
    if ((verbLower === 'del' || verbLower === 'rmdir') && v.toLowerCase().split(':')[0] === '/s') return true;
    // del is the PowerShell alias of Remove-Item, so the same -Recurse switch applies to it.
    if ((verbLower === 'remove-item' || verbLower === 'rmdir' || verbLower === 'del') && isPsRecurseFlag(v)) {
      const colon = v.indexOf(':');
      if (colon === -1 || SWITCH_TRUE_VALUES.has(v.slice(colon + 1).toLowerCase())) return true;
    }
  }
  return false;
}

// Set-Content always overwrites (never appends); an empty -Value is the
// unambiguous "clear the file" shape - a real value is an ordinary write,
// not in scope.
function isSetContentClear(args) {
  const idx = args.findIndex((w) => w.value.toLowerCase() === '-value');
  if (idx !== -1 && args[idx + 1]?.value === '') return true;
  // The same colon-binding syntax T5 verified for remove-item applies
  // here too: `-Value:''`/`-Value:""` tokenizes as one word ending in `:`
  // (the quotes strip to nothing, leaving no content after the colon).
  return args.some((w) => w.value.toLowerCase() === '-value:');
}

// Every check that decides what a resolved verb word MEANS, extracted so
// the same precise logic (git's own subcommand check included) applies
// whether the verb was found as the walk's PRIMARY candidate or reached
// directly (no prefix chain at all).
function unjudgedConstruct(heredoc, fdOutOfScope) {
  if (heredoc) return { verdict: 'OUT_OF_SCOPE', reason: 'heredoc present', kind: KIND_UNJUDGED };
  if (fdOutOfScope) return { verdict: 'OUT_OF_SCOPE', reason: `redirect ${fdOutOfScope.op} not judged`, kind: KIND_UNJUDGED };
  return null;
}

// ponytail: 109 lines at declaration (defence round 3) - over the 50-line
// function-length signal, grown by F/L/S2's OUT_OF_SCOPE-admission
// additions. Same deferral as the file-header declaration - a lookup-
// table extraction is future work, not this round's.
function classifyVerb(verb, verbLower, args, heredoc, fdOutOfScope, precededByPipe, inlineVersionControl) {
  // A UNC word with a trailing separator is a path only for a Windows-shell verb. Every other verb keeps the
  // unjudged reading the tokenizer used to give it (a trailing backslash is an error in bash).
  const winShell = windowsShellVerb(verb, verbLower, args);
  if (!winShell && args.some((w) => w.trailingBackslash)) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'trailing backslash at end of command', kind: KIND_UNJUDGED };
  }
  if (DESTRUCTION_VERBS.has(verbLower)) {
    const result = analyzeDestructionVerb(verbLower, args, precededByPipe, winShell);
    // A NO_MATCH exemption (--help, an explicit grow) must not silently
    // discard a real fd redirect sitting alongside it - fall through to the
    // same unjudged-construct check every other verb gets.
    if (result.verdict !== 'NO_MATCH') return result;
    return unjudgedConstruct(heredoc, fdOutOfScope) || result;
  }

  if (verbLower === 'mv') {
    const result = analyzeMv(args, inlineVersionControl);
    if (result.verdict !== 'NO_MATCH') return result;
    return unjudgedConstruct(heredoc, fdOutOfScope) || result;
  }

  if (verbLower === 'move-item') {
    const result = analyzeMoveItem(args);
    if (result.verdict !== 'NO_MATCH') return result;
    return unjudgedConstruct(heredoc, fdOutOfScope) || result;
  }

  const unjudged = unjudgedConstruct(heredoc, fdOutOfScope);
  if (unjudged) return unjudged;

  if (verbLower === 'case') {
    // A case-statement's pattern label (`a)`) sits between the keyword and
    // the command that follows it - grammar this parser does not parse.
    // Declared unjudged rather than left as a silent NO_MATCH. Boundary:
    // this only recognizes the case-statement's OPENING (word 0 of a
    // segment) - a later `;;`-separated clause's own command sits behind
    // its own pattern label, itself unrecognized, and is invisible to
    // this check the same way a subshell later in an argument is.
    return { verdict: 'OUT_OF_SCOPE', reason: 'case pattern grammar not inspected', kind: KIND_UNJUDGED };
  }
  if (NAMED_DESTROYER_VERBS.has(verbLower)) {
    return { verdict: 'OUT_OF_SCOPE', reason: `${verbLower} is a direct destroyer this parser does not route`, kind: KIND_UNROUTED };
  }
  if (verbLower === 'cp' && isNullDeviceSource(firstPositional(args))) {
    // Copying FROM a REAL device sink truncates the target - an empty
    // string is deliberately NOT this shape (Set Z4, defence round 9 -
    // isNullDeviceSource, not isNonFileSink; see its own citation) - an
    // ordinary `cp a b` (copy is not in scope) is unaffected. CITED
    // SOURCE: `cp --help`, RUN live - SOURCE is a positional operand in
    // every one of cp's own usage forms, so a flag in front of it (`-f`,
    // `-v`, any boolean short/long form) must not defeat this check the
    // way `args[0]` did. Boundary, stated: `-t DIRECTORY` (cp's one
    // VALUE-taking short flag before SOURCE) is not resolved here - it
    // is a separate, uncited claim this fix does not make.
    return { verdict: 'OUT_OF_SCOPE', reason: 'cp from a null-sink source truncates its target', kind: KIND_UNROUTED };
  }
  if (
    verbLower === 'tee' && args.length > 0
    && !args.some((w) => w.value === '-a' || w.value === '--append')
    && !args.some((w) => w.value === '>' || w.value === '<')
  ) {
    // tee truncates every target on open unless appending - a bare `tee`
    // (stdin to stdout, no file) and `tee -a` (append, no truncation) are
    // both provably safe. The `>`/`<` exclusion is process substitution's
    // own inert word tokens (D1) - `tee >(wc -l)` names no real file.
    return { verdict: 'OUT_OF_SCOPE', reason: 'tee truncates its target(s) on open', kind: KIND_UNROUTED };
  }
  if (verbLower === 'clear-content' && args.length > 0) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'Clear-Content empties its target', kind: KIND_UNROUTED };
  }
  if (verbLower === 'set-content' && isSetContentClear(args)) {
    return { verdict: 'OUT_OF_SCOPE', reason: "Set-Content -Value '' empties its target", kind: KIND_UNROUTED };
  }
  if (verbLower === 'make') {
    return { verdict: 'OUT_OF_SCOPE', reason: 'make target may run arbitrary destructive rules', kind: KIND_DECLARED };
  }
  if (verbLower === 'xargs') {
    return { verdict: 'OUT_OF_SCOPE', reason: 'xargs may invoke a destructive verb per input line', kind: KIND_DECLARED };
  }
  if (verbLower === 'find' && args.some((w) => w.value === '-exec' || w.value === '-delete' || w.value === '-execdir')) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'find can delete directly or run an arbitrary destructive verb', kind: KIND_DECLARED };
  }
  if (verbLower === 'git') {
    // A global flag before the subcommand (`-C <path>`, `--git-dir=<path>`)
    // must not defeat routing - skip it the same way skipSudoFlags does for
    // sudo, so args[0] is never wrongly assumed to be the subcommand.
    const subIdx = skipGitGlobalFlags(args);
    const sub = args[subIdx]?.value;
    if (GIT_DESTRUCTIVE_SUBCOMMANDS.has(sub)) {
      return { verdict: 'OUT_OF_SCOPE', reason: `git ${sub} is a direct destroyer this parser does not route`, kind: KIND_UNROUTED };
    }
    if (sub === 'reset' && args.slice(subIdx).some((w) => w.value === '--hard')) {
      // A bare `git reset` (soft/mixed, the default) never touches the
      // working tree - only --hard overwrites tracked files, so the flag
      // gate is load-bearing, not an approximation.
      return { verdict: 'OUT_OF_SCOPE', reason: 'git reset --hard is a direct destroyer this parser does not route', kind: KIND_UNROUTED };
    }
  }
  if (verbLower === 'npx' && args[0]?.value === 'rimraf') {
    return { verdict: 'OUT_OF_SCOPE', reason: 'npx rimraf is a direct destroyer this parser does not route', kind: KIND_UNROUTED };
  }
  if (PKG_MANAGERS.has(verbLower)) {
    const sub = args[0]?.value;
    if (sub === 'run' || sub === 'ci') {
      return { verdict: 'OUT_OF_SCOPE', reason: `${verbLower} ${sub} executes an arbitrary/destructive package script`, kind: KIND_DECLARED };
    }
    if (sub === 'exec' && args[1]?.value === 'rimraf') {
      return { verdict: 'OUT_OF_SCOPE', reason: `${verbLower} exec rimraf is a direct destroyer this parser does not route`, kind: KIND_UNROUTED };
    }
  }
  if (POSIX_INTERPRETER_VERBS.has(verbLower) && args.some((w) => POSIX_ONE_LINER_FLAGS.has(w.value))) {
    return { verdict: 'OUT_OF_SCOPE', reason: `${verbLower} one-liner may run arbitrary code`, kind: KIND_DECLARED };
  }
  if (WINDOWS_ONE_LINER_VERBS.has(verbLower) && args.some((w) => /^-c/i.test(w.value))) {
    return { verdict: 'OUT_OF_SCOPE', reason: `${verbLower} one-liner may run arbitrary code`, kind: KIND_DECLARED };
  }
  if (verbLower === 'cmd' && args.some((w) => w.value.toLowerCase() === '/c')) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'cmd /c may run arbitrary code', kind: KIND_DECLARED };
  }
  if (WRAPPER_SCRIPT_VERBS.has(verbLower)) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'script file invocation not inspected', kind: KIND_DECLARED };
  }
  if (SCRIPT_EXTENSION.test(verb)) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'script file invocation not inspected', kind: KIND_DECLARED };
  }

  return { verdict: 'NO_MATCH' };
}

// Verb aliases this room's guarded/named verbs already cover under
// their canonical spelling - drawn from TWO distinct alias mechanisms,
// each cited at its OWN entry (never assumed uniform across the table -
// the same one-source-generalized-past-its-own-citation mistake this
// file's own DUAL_PLATFORM_CMD_EXE_VERBS comment exists to name):
// PowerShell's `Get-Alias -Definition <cmdlet>` (ri/clc/mi/move) and
// cmd.exe's own same-command synonyms (rd, Set Z3 below). `sc`
// (Set-Content's PowerShell alias) is DELIBERATELY excluded: it
// collides with sc.exe, the Windows Service Controller, an unrelated
// and extremely common command - aliasing it would over-widen this
// parser's own declared scope onto ordinary `sc query`/`sc start`.
const VERB_ALIASES = {
  ri: 'remove-item',
  // Get-Alias -Definition Clear-Content -> clc, its only alias (Set W6,
  // defence round 7 - the audit's own T3 row: the alias MECHANISM below
  // already resolves every verb candidate universally before any name
  // check, so this is purely a missing table entry, not a missing code
  // path). Set-Content's own alias (`sc`) stays excluded, per this
  // table's own header comment above - `sc` collides with sc.exe, the
  // Windows Service Controller.
  clc: 'clear-content',
  // Get-Alias -Definition Move-Item -> mi, move, mv - all THREE are
  // PowerShell aliases for the SAME cmdlet. Set Z2 (wave 8, defence
  // round 9): `move` was aliased to `mv` instead, routing it through
  // GNU mv's semantics (including mv's own `--backup` recoverability
  // exemption, a GNU-only property neither cmd.exe's move.exe nor
  // Move-Item has) - the exact axis-8 trap this table's own `mi`/`mv`
  // T4 correction already named once (a correct ALIAS resolution is not
  // the same claim as the ALIASED command sharing the target's real
  // behaviour). All three spellings now resolve to move-item's own
  // verified semantics (-Force required to overwrite). cmd.exe's own
  // native move.exe, reached only OUTSIDE a PowerShell context, remains
  // the separate, still-unresolved question the round-4 handover named -
  // not re-opened here.
  mi: 'move-item',
  move: 'move-item',
  // Set Z3 (wave 8, defence round 9). CITED SOURCE: `rmdir /?`, RUN live
  // on this host - prints "RMDIR [/S] [/Q] [drive:]path" / "RD [/S]
  // [/Q] ..." as ONE command with two names, not two commands - the
  // same citation `DUAL_PLATFORM_CMD_EXE_VERBS` already rests on.
  // Routed here (not left in NAMED_DESTROYER_VERBS) so `rd` reaches
  // `rmdir`'s own full `analyzeDestructionVerb` precision - including
  // its `/S`/`/Q` Windows-switch handling and dual-platform `--help`
  // exemption - rather than a generic unrouted admission with no target.
  rd: 'rmdir',
};

function verbAt(words, idx) {
  const raw = words[idx].value;
  const base = basenameOf(raw);
  const stripped = stripExeExtension(base).toLowerCase();
  return { base, baseLower: VERB_ALIASES[stripped] || stripped };
}

// Every verb name classifyVerb's branches key on (29a). A verb outside this set,
// with no heredoc and no fd redirect, and no script extension, reaches the
// final `return { verdict: 'NO_MATCH' }` of classifyVerb whatever its arguments
// are. A superset is still exact: it only means some verbs are checked that
// need not be.
const VERBS_CLASSIFY_VERB_ADMITS = new Set([
  ...DESTRUCTION_VERBS, 'mv', 'move-item', ...NAMED_DESTROYER_VERBS, 'case', 'cp', 'tee',
  'clear-content', 'set-content', 'make', 'xargs', 'find', 'git', 'npx', 'cmd',
  ...PKG_MANAGERS, ...POSIX_INTERPRETER_VERBS, ...WINDOWS_ONE_LINER_VERBS, ...WRAPPER_SCRIPT_VERBS,
]);

// Name-only check for a SECONDARY candidate, KEPT UNCHANGED (defence
// round 10 tried replacing this outright with a classifyVerb-based
// check and it regressed a room ruling - see secondaryCandidateVerdict's
// own comment for why). Deliberately a bare NAME match, never argument-
// aware: `sudo -u root cat rm` deliberately admits OUT_OF_SCOPE even
// though `rm` here has no operand of its own and a fully argument-aware
// check would correctly call it NO_MATCH - the room's own documented
// trade-off is to stay cautious on a BARE NAME sighting for these 5
// verb classes specifically, not to prove destructiveness before flagging.
function isSecondaryCandidateNamedVerb(words, idx) {
  const { baseLower } = verbAt(words, idx);
  return DESTRUCTION_VERBS.has(baseLower) || baseLower === 'mv' || baseLower === 'move-item' || NAMED_DESTROYER_VERBS.has(baseLower) || baseLower === 'git';
}

// Axis-7 census rows 8-13 (defence round 10): SIX sibling OUT_OF_SCOPE
// admissions classifyVerb's own chain already makes for a PRIMARY
// candidate were invisible to a secondary one - cp-from-null-sink,
// Set-Content -Value '', tee, Clear-Content, npx rimraf, <pkg> exec
// rimraf. Unlike isSecondaryCandidateNamedVerb's 5 cases, NONE of these
// six verbs can ever reach DESTRUCTION_VERBS/mv/move-item inside
// classifyVerb, so classifyVerb can never hand this function a
// DESTRUCTION verdict to downgrade - a bare NAME match would be FAR too
// noisy for these six (`cp` alone is not destructive; only `cp` FROM a
// null-sink SOURCE is), so this checks the SAME admission chain a
// primary candidate gets and passes an OUT_OF_SCOPE verdict through
// unchanged (it already carries no certainty claim).
//
// SAFE to reuse classifyVerb's own heredoc/fdOutOfScope-aware
// unjudgedConstruct path here: by construction this is only ever
// reached after the PRIMARY candidate's own classifyVerb call already
// returned NO_MATCH - and unjudgedConstruct fires UNCONDITIONALLY for
// any verb outside DESTRUCTION_VERBS/mv/move-item, so a NO_MATCH
// primary result already proves heredoc/fdOutOfScope were both falsy
// for this segment; re-checking them for a secondary candidate can
// never newly fire.
// Test hook (29a bounce 1, 36h E1): words copied or read by the walks, read by the tests only through the two exports below.
// trailingWords counts the words the trailing-backslash check of the secondary walk reads (one pass per segment, E1).
const work = { secondaryWords: 0, forLookaheadWords: 0, trailingWords: 0 };
export function _workCountForTests(kind) { return work[kind]; }
export function _resetWorkCountForTests() { work.secondaryWords = 0; work.forLookaheadWords = 0; work.trailingWords = 0; }

// 36h C1 (E1): the index of the LAST word carrying a trailing backslash, or -1. Found once per segment, before the candidate walk.
function lastTrailingBackslashIndex(words) {
  for (let j = words.length - 1; j >= 0; j--) {
    work.trailingWords += 1;
    if (words[j].trailingBackslash) return j;
  }
  return -1;
}

// lastTrailing (36h E1): the index from lastTrailingBackslashIndex. `idx <= lastTrailing` is the same test as "this word or a later
// one carries a trailing backslash", without rescanning the tail for every candidate.
function secondaryCandidateVerdict(words, idx, heredoc, fdOutOfScope, precededByPipe, lastTrailing) {
  if (isSecondaryCandidateNamedVerb(words, idx)) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'a listed verb may be present past an unresolved prefix chain', kind: KIND_UNJUDGED };
  }
  const { base, baseLower } = verbAt(words, idx);
  // Skip the copy of the rest of the words and the call for a candidate that
  // cannot come back OUT_OF_SCOPE (29a). With no heredoc and no fd redirect,
  // classifyVerb's only OUT_OF_SCOPE admissions key on the verb's own name or
  // script extension; its argument reads sit inside those same branches. Every
  // other verb falls through to NO_MATCH whatever its arguments are.
  if (!heredoc && !fdOutOfScope && !VERBS_CLASSIFY_VERB_ADMITS.has(baseLower) && !SCRIPT_EXTENSION.test(base)) {
    // 35a C4 (#27): the trailing-backslash check of classifyVerb runs here too, before this shortcut would return null for a
    // candidate that is not a Windows-shell verb.
    if (idx <= lastTrailing) {
      const tail = words.slice(idx + 1);
      if (!windowsShellVerb(base, baseLower, tail)) {
        return { verdict: 'OUT_OF_SCOPE', reason: 'trailing backslash at end of command', kind: KIND_UNJUDGED };
      }
    }
    return null;
  }
  work.secondaryWords += words.length - idx - 1;
  const args = words.slice(idx + 1);
  const result = classifyVerb(base, baseLower, args, heredoc, fdOutOfScope, precededByPipe);
  return result.verdict === 'OUT_OF_SCOPE' ? result : null;
}

// --- one segment -------------------------------------------------------

// ponytail: 92 lines at declaration (defence round 3) - over the 50-line
// function-length signal. Same deferral as the file-header declaration.
// nestedWsl (36a C1): true only inside a wsl command line's joined words, where a further wsl shell line is not read again.
function analyzeSegment(tokens, precededByPipe, nestedWsl = false) {
  let heredoc = false;
  const words = [];
  const redirects = [];

  for (let idx = 0; idx < tokens.length; idx++) {
    const t = tokens[idx];
    if (t.type === 'op') {
      if (t.value === '<<' || t.value === '<<-') {
        // The delimiter word that follows is the heredoc's own, never an operand (CG-9).
        heredoc = true;
        const delimiter = tokens[idx + 1];
        if (delimiter && delimiter.type === 'word') idx++;
        continue;
      }
      if (t.value === '<<<') { heredoc = true; continue; }
      if (t.value === '<' || t.value === '<>') {
        // Consume the target the same way an output redirect does, so it
        // never becomes word 0 and displaces the real verb - but never push
        // it into `redirects`: an input redirect only reads, and `<>`
        // (POSIX table) opens for read-write without truncating either.
        const target = tokens[idx + 1];
        if (target && target.type === 'word') idx++;
        continue;
      }
      if (t.fdDup) continue;
      const target = tokens[idx + 1];
      if (!target || target.type !== 'word') {
        return { verdict: 'OUT_OF_SCOPE', reason: `redirect ${t.value} has no target`, kind: KIND_UNJUDGED };
      }
      redirects.push({ op: t.value, target: target.value });
      idx++;
      continue;
    }
    words.push(t);
  }

  const classified = redirects.map((r) => ({ ...r, kind: classifyRedirectOp(r.op) }));
  // Set Y2c (defence round 8, ALL-OUTPUTS re-check, SITE): a segment can
  // open more than one real truncating redirect (`echo hi > a > b`,
  // CITED SOURCE RUN live this round - BOTH a and b are opened and
  // truncated; only the LAST one wins the write). `.find()` reported the
  // first only, silently dropping every sibling target this parser had
  // already classified correctly.
  const truncatingRedirects = classified.filter((r) => r.kind === 'truncate' && !isNonFileSink(r.target));
  // Axis-7 census row 16 (defence round 10, the HIGHEST BLAST RADIUS
  // finding, hit by both wave-9 destroyers in 4 argument arrangements
  // each): this used to RETURN immediately here, before the segment's
  // own WORDS were ever resolved - `rm -rf x > log.txt` reported ONLY
  // log.txt as at risk, and the real destruction verb sharing the same
  // segment (`rm -rf x`) contributed NOTHING to the finding set.
  // Computed as DATA instead of an early return; combined with whatever
  // the segment's own words resolve to, below.
  const redirectDestruction = truncatingRedirects.length > 0
    ? {
      // Schema ruling (defence round 8): a redirect has an OPERATOR
      // (`1>`/`>|`/`&>`, ...), never a command/cmdlet name - reporting
      // it under `verb` (every command-based finding's field) put two
      // incompatible types behind one name with no way to recover the
      // type from the shape. `operator` is exclusive with `verb` on
      // every finding this parser emits - see the return-shape doc
      // above parseCommand.
      verdict: 'DESTRUCTION',
      findings: truncatingRedirects.map((r) => ({ operator: r.op, target: r.target, conditional: false })),
    }
    : null;
  // A non-stdout fd redirect to a non-file sink (`2>/dev/null`) truncates
  // nothing - the null-sink check applies to any fd, not only fd 1, so it
  // must run here too rather than only inside the fd-1 truncating branch
  // above. Otherwise the single most common redirect an agent writes is
  // reported unjudged, inflating the ceiling metric with a construct this
  // parser can in fact read.
  const fdOutOfScope = classified.find((r) => r.kind === 'fd-out-of-scope' && !isNonFileSink(r.target));

  const verbResult = resolveSegmentVerb(words, heredoc, fdOutOfScope, precededByPipe, nestedWsl);
  if (redirectDestruction && verbResult.verdict === 'DESTRUCTION') {
    // Both a redirect AND a real verb destroyed something in the SAME
    // segment - both are genuine, independent at-risk paths; report
    // both findings, not whichever one this function happened to reach
    // first.
    return { verdict: 'DESTRUCTION', findings: [...redirectDestruction.findings, ...verbResult.findings] };
  }
  // A confirmed redirect DESTRUCTION outranks an uncertain/absent verb
  // result (OUT_OF_SCOPE/NO_MATCH) - unchanged from before this fix,
  // which already returned the redirect's own finding unconditionally
  // in this situation.
  return redirectDestruction || verbResult;
}

// Everything analyzeSegment's own WORDS resolve to, independent of
// whatever the segment's redirects already decided - extracted (Set
// row-16, defence round 10) so it can be called UNCONDITIONALLY instead
// of only when no truncating redirect fired first. No logic changed
// from what previously lived inline; every internal `return` here is
// exactly what it was before extraction.
function resolveSegmentVerb(words, heredoc, fdOutOfScope, precededByPipe, nestedWsl = false) {
  if (words.length === 0) {
    if (fdOutOfScope) return { verdict: 'OUT_OF_SCOPE', reason: `redirect ${fdOutOfScope.op} not judged`, kind: KIND_UNJUDGED };
    return { verdict: 'NO_MATCH' };
  }

  // A UNC word with a trailing separator in COMMAND position names no verb this parser judges; it keeps the unjudged reading.
  if (words[0].trailingBackslash) return { verdict: 'OUT_OF_SCOPE', reason: 'trailing backslash at end of command', kind: KIND_UNJUDGED };
  const first = words[0].value;
  if (first === '{' || first.startsWith('(') || first.startsWith('$(') || first.startsWith('`')) {
    return { verdict: 'OUT_OF_SCOPE', reason: 'subshell/group/command-substitution not inspected', kind: KIND_UNJUDGED };
  }

  const resolved = resolveVerb(words);
  const argv = classifyResolved(words, resolved, heredoc, fdOutOfScope, precededByPipe);
  // 36a C1 (I5 D1): a non-exec wsl line is also read as the Linux shell reads its joined words; the stronger verdict
  // stands, and the argv reading is the floor.
  const result = resolved.wslShellFrom >= 0
    ? strongerVerdict(argv, wslShellReading(words, resolved.wslShellFrom, nestedWsl))
    : argv;
  // CG-6: an `env -S` string is a command line never read here, so a NO_MATCH
  // is admitted as declared; a verdict already reached (a DESTRUCTION in
  // COMMAND position, an OUT_OF_SCOPE) is never replaced - strictly additive.
  if (resolved.envSplitString && result.verdict === 'NO_MATCH') {
    return { verdict: 'OUT_OF_SCOPE', reason: 'env -S/--split-string runs a command string not inspected', kind: KIND_DECLARED };
  }
  return result;
}

// 36a C1 (I5 D1): the SHELL reading of a non-exec wsl command line. wsl joins its remaining words with spaces and the default
// Linux shell splits them again (wsl.exe --help), so the joined cooked values are tokenized and judged segment by segment, as the
// shell would run them. A wsl inside such a line is not read again: one level only. Returns null for an empty line, and the
// parser's own unjudged answer when the joined line cannot be tokenized (never NO_MATCH from wsl code).
function wslShellReading(words, from, nestedWsl) {
  const line = words.slice(from);
  if (line.length === 0) return null;
  if (nestedWsl) return { verdict: 'OUT_OF_SCOPE', reason: 'a wsl command line inside a wsl command line is not judged', kind: KIND_UNJUDGED };
  const { tokens, errors } = tokenize(line.map((w) => w.value).join(' '));
  if (errors.length > 0) return { verdict: 'OUT_OF_SCOPE', reason: errors[0], kind: KIND_UNJUDGED };
  const results = splitSegments(tokens).map((seg) => analyzeSegment(seg.tokens, seg.precededByPipe, true));
  const destructions = results.filter((r) => r.verdict === 'DESTRUCTION');
  if (destructions.length > 0) return { verdict: 'DESTRUCTION', findings: destructions.flatMap((r) => r.findings) };
  // 36h C2 (E2): among the out-of-scope segments the STRONGEST kind is kept, so a declared segment never hides an unjudged one.
  const outOfScope = results.filter((r) => r.verdict === 'OUT_OF_SCOPE');
  if (outOfScope.length === 0) return { verdict: 'NO_MATCH' };
  return outOfScope.reduce((best, r) => (outOfScopeStrength(r) > outOfScopeStrength(best) ? r : best));
}

const VERDICT_RANK = { DESTRUCTION: 3, OUT_OF_SCOPE: 2, NO_MATCH: 1 };

// 36h C2 (E2): what an out-of-scope reading asks of the hook: unjudged fires the remedy and the count, unrouted the remedy, declared nothing.
const KIND_STRENGTH = { [KIND_UNJUDGED]: 3, [KIND_UNROUTED]: 2, [KIND_DECLARED]: 1 };
function outOfScopeStrength(r) { return KIND_STRENGTH[r.kind] ?? 0; }

// 36a C1: the stronger of the argv reading and the shell reading (null = no shell line). Two DESTRUCTION readings keep every
// target, each finding once; at equal rank the argv reading stands, so a line both readings leave unjudged keeps its argv answer.
function strongerVerdict(argv, shell) {
  if (!shell) return argv;
  if (argv.verdict === 'DESTRUCTION' && shell.verdict === 'DESTRUCTION') {
    const seen = new Set();
    const findings = [...argv.findings, ...shell.findings].filter((f) => {
      const key = JSON.stringify(Object.entries(f).sort());
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return { verdict: 'DESTRUCTION', findings };
  }
  if (VERDICT_RANK[shell.verdict] !== VERDICT_RANK[argv.verdict]) {
    return VERDICT_RANK[shell.verdict] > VERDICT_RANK[argv.verdict] ? shell : argv;
  }
  // 36h C2 (E2): at an equal OUT_OF_SCOPE rank the stronger kind wins; otherwise the argv reading stands.
  return shell.verdict === 'OUT_OF_SCOPE' && outOfScopeStrength(shell) > outOfScopeStrength(argv) ? shell : argv;
}

function classifyResolved(words, resolved, heredoc, fdOutOfScope, precededByPipe) {
  if (resolved.exhausted) {
    // The prefix chain consumed every word (`exec` with nothing after
    // it) - a PENDING unjudged admission (heredoc/fd-redirect) must
    // still surface here, the same way it does everywhere else in this
    // function. Falling straight to NO_MATCH silently dropped a
    // construct the parser had already decided it could not judge.
    return unjudgedConstruct(heredoc, fdOutOfScope) || { verdict: 'NO_MATCH' };
  }

  if (!resolved.consumedPrefix) {
    // word 0 is already the candidate - no ambiguity, no walk needed.
    const { base, baseLower } = verbAt(words, resolved.index);
    const args = words.slice(resolved.index + 1);
    return classifyVerb(base, baseLower, args, heredoc, fdOutOfScope, precededByPipe);
  }

  // A prefix chain was consumed. Per-tool flag knowledge, where it exists,
  // sharpens the walk's starting point - CORRECTED (wave 10, blind): the
  // old claim here was that it is "never required for correctness", but a
  // prefix's own value-taking flag in the space-separated form (its value
  // on the NEXT token, not flag-shaped itself) turns that value into a
  // spurious PRIMARY candidate ahead of the real verb, demoting the real
  // verb to a SECONDARY one - which never reaches DESTRUCTION (rows
  // 8-13). Per-tool knowledge is required for correctness exactly when a
  // prefix has such a flag; the generic walk is a backstop only for
  // prefixes that do not. Group 103: resolveVerb's own loop already runs
  // this same skipper INLINE for every prefix in the chain, so by the
  // time execution reaches here this call is normally a no-op (the last
  // prefix's flags are already behind `resolved.index`) - kept anyway as
  // a defensive backstop, sharing the SAME `PREFIX_FLAG_SKIPPERS` table
  // rather than a second, independently-drifting copy of the dispatch.
  const skipper = PREFIX_FLAG_SKIPPERS[resolved.lastPrefixVerb];
  const candidateStart = skipper ? skipper(words, resolved.index) : resolved.index;
  const candidates = walkCandidates(words, candidateStart);
  if (candidates.length === 0) return { verdict: 'NO_MATCH' };

  const [primaryIdx, ...secondaryIdx] = candidates;
  const { base: primaryVerb, baseLower: primaryVerbLower } = verbAt(words, primaryIdx);
  const primaryArgs = words.slice(primaryIdx + 1);
  const primaryResult = classifyVerb(primaryVerb, primaryVerbLower, primaryArgs, heredoc, fdOutOfScope, precededByPipe, inlineVersionControlOf(words, primaryIdx));
  if (primaryResult.verdict !== 'NO_MATCH') return primaryResult;

  // The walk keeps looking rather than returning: a mis-identified
  // PRIMARY candidate (usually a flag's value we could not confirm takes
  // one) must not silently end the search. Every later candidate is
  // classified the same way a primary candidate would be, but a
  // DESTRUCTION verdict from it is never trusted directly - see
  // secondaryCandidateVerdict's own comment.
  const lastTrailing = lastTrailingBackslashIndex(words);
  for (const idx of secondaryIdx) {
    const secondaryResult = secondaryCandidateVerdict(words, idx, heredoc, fdOutOfScope, precededByPipe, lastTrailing);
    if (secondaryResult) return secondaryResult;
  }
  return { verdict: 'NO_MATCH' };
}

// --- entry point -----------------------------------------------------------

// RETURN SHAPE (schema ruling, defence round 8, ALL-OUTPUTS re-check):
//   { verdict: 'DESTRUCTION' | 'OUT_OF_SCOPE' | 'NO_MATCH', findings: [...] }
// A DESTRUCTION finding is one of two SHAPES, never a blend:
//   - a command-based destruction: { verdict, verb, target?, conditional }
//     - `verb` is a real command/cmdlet name (`rm`, `mv`, `move-item`, ...).
//     - `target` is absent ONLY for the pipeline-bound Remove-Item shape
//       (axis 6, invocation channel) - no lexical path exists to report.
//   - a redirect-based destruction: { verdict, operator, target, conditional }
//     - `operator` is a shell redirect operator string (`1>`, `>|`, `&>`,
//       ...), never a command name.
// INVARIANT: exactly one of `verb` / `operator` is present on any finding
// this parser emits - never both, never neither. `verb` and `operator` are
// NOT interchangeable and a consumer MUST branch on which key is present
// before dispatching a remedy strategy, never assume `verb` covers both
// (the defect this ruling closed: a redirect's operator string was
// previously reported AS `verb`, indistinguishable by field name alone
// from a real command). An OUT_OF_SCOPE/NO_MATCH finding carries neither
// key - `reason`/`kind` instead (see the `kind` partition comment near
// KIND_DECLARED above).

// CG-14 (17c): a target ending in a CR came from a word that ends at a CR directly before a newline. GNU bash keeps that CR in the name, MSYS
// bash treats it as the line end and deletes it, so `rm -rf build<CR><NL>` removes `build<CR>` on GNU and `build` on MSYS: both are reported
// (the GNU word first, the MSYS reading second), never one guess. A CR elsewhere in a word is a tokenizer error and never reaches a target.
function withMsysTarget(finding) {
  if (typeof finding.target !== 'string' || !finding.target.endsWith('\r')) return [finding];
  const msys = finding.target.replace(/\r+$/, '');
  return msys === '' ? [finding] : [finding, { ...finding, target: msys }];
}

// Output contract: every DESTRUCTION finding carries `recursive` (boolean): true when the removal takes a folder's contents
// (rm -r/-R/-rf/--recursive, a cmd /s switch, a PowerShell -Recurse flag), false otherwise. Redirect truncation, mv and Move-Item
// findings are false. An OUT_OF_SCOPE or NO_MATCH finding carries no `recursive`.
export function parseCommand(input) {
  if (typeof input !== 'string') {
    return { verdict: 'OUT_OF_SCOPE', findings: [{ reason: 'non-string input' }] };
  }

  const { tokens, errors } = tokenize(input);
  if (errors.length > 0) {
    return { verdict: 'OUT_OF_SCOPE', findings: errors.map((reason) => ({ reason, kind: KIND_UNJUDGED })) };
  }

  const segments = splitSegments(tokens);
  const results = segments
    .map((seg) => analyzeSegment(seg.tokens, seg.precededByPipe))
    .filter((r) => r.verdict !== 'NO_MATCH');

  // Set Y1/Y2 (defence round 8, ALL-OUTPUTS re-check): a DESTRUCTION
  // result now carries its own `findings` array (one entry per real
  // at-risk path - a segment can destroy more than one) instead of a
  // single flat verb/target/conditional. Flattened here, once, so every
  // upstream producer (analyzeDestructionVerb/analyzeMv/analyzeMoveItem/
  // the redirect-truncate branch) only ever builds the internal shape,
  // never the public one.
  const destructions = results
    .filter((r) => r.verdict === 'DESTRUCTION')
    .flatMap((r) => r.findings.map((f) => ({ verdict: 'DESTRUCTION', recursive: false, ...f })))
    .flatMap(withMsysTarget);
  if (destructions.length > 0) return { verdict: 'DESTRUCTION', findings: destructions };

  const outOfScope = results.filter((r) => r.verdict === 'OUT_OF_SCOPE');
  if (outOfScope.length > 0) return { verdict: 'OUT_OF_SCOPE', findings: outOfScope };

  return { verdict: 'NO_MATCH', findings: [] };
}
