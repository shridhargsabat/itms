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

  // `expires -1` emits its own `Cache-Control: no-cache` header, so pairing
  // it with an explicit Cache-Control add_header ships TWO Cache-Control
  // lines on /sw.js and the manifest. Pin exactly one per such location.
  it.each(['= /sw.js', '= /manifest.webmanifest'])(
    'location %s emits a single Cache-Control (no expires directive)',
    (header) => {
      const block = blocks.find((b) => b.header === header)!;
      expect(block.body).not.toMatch(/^\s*expires\s/m);
      expect(block.body.match(/add_header Cache-Control /g)).toHaveLength(1);
      expect(block.body).toContain(
        'add_header Cache-Control "no-store, no-cache, must-revalidate"',
      );
    },
  );

  it('manifest keeps default_type application/manifest+json', () => {
    const block = blocks.find((b) => b.header === '= /manifest.webmanifest')!;
    expect(block.body).toContain('default_type application/manifest+json;');
  });

  it('forwards the Traefik X-Forwarded-Proto to the backend instead of overwriting it with $scheme', () => {
    expect(conf).toContain('map $http_x_forwarded_proto $forwarded_proto');
    expect(conf).toContain('proxy_set_header X-Forwarded-Proto $forwarded_proto;');
    expect(conf).not.toContain('proxy_set_header X-Forwarded-Proto $scheme;');
  });
});
