// The git helper the link gate starts (link-check.mjs). It lives in its own lib, where gitEnv() is a static import the git spawn census
// can read, and link-check.mjs loads this file dynamically inside main (node/runtime.md section 1): a copy of the engine alone fails by
// its own FAIL line. Every call carries the deadline its caller passes; a call returns git's answer or THROWS, and deciding what a
// failure means is the caller's job.
import { execFileSync } from 'node:child_process';
import { gitEnv } from './git-env.mjs';

// An environment override may only SHORTEN the named default: a huge value would lift the deadline in practice, so it is capped.
export function gitDeadlineMs(override, named = 30000) {
  const n = Number(override);
  return Number.isFinite(n) && n > 0 ? Math.min(n, named) : named;
}

// `git ls-files *.md`: the tracked markdown, newline-separated text.
export function gitLsTrackedMarkdown(root, timeoutMs) {
  return execFileSync('git', ['ls-files', '*.md'], { cwd: root, encoding: 'utf8', env: gitEnv(), timeout: timeoutMs, killSignal: 'SIGKILL' });
}
