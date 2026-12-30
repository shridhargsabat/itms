import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * C15 motion adoption enforcement (plan B5 + §D C15).
 *
 * Fails on, outside the approved boundaries:
 * a. a `motion/react` import, incl. subpaths (`motion/react/dom`) and
 *    dynamic `import('motion/react')` (allowed: src/motion/**, DataTable,
 *    LabelPrinter)
 * b. a `@keyframes` declaration outside src/motion/*.css
 * c. raw millisecond animation durations in TS/TSX (numeric `duration:` /
 *    `delay:`, literal animationDuration/Delay, Tailwind `duration-<n>` /
 *    `delay-<n>`, or any `<n>ms` literal)
 * d. bespoke view motion literals: `animate-[…]` arbitrary animations and
 *    a literal `transition:` style key/string
 *
 * Comments are stripped (line numbers preserved) so prose like a debounce
 * note never trips the raw-ms rule, while style strings still do. Test
 * files are excluded everywhere (assertions legitimately quote patterns).
 * Each rule is exercised against fixture strings below so a broken
 * allowlist cannot silently pass, and the red-check procedure is: drop a
 * violating temp file under src/views/, run this suite, watch it go red,
 * delete the fixture.
 */

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '..');

const MOTION_REACT_ALLOWLIST = new Set([
  'components/DataTable.tsx',
  'components/LabelPrinter.tsx',
]);

type SourceFile = { path: string; content: string };

function listSourceFiles(): SourceFile[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = resolve(dir, e.name);
      return e.isDirectory() ? walk(full) : e.isFile() ? [full] : [];
    });
  return walk(SRC)
    .filter((f) => /\.(ts|tsx|css)$/.test(f))
    .filter((f) => !/\.test\.(ts|tsx)$/.test(f))
    .sort()
    .map((f) => ({
      path: relative(SRC, f).split('\\').join('/'),
      content: readFileSync(f, 'utf8'),
    }));
}

/** Strip /* *\/ and // comments, preserving line count for hit locations. */
function stripComments(source: string): string {
  const noBlocks = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  return noBlocks
    .split('\n')
    .map((line) => {
      let i = line.indexOf('//');
      while (i !== -1 && line[i - 1] === ':') i = line.indexOf('//', i + 2); // keep https://
      return i === -1 ? line : line.slice(0, i);
    })
    .join('\n');
}

function hits(source: string, re: RegExp): number[] {
  const lines: number[] = [];
  source.split('\n').forEach((line, i) => {
    if (re.test(line)) lines.push(i + 1);
  });
  return lines;
}

const inMotionDir = (p: string) => p.startsWith('motion/');

/** Rule a — motion/react imports outside src/motion + legacy presets.
 *  Covers static `from 'motion/react[/…]'`, side-effect imports, dynamic
 *  `import('motion/react…')` and `require('motion/react…')`, any quote
 *  style. `motion/reactfoo` (a different specifier, not a subpath) and
 *  `@/motion` never match: after `react` only `/…` or the closing quote
 *  is accepted. */
export function findMotionReactImports(file: SourceFile): string[] {
  if (inMotionDir(file.path) || MOTION_REACT_ALLOWLIST.has(file.path)) return [];
  if (!/\.(ts|tsx)$/.test(file.path)) return [];
  const found = hits(
    stripComments(file.content),
    /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"`]motion\/react(?:\/[^'"`]*)?['"`]/,
  );
  return found.map((n) => `${file.path}:${n}`);
}

/** Rule b — @keyframes outside the approved motion CSS files. */
export function findKeyframesOutsideApproved(file: SourceFile): string[] {
  const approved = inMotionDir(file.path) && file.path.endsWith('.css');
  if (approved) return [];
  const found = hits(stripComments(file.content), /@keyframes\s+[\w-]+/);
  return found.map((n) => `${file.path}:${n}`);
}

/** Rule c — raw millisecond animation durations in TS/TSX. */
export function findRawDurations(file: SourceFile): string[] {
  if (inMotionDir(file.path) || MOTION_REACT_ALLOWLIST.has(file.path)) return [];
  if (!/\.(ts|tsx)$/.test(file.path)) return [];
  const body = stripComments(file.content);
  const patterns = [
    /\bduration\s*:\s*\d/, // transition={{ duration: 300 }}
    /\bdelay\s*:\s*\d/, // transition={{ delay: 35, ... }}
    /\b(?:transitionDuration|animationDuration|animationDelay|transitionDelay)\s*:\s*(?:\d|['"`]\d)/,
    /(?<![\w-])(?:duration|delay)-\d/, // Tailwind duration-150 / delay-100
    /\b\d+(?:\.\d+)?ms\b/, // any literal ms value (styles, strings)
  ];
  const found = new Set<number>();
  for (const re of patterns) for (const n of hits(body, re)) found.add(n);
  return [...found].sort((a, b) => a - b).map((n) => `${file.path}:${n}`);
}

/** Rule d — bespoke view motion: animate-[…] and literal `transition:`. */
export function findBespokeViewMotion(file: SourceFile): string[] {
  if (inMotionDir(file.path) || MOTION_REACT_ALLOWLIST.has(file.path)) return [];
  if (!/\.(ts|tsx)$/.test(file.path)) return [];
  const body = stripComments(file.content);
  const found = new Set<number>();
  for (const re of [/animate-\[/, /(?<![\w-])transition\s*:/]) {
    for (const n of hits(body, re)) found.add(n);
  }
  return [...found].sort((a, b) => a - b).map((n) => `${file.path}:${n}`);
}

describe('motion adoption fixtures (each rule must bite)', () => {
  it('rule a: motion/react import in a view is flagged, allowlisted paths are not', () => {
    const bad: SourceFile = {
      path: 'views/Bogus.tsx',
      content: `import { m } from 'motion/react';\nimport { Reveal } from '@/motion';\n`,
    };
    expect(findMotionReactImports(bad)).toEqual(['views/Bogus.tsx:1']);
    expect(findMotionReactImports({ ...bad, path: 'motion/Bogus.tsx' })).toEqual([]);
    expect(findMotionReactImports({ ...bad, path: 'components/LabelPrinter.tsx' })).toEqual([]);
    expect(
      findMotionReactImports({ path: 'views/Bogus.tsx', content: `import { Reveal } from '@/motion';\n` }),
    ).toEqual([]);
  });

  it('rule a (F4): dynamic import() and subpath forms are flagged; lookalikes are not', () => {
    const bad: SourceFile = {
      path: 'views/Bogus.tsx',
      content: [
        `import { m } from 'motion/react/dom';`,
        `const lib = await import('motion/react');`,
        `const dom = await import("motion/react/dom");`,
        "const req = require(`motion/react`);",
      ].join('\n'),
    };
    expect(findMotionReactImports(bad)).toEqual([
      'views/Bogus.tsx:1',
      'views/Bogus.tsx:2',
      'views/Bogus.tsx:3',
      'views/Bogus.tsx:4',
    ]);
    // Allowlist still applies to the widened forms, and non-subpath
    // lookalikes (`motion/reactfoo`, a string mention) never match.
    expect(findMotionReactImports({ ...bad, path: 'motion/Bogus.tsx' })).toEqual([]);
    expect(
      findMotionReactImports({
        path: 'views/Bogus.tsx',
        content: `import x from 'motion/reactfoo';\nconst s = "docs mention motion/react here";\n`,
      }),
    ).toEqual([]);
  });

  it('rule b: @keyframes outside motion CSS is flagged, approved files are not', () => {
    const bad: SourceFile = {
      path: 'index.css',
      content: `.a { animation: x 1s; }\n@keyframes x { from { opacity: 0; } }\n`,
    };
    expect(findKeyframesOutsideApproved(bad)).toEqual(['index.css:2']);
    expect(findKeyframesOutsideApproved({ ...bad, path: 'motion/motion.css' })).toEqual([]);
    expect(
      findKeyframesOutsideApproved({ path: 'views/Bogus.tsx', content: `<style>{'@keyframes y {}'}</style>\n` }),
    ).toEqual(['views/Bogus.tsx:1']);
  });

  it('rule c: raw ms durations are flagged; comments and token values are not', () => {
    const bad: SourceFile = {
      path: 'views/Bogus.tsx',
      content: [
        `const t = { duration: 300 };`,
        `const el = <div className="duration-150" />;`,
        `const s = { transitionDuration: '120ms' };`,
        `// debounce ~300ms in prose is fine`,
      ].join('\n'),
    };
    expect(findRawDurations(bad)).toEqual(['views/Bogus.tsx:1', 'views/Bogus.tsx:2', 'views/Bogus.tsx:3']);
    expect(findRawDurations({ ...bad, path: 'motion/Bogus.tsx' })).toEqual([]);
    const ok: SourceFile = {
      path: 'views/Bogus.tsx',
      content: [
        `const t = { duration: DUR.base, delay: staggerDelayMs(2) };`,
        "const el = <div className=\"duration-[var(--mo-fast)]\" style={{ animationDelay: `${staggerDelayMs(i)}ms` }} />;",
      ].join('\n'),
    };
    expect(findRawDurations(ok)).toEqual([]);
  });

  it('rule d: animate-[ and transition: literals are flagged', () => {
    const bad: SourceFile = {
      path: 'opus/Bogus.tsx',
      content: [
        `export const A = () => <div className="animate-[pop_300ms_ease]" style={{ transition: 'opacity 1s' }} />;`,
      ].join('\n'),
    };
    expect(findBespokeViewMotion(bad)).toEqual(['opus/Bogus.tsx:1']);
    const ok: SourceFile = {
      path: 'opus/Bogus.tsx',
      content: `export const A = () => <div className="mo-pop transition-opacity duration-[var(--mo-fast)]" />;\n`,
    };
    expect(findBespokeViewMotion(ok)).toEqual([]);
  });
});

describe('motion adoption (repo-wide)', () => {
  const files = listSourceFiles();

  it('collects the src tree', () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files.some((f) => f.path === 'motion/motion.css')).toBe(true);
  });

  it('a. no motion/react import outside src/motion, DataTable, LabelPrinter', () => {
    expect(files.flatMap(findMotionReactImports)).toEqual([]);
  });

  it('b. no @keyframes outside src/motion/*.css', () => {
    expect(files.flatMap(findKeyframesOutsideApproved)).toEqual([]);
  });

  it('c. no raw millisecond durations outside src/motion + allowlist', () => {
    expect(files.flatMap(findRawDurations)).toEqual([]);
  });

  it('d. no animate-[ or literal transition: in view TSX', () => {
    expect(files.flatMap(findBespokeViewMotion)).toEqual([]);
  });

  it('the single lazy boundary uses LazyMotion strict', () => {
    const list = readFileSync(resolve(SRC, 'motion/AnimatedList.tsx'), 'utf8');
    expect(list).toContain('<LazyMotion features={domAnimation} strict>');
    expect(list).not.toContain('import { AnimatePresence, motion }');
  });

  it('legacy entrance utilities are gone (dead-keyframe proof)', () => {
    const src = files
      .filter((f) => !f.path.startsWith('motion/'))
      .map((f) => stripComments(f.content))
      .join('\n');
    for (const dead of [
      'animate-menu-in',
      'animate-list-in',
      'animate-fade-up',
      'animate-fade-in',
      'animate-sheet-up',
      'animate-slide-in-right',
    ]) {
      expect(src, dead).not.toContain(dead);
    }
  });
});
