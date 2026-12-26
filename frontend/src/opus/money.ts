/**
 * Shared Opus money formatting. ITMS's default currency is INR (backend
 * licenses default `INR`), so an absent/empty currency renders ₹ with
 * en-IN grouping — never USD. An explicit USD keeps `$` + en-US grouping;
 * any other code renders as `<CODE> <en-IN number>`.
 */

type Currency = string | null | undefined;

function resolve(currency: Currency): { prefix: string; locale: string } {
  const code = (currency ?? '').trim().toUpperCase();
  if (code === '' || code === 'INR') return { prefix: '₹', locale: 'en-IN' };
  if (code === 'USD') return { prefix: '$', locale: 'en-US' };
  return { prefix: `${code} `, locale: 'en-IN' };
}

export function money(amount: number, currency?: Currency): string {
  const { prefix, locale } = resolve(currency);
  return `${prefix}${amount.toLocaleString(locale, { maximumFractionDigits: 2 })}`;
}

export function compact(amount: number, currency?: Currency): string {
  const { prefix } = resolve(currency);
  return amount >= 1000
    ? `${prefix}${(amount / 1000).toFixed(amount >= 10000 ? 0 : 1)}K`
    : money(amount, currency);
}

/** Portal label: null amount renders nothing (callers may omit the clause). */
export function moneyLabel(
  amount: number | null | undefined,
  currency?: Currency,
): string {
  return amount == null ? '' : money(amount, currency);
}
