import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Paperclip, Trash2, Zap } from 'lucide-react';
import {
  convertTicketToArticle,
  createTicketComment,
  deleteTicketAttachment,
  deleteTicketComment,
  downloadTicketAttachment,
  getCachedUser,
  getRoles,
  getSlaPolicy,
  getTicketTimeline,
  listCanned,
  uploadTicketAttachment,
} from '@/api/client';
import type { Ticket, TicketAttachment } from '@/api/types';
import { SlaBar } from '@/components/SlaChip';
import { useMotionMode } from '@/motion';
import { isStaffUser } from '@/lib/roleLabel';
import { formatDate } from '@/lib/utils';

/**
 * Shared ticket-detail thread for the Calm / Console / Neu families
 * (glass keeps its own drawer implementation in views/Tickets.tsx):
 * merged activity timeline (comments + change events), attachments
 * (upload/download/delete), canned-response picker and the comment
 * composer. Behaviour mirrors the glass TicketThread: delete-own/
 * admin comments, 10 MB attachment cap, staff-gated canned picker.
 */
export type TicketDetailVariant = 'calm' | 'neu' | 'console';

function famPrefix(variant: TicketDetailVariant): string {
  return variant === 'console' ? 'con' : variant;
}

function famVars(variant: TicketDetailVariant): { body: string; muted: string; line: string } {
  const p = famPrefix(variant);
  return {
    body: `var(--${p}-body)`,
    muted: `var(--${p}-muted)`,
    line: `var(--${p}-line-soft)`,
  };
}

/**
 * Staff gate from the shared tier helper (#277): the fetched roles list
 * wins (custom staff/admin roles included), built-in ADMIN/AGENT codes
 * are the fallback. Mirrors glass `user?.role !== 'EMPLOYEE'` for the
 * signed-out/absent cached user so pre-auth renders keep glass parity;
 * an EMPLOYEE (or any requester-tier role) never sees staff controls.
 */
export function useTicketStaff(): {
  user: ReturnType<typeof getCachedUser>;
  roles: Awaited<ReturnType<typeof getRoles>> | undefined;
  isStaff: boolean;
  isAdmin: boolean;
} {
  const user = getCachedUser();
  const rolesQ = useQuery({
    queryKey: ['roles'],
    queryFn: getRoles,
    enabled: !!user,
    staleTime: 60_000,
    retry: false,
  });
  const roles = rolesQ.data;
  const isStaff = !user || isStaffUser(user, roles);
  const isAdmin =
    user?.role === 'ADMIN' ||
    roles?.find((r) => r.code === user?.role)?.tier === 'admin' ||
    false;
  return { user, roles, isStaff, isAdmin };
}

const CHANGE_LABEL: Record<string, string> = {
  TICKET_CREATE: 'opened the ticket',
  TICKET_STATUS: 'changed status',
  TICKET_PRIORITY: 'changed priority',
  TICKET_ASSIGN: 'updated assignee',
  TICKET_COMMENT: 'commented',
  TICKET_ATTACH: 'attached a file',
  TICKET_COMMENT_DELETE: 'deleted a comment',
  TICKET_ATTACH_DELETE: 'removed a file',
  TICKET_EMAIL_INTAKE: 'created ticket via email',
  TICKET_EMAIL_REPLY: 'replied via email',
  TICKET_EDIT: 'edited the ticket',
  TICKET_ASSET: 'updated the linked asset',
  TICKET_CONVERT: 'converted to KB article',
  SLA_ESCALATE: 'escalated SLA breach',
};

function editDiffs(details: Record<string, unknown>): string[] {
  const out: string[] = [];
  const fields = [
    ['title', 'title'],
    ['ticket_type', 'type'],
    ['description', 'description'],
  ] as const;
  for (const [key, label] of fields) {
    const pair = details[key] as { from?: unknown; to?: unknown } | undefined;
    if (pair && typeof pair === 'object' && ('from' in pair || 'to' in pair)) {
      const from = pair.from == null || pair.from === '' ? '—' : String(pair.from);
      const to = pair.to == null || pair.to === '' ? '—' : String(pair.to);
      out.push(`${label}: ${from} → ${to}`);
    }
  }
  return out;
}

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Mirrors backend MAX_ATTACHMENT_BYTES (10 MB) + ALLOWED_CONTENT_TYPES.
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ATTACHMENT_ACCEPT = '.pdf,.json,.zip,.doc,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.md';
const TIMELINE_LIMIT = 100;

function DeleteConfirm({
  onCancel,
  onConfirm,
  pending,
  btnCls,
}: {
  onCancel: () => void;
  onConfirm: () => void;
  pending: boolean;
  btnCls: string;
}) {
  return (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
      <button type="button" className={btnCls} onClick={onCancel} disabled={pending}>Cancel</button>
      <button type="button" className={btnCls} onClick={onConfirm} disabled={pending}>Delete</button>
    </span>
  );
}

export function TicketThread({
  ticketId,
  variant,
  isAdmin,
  isStaff,
  readOnly = false,
}: {
  ticketId: string;
  variant: TicketDetailVariant;
  isAdmin: boolean;
  isStaff: boolean;
  readOnly?: boolean;
}) {
  const qc = useQueryClient();
  const me = getCachedUser();
  const p = famPrefix(variant);
  const v = famVars(variant);
  const btnCls = `${p}-btn`;
  const btnPrimaryCls = `${p}-btn primary`;

  const [draft, setDraft] = useState('');
  const [confirmDel, setConfirmDel] = useState<string | null>(null);
  const [confirmAttDel, setConfirmAttDel] = useState<string | null>(null);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const [uploadErr, setUploadErr] = useState('');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [cannedOpen, setCannedOpen] = useState(false);
  const [activeCannedIdx, setActiveCannedIdx] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const tl = useQuery({
    queryKey: ['ticket-timeline', ticketId],
    queryFn: () => getTicketTimeline(ticketId, { limit: TIMELINE_LIMIT }),
  });
  const cannedQ = useQuery({
    queryKey: ['kb-canned'],
    queryFn: () => listCanned(),
    enabled: isStaff,
  });
  const cannedItems = cannedQ.data ?? [];

  const invalidate = () => qc.invalidateQueries({ queryKey: ['ticket-timeline', ticketId] });

  const post = useMutation({
    mutationFn: (body: string) => createTicketComment(ticketId, { body }),
    onSuccess: () => { setDraft(''); invalidate(); },
  });
  const delComment = useMutation({
    mutationFn: (id: string) => deleteTicketComment(ticketId, id),
    onSuccess: () => { setConfirmDel(null); setDeleteErr(null); invalidate(); },
    onError: (e) => { setConfirmDel(null); setDeleteErr((e as Error).message || 'Failed to delete comment.'); },
  });
  const upload = useMutation({
    mutationFn: (f: File) => uploadTicketAttachment(ticketId, f),
    onSuccess: () => { setUploadErr(''); invalidate(); },
    onError: (e) => setUploadErr((e as Error).message || 'upload failed'),
  });
  const delAtt = useMutation({
    mutationFn: (id: string) => deleteTicketAttachment(ticketId, id),
    onSuccess: () => { setConfirmAttDel(null); setDeleteErr(null); invalidate(); },
    onError: (e) => { setConfirmAttDel(null); setDeleteErr((e as Error).message || 'Failed to delete attachment.'); },
  });

  const comments = tl.data?.comments ?? [];
  const changes = tl.data?.changes ?? [];
  const attachments = tl.data?.attachments ?? [];

  // New-comment slide-in: the first timeline load seeds the seen-set (no
  // entrance for existing history); ids arriving later — a just-posted
  // comment or one from another user — keep the shared rise-sm entrance
  // class (fade floor, full mode only). The animate-set persists so a
  // re-render (e.g. typing the next draft) never strips the class
  // mid-animation; the CSS animation itself runs once on mount. Ref
  // mutation during render is idempotent under StrictMode double-render.
  const motionMode = useMotionMode();
  const seenCommentIdsRef = useRef<Set<string> | null>(null);
  const animateCommentIdsRef = useRef<Set<string>>(new Set());
  // Seed only once the timeline has actually loaded — seeding from the
  // empty loading state would mark the whole history as "new".
  if (seenCommentIdsRef.current === null && tl.data !== undefined) {
    seenCommentIdsRef.current = new Set(comments.map((c) => c.id));
  } else if (seenCommentIdsRef.current !== null) {
    for (const c of comments) {
      if (!seenCommentIdsRef.current.has(c.id)) {
        seenCommentIdsRef.current.add(c.id);
        animateCommentIdsRef.current.add(c.id);
      }
    }
  }

  // Glass CT-07 parity: a section at the 100-row window edge means earlier
  // rows were cut server-side — name the capped section(s), don't go silent.
  const truncatedSections = [
    ...(comments.length >= TIMELINE_LIMIT ? ['comments'] : []),
    ...(changes.length >= TIMELINE_LIMIT ? ['ticket updates'] : []),
    ...(attachments.length >= TIMELINE_LIMIT ? ['attachments'] : []),
  ];

  const entries = [
    ...comments.map((c) => ({ kind: 'comment' as const, at: c.created_at, key: `c-${c.id}`, comment: c })),
    ...changes.map((c, idx) => ({ kind: 'change' as const, at: c.at, key: `h-${c.id ?? idx}-${c.at}-${c.action}`, change: c })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const downloadAttachment = async (a: TicketAttachment) => {
    setDownloadingId(a.id);
    try {
      const blob = await downloadTicketAttachment(a.id);
      const url = URL.createObjectURL(blob);
      const el = document.createElement('a');
      el.href = url;
      el.download = a.file_name;
      document.body.appendChild(el);
      el.click();
      el.remove();
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      setUploadErr((e as Error).message || 'download failed');
    } finally {
      setDownloadingId(null);
    }
  };

  const pickCanned = (text: string) => {
    setDraft((d) => (d ? `${d}\n\n${text}` : text));
    setCannedOpen(false);
  };

  return (
    <div>
      <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Attachments</h2>
      {tl.isLoading && <p className={`${p}-mut`} style={{ fontSize: 13 }}>Loading activity…</p>}
      {tl.isError && (
        <div role="alert" className={`${p}-alert`}>
          Couldn&apos;t load activity.{tl.error instanceof Error ? ` — ${tl.error.message}` : ''}{' '}
          <button type="button" className={btnCls} onClick={() => void tl.refetch()}>Retry</button>
        </div>
      )}
      {!tl.isLoading && !tl.isError && attachments.length === 0 && (
        <p className={`${p}-mut`} style={{ fontSize: 13 }}>No attachments yet.</p>
      )}
      {attachments.map((a) => (
        <div key={a.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0', borderBottom: `1px solid ${v.line}`, minWidth: 0 }}>
          <Paperclip className="h-4 w-4 shrink-0" aria-hidden="true" />
          <div style={{ minWidth: 0, flex: 1 }}>
            <button
              type="button"
              className={btnCls}
              aria-label={`Download ${a.file_name}`}
              title={`Download ${a.file_name}`}
              disabled={downloadingId === a.id}
              onClick={() => void downloadAttachment(a)}
              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '100%' }}
            >
              {a.file_name}
            </button>
            <div className={`${p}-mut`} style={{ fontSize: 12 }}>
              by {a.uploader_name ?? 'Unknown'} · {formatDate(a.created_at)} · {fmtBytes(a.size_bytes)}
            </div>
          </div>
          {(isAdmin || me?.id === a.uploader_id) && !readOnly && (
            confirmAttDel === a.id ? (
              <DeleteConfirm btnCls={btnCls} onCancel={() => setConfirmAttDel(null)} onConfirm={() => delAtt.mutate(a.id)} pending={delAtt.isPending} />
            ) : (
              <button type="button" className={btnCls} aria-label={`Delete attachment ${a.file_name}`} title="Delete attachment" onClick={() => setConfirmAttDel(a.id)}>
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            )
          )}
        </div>
      ))}

      <h2 style={{ fontSize: 14, fontWeight: 650, marginTop: 24, marginBottom: 8 }}>Comments</h2>
      {deleteErr && <div role="alert" className={`${p}-alert`}>{deleteErr}</div>}
      {!tl.isLoading && !tl.isError && comments.length === 0 && (
        <p className={`${p}-mut`} style={{ fontSize: 13 }}>No comments yet.</p>
      )}
      {entries.map((e) => {
        if (e.kind === 'comment') {
          const c = e.comment;
          return (
            <div
              key={e.key}
              data-mo-new-comment={motionMode === 'full' && animateCommentIdsRef.current.has(c.id) ? '' : undefined}
              className={motionMode === 'full' && animateCommentIdsRef.current.has(c.id) ? 'mo-reveal-sm' : undefined}
              style={{ padding: '10px 0', borderBottom: `1px solid ${v.line}` }}
            >
              <div style={{ fontSize: 12, color: v.muted, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>{c.author_name ?? 'Unknown'} · {formatDate(c.created_at)}</span>
                {(isAdmin || me?.id === c.author_id) && !readOnly && (
                  confirmDel === c.id ? (
                    <DeleteConfirm btnCls={btnCls} onCancel={() => setConfirmDel(null)} onConfirm={() => delComment.mutate(c.id)} pending={delComment.isPending} />
                  ) : (
                    <button type="button" className={btnCls} aria-label="Delete comment" title="Delete comment" onClick={() => setConfirmDel(c.id)}>
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )
                )}
              </div>
              <p style={{ fontSize: 13.5, marginTop: 3, color: v.body, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.body}</p>
            </div>
          );
        }
        const h = e.change;
        const edit = h.action === 'TICKET_EDIT' ? editDiffs(h.details ?? {}) : [];
        return (
          <div key={e.key} style={{ display: 'flex', gap: 8, alignItems: 'baseline', padding: '6px 0', fontSize: 12.5, color: v.muted, minWidth: 0 }}>
            <span style={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
              <span style={{ fontWeight: 600, color: v.body }}>{h.actor || 'System'}</span>{' '}
              {CHANGE_LABEL[h.action] ?? h.action.replace('TICKET_', '').toLowerCase()}
              {(h.action === 'TICKET_STATUS' || h.action === 'TICKET_PRIORITY') && Boolean(h.details?.from && h.details?.to) && (
                <span> ({String(h.details.from).replace('_', ' ')} → {String(h.details.to).replace('_', ' ')})</span>
              )}
              {h.action === 'TICKET_ASSET' && h.details && ('from' in h.details || 'to' in h.details) && (
                <span> ({h.details.from == null ? 'none' : String(h.details.from)} → {h.details.to == null ? 'none' : String(h.details.to)})</span>
              )}
              {h.action === 'TICKET_EDIT' && edit.length > 0 && <span> ({edit.join('; ')})</span>}
            </span>
            <span style={{ flexShrink: 0 }}>{formatDate(h.at)}</span>
          </div>
        );
      })}

      {truncatedSections.length > 0 && (
        <p className={`${p}-mut`} style={{ fontSize: 12, marginTop: 10 }}>
          {`Showing the latest ${TIMELINE_LIMIT} ${truncatedSections.join(', ')} — earlier items are hidden.`}
        </p>
      )}

      <form
        onSubmit={(e) => { e.preventDefault(); if (draft.trim() && !readOnly && !post.isPending) post.mutate(draft.trim()); }}
        style={{ display: 'grid', gap: 8, marginTop: 14 }}
      >
        {isStaff && cannedItems.length > 0 && (
          <div>
            <button
              type="button"
              className={btnCls}
              aria-haspopup="listbox"
              aria-expanded={cannedOpen}
              disabled={readOnly || post.isPending}
              onClick={() => setCannedOpen((o) => !o)}
            >
              <Zap className="h-4 w-4" aria-hidden="true" /> Canned response
            </button>
            {cannedOpen && (
              <div
                role="listbox"
                aria-label="Canned responses"
                onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setCannedOpen(false); } }}
                style={{ display: 'grid', gap: 6, marginTop: 8 }}
              >
                {cannedItems.map((c, i) => (
                  <button
                    key={c.id}
                    type="button"
                    role="option"
                    aria-selected={i === activeCannedIdx}
                    className={btnCls}
                    title={c.body}
                    onMouseEnter={() => setActiveCannedIdx(i)}
                    onFocus={() => setActiveCannedIdx(i)}
                    onClick={() => pickCanned(c.body)}
                    style={{ textAlign: 'left', whiteSpace: 'normal' }}
                  >
                    <span style={{ display: 'block', fontWeight: 650 }}>{c.title}</span>
                    <span style={{ display: 'block', fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{c.body}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <label style={{ fontSize: 12, color: v.muted }}>Add a comment
          <textarea
            className={`${p}-input`}
            style={{ marginTop: 4, minHeight: 72 }}
            value={draft}
            disabled={readOnly || post.isPending}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Write a comment…"
            aria-label="Add a comment"
            maxLength={4000}
          />
        </label>
        <p className={`${p}-mut`} style={{ fontSize: 12, textAlign: 'right', margin: 0 }}>{draft.length}/4000</p>
        {post.isError && (
          <div role="alert" className={`${p}-alert`}>
            {post.error instanceof Error ? post.error.message : 'Failed to post comment.'}
          </div>
        )}
        {uploadErr && <div role="alert" className={`${p}-alert`}>{uploadErr}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className={btnCls}
            disabled={upload.isPending || readOnly}
            title="Attach file (max 10 MB)"
            onClick={() => fileRef.current?.click()}
          >
            <Paperclip className="h-4 w-4" aria-hidden="true" /> {upload.isPending ? 'Uploading…' : 'Attach file'}
          </button>
          <input
            name="attachment"
            ref={fileRef}
            type="file"
            className="hidden"
            accept={ATTACHMENT_ACCEPT}
            onChange={(e) => {
              if (readOnly) return;
              const f = e.target.files?.[0];
              if (f) {
                if (f.size > MAX_ATTACHMENT_BYTES) {
                  setUploadErr('File exceeds the 10 MB limit.');
                } else {
                  setUploadErr('');
                  upload.mutate(f);
                }
              }
              e.target.value = '';
            }}
          />
          <button type="submit" className={btnPrimaryCls} disabled={post.isPending || readOnly || !draft.trim()}>
            {post.isPending ? 'Posting…' : 'Post comment'}
          </button>
        </div>
        <p className={`${p}-mut`} style={{ fontSize: 12, margin: 0 }}>Max 10 MB · PDF, images, Office docs, text &amp; archives</p>
      </form>
    </div>
  );
}

const SLA_HOURS_FALLBACK: Record<string, number> = { URGENT: 4, HIGH: 8, MEDIUM: 24, LOW: 72 };

export function TicketSlaPanel({ ticket, variant }: { ticket: Ticket; variant: TicketDetailVariant }) {
  const p = famPrefix(variant);
  const v = famVars(variant);
  const policyQ = useQuery({ queryKey: ['sla-policy'], queryFn: getSlaPolicy, staleTime: Infinity, retry: false });
  const hours = policyQ.data?.[ticket.priority]?.hours ?? SLA_HOURS_FALLBACK[ticket.priority] ?? 24;
  const closed = ticket.status === 'RESOLVED' || ticket.status === 'CLOSED';
  return (
    <div className={`${p}-panel`} style={{ padding: '10px 12px', marginBottom: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
        <span style={{ fontSize: 12, fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.04em', color: v.muted }}>
          SLA · {hours}h policy
        </span>
        <span className={`${p}-mut`} style={{ fontSize: 12 }}>
          {ticket.sla_due_at ? `Due ${formatDate(ticket.sla_due_at)}` : 'No active SLA'}
          {ticket.sla_escalated_at ? ' · escalated' : ''}
          {closed && ticket.sla_due_at ? ' · SLA closed — no longer applies' : ''}
        </span>
      </div>
      <div data-testid="ticket-sla-bar" style={{ marginTop: 8 }}>
        <SlaBar dueAt={ticket.sla_due_at} policyHours={hours} status={ticket.status} />
      </div>
    </div>
  );
}

export function ConvertToKbButton({
  ticket,
  variant,
  isStaff,
}: {
  ticket: Ticket;
  variant: TicketDetailVariant;
  isStaff: boolean;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const p = famPrefix(variant);
  const [confirming, setConfirming] = useState(false);
  const convert = useMutation({
    mutationFn: () => convertTicketToArticle(ticket.id, {}),
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['kb-articles'] });
      setConfirming(false);
      navigate(`/kb?open=${a.id}`);
    },
  });
  const closeConfirm = () => {
    if (convert.isPending) return;
    convert.reset();
    setConfirming(false);
  };
  if (!isStaff) return null;
  if (ticket.status !== 'RESOLVED' && ticket.status !== 'CLOSED') return null;
  return (
    <div style={{ marginTop: 20 }}>
      <button
        type="button"
        className={`${p}-btn`}
        disabled={convert.isPending}
        title="Capture this resolution as a knowledge-base article"
        onClick={() => setConfirming(true)}
      >
        Convert to KB article
      </button>
      {confirming && (
        <div role="alertdialog" aria-label="Convert to KB article" aria-live="polite" style={{ marginTop: 10, display: 'grid', gap: 10 }}>
          <p style={{ fontSize: 13.5, margin: 0 }}>
            Capture <span>{ticket.ticket_number}</span> as a knowledge-base article? You&apos;ll be taken to the new article.
          </p>
          {convert.isError && (
            <div role="alert" className={`${p}-alert`}>
              {convert.error instanceof Error ? convert.error.message : 'Conversion failed.'}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className={`${p}-btn`} disabled={convert.isPending} onClick={closeConfirm}>Cancel</button>
            <button type="button" className={`${p}-btn primary`} disabled={convert.isPending} onClick={() => convert.mutate()}>
              {convert.isPending ? 'Converting…' : 'Convert'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
