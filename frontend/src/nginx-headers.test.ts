import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Go-live B2: nginx drops ALL server-level add_header directives in any
// location that sets its own add_header. The six security headers must be
// repeated in every add_header-bearing location (sw.js, manifest, /assets/,
// /) or those static responses ship without HSTS/CSP/etc.
const conf = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), '../nginx.conf'),
  'utf8',
);

const SECURITY_HEADERS = [
  'Strict-Transport-Security',
  'X-Frame-Options',
  'X-Content-Type-Options',
  'Referrer-Policy',
  'Permissions-Policy',
  'Content-Security-Policy',
];

/** Extract `{ ... }` location blocks by brace-matching from each `location` keyword. */
function locationBlocks(src: string): Array<{ header: string; body: string }> {
  const blocks: Array<{ header: string; body: string }> = [];
  const re = /location\s+([^{]+)\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    while (i < src.length && depth > 0) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') depth -= 1;
      i += 1;
    }
    blocks.push({ header: m[1].trim(), body: src.slice(start, i - 1) });
  }
  return blocks;
}

describe('nginx security headers (add_header inheritance)', () => {
  const blocks = locationBlocks(conf);

  it('finds the four add_header-bearing locations', () => {
    expect(blocks.map((b) => b.header)).toEqual(
      expect.arrayContaining(['= /sw.js', '= /manifest.webmanifest', '/assets/', '/']),
    );
  });

  it.each(SECURITY_HEADERS)('server level sets %s (covers /api/)', (header) => {
    const serverLevel = conf.slice(0, conf.search(/^\s*location\s/m));
    expect(serverLevel).toContain(`add_header ${header} `);
  });

  it.each(blocks.map((b) => b.header))(
    'location %s repeats every security header when it sets add_header',
    (header) => {
      const block = blocks.find((b) => b.header === header)!;
      if (!block.body.includes('add_header')) return;
      for (const h of SECURITY_HEADERS) {
        expect(block.body, `${header} missing ${h}`).toContain(`add_header ${h} `);
      }
    },
  );
});
