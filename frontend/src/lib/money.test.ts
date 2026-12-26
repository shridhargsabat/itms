import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compact, money, moneyLabel } from './money';
import { money as opusMoney, compact as opusCompact, moneyLabel as opusMoneyLabel } from '../opus/money';

// NOTE: resolved via fileURLToPath (not `new URL(..., import.meta.url)`)
// because Vite rewrites that pattern as a bundled-asset import.
const dir = dirname(fileURLToPath(import.meta.url));
const srcRoot = resolve(dir, '..');

function walk(d: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, entry.name);
    if (entry.isDirectory()) out.push(...walk(p));
    else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) out.push(p);
  }
  return out;
}

describe('lib/money re-exported by opus/money', () => {
  it('opus/money is the same implementation (existing opus imports unchanged)', () => {
    expect(opusMoney).toBe(money);
    expect(opusCompact).toBe(compact);
    expect(opusMoneyLabel).toBe(moneyLabel);
  });

  it('defaults to INR ₹ en-IN; explicit USD keeps $ en-US; others CODE + en-IN', () => {
    expect(money(1234567)).toBe('₹12,34,567');
    expect(money(1200, 'USD')).toBe('$1,200');
    expect(money(1234567, 'EUR')).toBe('EUR 12,34,567');
    expect(moneyLabel(null, 'USD')).toBe('');
  });
});

describe('global money guard', () => {
  it('no non-test source file renders money with a literal $ outside lib/money.ts / opus/money.ts', () => {
    const allowed = new Set([resolve(srcRoot, 'lib/money.ts'), resolve(srcRoot, 'opus/money.ts')]);
    const files = walk(srcRoot).filter(
      (f) => !allowed.has(f) && !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'),
    );
    expect(files.length).toBeGreaterThan(50);
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      const rel = f.slice(srcRoot.length + 1);
      // A $-prefixed template (`$${...}` / `$30`), a ($) label, a bare '$'
      // string, or an Intl currency render bypassing the shared helper.
      if (/`\$\\{/.test(src) || /`\\$[0-9]/.test(src)) offenders.push(`${rel}: $-prefixed money template`);
      if (/\\(\\$\\)/.test(src)) offenders.push(`${rel}: ($) label`);
      if (/['"]\\$['"]/.test(src)) offenders.push(`${rel}: bare '$' string`);
      if (/style:\\s*['"]currency['"]/.test(src)) offenders.push(`${rel}: Intl currency style outside money.ts`);
    }
    expect(offenders).toEqual([]);
  });
});
