import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compact, money, moneyLabel } from './money';

describe('money', () => {
  it('defaults to INR with en-IN grouping', () => {
    expect(money(1234567)).toBe('₹12,34,567');
    expect(money(1200)).toBe('₹1,200');
    expect(money(100, 'INR')).toBe('₹100');
    expect(money(100, 'inr')).toBe('₹100');
  });

  it('renders empty/null currency as INR, never USD', () => {
    expect(money(100, '')).toBe('₹100');
    expect(money(100, null)).toBe('₹100');
    expect(money(100, undefined)).toBe('₹100');
    expect(money(100, '   ')).toBe('₹100');
  });

  it('keeps fractional amounts up to 2 decimals, whole amounts with none', () => {
    expect(money(30.5)).toBe('₹30.5');
    expect(money(30)).toBe('₹30');
    expect(money(1200.6)).toBe('₹1,200.6');
  });

  it('honours an explicit USD with $ and en-US grouping', () => {
    expect(money(1200, 'USD')).toBe('$1,200');
    expect(money(1234567, 'USD')).toBe('$1,234,567');
    expect(money(100, ' usd ')).toBe('$100');
  });

  it('renders other codes as CODE + en-IN number', () => {
    expect(money(96, 'EUR')).toBe('EUR 96');
    expect(money(1234567, 'EUR')).toBe('EUR 12,34,567');
  });
});

describe('compact', () => {
  it('uses the currency prefix with the K thresholds', () => {
    expect(compact(9000)).toBe('₹9.0K');
    expect(compact(3000)).toBe('₹3.0K');
    expect(compact(16000)).toBe('₹16K');
    expect(compact(999)).toBe('₹999');
    expect(compact(3000, 'USD')).toBe('$3.0K');
    expect(compact(3000, 'EUR')).toBe('EUR 3.0K');
    expect(compact(500, '')).toBe('₹500');
  });
});

describe('moneyLabel', () => {
  it('empty amount renders nothing; empty currency renders INR', () => {
    expect(moneyLabel(null, 'USD')).toBe('');
    expect(moneyLabel(undefined)).toBe('');
    expect(moneyLabel(2000, '')).toBe('₹2,000');
    expect(moneyLabel(2000, null)).toBe('₹2,000');
    expect(moneyLabel(180, 'USD')).toBe('$180');
    expect(moneyLabel(96, 'EUR')).toBe('EUR 96');
  });
});

// NOTE: resolved via fileURLToPath (not `new URL(..., import.meta.url)`)
// because Vite rewrites that pattern as a bundled-asset import.
const dir = dirname(fileURLToPath(import.meta.url));
const viewFiles = readdirSync(dir).filter(
  (f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'),
);

describe('opus money guard', () => {
  it('no opus view hard-codes $ money formatting (money.ts is the only $ prefix)', () => {
    expect(viewFiles.length).toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const f of viewFiles) {
      const src = readFileSync(join(dir, f), 'utf8');
      // A $-prefixed template (`$${...}` / `$30`), a ($) label, or a
      // locale-pinned toLocaleString (money grouping belongs in money.ts).
      if (/`\$\$\{/.test(src) || /`\$[0-9]/.test(src)) offenders.push(`${f}: $-prefixed template`);
      if (/\(\$\)/.test(src)) offenders.push(`${f}: ($) label`);
      if (/toLocaleString\('(en-US|en-IN)'/.test(src)) {
        offenders.push(`${f}: locale-pinned toLocaleString`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('lib/money.ts is the single home of the $ prefix (opus/money re-exports it)', () => {
    const src = readFileSync(resolve(dir, '../lib/money.ts'), 'utf8');
    expect(src).toContain("prefix: '$'");
    expect(src).toContain("prefix: '₹'");
    const reExport = readFileSync(resolve(dir, 'money.ts'), 'utf8');
    expect(reExport).toContain("from '@/lib/money'");
  });
});
