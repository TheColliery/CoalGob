<div align="center">

# 🕳️ CoalGob

> *A gob is the mined-out void a colliery packs with waste rock to hold the roof up—the space you
> deliberately fill instead of leaving open.*

**Beta. The command-classifier engine ships; the delete guard does not—yet.** CoalGob's parser and
tokenizer, with their test suite, are here and working. There is no interception hook, skill, command, or
agent, so nothing installs, blocks, or reroutes anything today.

![license](https://img.shields.io/badge/license-Apache_2.0-blue)
![status](https://img.shields.io/badge/status-beta-orange)
![CodeRabbit Pull Request Reviews](https://img.shields.io/coderabbit/prs/github/TheColliery/CoalGob?utm_source=oss&utm_medium=github&utm_campaign=TheColliery%2FCoalGob&labelColor=171717&color=FF570A&link=https%3A%2F%2Fcoderabbit.ai&label=CodeRabbit+Reviews)
[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16191/badge)](https://www.bestpractices.dev/projects/16191)

**Part of [TheColliery](https://github.com/TheColliery)**—siblings: **[CoalMine](https://github.com/TheColliery/CoalMine)** (quality canaries) · **[CoalTipple](https://github.com/TheColliery/CoalTipple)** (model/effort routing) · **[CoalBoard](https://github.com/TheColliery/CoalBoard)** (consensus & debate) · **[CoalHearth](https://github.com/TheColliery/CoalHearth)** (session warm-resume) · **[CoalFace](https://github.com/TheColliery/CoalFace)** (fan-out discipline) · **[CoalWash](https://github.com/TheColliery/CoalWash)** (memory defrag) · **[CoalLedger](https://github.com/TheColliery/CoalLedger)** (docs health).

</div>

---

## Design goal

What follows is the design the engine is built for, not behaviour that ships today (see
[Status](#status)).

> CoalGob checks every destructive command an agent runs, per operation, for whether it already
> lands somewhere recoverable—the OS's own trash, or a destroyer that already snapshotted it—and
> only blocks it when it would not, handing back the recoverable form of the same destruction rather
> than leaving the agent to retry blind or reach for an unmonitored verb.

CoalGob adds no new protection. It is designed to remove the routing that lets an agent's delete skip
the net every OS already ships for a user—and where no net can be constructed at all, to say so
instead of quietly landing the agent below the user's own baseline.

An agent is not more reckless than a user with a mouse; it is structurally routed around the safety
net a user gets for free (`rm`, `unlink`, `Remove-Item`, `shutil.rmtree` all bypass the Recycle Bin /
Trash by default).

CoalGob's scope is direct destruction verbs—`rm`, `rmdir`, `unlink`, `truncate`, `> file`, `mv`
over an existing target, `Remove-Item`, `del`—not everything that could destroy indirectly. A
wrapper that might run one of those verbs underneath (`make`, `npm run`, `xargs`, `find -exec`, an
interpreter one-liner, a script file) is out of scope by design: recognizing what every wrapper might
do would turn CoalGob into a general command classifier instead of a destruction guard.

## Status

**Pre-release.** The current version is in [CHANGELOG.md](CHANGELOG.md). The shipped surface is the classifier engine and nothing else:

- **Ships:** `scripts/lib/tokenizer.mjs` and `scripts/lib/parser.mjs`—a pure function that takes a
  Bash-style command string and returns a three-valued verdict—and the test suite that pins it
  (`node scripts/test.mjs`). It never executes the command, reads a file, or opens a connection.
- **Shell readings:** a heredoc's end is compared with the end two bash dialects read: Git for Windows (MSYS) bash, which deletes carriage returns, and GNU bash as on Linux, macOS and WSL, which keeps them. A heredoc read by any other shell (zsh, dash, busybox sh) is not compared with that shell's reading, so a difference in that shell's reading alone is not reported as unjudged.
- **Does not exist yet:** an interception hook, a skill, a command, an agent, any interception or emitter code,
  trash routing, a capability probe, and a `plugin/` distribution. You cannot install CoalGob to guard
  anything today. Each absence and the trigger it is owed at is recorded in
  [CHANGELOG.md](CHANGELOG.md).

- **Install:** N/A. Nothing installs. There is no plugin, skill or hook yet. The engine is a library (`scripts/lib/parser.mjs`); its test suite runs from a clone as `node scripts/test.mjs`.
- **Commands:** N/A. No command, skill or hook ships, so there is none to invoke.
- **Configure:** N/A. No hook reads configuration yet; `platform-configs/` is owed with the first hook ([CHANGELOG.md](CHANGELOG.md), Deliberately absent).
- **Permissions:** N/A. There is no hook, skill or agent to hold a permission. The engine never executes a command, reads a file or opens a connection.
- **Benchmark:** N/A. No benchmark is published; the classifier's measured ceiling is under [Known ceiling](#known-ceiling).

The verdicts, so a reader can judge what the engine claims:

| Verdict | Meaning |
|---|---|
| `DESTRUCTION` | The command destroys at least one named target (`rm -rf build`). |
| `OUT_OF_SCOPE` | Something here could destroy, but the engine deliberately does not route it—a wrapper such as `make`, or a construct it cannot see into. |
| `NO_MATCH` | The engine's closed verb list did not match. **Not a safety claim.** |

```js
import { parseCommand } from './scripts/lib/parser.mjs';

parseCommand('rm -rf build'); // { verdict: 'DESTRUCTION', findings: [{ verb: 'rm', target: 'build', … }] }
parseCommand('make clean');   // { verdict: 'OUT_OF_SCOPE', findings: [{ kind: 'declared', … }] }
```

### Output reference

`parseCommand(input)` returns `{ verdict, findings }`, the verdict being one of the three in the table above. `findings` holds destruction entries for `DESTRUCTION`, out-of-scope entries for `OUT_OF_SCOPE`, and is always `[]` for `NO_MATCH`. When a command yields both destructions and out-of-scope segments, `DESTRUCTION` is returned and only its destruction entries are listed.

Destruction entries. Each carries `verdict: 'DESTRUCTION'` and `conditional`, plus exactly one of `verb` or `operator`.

| Field | Type | When present | Meaning |
|---|---|---|---|
| `verb` | string | a command destruction | Lowercase command name after alias mapping: `rm`, `rmdir`, `unlink`, `truncate`, `del`, `remove-item`, `mv` or `move-item`. |
| `operator` | string | a redirect destruction | The truncating redirect as the tokenizer normalises it: `>` is reported as `1>`, `>\|` as `1>\|`, and `>&` as `&>`. Never a command name. |
| `target` | string | every entry except a piped `remove-item` | The path the command removes, overwrites or truncates. For `mv` and `move-item` with two operands it is the second operand as written; for several sources it is each destination path inside the target directory. |
| `conditional` | boolean | every entry | `true` when the destruction depends on a runtime fact (for example, an `mv` over an existing target), so the caller must check that fact itself. `false` when the verb destroys unconditionally. |
| `recursive` | boolean | every entry | `true` when the removal takes a folder's contents: `rm -r` and `rm -rf`, any unique prefix of `--recursive`, cmd `/s`, and PowerShell `-Recurse` (with a unique prefix) on `del`, `rmdir` and `Remove-Item`. |

A target that ends in a carriage return yields two entries, one with the carriage return and one without it, so
each shell that reads the line finds the path it removes. A `remove-item` that receives its input from a pipe has
no `target`, because the path exists only upstream of the pipe.

Out-of-scope entries. Each carries `verdict: 'OUT_OF_SCOPE'`, a `reason` string and a `kind`.

| Field | Type | Meaning |
|---|---|---|
| `reason` | string | Text naming the construct, such as `make target may run arbitrary destructive rules`. |
| `kind` | string | `declared`: a boundary the engine states it does not judge, such as wrappers (`make`, `xargs`, `find`, `npm run`), interpreter one-liners and script files. `unrouted`: a named direct destroyer the engine knowingly does not route, such as `git clean`, `npx rimraf`, `tee`, `Clear-Content`. `unjudged`: a construct the engine could not read, such as a heredoc whose end the shell and the parser may read differently (a heredoc both read alike keeps its verdict), an unjudged redirect, a subshell or command substitution at the start of a segment, an unrecognised `mv` or `Move-Item` shape, or an `mv` destination set over its length budget. |

If the input cannot be tokenized, the result is `OUT_OF_SCOPE` with one entry per tokenizer error, each
`{ reason, kind: 'unjudged' }`. Those entries carry no `verdict` key.

A non-string input returns `{ verdict: 'OUT_OF_SCOPE', findings: [{ reason: 'non-string input' }] }`. That entry has
no `kind`, because no shell was parsed.

## Compatibility

Node.js 22 or newer, no dependencies (Node built-ins only—nothing to `npm install`). CI runs the suite
on Linux, Windows, and macOS, each on Node 22 and 24. The classifier has no platform-specific runtime
dependency and recognizes both POSIX and Windows destruction verbs (`rm`, `del`, `Remove-Item`, and the
rest of its declared scope) on every platform.

## Known ceiling

CoalGob does not claim its classifier is complete, and it measures how far from complete it is. These
are counts only; the detail is withheld on purpose, because a guard's own list of where it misses is a
map for whoever wants to get past it.

The engine reads three more shapes than it did at `0.1.0-beta.4`, each pinned by a test in `scripts/lib/`: a PowerShell or cmd target keeps its backslashes (`Remove-Item`, `del`, `rd`, and `rmdir` with a cmd switch or `-Recurse`); every destruction says whether its removal takes a folder's contents (the `recursive` field); and `wsl` and `wsl.exe` are opened. With `--exec` or `-e`, the command after them is judged with its target. Without them, the words are read as a Linux shell line, joined and judged segment by segment: `wsl bash -lc 'true && rm -rf ~'` is judged as the `rm` it runs, and that reading is never weaker than the reading of the same words as arguments. `bash -lc '...'` run directly is still `OUT_OF_SCOPE` declared.

**No breadth guard exists.** Nothing refuses a wide target such as a home folder, a drive root or a repository root. There is no interception hook, and the breadth rules are design input only.

- **A predicate-site audit** (2026-08-05) covered **23 predicates**—rules the parser applies at more
  than one place—across **61 call sites**, and found **18 sites** where a rule was applied correctly
  at one place and not at its sibling. **17 of the 18 are closed; 1 remains open.** The audit is a
  lower bound: a second pass from a different starting angle could find more.
- **Blind attack rounds**—fresh attackers given only the parser and its published scope—have
  found further root causes. **At least 10 are known and open** (6 from one round, at least 2 from a
  later one, and 2 from a class-by-class read of a peer guard's fixes; one of the 6 is the open site
  above).
- **An outside AI review** (the CodeRabbit full review) found **5** further root causes in the
  classifier and tokenizer. **All 5 are closed**; they are not part of the open total above.

**The detail publishes when the open root causes close.** Until then, treat a `NO_MATCH` as "this
engine's list did not match", never as "safe". This is a published ceiling on a guard that does not
claim completeness—it is not a vulnerability advisory, and it does not concern any enforcement,
because none ships yet.

## License

[Apache-2.0](LICENSE), see [NOTICE](NOTICE) for the copyright and series line.
