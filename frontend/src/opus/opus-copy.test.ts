import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fmtDateGB, licenseTypeLabel, plural } from './ui';

// Audit #30 (copy/formatting pass): the defect classes pinned here are
// mixed-capitalisation CTAs ("New Request" beside "New ticket"), unpluralised
// count summaries ("1 events"), day shorthand ("≤90d", "10d left") and
// US-order long dates ("Dec 26, 2026") in the opus family. Display strings
// only — API enum keys are untouched and out of scope for this guard.
// NOTE: resolved via fileURLToPath (not `new URL(..., import.meta.url)`)
// because Vite rewrites that pattern as a bundled-asset import.
const dir = dirname(fileURLToPath(import.meta.url));
const viewFiles = readdirSync(dir).filter(
  (f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'),
);

// fin3/R21: the US-order guard above only scanned opus view files, which
// is how lib/whatsNew.ts (en-US DateTimeFormat) slipped through. Walk the
// whole frontend src tree (non-test .ts/.tsx) for month-first formatters.
const allSourceFiles: string[] = [];
function walkSrc(d: string): void {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walkSrc(p);
    else if ((e.name.endsWith('.ts') || e.name.endsWith('.tsx')) && !e.name.includes('.test.')) {
      allSourceFiles.push(p);
    }
  }
}
walkSrc(join(dir, '..'));

describe('plural / fmtDateGB helpers', () => {
  it('pluralises count + noun', () => {
    expect(plural(1, 'event')).toBe('1 event');
    expect(plural(2, 'event')).toBe('2 events');
    expect(plural(0, 'license')).toBe('0 licenses');
    expect(plural(3, 'day')).toBe('3 days');
    expect(plural(1, 'day')).toBe('1 day');
  });

  it('renders day-first en-GB long dates', () => {
    expect(fmtDateGB('2026-12-26')).toBe('26 Dec 2026');
    expect(fmtDateGB('2024-03-02')).toBe('2 Mar 2024');
    expect(fmtDateGB(null)).toBe('—');
    expect(fmtDateGB(undefined)).toBe('—');
    expect(fmtDateGB('not-a-date')).toBe('not-a-date');
    expect(fmtDateGB('2026-13-99')).toBe('2026-13-99');
  });

  // Gate t_4f5901a2: date-only strings parse as UTC midnight, so formatting
  // them in local time shifts the day back in negative-offset zones
  // (TZ=America/New_York rendered "2026-12-26" as "25 Dec 2026"). These
  // asserts must hold under TZ=America/New_York, TZ=Asia/Kolkata and TZ=UTC
  // alike — run the suite with each TZ to prove it.
  it('date-only values never shift day across timezones', () => {
    expect(fmtDateGB('2026-12-26')).toBe('26 Dec 2026');
    expect(fmtDateGB('2026-01-07')).toBe('7 Jan 2026');
  });

  it('datetime values keep local-time rendering (no UTC pin regression)', () => {
    // 02:00Z is still the previous evening in America/New_York (25 Dec)
    // but already morning in Asia/Kolkata (26 Dec) — a UTC-pinned datetime
    // path would wrongly render "26 Dec 2026" under TZ=America/New_York.
    const expectedLocal = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date('2026-12-26T02:00:00Z'));
    expect(fmtDateGB('2026-12-26T02:00:00Z')).toBe(expectedLocal);
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz === 'America/New_York') {
      expect(fmtDateGB('2026-12-26T02:00:00Z')).toBe('25 Dec 2026');
    }
  });
});

describe('opus copy guard (audit #30)', () => {
  it('no Title-Case creation CTA copy creeps back', () => {
    expect(viewFiles.length).toBeGreaterThan(10);
    const banned = [
      'Register License',
      'Edit License',
      'New Request',
      'New Service Request',
      'Submit Request',
      'Create Event',
    ];
    const offenders: string[] = [];
    for (const f of viewFiles) {
      const src = readFileSync(join(dir, f), 'utf8');
      for (const token of banned) {
        if (src.includes(token)) offenders.push(`${f}: "${token}"`);
      }
      // "New {tab === 'OFFBOARDING' ? 'Leaver' : 'Joiner'} Event" was built
      // from capitalised fragments; the sentence-case form is lowercase.
      if (/'(Joiner|Leaver)'/.test(src)) offenders.push(`${f}: capitalised Joiner/Leaver fragment`);
    }
    expect(offenders).toEqual([]);
  });

  it('no day shorthand ("≤90d", "10d left") in opus display copy', () => {
    const offenders: string[] = [];
    for (const f of viewFiles) {
      const src = readFileSync(join(dir, f), 'utf8');
      if (/≤\s*\d+d\b/.test(src)) offenders.push(`${f}: ≤Nd shorthand`);
      if (/\$\{[^}]+\}d (left|ago|past|expired)/.test(src)) offenders.push(`${f}: Nd left/ago shorthand`);
      if (/\$\{[^}]+\}d`/.test(src)) offenders.push(`${f}: bare Nd shorthand`);
    }
    expect(offenders).toEqual([]);
  });

  it('no US-order date formatters in opus views (en-GB day-first only)', () => {
    const offenders: string[] = [];
    for (const f of viewFiles) {
      const src = readFileSync(join(dir, f), 'utf8');
      if (/DateTimeFormat\('en-US'/.test(src)) offenders.push(`${f}: en-US DateTimeFormat`);
      if (/toLocale(Date|String|DateString)\(undefined/.test(src)) {
        offenders.push(`${f}: locale-inherited date formatting`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('no US-order date formatters anywhere in frontend source (fin3/R21)', () => {
    expect(allSourceFiles.length).toBeGreaterThan(50);
    const offenders: string[] = [];
    for (const p of allSourceFiles) {
      const src = readFileSync(p, 'utf8');
      const rel = p.slice(p.indexOf('/src/') + 5);
      if (/DateTimeFormat\(\s*['"]en-US['"]/.test(src)) offenders.push(`${rel}: en-US DateTimeFormat`);
      if (/toLocaleDateString\(\s*['"]en-US['"]/.test(src)) offenders.push(`${rel}: en-US toLocaleDateString`);
      // toLocaleString('en-US', {month/day/year…}) is a date, not a number
      // grouping (bare toLocaleString('en-US') counts stay legitimate).
      if (/toLocaleString\(\s*['"]en-US['"]\s*,\s*\{[\s\S]{0,200}?\b(?:month|day|year)\s*:/.test(src)) {
        offenders.push(`${rel}: en-US toLocaleString date options`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('licenseTypeLabel maps API codes to the workspace labels (fin3/N9)', () => {
    expect(licenseTypeLabel('SUBSCRIPTION')).toBe('Subscription');
    expect(licenseTypeLabel('PERPETUAL')).toBe('Perpetual');
    expect(licenseTypeLabel('OPEN_SOURCE')).toBe('Open source');
    expect(licenseTypeLabel('PER_USER')).toBe('Per user');
    // Free-text purposes (portal app `what`) pass through untouched.
    expect(licenseTypeLabel('file sharing')).toBe('file sharing');
    expect(licenseTypeLabel('  SUBSCRIPTION  ')).toBe('Subscription');
  });

  it('no unpluralised "{count} <plural noun>" summaries', () => {
    const offenders: string[] = [];
    for (const f of viewFiles) {
      if (f === 'ui.tsx') continue; // the plural() helper lives there
      const src = readFileSync(join(dir, f), 'utf8');
      // JSX `{count} <noun>` and the noun form `{count.toLocaleString()}
      // <noun>` (gate t_4f5901a2 minor: 6 pre-change instances the plain
      // form missed), plus the template-literal `${count} <noun>` shape.
      // Legitimate uses don't match: `{n.toLocaleString()} {plural(...)}`,
      // `{n.toLocaleString()} matching`, `{n.toLocaleString()} asset{…}`
      // (singular + conditional suffix) and datetime toLocaleString() calls
      // are never followed by a bare plural noun literal.
      const re =
        /\$?\{(?:[a-zA-Z][\w.]*|[a-zA-Z][\w.]*\.toLocaleString\([^)]*\))\} (events|licenses|requests|users|items|tickets|assets)\b/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) {
        offenders.push(`${f}: "{…} ${m[1]}"`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
