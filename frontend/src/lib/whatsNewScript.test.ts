import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/whats-new.mjs');

// The plain-.mjs generator has no types, and Vitest's fs sandbox will not
// import a module outside the frontend root — so exercise its pure
// parsers through a tiny Node probe subprocess instead (importing the
// script must NOT run main(); that is guarded in the script itself).
type Parsed = { pr: number; source: string; fallbackTitle: string } | null;
function runParserCases(cases: unknown[]): unknown[] {
  const dir = mkdtempSync(path.join(tmpdir(), 'whatsnew-parser-'));
  const probe = path.join(dir, 'probe.mjs');
  writeFileSync(
    probe,
    `import { parsePrSubject, pickMergeTitle, stripPrSuffix } from ${JSON.stringify(pathToFileURL(SCRIPT).href)};\n` +
      'const cases = JSON.parse(process.argv[2]);\n' +
      "const out = cases.map((c) => (c.op === 'parse' ? parsePrSubject(c.subject) : c.op === 'pick' ? pickMergeTitle(c) : stripPrSuffix(c.title)));\n" +
      'console.log(JSON.stringify(out));\n',
  );
  const stdout = execFileSync('node', [probe, JSON.stringify(cases)], { encoding: 'utf8' });
  return JSON.parse(stdout) as unknown[];
}
const parsePrSubject = (subject: string): Parsed => runParserCases([{ op: 'parse', subject }])[0] as Parsed;
const pickMergeTitle = (input: { body?: string; headSubject?: string; fallbackTitle?: string }): string =>
  runParserCases([{ op: 'pick', ...input }])[0] as string;
const stripPrSuffix = (title: string): string => runParserCases([{ op: 'strip', title }])[0] as string;

describe('scripts/whats-new.mjs generator', () => {
  it('emits the manifest shape from real merge history', () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'whatsnew-')), 'whats-new.json');
    execFileSync('node', [SCRIPT, '--out', out, '--limit', '5'], { stdio: 'pipe' });
    // CI checks out shallow (fetch-depth 1): no merge history exists there,
    // so only the shape is asserted. A full-history checkout (local/dev,
    // deploy) must yield real merge items, newest first.
    const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'),
      encoding: 'utf8',
    }).trim() === 'true';
    const manifest = JSON.parse(readFileSync(out, 'utf8')) as {
      build: string;
      generatedAt: string;
      items: Array<{ sha: string; pr: number | null; title: string; date: string }>;
    };
    expect(manifest.build).toMatch(/^itms-[0-9a-f]{8}$/);
    expect(Number.isNaN(Date.parse(manifest.generatedAt))).toBe(false);
    expect(Array.isArray(manifest.items)).toBe(true);
    if (!shallow) expect(manifest.items.length).toBeGreaterThan(0);
    for (const item of manifest.items) {
      expect(item.sha).toMatch(/^[0-9a-f]{7,8}$/);
      expect(typeof item.pr === 'number' || item.pr === null).toBe(true);
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // Newest first: dates are non-increasing down the list.
    const dates = manifest.items.map((i) => i.date);
    expect(dates).toEqual([...dates].sort().reverse());
  }, 30_000);

  it('default (no --limit) emits the FULL merge history, far beyond the old 30 cap', () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'whatsnew-full-')), 'whats-new.json');
    execFileSync('node', [SCRIPT, '--out', out], { stdio: 'pipe' });
    const shallow = execFileSync('git', ['rev-parse', '--is-shallow-repository'], {
      cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'),
      encoding: 'utf8',
    }).trim() === 'true';
    if (shallow) return; // CI shallow checkout: no history to assert on.
    const manifest = JSON.parse(readFileSync(out, 'utf8')) as {
      items: Array<{ date: string; pr: number | null }>;
    };
    // Full history on main is >300 PR-tagged changes (311 at the time of
    // writing: all four subject styles, back to Aug 2026); the old
    // GitHub-merge-only parse yielded 129 and the old default capped at 30.
    expect(manifest.items.length).toBeGreaterThan(200);
    const dates = manifest.items.map((i) => i.date);
    expect(dates).toEqual([...dates].sort().reverse());
    // --limit 0 is the explicit spelling of the same default.
    const out0 = path.join(mkdtempSync(path.join(tmpdir(), 'whatsnew-zero-')), 'whats-new.json');
    execFileSync('node', [SCRIPT, '--out', out0, '--limit', '0'], { stdio: 'pipe' });
    const manifest0 = JSON.parse(readFileSync(out0, 'utf8')) as { items: unknown[] };
    expect(manifest0.items.length).toBe(manifest.items.length);
  }, 60_000);
});

// Deterministic parser coverage (runs even on shallow CI checkouts, where
// the real-history tests above can only assert shape): fixed sample
// subjects for all four PR styles + the merge-from-main title case.
describe('whats-new.mjs subject parsing (deterministic)', () => {
  it('parses the GitHub merge style', async () => {
    expect(parsePrSubject('Merge pull request #536 from shridhargsabat/wt/t_7ed9a22d')).toEqual({
      pr: 536,
      source: 'github',
      fallbackTitle: '',
    });
  });

  it('parses the Gitea merge style with its quoted title', async () => {
    expect(
      parsePrSubject("Merge pull request 'feat(tickets): #46 ticket templates' (#114) from feat/templates into main"),
    ).toEqual({ pr: 114, source: 'gitea', fallbackTitle: 'feat(tickets): #46 ticket templates' });
  });

  it('parses the Merge PR style (title after the colon)', async () => {
    expect(parsePrSubject('Merge PR #390: security: CSRF Origin check for cookie-auth mutations')).toEqual({
      pr: 390,
      source: 'merge-pr',
      fallbackTitle: 'security: CSRF Origin check for cookie-auth mutations',
    });
  });

  it('parses the squash style (title minus trailing (#N))', async () => {
    expect(parsePrSubject('feat(rbac): role master — tier-driven RBAC, /api/v1/roles CRUD (#398)')).toEqual({
      pr: 398,
      source: 'squash',
      fallbackTitle: 'feat(rbac): role master — tier-driven RBAC, /api/v1/roles CRUD',
    });
  });

  it('does not conflate overlapping Gitea/GitHub numbers (dedup is source+number)', async () => {
    const github114 = parsePrSubject('Merge pull request #114 from shridhargsabat/fix/ui-audit-fixes');
    const gitea114 = parsePrSubject(
      "Merge pull request 'feat(tickets): #46 ticket templates' (#114) from feat/templates into main",
    );
    expect(github114?.pr).toBe(114);
    expect(gitea114?.pr).toBe(114);
    // Distinct sources => distinct `${source}:${pr}` dedup keys.
    expect(`${github114?.source}:${github114?.pr}`).not.toBe(`${gitea114?.source}:${gitea114?.pr}`);
  });

  it('returns null for non-PR subjects', async () => {
    expect(parsePrSubject('fix: a plain direct commit')).toBeNull();
    expect(parsePrSubject("Merge branch 'main' into wt/x")).toBeNull();
    expect(parsePrSubject('docs: referenced (#abc) not a number')).toBeNull();
  });

  it('prefers the merge-body first line over a merge-from-main branch tip', async () => {
    expect(
      pickMergeTitle({
        body: "What's new: deploy-time change manifest + sheet\n\nlonger body text",
        headSubject: "Merge branch 'main' into wt/t_7ed9a22d",
        fallbackTitle: '',
      }),
    ).toBe("What's new: deploy-time change manifest + sheet");
  });

  it('uses the merge body instead of a misleading rebased-screenshots tip (#540)', async () => {
    expect(
      pickMergeTitle({
        body: 'feat(ai): Grammarly-style writing assistant UI (Improve writing sparkles panel)',
        headSubject: 'docs(ai): PR #540 rebased screenshots — panel open + applied',
        fallbackTitle: '',
      }),
    ).toBe('feat(ai): Grammarly-style writing assistant UI (Improve writing sparkles panel)');
  });

  it('falls back to the branch head, then the subject title, skipping noise', async () => {
    expect(pickMergeTitle({ body: '', headSubject: 'fix(ui): real branch title', fallbackTitle: 'quoted title' })).toBe(
      'fix(ui): real branch title',
    );
    expect(
      pickMergeTitle({ body: '', headSubject: "Merge remote-tracking branch 'origin/main' into wt/x", fallbackTitle: "feat(tickets): #46 ticket templates" }),
    ).toBe('feat(tickets): #46 ticket templates');
    expect(pickMergeTitle({ body: '', headSubject: 'chore(deps): bump lodash', fallbackTitle: 'feat: real change' })).toBe(
      'feat: real change',
    );
  });

  it('strips a trailing (#N) from candidate titles', async () => {
    expect(stripPrSuffix('feat(x): shipped thing (#398)')).toBe('feat(x): shipped thing');
    expect(stripPrSuffix('feat(x): shipped thing')).toBe('feat(x): shipped thing');
  });
});
