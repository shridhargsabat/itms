import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export const inputCls =
  'w-full rounded-lg glass-dense px-3 py-2 text-sm text-primary placeholder:text-muted/60 focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent';

export const labelCls = 'mb-1.5 block text-xs font-medium uppercase tracking-wide text-secondary';

/** R3-FE-38 (#293): service_requests.subject is VARCHAR(255) — the create
 *  forms cap + validate client-side so an over-long subject surfaces an
 *  inline FieldError instead of a generic 500 from Postgres. */
export const SUBJECT_MAX_LENGTH = 255;

/**
 * R21/D24: dates render day-first, pinned to en-GB — never the browser
 * default locale (an en-US browser read "Dec 28, 2026"). Mirrors the
 * opus `fmtDateGB` / DatePicker en-GB precedent; options unchanged.
 */
const DATE_LOCALE = 'en-GB';

export function formatDate(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(DATE_LOCALE, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateOnly(value: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString(DATE_LOCALE, { year: 'numeric', month: 'short', day: '2-digit' });
}

export function pretty(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}
