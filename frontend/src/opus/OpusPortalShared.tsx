import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  createPortalTicket,
  createTicketComment,
  getCachedUser,
  getTicketTimeline,
  patchPortalTicketStatus,
} from '@/api/client';
import type { Priority, Ticket, TicketStatus, TicketType } from '@/api/types';
import { PRIORITIES, TICKET_TYPES } from '@/api/types';
import Select from '@/components/Select';
import AiWriteAssist from '@/components/AiWriteAssist';
import { OpusDrawer, OpusModal } from './OpusDialog';
import { PageReveal, staggerProps } from '@/motion';
import { Who } from './ui';

/** Portal formatters (prototype lib/domain.ts, null-safe). */

const dateFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const shortFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', day: 'numeric', timeZone: 'UTC' });

const parseMs = (d: string) => Date.parse(d.length === 10 ? `${d}T00:00:00Z` : d);
const validMs = (d: string | null | undefined): number | null => {
  if (!d) return null;
  const ms = parseMs(d);
  return Number.isFinite(ms) ? ms : null;
};

export function fmtDate(d: string | null | undefined): string {
  const ms = validMs(d);
  return ms == null ? '' : dateFmt.format(new Date(ms));
}
export function fmtShort(d: string | null | undefined): string {
  const ms = validMs(d);
  return ms == null ? '' : shortFmt.format(new Date(ms));
}

export function daysUntil(d: string | null | undefined): number | null {
  const ms = validMs(d);
  if (ms == null) return null;
  const today = new Date();
  const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  return Math.round((ms - start) / 86_400_000);
}

/** "today" / "in 4 days" / "3 days ago" / months beyond 60 days. */
export function relative(d: string | null | undefined): string {
  const n = daysUntil(d);
  if (n == null) return '';
  if (n === 0) return 'today';
  const abs = Math.abs(n);
  const span = abs > 60 ? `${Math.round(abs / 30.4)} month${Math.round(abs / 30.4) === 1 ? '' : 's'}` : `${abs} day${abs === 1 ? '' : 's'}`;
  return n > 0 ? `in ${span}` : `${span} ago`;
}

export const errText = (e: unknown, fallback: string): string =>
  e instanceof Error && e.message ? e.message : fallback;

export function coverOf(warrantyExpiry: string | null | undefined): 'Expired' | 'Ending soon' | 'Covered' | 'No cover date' {
  const d = daysUntil(warrantyExpiry);
  if (d == null) return 'No cover date';
  return d < 0 ? 'Expired' : d <= 90 ? 'Ending soon' : 'Covered';
}

export function categoryLabel(category: string | null | undefined): string {
  if (!category) return 'device';
  return category.replace(/_/g, ' ').toLowerCase();
}

/** Debounce a string 300ms (glass search precedent). */
export function useDebounced(value: string, ms = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

export function PortalLoading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p role="status" className="op-p-quiet">
      {label}
    </p>
  );
}

export function PortalError({ error, fallback, onRetry }: { error: unknown; fallback: string; onRetry?: () => void }) {
  return (
    <div className="op-p-error">
      <p role="alert">{errText(error, fallback)}</p>
      {onRetry && (
        <button type="button" className="op-btn" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function PortalHead({ title, children, end }: { title: string; children?: ReactNode; end?: ReactNode }) {
  return (
    <PageReveal as="header" className="op-p-head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {end}
    </PageReveal>
  );
}

export const TRACKER_STEPS = ['Sent', 'Being worked on', 'Solved'] as const;

export function trackerStep(status: TicketStatus | string): number {
  return status === 'OPEN' ? 0 : status === 'IN_PROGRESS' ? 1 : 2;
}

export function PortalTracker({ status }: { status: TicketStatus | string }) {
  const at = trackerStep(status);
  return (
    <ol className="op-p-tracker" aria-label={`Progress: ${TRACKER_STEPS[at]}`}>
      {/* The fill reads in sequence: each step rides the shared stagger
          (≤12 cap, steps are 3) so Sent → Being worked on → Solved rises
          in order on mount. staggerProps is {} in reduced/off mode, so
          reduced motion shows the final done state immediately. */}
      {TRACKER_STEPS.map((s, i) => (
        <li key={s} className={i <= at ? 'done' : ''} {...staggerProps(i)}>
          {s}
        </li>
      ))}
    </ol>
  );
}

/** Simple device drawings (prototype Portal.tsx Drawing), by asset category. */
export function DeviceDrawing({ category }: { category: string | null | undefined }) {
  if (category === 'MONITOR')
    return (
      <svg viewBox="0 0 200 130" aria-hidden="true" className="op-p-drawing">
        <path d="M86 92h28l5 27H81z" className="d2" />
        <rect x="66" y="117" width="68" height="6" rx="3" className="d1" />
        <rect x="22" y="8" width="156" height="90" rx="6" className="d1" />
        <rect x="28" y="14" width="144" height="76" rx="2" className="d3" />
        <path d="M28 14h84L52 90H28z" className="d4" />
      </svg>
    );
  if (category === 'PHONE')
    return (
      <svg viewBox="0 0 200 130" aria-hidden="true" className="op-p-drawing">
        <rect x="72" y="8" width="60" height="114" rx="11" className="d1" />
        <rect x="77" y="13" width="50" height="104" rx="7" className="d3" />
        <path d="M77 13h36L77 88z" className="d4" />
        <rect x="94" y="17" width="16" height="5" rx="2.5" className="d1" />
      </svg>
    );
  return (
    <svg viewBox="0 0 200 130" aria-hidden="true" className="op-p-drawing">
      <rect x="38" y="12" width="124" height="86" rx="7" className="d1" />
      <rect x="44" y="18" width="112" height="74" rx="2" className="d3" />
      <path d="M44 18h70L62 92H44z" className="d4" />
      <path d="M14 98h172l-7 13a7 7 0 0 1-6 4H27a7 7 0 0 1-6-4z" className="d2" />
      <rect x="80" y="98" width="40" height="5" rx="2.5" className="d1" />
    </svg>
  );
}

export interface AskPreset {
  subject?: string;
  assetId?: string;
  licenseId?: string;
  ticketType?: TicketType;
}

const TYPE_LABELS: Record<TicketType, string> = {
  INCIDENT: 'Something is broken',
  SERVICE_REQUEST: 'I need something',
  CHANGE: 'Change something',
  PROBLEM: 'Problem',
  ACCESS: 'Access to something',
  OTHER: 'Something else',
};

const PRIORITY_LABELS: Record<Priority, string> = {
  LOW: 'Low',
  MEDIUM: 'Normal',
  HIGH: 'High',
  URGENT: 'Urgent',
};

/** Shared Ask-IT dialog: POST /portal/tickets (never sends requester_id).
 *  On success navigates to the deep-linked conversation. Mount only while
 *  open so field state initializes from the preset. */
export function AskItDialog({ preset, onClose }: { preset: AskPreset; onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState(preset.subject ?? '');
  const [details, setDetails] = useState('');
  const [ticketType, setTicketType] = useState<TicketType>(preset.ticketType ?? (preset.licenseId ? 'ACCESS' : 'SERVICE_REQUEST'));
  const [priority, setPriority] = useState<Priority>('MEDIUM');
  const [subjectError, setSubjectError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: () =>
      createPortalTicket({
        title: subject.trim(),
        description: details.trim() || undefined,
        priority,
        ticket_type: ticketType,
        asset_id: preset.assetId || undefined,
        license_id: preset.licenseId || undefined,
      }),
    onSuccess: (ticket) => {
      void queryClient.invalidateQueries({ queryKey: ['portal-summary'] });
      void queryClient.invalidateQueries({ queryKey: ['tickets'] });
      onClose();
      navigate(`/portal/tickets?open=${ticket.id}`);
    },
  });
  const pending = mutation.isPending;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (pending) return;
    if (!subject.trim()) {
      setSubjectError('Enter a short summary of the problem.');
      return;
    }
    if (subject.trim().length > 255) {
      setSubjectError('Keep the summary under 255 characters.');
      return;
    }
    if (details.length > 4000) {
      setSubjectError('Keep the details under 4000 characters.');
      return;
    }
    setSubjectError(null);
    mutation.mutate();
  };

  return (
    <OpusModal label="Ask IT" onClose={onClose} pending={pending} className="op-portal">
      <form onSubmit={submit} noValidate>
        <label className="op-field">
          <span>Summary</span>
          <input
            type="text"
            value={subject}
            disabled={pending}
            aria-invalid={subjectError ? true : undefined}
            aria-describedby={subjectError ? 'ask-it-subject-error' : undefined}
            onChange={(e) => {
              setSubject(e.target.value);
              if (subjectError) setSubjectError(null);
            }}
          />
        </label>
        {subjectError && (
          <p id="ask-it-subject-error" className="op-fielderr" role="alert">
            {subjectError}
          </p>
        )}
        <label className="op-field">
          <span>Details (optional)</span>
          <textarea id="ask-it-details" rows={4} value={details} disabled={pending} onChange={(e) => setDetails(e.target.value)} />
        </label>
        <AiWriteAssist
          value={details}
          onApply={setDetails}
          field="portal_request"
          textareaId="ask-it-details"
          disabled={pending}
        />
        <div className="op-p-formrow">
          <label className="op-field">
            <span>Category</span>
            <Select
              ariaLabel="Category"
              value={ticketType}
              disabled={pending}
              options={TICKET_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] }))}
              onChange={(v) => setTicketType(v as TicketType)}
            />
          </label>
          <label className="op-field">
            <span>Priority</span>
            <Select
              ariaLabel="Priority"
              value={priority}
              disabled={pending}
              options={PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABELS[p] }))}
              onChange={(v) => setPriority(v as Priority)}
            />
          </label>
        </div>
        {mutation.isError && (
          <p role="alert" className="op-dialog-error">
            {errText(mutation.error, 'Could not send that to IT. Try again.')}
          </p>
        )}
        <div className="op-p-actions">
          <button type="button" className="op-btn" disabled={pending} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="op-btn primary" disabled={pending}>
            Send to IT
          </button>
        </div>
      </form>
    </OpusModal>
  );
}

/**
 * Conversation sheet (F12 §4 matrix): tracker, thread from the timeline,
 * reply while unresolved, "It's solved now" ONLY from IN_PROGRESS, reopen
 * from RESOLVED/CLOSED. Errors render inside the sheet footer.
 */
export function ConversationSheet({ ticket, onClose }: { ticket: Ticket; onClose: () => void }) {
  const queryClient = useQueryClient();
  const me = getCachedUser();
  const [reply, setReply] = useState('');
  const [flash, setFlash] = useState<string | null>(null);

  const timeline = useQuery({
    queryKey: ['ticket-timeline', ticket.id],
    queryFn: () => getTicketTimeline(ticket.id, { limit: 100 }),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['ticket', ticket.id] });
    void queryClient.invalidateQueries({ queryKey: ['ticket-timeline', ticket.id] });
    void queryClient.invalidateQueries({ queryKey: ['tickets'] });
    void queryClient.invalidateQueries({ queryKey: ['portal-summary'] });
  };

  const replyM = useMutation({
    mutationFn: () => createTicketComment(ticket.id, { body: reply.trim() }),
    onSuccess: () => {
      setReply('');
      setFlash(null);
      invalidate();
    },
  });
  const statusM = useMutation({
    mutationFn: (status: 'RESOLVED' | 'OPEN') => patchPortalTicketStatus(ticket.id, status),
    onSuccess: (_data, status) => {
      setFlash(status === 'OPEN' ? 'Reopened, IT will take another look' : 'Marked as solved');
      invalidate();
    },
  });
  const pending = replyM.isPending || statusM.isPending;
  const unresolved = ticket.status === 'OPEN' || ticket.status === 'IN_PROGRESS';
  const sheetError = replyM.isError || statusM.isError
    ? errText(statusM.isError ? statusM.error : replyM.error, 'Something went wrong. Try again.')
    : null;

  const submitReply = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reply.trim() || pending) return;
    if (reply.trim().length > 4000) return;
    replyM.mutate();
  };

  return (
    <OpusDrawer label="Request" onClose={onClose} pending={pending} className="op-portal">
      <div className="op-p-sheet">
        <p className="op-p-eyebrow">{ticket.ticket_number}</p>
        <h2>{ticket.title}</h2>
        <PortalTracker status={ticket.status} />
        {flash && (
          <p role="status" className="op-p-quiet">
            {flash}
          </p>
        )}
        {timeline.isPending ? (
          <p role="status" className="op-p-quiet">
            Loading conversation…
          </p>
        ) : timeline.isError ? (
          <p role="alert" className="op-dialog-error">
            {errText(timeline.error, 'Could not load the conversation.')}
          </p>
        ) : (
          <ol className="op-p-thread">
            {/* Keyed rows keep their DOM node across refetches, so only a
                newly posted reply (a fresh mount) slides in; existing
                entries never replay their entrance. */}
            <li {...staggerProps(0)}>
              <Who name={ticket.requester_name} />
              <time>{fmtShort(ticket.created_at)}</time>
              <p>{ticket.description || 'No details given.'}</p>
            </li>
            {timeline.data?.comments.map((c, i) => (
              <li key={c.id} {...staggerProps(i + 1)}>
                <Who name={c.author_name ?? (c.author_id === me?.id ? me?.name : null)} />
                <time>{fmtShort(c.created_at)}</time>
                <p>{c.body}</p>
              </li>
            ))}
          </ol>
        )}

        {unresolved ? (
          <form className="op-p-reply" onSubmit={submitReply}>
            <label className="op-field">
              <span>Your reply</span>
              <textarea id="portal-reply-text" rows={3} value={reply} disabled={pending} onChange={(e) => setReply(e.target.value)} />
            </label>
            <AiWriteAssist
              value={reply}
              onApply={setReply}
              field="portal_request"
              textareaId="portal-reply-text"
              disabled={pending}
            />
            {ticket.status === 'OPEN' && (
              <p className="op-p-quiet">IT will mark this solved when the work is done — or reply if anything changes.</p>
            )}
            <div className="op-p-actions">
              <button type="submit" className="op-btn primary" disabled={!reply.trim() || pending}>
                Send reply
              </button>
              {ticket.status === 'IN_PROGRESS' && (
                <button type="button" className="op-btn" disabled={pending} onClick={() => statusM.mutate('RESOLVED')}>
                  It’s solved now
                </button>
              )}
            </div>
          </form>
        ) : (
          <div className="op-p-actions">
            <button type="button" className="op-btn" disabled={pending} onClick={() => statusM.mutate('OPEN')}>
              It came back, reopen
            </button>
          </div>
        )}
        {sheetError && (
          <p role="alert" className="op-dialog-error">
            {sheetError}
          </p>
        )}
      </div>
    </OpusDrawer>
  );
}
