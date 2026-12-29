#!/usr/bin/env node
// whats-new.mjs — deploy-time "What's new" manifest generator.
//
// Emits frontend/public/whats-new.json from the first-parent commits on
// main — the FULL history by default. Four PR subject styles exist in
// this repo's history and ALL are recognised:
//   1. GitHub merge:  `Merge pull request #N from <branch>`
//   2. Gitea merge:   `Merge pull request '<title>' (#N) from <branch> into main`
//   3. Merge PR:      `Merge PR #N: <title>`
//   4. Squash:        `<title> (#N)`  (single-parent commit)
// Title preference for merges: first line of the merge commit BODY
// (GitHub puts the PR title there), then the branch-head (^2) subject —
// unless that is itself a "merge main" commit — then the merge subject's
// own title text (quoted Gitea title / after-colon text). Squash titles
// are the subject minus the trailing ` (#N)`.
//
// De-dup keys on `${source}:${pr}` — NEVER the bare number: Gitea-era PR
// numbers overlap GitHub ones (#114 exists in both).
//
// Wired into scripts/build-deploy.sh BEFORE the frontend docker build so
// the file is baked into the image; never committed (see .gitignore).
//
// Failure policy: NEVER fail the deploy. If git is unavailable or anything
// unexpected happens, emit a manifest with empty items and exit 0 — the UI
// falls back to "No change notes for this build."
//
// Usage: node scripts/whats-new.mjs [--out <path>] [--limit <n>]
// --limit omitted or 0 = full history (no -N cap on git log); a positive
// n keeps the old capped behaviour (tests / local previews).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
let out = path.join(repoRoot, 'frontend', 'public', 'whats-new.json');
let limit = 0;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) out = path.resolve(args[++i]);
  else if (args[i] === '--limit' && args[i + 1]) {
    const n = Number.parseInt(args[++i], 10);
    limit = Number.isNaN(n) ? 0 : Math.max(0, n);
  }
}

function git(...gitArgs) {
  return execFileSync('git', gitArgs, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const NOISE = /(dependabot|bump\s|version\s*bump|release\s+v?\d|chore\(release\)|^Merge (remote-tracking|branch|pull request|origin\/|PR\s+#)|^Merge .* into \S+$)/i;

/** Strip a trailing squash marker ` (#N)` and surrounding whitespace. */
export function stripPrSuffix(title) {
  return String(title ?? '').replace(/\s+\(\#\d+\)\s*$/, '').trim();
}

/**
 * Parse a first-parent commit subject into { pr, source, fallbackTitle }.
 * `fallbackTitle` is the title carried by the subject itself ('' when the
 * subject carries none: GitHub merges). Returns null for non-PR subjects.
 */
export function parsePrSubject(subject) {
  const s = String(subject ?? '').trim();
  let m = /^Merge pull request '(.+)' \(#(\d+)\) from \S+(?: into \S+)?$/.exec(s);
  if (m) return { pr: Number.parseInt(m[2], 10), source: 'gitea', fallbackTitle: stripPrSuffix(m[1]) };
  m = /^Merge PR #(\d+):\s*(.+)$/.exec(s);
  if (m) return { pr: Number.parseInt(m[1], 10), source: 'merge-pr', fallbackTitle: stripPrSuffix(m[2]) };
  m = /^Merge pull request #(\d+)\b/.exec(s);
  if (m) return { pr: Number.parseInt(m[1], 10), source: 'github', fallbackTitle: '' };
  if (!/^Merge\b/i.test(s)) {
    m = /^(.+\S)\s+\(#(\d+)\)$/.exec(s);
    if (m) return { pr: Number.parseInt(m[2], 10), source: 'squash', fallbackTitle: stripPrSuffix(m[1]) };
  }
  return null;
}

/** A candidate title is usable when non-empty, not a merge/noise subject. */
function usableTitle(candidate) {
  const title = stripPrSuffix(candidate);
  if (!title) return null;
  if (/^Merge\b/i.test(title)) return null;
  if (NOISE.test(title)) return null;
  return title;
}

/**
 * Pick the display title for a merge: merge-body first line, then the
 * branch-head subject, then the merge subject's own title text. Merge-
 * from-main branch tips and noise titles are skipped, so a branch ending
 * in "merge main" no longer drops (or mislabels) its PR.
 */
export function pickMergeTitle({ body = '', headSubject = '', fallbackTitle = '' } = {}) {
  const bodyFirstLine = String(body).split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return usableTitle(bodyFirstLine) ?? usableTitle(headSubject) ?? usableTitle(fallbackTitle) ?? '';
}

function buildItems() {
  const logArgs = ['log', '--first-parent'];
  if (limit > 0) logArgs.push(`-${limit}`);
  logArgs.push('--format=%H%x1f%h%x1f%s%x1f%ad', '--date=short');
  const log = git(...logArgs);
  const items = [];
  const seenPr = new Set();
  for (const line of log.split('\n').filter(Boolean)) {
    const [hash, short, subject, date] = line.split('\x1f');
    const parsed = parsePrSubject(subject);
    if (!parsed) continue;
    // De-dup on source+number, never the bare number (see header).
    const dedupKey = `${parsed.source}:${parsed.pr}`;
    if (seenPr.has(dedupKey)) continue;
    seenPr.add(dedupKey);
    let title;
    if (parsed.source === 'squash') {
      title = stripPrSuffix(subject);
    } else {
      // One git show per merge: its own subject + body. %s cannot contain
      // \x1f, so split there; the body runs to the end.
      let body = '';
      try {
        const shown = git('show', '-s', '--format=%s%x1f%b', hash);
        const sep = shown.indexOf('\x1f');
        body = sep >= 0 ? shown.slice(sep + 1) : '';
      } catch {
        // Shallow/unavailable: fall through to the ^2 / subject fallbacks.
      }
      let headSubject = '';
      // Only pay for the extra git call when the body gives no usable
      // title (Gitea bodies are empty; merge-from-main tips are noise and
      // are filtered inside pickMergeTitle, restoring those PRs).
      if (!usableTitle(String(body).split('\n').map((l) => l.trim()).find(Boolean) ?? '')) {
        try {
          headSubject = git('show', '-s', '--format=%s', `${hash}^2`);
        } catch {
          // Single-parent / shallow fallback: keep the merge subject.
        }
      }
      title = pickMergeTitle({ body, headSubject, fallbackTitle: parsed.fallbackTitle });
      if (!title) {
        // Last resort: the merge subject minus its merge prefix.
        title = stripPrSuffix(subject)
          .replace(/^Merge (?:pull request|PR) #\d+(?: from \S+)?(?: into \S+)?:?\s*/, '')
          .trim();
      }
    }
    if (!title || NOISE.test(title)) continue;
    items.push({ sha: short, pr: parsed.pr, title, date });
  }
  return items;
}

function main() {
  let build = process.env.BUILD_SHA || '';
  let items = [];
  try {
    if (!/^itms-[0-9a-f]{8}$/.test(build)) {
      build = `itms-${git('rev-parse', '--short=8', 'HEAD')}`;
    }
    items = buildItems();
  } catch (err) {
    console.warn(`whats-new: git unavailable (${err instanceof Error ? err.message : err}) — emitting empty items`);
    if (!build) build = 'itms-unknown';
    items = [];
  }
  const manifest = { build, generatedAt: new Date().toISOString(), items };
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`whats-new: wrote ${out} (build ${build}, ${items.length} items)`);
}

// Run only when invoked directly — importing the pure parsers above (the
// deterministic generator tests) must not emit a manifest.
const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) main();
