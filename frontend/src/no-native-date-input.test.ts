import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// No native OS date picker may remain in the app: every date field goes
// through the shared app-native DatePicker (frontend/src/components/DatePicker.tsx).
// This guard scans all non-test source under src/ for a native date input
// attribute. Block/line comments are stripped first so prose mentioning the
// banned pattern (e.g. DatePicker's own doc comment) is not a hit.
const SRC = resolve(dirname(fileURLToPath(import.meta.url)));

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) out.push(path);
  }
  return out;
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
}

describe('no native date inputs', () => {
  it('no non-test source file uses a native date input', () => {
    const hits = filesUnder(SRC)
      .filter((path) => /type\s*=\s*(["'])date\1/.test(stripComments(readFileSync(path, 'utf8'))))
      .map((path) => relative(SRC, path))
      .sort();
    expect(hits).toEqual([]);
  });
});
