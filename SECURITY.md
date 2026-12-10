# Verifying CoalGob

CoalGob is verified under the same framework as its TheColliery siblings—reproducible from source, zero dependencies, and event-driven independent scans. Today CoalGob is a pure, offline command-string classifier: it receives a string, returns a verdict, and never executes the command, reads a file, opens a connection, or spawns a process. Its threat model is therefore narrow—a hostile input string handed to a pure function—and it ships no hook yet, so the Phoenix-13 hook commandments do not apply until the interception hook is built.

## Reporting a Vulnerability

Report a security issue in this repo through GitHub's private vulnerability reporting—[Security → Report a vulnerability](https://github.com/TheColliery/CoalGob/security/advisories/new)—never a public issue. In scope: a crash, hang, or unbounded resource use in `scripts/lib/parser.mjs` or `scripts/lib/tokenizer.mjs` on any input string; and any code path in the shipped source that reads or writes the filesystem, opens a network connection, or runs a process (there is none today, by design). A wrong verdict on an ordinary command—the parser classifying a command inside its declared scope differently than you expect—is a correctness bug: open a public issue with the exact command string and the verdict returned. This is a one-person-maintained project: expect the report to be read and triaged against the scope above. We acknowledge a report within 5 days, send an assessment within 10 days, and disclose publicly once the fix ships, or at 90 days at most. During an absence announced on the maintainer's GitHub profile, the 5 days count from the first day back. A public GitHub issue remains the right channel for an ordinary, non-security bug.

## Commit & Tag Signatures

Release tags and maintainer commits made from the public launch onward are SSH-signed (`gpg.format=ssh`); GitHub shows the Verified badge on them. The 90 commits that predate the public repository are unsigned. Automated Dependabot / CI commits are unsigned by design (they carry no maintainer key), so verify a signed release tag—the artifact a release consumer trusts. To verify the latest:

```bash
echo "* ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEtqTWGKhX1Dk9nZP8ns13Wl5zsO1Cz3VlTS6m1p2fP9" > coalgob_signers
git config gpg.ssh.allowedSignersFile ./coalgob_signers
git tag -v "$(git describe --tags --abbrev=0)"
```

## Secret Scan

The repository carries a local secret scan, `scripts/secret-gate.mjs`, that the `pre-commit` and `pre-push` hooks in `.githooks/` run on the contributor's own machine (enabled once per clone with `git config core.hooksPath .githooks`). Pre-commit scans the staged tree. Pre-push also scans every commit message, tag message and added line in the range being pushed, so a key added and then deleted inside that range is still found. It matches a fixed set of provider-token shapes, private keys, and values assigned to secret-named keys, prints only a location, a pattern name and a short one-way fingerprint, never the value, and refuses the commit or push on a hit or on a scan it could not run. It is a line scanner with stated limits. It finds a provider-shaped token anywhere on a line (a URL or an HTTP header included), but a credential inside a URL or connection string, or an HTTP authentication header whose value is a scheme and a token, passes unless the credential is provider-shaped, and a key split across lines passes. These are examples, not the full list: the headers of the gate, `scripts/secret-gate.mjs`, and of the scanner, `scripts/lib/secret-scan.mjs`, state the limits, among them a value whose body is hex-only or single-case, a bare value that reads as code, a value cut at a closing tag, and a constant that names the environment variable of a secret. It does not run in CI, and it does not replace GitHub's own secret scanning on the public repository.

## Source Integrity

CoalGob has no generated `plugin/` distribution and no `verify.mjs` gate yet—the shipped surface is source you can read: `scripts/lib/parser.mjs`, `scripts/lib/tokenizer.mjs`, and their tests. `node scripts/test.mjs` runs the zero-dependency suite with an explicit file list (a missing listed file fails loud). Zero dependencies—no lockfile, nothing to `npm audit`.

<!-- version-transition: SkillSpector scan—the re-scan is automatic on one event, once a scannable surface (a skill, a hook or a command in a plugin/ dist) ships: this repo's own version bump, gated by a per-repo baseline diff; a genuinely new attack surface is a second trigger, by hand. Record the version/score/date/commit here only after a real scan. -->
## Independent Scanning—NVIDIA SkillSpector

No [NVIDIA SkillSpector](https://github.com/NVIDIA/skillspector) scan has been run against CoalGob: it ships no skill and no `plugin/` dist for the scanner to read. This section will pin the last scan actually verified once a scannable surface exists.

## Structural Safety

- **Pure classifier.** `scripts/lib/parser.mjs` exports one function a caller uses, `parseCommand(input)`, and two test-only work counters, `_workCountForTests` and `_resetWorkCountForTests`, that no caller uses; the parser and tokenizer sources import only `node:path` (posix) and each other—no `fs`, no network module, no `child_process`, no `process` access, no `eval`.
- **Never runs what it reads.** The command string is tokenized and matched against closed lists; it is not executed, expanded, or resolved against the filesystem.
- **A verdict is three-valued, never a boolean.** `DESTRUCTION`, `OUT_OF_SCOPE`, or `NO_MATCH`. `NO_MATCH` means only that the parser's closed verb list did not match—it is not a safety claim, and no caller should read it as one. A non-string input is reported as `OUT_OF_SCOPE`.
- **Never throws; bounded work for three shapes.** `parseCommand` answers every input with a verdict, malformed input included: a non-string input and a tokenizer error both return `OUT_OF_SCOPE`, and the parser's test suite feeds it pathological inputs without a throw. Its work is linear in the command's length for three shapes: an `mv` whose destination set would pass the larger of eight times the total length of its arguments, flags included, and 65,536 characters is answered `OUT_OF_SCOPE` with kind `unjudged` instead of being expanded; and a long run of unrecognised words after a command prefix such as `sudo` and a command the parser does not recognise is skipped word by word, without copying the rest of the command; and a chain of `for x do` links searches for each link's `do` from the next word, not from the start of the command, so its work is linear in the chain's length. One shape is not yet bounded: a long run of names the parser inspects but does not route, such as `cp`, `find`, a package manager or an interpreter, after a command prefix such as `sudo`, whether or not an unrecognised command follows, costs work that grows faster than the command's length; only its running time grows, and its verdict is the same as for a short run.
- **Shell readings.** A heredoc's end is compared with the end read by two bash dialects, Git for Windows (MSYS) bash and GNU bash (Linux, macOS, WSL), and a difference between them, or between either and the parser, is reported `OUT_OF_SCOPE` with kind `unjudged`. A shell outside those two (zsh, dash, busybox sh) is not compared, and its reading of a heredoc end is not judged.
- **Zero dependencies.** Node.js built-ins only, no install step.
- **Offline, no telemetry.** See [PRIVACY.md](PRIVACY.md).

Honest scope: these are properties of a classifier only. CoalGob does not yet block, reroute, or recover anything—the reversibility backstop that would catch what the parser misses is not built, and a parser verdict alone is not a safety guarantee. No formal verification, no crypto-at-rest, no "military-grade" claim.
