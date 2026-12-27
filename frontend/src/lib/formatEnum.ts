/** Words that keep their acronym casing in display labels. */
const ACRONYMS: Record<string, string> = { ci: 'CI' };

function wordsOf(v: string): string[] {
  return v
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase()
    .split('_')
    .filter(Boolean);
}

function titleWord(w: string): string {
  return ACRONYMS[w] ?? (w ? w[0].toUpperCase() + w.slice(1) : w);
}

/** Title-case an UPPER_SNAKE enum for display: `SERVICE_REQUEST` → `Service Request`. */
export function formatEnum(v: string): string {
  if (!v) return '';
  return wordsOf(v).map(titleWord).join(' ');
}

/** Sentence-case an enum for display: `IN_PROGRESS` → `In progress`,
 *  `ci_relationship` → `CI relationship`, `SERVICE_REQUEST` → `Service request`.
 *  Any single-token value (mixed-case snake or camelCase included) is
 *  formatted deterministically; already-clean phrases containing spaces
 *  (e.g. `In progress`) pass through untouched. */
export function formatEnumSentence(v: string): string {
  if (!v) return '';
  if (!/^[A-Za-z0-9]+(?:_[A-Za-z0-9]+)*$/.test(v)) return v;
  const words = wordsOf(v);
  return words
    .map((w, i) => (i === 0 ? titleWord(w) : (ACRONYMS[w] ?? w)))
    .join(' ');
}

/** Exact phrases where the generic verb-tense rule reads wrong. */
const ACTION_OVERRIDES: Record<string, string> = {
  REQUEST_STATUS: 'Request status changed',
  TICKET_STATUS: 'Ticket status changed',
  ASSET_BULK_DELETE: 'Assets deleted in bulk',
  ASSET_BULK_DELETED: 'Assets deleted in bulk',
  PASSWORD_RESET: 'Password reset',
};

/** Present-tense audit verbs mapped to their past tense. */
const PAST_TENSE: Record<string, string> = {
  create: 'created',
  update: 'updated',
  delete: 'deleted',
  add: 'added',
  assign: 'assigned',
  revoke: 'revoked',
  release: 'released',
  approve: 'approved',
  reject: 'rejected',
  remove: 'removed',
};

/** Human phrase for a raw audit `action` code (audit #17):
 *  `ONBOARDING_TASK_UPDATE` → `Onboarding task updated`,
 *  `CI_RELATIONSHIP_DELETED` → `CI relationship deleted`,
 *  `ASSET_CREATED` → `Asset created`. Unknown codes fall back to
 *  sentence case so no raw enum ever reaches the user verbatim. */
export function formatAuditAction(v: string): string {
  if (!v) return '';
  const exact = ACTION_OVERRIDES[v.toUpperCase()];
  if (exact) return exact;
  const words = wordsOf(v);
  const last = PAST_TENSE[words[words.length - 1]];
  if (last) words[words.length - 1] = last;
  return words
    .map((w, i) => (i === 0 ? titleWord(w) : (ACRONYMS[w] ?? w)))
    .join(' ');
}
