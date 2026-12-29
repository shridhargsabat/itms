#!/usr/bin/env node
// whats-new.mjs — deploy-time "What's new" manifest generator.
//
// Emits frontend/public/whats-new.json from the first-parent merge
// commits on main — the FULL history by default: for each
// `Merge pull request #N ...` the PR number and the PR head commit
// subject (merge^2), newest first. Wired into
// scripts/build-deploy.sh BEFORE the frontend docker build so the file is
// baked into the image; never committed (see .gitignore).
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
import { fileURLToPath } from 'node:url';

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

const NOISE = /(dependabot|bump\s|version\s*bump|release\s+v?\d|chore\(release\)|^Merge (remote-tracking|branch|pull request|origin\/)|^Merge .* into \S+$)/i;
const MERGE_RE = /^Merge pull request #(\d+)\b/;

function buildItems() {
  const logArgs = ['log', '--first-parent'];
  if (limit > 0) logArgs.push(`-${limit}`);
  logArgs.push('--format=%H%x1f%h%x1f%s%x1f%ad', '--date=short');
  const log = git(...logArgs);
  const items = [];
  const seenPr = new Set();
  for (const line of log.split('\n').filter(Boolean)) {
    const [hash, short, subject, date] = line.split('\x1f');
    const m = MERGE_RE.exec(subject);
    if (!m) continue;
    const pr = Number.parseInt(m[1], 10);
    if (seenPr.has(pr)) continue;
    seenPr.add(pr);
    let title = subject;
    try {
      const headSubject = git('show', '-s', '--format=%s', `${hash}^2`);
      if (headSubject) title = headSubject;
    } catch {
      // Single-parent / shallow fallback: keep the merge subject.
    }
    // Fallback merge subjects ("Merge pull request #N from ...") carry no
    // information — strip the merge prefix so the UI shows the branch tail.
    if (MERGE_RE.test(title)) {
      title = title.replace(/^Merge pull request #\d+(?: from \S+)?\s*:?\s*/, '') || title;
    }
    if (NOISE.test(title)) continue;
    items.push({ sha: short, pr, title, date });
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

main();
