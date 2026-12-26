import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Guard (t_4d7cf722): the iOS soft-keyboard fix lives in the shared popover
// helper — if someone drops the visualViewport handling there, every
// measured-fixed popover (Select, DatePicker) regresses silently.
const source = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), 'popover.ts'),
  'utf8',
);

describe('lib/popover visualViewport guard', () => {
  it('references window.visualViewport for placement and subscriptions', () => {
    expect(source).toContain('visualViewport');
    expect(source).toContain('window.visualViewport');
  });

  it('subscribes to both visualViewport resize and scroll', () => {
    expect(source).toMatch(/addEventListener\('resize'/);
    expect(source).toMatch(/addEventListener\('scroll'/);
  });
});
