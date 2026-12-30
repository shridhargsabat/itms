import { describe, expect, it, vi } from 'vitest';
import { formatDate, formatDateOnly } from './utils';

// R21/D24: both shared helpers render day-first, pinned to en-GB — never
// the browser default locale. The test environment's default locale is
// en-US (where the pre-fix helpers rendered "Dec 28, 2026"), so the
// exact day-first strings below fail against the old
// `toLocale*(undefined, …)` implementation.

describe('formatDateOnly (en-GB day-first)', () => {
  it('renders day-first for a fixed date under an en-US default locale', () => {
    expect(new Intl.DateTimeFormat().resolvedOptions().locale).toBe('en-US');
    expect(formatDateOnly('2026-12-28T12:00:00')).toBe('28 Dec 2026');
  });

  it('keeps the 2-digit day ("05 Jan 2026", not "Jan 05, 2026")', () => {
    expect(formatDateOnly('2026-01-05T12:00:00')).toBe('05 Jan 2026');
  });

  it('pins the en-GB locale argument instead of passing undefined', () => {
    const spy = vi.spyOn(Date.prototype, 'toLocaleDateString');
    formatDateOnly('2026-12-28T12:00:00');
    expect(spy).toHaveBeenCalledWith(
      'en-GB',
      expect.objectContaining({ year: 'numeric', month: 'short', day: '2-digit' }),
    );
    spy.mockRestore();
  });
});

describe('formatDate (en-GB day-first)', () => {
  it('renders day-first with 24h time ("28 Dec 2026, 12:00")', () => {
    expect(formatDate('2026-12-28T12:00:00')).toBe('28 Dec 2026, 12:00');
  });

  it('pins the en-GB locale argument instead of passing undefined', () => {
    const spy = vi.spyOn(Date.prototype, 'toLocaleString');
    formatDate('2026-12-28T12:00:00');
    expect(spy).toHaveBeenCalledWith(
      'en-GB',
      expect.objectContaining({ year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }),
    );
    spy.mockRestore();
  });
});

describe('the two helpers agree', () => {
  it('formatDate starts with the formatDateOnly rendering of the same instant', () => {
    const value = '2026-12-28T12:00:00';
    expect(formatDate(value).startsWith(formatDateOnly(value))).toBe(true);
  });
});

describe('preserved empty/invalid semantics', () => {
  it('null renders as an em dash in both helpers', () => {
    expect(formatDate(null)).toBe('—');
    expect(formatDateOnly(null)).toBe('—');
  });

  it('an unparseable value passes through raw in both helpers', () => {
    expect(formatDate('not-a-date')).toBe('not-a-date');
    expect(formatDateOnly('not-a-date')).toBe('not-a-date');
  });
});
