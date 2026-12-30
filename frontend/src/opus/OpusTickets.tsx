import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  Check,
  Download,
  Paperclip,
  Plus,
  Send,
  SlidersHorizontal,
  Ticket as TicketIcon,
  Trash2,
  X,
} from 'lucide-react';
import {
  convertTicketToArticle,
  createTicketComment,
  deleteTicketAttachment,
  deleteTicketComment,
  downloadTicketAttachment,
  exportTicketsCsv,
  getCachedUser,
  getSlaPolicy,
  getTicket,
  getTicketTimeline,
  listAssets,
  listCanned,
  listTickets,
  listUsers,
  patchTicketStatus,
  updateTicket,
  uploadTicketAttachment,
} from '@/api/client';
import { ALLOWED_TICKET_TRANSITIONS, PRIORITIES, TICKET_STATUSES, TICKET_TYPES } from '@/api/types';
import type { Priority, Ticket, TicketAttachment, TicketStatus, UpdateTicketInput } from '@/api/types';
import { FieldError, errProps } from '@/components/FieldError';
import AiWriteAssist from '@/components/AiWriteAssist';
import NewTicketForm from '@/components/NewTicketForm';
import Select from '@/components/Select';
import { SlaBar, formatSla } from '@/components/SlaChip';
import { OpusDrawer, OpusModal, OpusSheet } from '@/opus/OpusDialog';
import { coverOf } from '@/opus/OpusAssets';
import { Badge, Choice, Find, OpusEmptyState, OpusPagination, OpusToast, Who, plural, useOpusToast } from '@/opus/ui';
import { Reveal, celebrate, staggerProps, useMotionMode } from '@/motion';
import { AnimatedList } from '@/motion/AnimatedList';
import { formatDate } from '@/lib/utils';
import { formatEnumSentence } from '@/lib/formatEnum';
import { useServerPagination } from '@/lib/usePagination';

/**
 * Opus Tickets (F3, #449) — Board + dense List + ticket drawer, ported from
 * the prototype Workspace/TicketList/Detail and driven by the glass
 * views/Tickets.tsx parity contract: same server params (status, priority,
 * type, overdue, search, sort, order, limit, offset), explicit Board limit,
 * deep-link ?open= fetch-by-id, timeline/comments/attachments/canned,
 * status whitelist transitions, priority/assignee/asset PATCH, details
 * edit, CSV export, convert-to-KB, and the same role gates (EMPLOYEE is
 * read-only for editing; server gates stay authoritative).
 */

// Fallback when GET /sla/policy is unreachable — mirrors the server policy.
const SLA_HOURS: Record<string, number> = { URGENT: 4, HIGH: 8, MEDIUM: 24, LOW: 72 };
const KANBAN_LIMIT = 200;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const ATTACHMENT_ACCEPT = '.pdf,.json,.zip,.doc,.docx,.xlsx,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.md';
const TIMELINE_LIMIT = 100;
const RECENT_SEARCHES_KEY = 'itms-ticket-recent-searches';
const MAX_RECENT_SEARCHES = 5;

// Glass UX-12: kanban sort — value encodes `sort:order`.
const BOARD_SORT_OPTIONS = [
  { value: '', label: 'Default order' },
  { value: 'sla_due_at:asc', label: 'SLA due ↑' },
  { value: 'sla_due_at:desc', label: 'SLA due ↓' },
  { value: 'ticket_number:asc', label: 'Ticket # ↑' },
  { value: 'ticket_number:desc', label: 'Ticket # ↓' },
  { value: 'priority:asc', label: 'Priority ↑' },
  { value: 'priority:desc', label: 'Priority ↓' },
  { value: 'status:asc', label: 'Status ↑' },
  { value: 'status:desc', label: 'Status ↓' },
  { value: 'ticket_type:asc', label: 'Type ↑' },
  { value: 'ticket_type:desc', label: 'Type ↓' },
];

const LANE_SAY: Record<TicketStatus, string> = {
  OPEN: 'Waiting for someone to pick up',
  IN_PROGRESS: 'Being worked on',
  RESOLVED: 'Most recently finished',
  CLOSED: 'Closed tickets',
};

// Prototype List "Show" filter, mapped to SERVER params only (never a
// client-filtered page): All / Open / In progress / Overdue / Resolved /
// Closed. Counts come from limit=1 server queries with the same
// search/priority/type filters, so the footer never lies.
type ShowKey = 'all' | 'open' | 'progress' | 'overdue' | 'resolved' | 'closed';
const SHOWS: Array<{ key: ShowKey; label: string; status?: string; overdue?: boolean }> = [
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open', status: 'OPEN' },
  { key: 'progress', label: 'In progress', status: 'IN_PROGRESS' },
  { key: 'overdue', label: 'Overdue', overdue: true },
  { key: 'resolved', label: 'Resolved', status: 'RESOLVED' },
  { key: 'closed', label: 'Closed', status: 'CLOSED' },
];

function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

/** Compact relative stamp (glass UX-21), absolute date stays in title. */
export function formatRelative(value: string | null): string {
  if (!value) return '—';
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) return value;
  const diff = Date.now() - t;
  if (diff < 0) return 'just now';
  const m = Math.floor(diff / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 30) return `${plural(d, 'day')} ago`;
  return formatDate(value);
}

function fmtBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Prototype thread stamp: `dd Mmm, HH:MM` (e.g. "20 Dec, 10:00"). */
function fmtThreadTime(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const mon = d.toLocaleString('en-GB', { month: 'short' });
  return `${String(d.getDate()).padStart(2, '0')} ${mon}, ${hh}:${mm}`;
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
      const fromRaw = pair.from == null || pair.from === '' ? '—' : String(pair.from);
      const toRaw = pair.to == null || pair.to === '' ? '—' : String(pair.to);
      const from = key === 'ticket_type' && fromRaw !== '—' ? formatEnumSentence(fromRaw) : fromRaw;
      const to = key === 'ticket_type' && toRaw !== '—' ? formatEnumSentence(toRaw) : toRaw;
      out.push(`${label}: ${from} → ${to}`);
    }
  }
  return out;
}

const PRIO_BADGE: Record<string, string> = {
  URGENT: 'Urgent',
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
};

/** Prototype SLA badge value: Overdue / Due today / On track (null = none). */
function slaBadge(t: Ticket): string | null {
  if (!t.sla_due_at || t.status === 'RESOLVED' || t.status === 'CLOSED') return null;
  const ms = new Date(t.sla_due_at).getTime() - Date.now();
  if (ms < 0) return 'Overdue';
  if (ms < 24 * 3_600_000) return 'Due today';
  return 'On track';
}

/**
 * Opus SLA countdown on the ONE shared Badge (audit #9): same live states
 * and copy as the glass SlaChip — overdue / due ≤10m = danger, ≤50% of the
 * policy window left = warning, otherwise success; resolved/closed and
 * no-due render neutral — but sentence case and the semantic pill tones
 * instead of the grey mono pill. Recomputes every 30s like SlaChip.
 */
function SlaBadge({
  dueAt,
  policyHours,
  status,
}: {
  dueAt: string | null;
  policyHours?: number;
  status?: TicketStatus | string;
}) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  if (status === 'RESOLVED' || status === 'CLOSED') {
    return <Badge tone="neutral" title={`Ticket ${formatEnumSentence(String(status))} — SLA no longer applies`}>SLA closed</Badge>;
  }
  if (!dueAt) return <Badge tone="neutral">No SLA</Badge>;
  const left = new Date(dueAt).getTime() - Date.now();
  const title = `SLA due ${new Date(dueAt).toLocaleString()}`;
  if (left < 0) return <Badge v="Overdue" title={title}>Overdue {formatSla(left)}</Badge>;
  if (left <= 10 * 60_000) return <Badge tone="danger" title={title}>SLA {formatSla(left)} · due soon</Badge>;
  const total = (policyHours ?? 24) * 3_600_000;
  const frac = total > 0 ? left / total : 1;
  return (
    <Badge tone={frac <= 0.5 ? 'warning' : 'success'} title={title}>
      SLA {formatSla(left)}
    </Badge>
  );
}

function errText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/** ≤640px branch (same matchMedia pattern as Calm/Neu/Console tickets):
 *  List renders cards + a Filters drawer instead of the dense table. */
function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 640px)').matches
      : false,
  );
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)');
    const on = () => setMobile(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return mobile;
}

/** Inline picker fetch failure + Retry (glass GL-TKT-FE-03 pattern). */
function PickerLoadError({ label, error, onRetry }: { label: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="op-tkt-picker-error">
      <span>Couldn&apos;t load {label}. {errText(error, 'Something went wrong.')}</span>
      <button type="button" className="op-btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

const SORTABLE: Array<{ key: string; label: string; sortKey: string }> = [
  { key: 'ticket_number', label: 'Ticket', sortKey: 'ticket_number' },
  { key: 'priority', label: 'Priority', sortKey: 'priority' },
  { key: 'status', label: 'Status', sortKey: 'status' },
  { key: 'sla', label: 'Due / SLA', sortKey: 'sla_due_at' },
  { key: 'ticket_type', label: 'Type', sortKey: 'ticket_type' },
  { key: 'updated_at', label: 'Updated', sortKey: 'updated_at' },
];

export default function OpusTickets() {
  const [params, setParams] = useSearchParams();
  // ?view=kanban|table is the glass deep-link vocabulary; Opus calls them
  // Board/List. Writing stays in glass vocabulary so links are portable.
  const [view, setView] = useState<'list' | 'board'>(() => (params.get('view') === 'kanban' ? 'board' : 'list'));
  const viewParam = params.get('view');
  useEffect(() => {
    const v = viewParam === 'kanban' ? 'board' : 'list';
    setView((cur) => (cur === v ? cur : v));
  }, [viewParam]);
  const setViewPersist = (v: 'list' | 'board') => {
    setView(v);
    const next = new URLSearchParams(params);
    if (v === 'board') next.set('view', 'kanban');
    else next.delete('view');
    setParams(next, { replace: true });
  };

  const openParam = params.get('open');
  const [selectedId, setSelectedId] = useState<string | null>(() => params.get('open'));
  const selectedIdRef = useRef(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  const [newOpen, setNewOpen] = useState(false);
  const mobile = useIsMobile();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [newTicketPending, setNewTicketPending] = useState(false);
  const { page, pageSize, setPage, setPageSize, reset, offset } = useServerPagination(20);
  useEffect(() => {
    const initial = Number.parseInt(params.get('page') ?? '', 10);
    if (Number.isInteger(initial) && initial >= 1 && initial !== page) setPage(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const user = getCachedUser();
  const isStaff = user?.role !== 'EMPLOYEE';

  const status = params.get('status') ?? '';
  const priority = params.get('priority') ?? '';
  const type = params.get('type') ?? '';
  const search = params.get('search') ?? '';
  const sort = params.get('sort') ?? null;
  const order = (params.get('order') as 'asc' | 'desc' | null) ?? null;
  const overdueOnly = params.get('overdue') === 'true';
  const activeFilterCount = [status, priority, type, search].filter(Boolean).length + (overdueOnly ? 1 : 0);

  const [searchInput, setSearchInput] = useState(search);
  useEffect(() => {
    setSearchInput(search);
  }, [search]);
  const [recentSearches, setRecentSearches] = useState<string[]>(loadRecentSearches);
  const commitSearch = (term: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (term) {
          next.set('search', term);
          const t = term.trim();
          if (t) {
            setRecentSearches((prevRecent) => {
              const nextRecent = [t, ...prevRecent.filter((r) => r !== t)].slice(0, MAX_RECENT_SEARCHES);
              try {
                localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(nextRecent));
              } catch {
                // storage unavailable — recents just won't persist.
              }
              return nextRecent;
            });
          }
        } else {
          next.delete('search');
        }
        return next;
      },
      { replace: true },
    );
  };
  useEffect(() => {
    if (searchInput === search) return;
    const t = setTimeout(() => commitSearch(searchInput), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput, search]);

  const selectTicket = (id: string | null) => {
    selectedIdRef.current = id;
    setSelectedId(id);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (id) next.set('open', id);
        else next.delete('open');
        return next;
      },
      { replace: true },
    );
  };
  useEffect(() => {
    setSelectedId(openParam);
  }, [openParam]);

  const filters = {
    status: status || undefined,
    priority: priority || undefined,
    type: type || undefined,
    search: search || undefined,
    overdue: overdueOnly ? true : undefined,
    sort: sort ?? undefined,
    order: order ?? undefined,
  };
  const { data, isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ['tickets', filters, view === 'list' ? { page, pageSize } : 'all'],
    queryFn: () =>
      view === 'list'
        ? listTickets({ ...filters, limit: pageSize, offset })
        : listTickets({ ...filters, limit: KANBAN_LIMIT }),
    // C6: hold the previous rows on screen while a filter refetch is in
    // flight — no flash to the loading/empty state, and the held rows keep
    // their DOM nodes so their entrance does not replay.
    placeholderData: (prev) => prev,
  });
  const motionMode = useMotionMode();
  const { toasts, show: showToast, dismiss: dismissToast } = useOpusToast();
  const rows = data?.items ?? [];
  const rowMatch = rows.find((t) => t.id === selectedId) ?? null;
  const singleTicket = useQuery({
    queryKey: ['ticket', selectedId],
    queryFn: () => getTicket(selectedId!),
    enabled: Boolean(selectedId && !rowMatch),
    retry: false,
  });
  const selected = rowMatch ?? singleTicket.data ?? null;
  const badOpen = Boolean(selectedId && !rowMatch && singleTicket.isError);
  const deepLinkPending = Boolean(selectedId && !rowMatch && singleTicket.isPending);

  const slaPolicy = useQuery({ queryKey: ['sla-policy'], queryFn: getSlaPolicy, staleTime: Infinity, retry: false });
  const slaHours = (p: string) => slaPolicy.data?.[p]?.hours ?? SLA_HOURS[p] ?? 24;

  // Show-filter counts (List only): one limit=1 server query per option,
  // respecting search/priority/type but overriding status/overdue.
  const showCountsQueries = SHOWS.map((s) => {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return useQuery({
      queryKey: ['tickets-show-count', s.key, { priority, type, search }],
      queryFn: () =>
        listTickets({
          status: s.status,
          overdue: s.overdue,
          priority: priority || undefined,
          type: type || undefined,
          search: search || undefined,
          limit: 1,
        }),
      enabled: view === 'list',
    });
  });
  const showCounts: Partial<Record<ShowKey, number>> = {};
  SHOWS.forEach((s, i) => {
    const total = showCountsQueries[i]?.data?.total;
    if (typeof total === 'number') showCounts[s.key] = total;
  });
  const currentShow: ShowKey = overdueOnly
    ? 'overdue'
    : status === 'OPEN'
      ? 'open'
      : status === 'IN_PROGRESS'
        ? 'progress'
        : status === 'RESOLVED'
          ? 'resolved'
          : status === 'CLOSED'
            ? 'closed'
            : 'all';
  const onShowChange = (key: ShowKey) => {
    const show = SHOWS.find((s) => s.key === key);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (show?.status) next.set('status', show.status);
        else next.delete('status');
        if (show?.overdue) next.set('overdue', 'true');
        else next.delete('overdue');
        return next;
      },
      { replace: true },
    );
  };

  // Filter/view changes reset to page 1 (glass FE-11 incl. overdue).
  const firstFilterPass = useRef(true);
  useEffect(() => {
    if (firstFilterPass.current) {
      firstFilterPass.current = false;
      return;
    }
    reset();
    setParams(
      (prev) => {
        if (!prev.has('page')) return prev;
        const next = new URLSearchParams(prev);
        next.delete('page');
        return next;
      },
      { replace: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, priority, type, search, view, sort, order, overdueOnly]);

  const onSortChange = (s: { key: string; dir: 'asc' | 'desc' } | null) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (s) {
          next.set('sort', s.key);
          next.set('order', s.dir);
        } else {
          next.delete('sort');
          next.delete('order');
        }
        return next;
      },
      { replace: true },
    );
  };
  const toggleSort = (sortKey: string) => {
    if (sort === sortKey) onSortChange(order === 'desc' ? { key: sortKey, dir: 'asc' } : { key: sortKey, dir: 'desc' });
    else onSortChange({ key: sortKey, dir: 'asc' });
  };

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const handleExport = async () => {
    setExporting(true);
    setExportError(null);
    try {
      await exportTicketsCsv({
        status: status || undefined,
        priority: priority || undefined,
        type: type || undefined,
        overdue: filters.overdue,
        search: filters.search,
        sort: sort ?? undefined,
        order: order ?? undefined,
      });
    } catch (e) {
      setExportError(errText(e, 'Export failed.'));
    } finally {
      setExporting(false);
    }
  };

  // NewTicketForm success: fresh list + open the new ticket. Glass wipes
  // every param; Opus keeps filters/view (only ?page= drops) — stated
  // deviation in the PR.
  const handleNewTicket = (id: string) => {
    reset();
    setNewOpen(false);
    showToast('Ticket created.');
    selectedIdRef.current = id;
    setSelectedId(id);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('open', id);
        next.delete('page');
        return next;
      },
      { replace: true },
    );
  };

  const updateParam = (key: string, value: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  };
  const clearFilters = () => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of ['status', 'priority', 'type', 'search', 'overdue']) next.delete(k);
        return next;
      },
      { replace: true },
    );
    setSearchInput('');
  };
  const handlePageChange = (p: number) => {
    setPage(p);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (p <= 1) next.delete('page');
        else next.set('page', String(p));
        return next;
      },
      { replace: true },
    );
  };
  const handlePageSizeChange = (s: number) => {
    setPageSize(s);
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('page');
        return next;
      },
      { replace: true },
    );
  };

  const kanbanSortValue = sort ? `${sort}:${order ?? 'asc'}` : '';
  const onBoardSortChange = (v: string) => {
    if (!v) {
      onSortChange(null);
      return;
    }
    const [key, dir] = v.split(':');
    onSortChange({ key, dir: dir === 'desc' ? 'desc' : 'asc' });
  };

  const matchCount = data?.total ?? rows.length;
  const boardTruncated = view === 'board' && (data?.total ?? 0) > rows.length;
  const totalPages = Math.max(1, Math.ceil(matchCount / pageSize));
  const showFrom = matchCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const showTo = Math.min(matchCount, page * pageSize);

  const openTicket = (t: Ticket) => selectTicket(t.id);
  // Prototype Board on small screens: a lane picker + the single shown lane
  // (Workspace.tsx lane-pick), instead of a horizontally clipped lane row.
  const [mobileLane, setMobileLane] = useState<TicketStatus>('OPEN');
  const onRowKeyDown = (e: React.KeyboardEvent, t: Ticket) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    // Inner controls (none currently, future-proof) must not bubble-activate.
    if (e.target !== e.currentTarget) return;
    e.preventDefault();
    openTicket(t);
  };

  // Priority/type controls: inline in the desktop toolbar, behind the
  // Filters drawer on mobile (one copy in the DOM at a time). Status and
  // Overdue have NO control here (audit #18): the Show tabs are the single
  // status mechanism, on desktop and on mobile (the Show tabs sit above
  // the list in both). The `status`/`overdue` URL params stay fully
  // supported — tabs derive from them and onShowChange writes them — so
  // deep links keep working; they just can't be set twice any more.
  const filterFieldCount = [priority, type].filter(Boolean).length;
  // R11: the board sort follows the same one-copy pattern — inline in the
  // desktop subtoolbar, inside the Filters sheet on mobile (no separate
  // sort row under the phone toolbar).
  const boardSort = (
    <Select ariaLabel="Sort board tickets" value={kanbanSortValue} onChange={onBoardSortChange} options={BOARD_SORT_OPTIONS} />
  );
  const filterFields = (
    <>
      <Select
        ariaLabel="Filter tickets by priority"
        value={priority}
        onChange={(v) => updateParam('priority', v)}
        options={[{ value: '', label: 'All Priorities' }, ...PRIORITIES.map((p) => ({ value: p, label: formatEnumSentence(p) }))]}
      />
      <Select
        ariaLabel="Filter tickets by type"
        value={type}
        onChange={(v) => updateParam('type', v)}
        options={[{ value: '', label: 'All Types' }, ...TICKET_TYPES.map((t) => ({ value: t, label: formatEnumSentence(t) }))]}
      />
    </>
  );

  return (
    <div className="op-tkt">
      <header className="op-page-head">
        <div>
          <h1>Tickets</h1>
          <p>
            {isLoading
              ? 'Loading tickets…'
              : boardTruncated
                ? sort
                  ? `Showing ${rows.length} of ${plural(data?.total ?? rows.length, 'ticket')}`
                  : `Showing newest ${rows.length} of ${plural(data?.total ?? rows.length, 'ticket')}`
                : `${matchCount} ticket${matchCount === 1 ? '' : 's'} matching filters`}
          </p>
        </div>
        <div className="op-head-tools">
          {isStaff && (
            <button type="button" className="op-btn" onClick={() => void handleExport()} disabled={exporting}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {exporting ? 'Exporting…' : 'Export'}
            </button>
          )}
          <button type="button" className="op-btn primary" onClick={() => setNewOpen(true)}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            New ticket
          </button>
        </div>
      </header>

      <div className="op-tkt-toolbar" role="group" aria-label="Ticket filters">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            commitSearch(searchInput);
          }}
          style={{ minWidth: 0 }}
        >
          <Find label="Search tickets" value={searchInput} onChange={setSearchInput} />
        </form>
        <Choice
          label="View"
          options={['Board', 'List']}
          value={view === 'board' ? 'Board' : 'List'}
          onChange={(v) => setViewPersist(v === 'Board' ? 'board' : 'list')}
        />
        {!mobile && filterFields}
        {mobile && (
          <button
            type="button"
            className="op-btn"
            aria-haspopup="dialog"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(true)}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Filters{filterFieldCount > 0 ? ` (${filterFieldCount})` : ''}
          </button>
        )}
      </div>

      {mobile && filtersOpen && (
        <OpusDrawer label="Filters" onClose={() => setFiltersOpen(false)}>
          <div className="op-tkt-filter-sheet">
            {filterFields}
            {view === 'board' && boardSort}
            {activeFilterCount > 0 && (
              <button type="button" className="op-btn" onClick={clearFilters}>Clear all</button>
            )}
            <button type="button" className="op-btn primary" onClick={() => setFiltersOpen(false)}>
              Done
            </button>
          </div>
        </OpusDrawer>
      )}

      {recentSearches.length > 0 && (
        <div className="op-tkt-recent">
          <span className="op-quiet">Recent:</span>
          {recentSearches.map((r) => (
            <button key={r} type="button" className="op-tkt-chip" onClick={() => setSearchInput(r)} title={`Search for ${r}`}>
              {r}
            </button>
          ))}
          <button
            type="button"
            className="op-text-btn"
            onClick={() => {
              setRecentSearches([]);
              try {
                localStorage.removeItem(RECENT_SEARCHES_KEY);
              } catch {
                // already cleared in state
              }
            }}
          >
            Clear
          </button>
        </div>
      )}

      <div className="op-tkt-subtoolbar">
        {view === 'list' && (
          <div className="op-tkt-showtabs">
            <Choice
              label="Show"
              options={SHOWS.map((s) => s.key)}
              value={currentShow}
              onChange={(v) => onShowChange(v as ShowKey)}
              counts={showCounts}
              optionLabels={Object.fromEntries(SHOWS.map((s) => [s.key, s.label]))}
            />
          </div>
        )}
        {view === 'board' && !mobile && boardSort}
        {activeFilterCount > 0 && (
          <span className="op-tkt-filters-active" role="status">
            {activeFilterCount} filter{activeFilterCount === 1 ? '' : 's'} active
            <button type="button" className="op-btn" onClick={clearFilters}>Clear all</button>
          </span>
        )}
      </div>

      {(overdueOnly || exportError) && (
        <div className="op-tkt-notices">
          {overdueOnly && (
            <span className="op-tkt-overdue-chip">
              Overdue only
              <button type="button" aria-label="Clear overdue filter" onClick={() => updateParam('overdue', '')}>
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </span>
          )}
          {exportError && <FieldError id="tickets-export-error" error={`Export failed: ${exportError}`} />}
        </div>
      )}

      {badOpen && (
        <div role="alert" className="op-tkt-alert">
          <p>
            <strong>Ticket not found.</strong> It may have been deleted, or the link is wrong.
          </p>
          <button type="button" className="op-btn" onClick={() => selectTicket(null)}>Dismiss</button>
        </div>
      )}

      <div className="op-tkt-body">
        {isError ? (
          <div role="alert" className="op-tkt-state">
            <p><strong>Couldn&apos;t load tickets</strong></p>
            <p className="op-quiet">{errText(error, 'Something went wrong while fetching the ticket list.')}</p>
            <button type="button" className="op-btn" onClick={() => void refetch()}>Retry</button>
          </div>
        ) : !isLoading && rows.length === 0 && (data?.total ?? 0) === 0 ? (
          <OpusEmptyState
            icon={TicketIcon}
            title={search ? `No tickets match “${search}”` : 'No tickets match the current filters'}
            description={search ? 'Try a different search or clear the filters.' : 'Adjust the filters or create a new ticket.'}
            onClear={activeFilterCount > 0 ? clearFilters : undefined}
            action={
              activeFilterCount > 0 ? undefined : (
                <button type="button" className="op-btn primary" onClick={() => setNewOpen(true)}>
                  <Plus className="h-4 w-4" aria-hidden="true" /> New ticket
                </button>
              )
            }
          />
        ) : view === 'list' ? (
          <>
            {isFetching && !isLoading && (
              <p role="status" className="op-tkt-updating">Updating…</p>
            )}
            {mobile ? (
              isLoading ? (
                <div aria-busy="true" aria-label="Loading tickets" className="op-tkt-cardlist">
                  {[0, 1, 2].map((i) => <div key={i} className="op-tkt-skel" />)}
                </div>
              ) : (
                <ul className="op-tkt-cardlist" aria-label="Tickets">
                  {rows.map((t, i) => (
                    <li key={t.id} {...(motionMode === 'full' ? staggerProps(i) : {})}>
                      <button
                        type="button"
                        className={selectedId === t.id ? 'op-tkt-card on' : 'op-tkt-card'}
                        onClick={() => openTicket(t)}
                        aria-label={`${t.ticket_number}: ${t.title}`}
                      >
                        <span className="op-tkt-card-top">
                          <span className="op-tkt-num">{t.ticket_number}</span>
                          {t.source === 'EMAIL' && <span className="op-tkt-email">Email</span>}
                        </span>
                        <b>{t.title}</b>
                        {t.requester_name && <Who name={t.requester_name} />}
                        <span className="op-tkt-card-tags">
                          <Badge v={t.status} />
                          <Badge v={PRIO_BADGE[t.priority] ?? formatEnumSentence(t.priority)} />
                          <SlaBadge dueAt={t.sla_due_at} policyHours={slaHours(t.priority)} status={t.status} />
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : (
            <div className="op-tkt-tablewrap">
              <table className="op-tkt-table" aria-label="Tickets">
                <thead>
                  <tr>
                    {SORTABLE.slice(0, 1).map((c) => (
                      <SortTh key={c.key} col={c} sort={sort} order={order} onToggle={toggleSort} />
                    ))}
                    <SortTh col={SORTABLE[1]} sort={sort} order={order} onToggle={toggleSort} />
                    <SortTh col={SORTABLE[2]} sort={sort} order={order} onToggle={toggleSort} />
                    <SortTh col={SORTABLE[3]} sort={sort} order={order} onToggle={toggleSort} />
                    <SortTh col={SORTABLE[4]} sort={sort} order={order} onToggle={toggleSort} />
                    <th scope="col">Assignee</th>
                    <th scope="col">Asset</th>
                    <SortTh col={SORTABLE[5]} sort={sort} order={order} onToggle={toggleSort} />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((t, i) => (
                    <tr
                      key={t.id}
                      {...(motionMode === 'full' ? staggerProps(i) : {})}
                      tabIndex={0}
                      className={selectedId === t.id ? 'op-tkt-row on' : 'op-tkt-row'}
                      title={t.title}
                      onClick={() => openTicket(t)}
                      onKeyDown={(e) => onRowKeyDown(e, t)}
                    >
                      <td>
                        <span className="op-tkt-titlecell" title={t.title}>{t.title}</span>
                        <span className="op-tkt-title-sub">
                          <span className="op-tkt-num-inline">{t.ticket_number}</span>
                          {t.requester_name ? <> · {t.requester_name}</> : null}
                        </span>
                        {t.source === 'EMAIL' && <span className="op-tkt-email">Email</span>}
                      </td>
                      <td><Badge v={PRIO_BADGE[t.priority] ?? formatEnumSentence(t.priority)} /></td>
                      <td><Badge v={t.status} /></td>
                      <td><SlaBadge dueAt={t.sla_due_at} policyHours={slaHours(t.priority)} status={t.status} /></td>
                      <td><span className="op-tkt-cell" title={t.ticket_type}>{formatEnumSentence(t.ticket_type)}</span></td>
                      <td>{t.assignee_name ? <Who name={t.assignee_name} /> : <span className="op-quiet">—</span>}</td>
                      <td>{t.asset_tag ? <span className="op-tkt-num">{t.asset_tag}</span> : <span className="op-quiet">—</span>}</td>
                      <td><span className="op-tkt-cell" title={formatDate(t.updated_at)}>{formatRelative(t.updated_at)}</span></td>
                    </tr>
                  ))}
                  {rows.length === 0 && !isLoading && (
                    <tr><td colSpan={8}><OpusEmptyState compact icon={TicketIcon} title="No tickets match the current filters" description="Adjust the filters or create a new ticket." /></td></tr>
                  )}
                </tbody>
              </table>
            </div>
            )}
            <OpusPagination
              page={page}
              totalPages={totalPages}
              onPageChange={handlePageChange}
              summary={<>Showing {showFrom}–{showTo} of {plural(matchCount, 'ticket')}</>}
              pageSize={pageSize}
              onPageSizeChange={handlePageSizeChange}
            />
          </>
        ) : (
          <>
            {isLoading ? (
              <div className="op-tkt-lanes" aria-busy="true" aria-label="Loading tickets">
                {TICKET_STATUSES.map((st) => (
                  <section key={st} className="op-tkt-lane" data-testid="kanban-skeleton">
                    <h2>{formatEnumSentence(st)}</h2>
                    {[0, 1, 2].map((i) => <div key={i} className="op-tkt-skel" />)}
                  </section>
                ))}
              </div>
            ) : (
              <>
              <div className="op-tkt-lanepick">
                <Choice
                  label="Status"
                  options={TICKET_STATUSES}
                  value={mobileLane}
                  onChange={(v) => setMobileLane(v as TicketStatus)}
                  optionLabels={Object.fromEntries(TICKET_STATUSES.map((s) => [s, formatEnumSentence(s)]))}
                />
              </div>
              <div className="op-tkt-lanes" aria-label="Kanban board">
                {TICKET_STATUSES.map((st) => {
                  const items = rows.filter((t) => t.status === st);
                  const headingId = `op-lane-${st}`;
                  return (
                    <section key={st} className={`op-tkt-lane${st === mobileLane ? ' shown' : ''}`} aria-labelledby={headingId}>
                      <h2 id={headingId}>
                        {formatEnumSentence(st)}
                        <small title={boardTruncated ? `${items.length} of newest ${rows.length} loaded` : `${plural(items.length, 'ticket')}`}>
                          {boardTruncated ? `${items.length} of newest ${rows.length}` : items.length}
                        </small>
                      </h2>
                      <p className="op-tkt-lane-say">{LANE_SAY[st]}</p>
                      {items.length > 0 ? (
                        <AnimatedList
                          as="ul"
                          items={items}
                          getKey={(t) => t.id}
                          renderItem={(t) => {
                            const sla = slaBadge(t);
                            const st = t.status;
                            return (
                              <button type="button" className="op-tkt-card" onClick={() => openTicket(t)} aria-label={`${t.ticket_number}: ${t.title}`}>
                                <b>{t.title}</b>
                                <Who name={t.requester_name} />
                                <span className="op-tkt-card-tags">
                                  <span className="op-tkt-num">{t.ticket_number}</span>
                                  {st !== 'RESOLVED' && st !== 'CLOSED' && sla && <Badge v={sla} />}
                                  {st !== 'RESOLVED' && st !== 'CLOSED' && (t.priority === 'URGENT' || t.priority === 'HIGH') && (
                                    <Badge v={PRIO_BADGE[t.priority] ?? formatEnumSentence(t.priority)} />
                                  )}
                                  {(st === 'RESOLVED' || st === 'CLOSED') && <small>{formatDate(t.updated_at)}</small>}
                                  {t.assignee_name && <small>{t.assignee_name}</small>}
                                </span>
                              </button>
                            );
                          }}
                        />
                      ) : (
                        <p className="op-quiet">Nothing here.</p>
                      )}
                    </section>
                  );
                })}
              </div>
              </>
            )}
            {!isLoading && boardTruncated && (
              <p className="op-quiet op-tkt-trunc">
                Board is capped at the newest {rows.length} of {data?.total} — refine the filters or{' '}
                <button type="button" className="op-text-btn" onClick={() => setViewPersist('list')}>open in list view</button>{' '}
                for the full list.
              </p>
            )}
          </>
        )}
      </div>

      {deepLinkPending && (
        <OpusSheet label="Loading ticket" onClose={() => selectTicket(null)} className="op-tkt-sheet">
          <div role="status" aria-label="Loading ticket" aria-busy="true" data-testid="ticket-drawer-skeleton" className="op-tkt-skel-block">
            <div className="op-tkt-skel" />
            <div className="op-tkt-skel" />
            <div className="op-tkt-skel" />
          </div>
        </OpusSheet>
      )}

      {selected && (
        <OpusTicketSheet
          key={selected.id}
          ticket={selected}
          isStaff={isStaff}
          slaHours={slaHours}
          onClose={() => selectTicket(null)}
          onStatusAdvanced={(id) => {
            if (selectedIdRef.current === id) selectTicket(id);
          }}
          onToast={(msg) => showToast(msg)}
        />
      )}

      {newOpen && (
        <OpusModal label="New Ticket" onClose={() => setNewOpen(false)} pending={newTicketPending}>
          <NewTicketForm onDone={() => setNewOpen(false)} onNewTicket={handleNewTicket} onPendingChange={setNewTicketPending} />
        </OpusModal>
      )}
      <OpusToast toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

function SortTh({
  col,
  sort,
  order,
  onToggle,
}: {
  col: { key: string; label: string; sortKey: string };
  sort: string | null;
  order: 'asc' | 'desc' | null;
  onToggle: (sortKey: string) => void;
}) {
  const active = sort === col.sortKey;
  return (
    <th scope="col" aria-sort={active ? (order === 'desc' ? 'descending' : 'ascending') : undefined}>
      <button type="button" className="op-tkt-sortbtn" onClick={() => onToggle(col.sortKey)} aria-label={`Sort by ${col.label}`}>
        {col.label}
        {active && <span aria-hidden="true">{order === 'desc' ? ' ↓' : ' ↑'}</span>}
      </button>
    </th>
  );
}

// ── Ticket sheet (detail dialog, prototype TicketDetail) ─────────────────────

function OpusTicketSheet({
  ticket,
  isStaff,
  slaHours,
  onClose,
  onStatusAdvanced,
  onToast,
}: {
  ticket: Ticket;
  isStaff: boolean;
  slaHours: (p: string) => number;
  onClose: () => void;
  onStatusAdvanced: (id: string) => void;
  onToast?: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const motionMode = useMotionMode();
  const statusPopRef = useRef<HTMLSpanElement>(null);
  const selected = ticket;
  const me = getCachedUser();
  const isClosed = selected.status === 'CLOSED';
  const nextStatuses = ALLOWED_TICKET_TRANSITIONS[selected.status] ?? [];
  const canResolve = isStaff && nextStatuses.includes('RESOLVED');

  const users = useQuery({ queryKey: ['users', 'picker'], queryFn: () => listUsers({ limit: 200 }), enabled: isStaff });
  const assets = useQuery({ queryKey: ['assets', 'picker'], queryFn: () => listAssets({ limit: 200 }), enabled: isStaff });

  const [threadPending, setThreadPending] = useState(false);

  const advance = useMutation({
    mutationFn: ({ id, st }: { id: string; st: TicketStatus }) => patchTicketStatus(id, st),
    onSuccess: (t, variables) => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['ticket', t.id] });
      qc.invalidateQueries({ queryKey: ['ticket-timeline', t.id] });
      qc.invalidateQueries({ queryKey: ['metrics'] });
      qc.invalidateQueries({ queryKey: ['service-queue'] });
      if (variables.st === 'RESOLVED') {
        onToast?.(`${t.ticket_number} resolved.`);
        celebrate({ kind: 'check', from: statusPopRef.current ?? undefined });
      }
      onStatusAdvanced(variables.id);
    },
  });

  const editTicket = useMutation({
    mutationFn: (input: UpdateTicketInput) => updateTicket(selected.id, input),
    onMutate: async (input) => {
      const ticketId = selected.id;
      await qc.cancelQueries({ queryKey: ['tickets'] });
      await qc.cancelQueries({ queryKey: ['ticket', ticketId] });
      const prevLists = qc.getQueriesData<{ items: Ticket[]; total: number }>({ queryKey: ['tickets'] });
      const prevSingle = qc.getQueryData<Ticket>(['ticket', ticketId]);
      const optimisticAssignee =
        input.assignee_id === undefined
          ? undefined
          : {
              assignee_id: input.assignee_id,
              assignee_name:
                input.assignee_id === null
                  ? null
                  : (users.data?.items.find((u) => u.id === input.assignee_id)?.name ?? selected.assignee_name),
            };
      const optimisticAsset =
        input.asset_id === undefined
          ? undefined
          : {
              asset_id: input.asset_id,
              asset_tag:
                input.asset_id === null
                  ? null
                  : (assets.data?.items.find((a) => a.id === input.asset_id)?.asset_tag ?? selected.asset_tag),
              asset_name:
                input.asset_id === null
                  ? null
                  : (assets.data?.items.find((a) => a.id === input.asset_id)?.name ?? selected.asset_name),
            };
      const apply = (t: Ticket): Ticket =>
        t.id !== ticketId
          ? t
          : {
              ...t,
              ...(input.priority !== undefined ? { priority: input.priority } : {}),
              ...(optimisticAssignee ?? {}),
              ...(optimisticAsset ?? {}),
            };
      qc.setQueriesData<{ items: Ticket[]; total: number }>({ queryKey: ['tickets'] }, (old) =>
        old ? { ...old, items: old.items.map(apply) } : old,
      );
      qc.setQueryData<Ticket>(['ticket', ticketId], (old) => (old ? apply(old) : old));
      return { ticketId, prevLists, prevSingle };
    },
    onError: (_err, _input, context) => {
      context?.prevLists.forEach(([key, data]) => qc.setQueryData(key, data));
      if (context && context.prevSingle !== undefined) {
        qc.setQueryData(['ticket', context.ticketId], context.prevSingle);
      }
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['ticket', selected.id] });
      qc.invalidateQueries({ queryKey: ['ticket-timeline', selected.id] });
      qc.invalidateQueries({ queryKey: ['metrics'] });
      qc.invalidateQueries({ queryKey: ['service-queue'] });
    },
  });

  const [editingDetails, setEditingDetails] = useState(false);
  const [detailsDraft, setDetailsDraft] = useState({ title: '', description: '', ticket_type: '' });
  const [titleError, setTitleError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const saveDetails = useMutation({
    mutationFn: (input: { title: string; description: string; ticket_type: string }) =>
      updateTicket(selected.id, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['ticket', selected.id] });
      qc.invalidateQueries({ queryKey: ['ticket-timeline', selected.id] });
      qc.invalidateQueries({ queryKey: ['metrics'] });
      qc.invalidateQueries({ queryKey: ['service-queue'] });
      setEditingDetails(false);
    },
  });

  const [convertConfirming, setConvertConfirming] = useState(false);
  const convert = useMutation({
    mutationFn: () => convertTicketToArticle(selected.id, {}),
    onSuccess: (a) => {
      qc.invalidateQueries({ queryKey: ['tickets'] });
      qc.invalidateQueries({ queryKey: ['kb-articles'] });
      setConvertConfirming(false);
      navigate(`/kb?open=${a.id}`);
    },
  });

  const anyPending =
    advance.isPending || editTicket.isPending || saveDetails.isPending || convert.isPending || threadPending;

  const sheetError = advance.isError
    ? errText(advance.error, 'Status update failed.')
    : editTicket.isError
      ? errText(editTicket.error, 'Ticket update failed.')
      : null;

  const staffUsers = (users.data?.items ?? []).filter((u) => (u.role === 'ADMIN' || u.role === 'AGENT') && u.active);
  const assetPickerOptions = [
    { value: '', label: 'None (optional)' },
    ...(selected.asset_id && !(assets.data?.items ?? []).some((a) => a.id === selected.asset_id)
      ? [{ value: selected.asset_id, label: `${selected.asset_tag} · ${selected.asset_name}` }]
      : []),
    ...(assets.data?.items ?? []).map((a) => ({ value: a.id, label: `${a.asset_tag} · ${a.name}` })),
  ];

  const openDetailsEditor = () => {
    setDetailsDraft({
      title: selected.title,
      description: selected.description ?? '',
      ticket_type: selected.ticket_type,
    });
    setTitleError(null);
    setEditingDetails(true);
  };

  const sla = slaBadge(selected);
  const slaDueText =
    (selected.status === 'RESOLVED' || selected.status === 'CLOSED') && selected.sla_due_at
      ? 'SLA closed — no longer applies'
      : selected.sla_due_at
        ? `Due ${new Date(selected.sla_due_at).toLocaleString()}${selected.sla_escalated_at ? ' · escalated' : ''}`
        : 'No active SLA';
  const requesterDept = (users.data?.items ?? []).find((u) => u.id === selected.requester_id)?.department;
  const requesterSub = requesterDept ? `Requester · ${requesterDept}` : 'Requester';
  const linkedAsset = (assets.data?.items ?? []).find((a) => a.id === selected.asset_id);
  const assetCover = linkedAsset && linkedAsset.status !== 'RETIRED' ? coverOf(linkedAsset) : null;
  const openLinkedAsset = () => {
    if (!selected.asset_id) return;
    onClose();
    navigate(`/assets?open=${selected.asset_id}`);
  };

  return (
    <OpusSheet label={`Ticket ${selected.ticket_number}`} onClose={onClose} pending={anyPending} error={sheetError} className="op-tkt-sheet">
      <header className="op-tkt-rec-head">
        <p className="op-tkt-rec-id">{selected.ticket_number}</p>
        <h2>{selected.title}</h2>
        <div className="op-tkt-tags">
          <span
            key={selected.status}
            ref={statusPopRef}
            className={motionMode === 'full' ? 'mo-pop' : undefined}
            style={motionMode === 'full' ? { display: 'inline-flex' } : undefined}
            data-mo-status-pop={motionMode === 'full' ? '' : undefined}
          >
            <Badge v={selected.status} />
          </span>
          {sla ? (
            <Badge v={sla} />
          ) : (
            <Badge tone="neutral">
              {selected.status === 'RESOLVED' || selected.status === 'CLOSED' ? 'SLA closed' : 'No SLA'}
            </Badge>
          )}
          <Badge v={PRIO_BADGE[selected.priority] ?? formatEnumSentence(selected.priority)} />
        </div>
      </header>

      {isStaff && (
        <>
          <div className="op-tkt-field-row">
            <label className="op-field">
              <span>Status</span>
              <Select
                ariaLabel="Ticket status"
                disabled={advance.isPending || editTicket.isPending}
                value={selected.status}
                onChange={(v) => {
                  if (v !== selected.status) advance.mutate({ id: selected.id, st: v as TicketStatus });
                }}
                options={[selected.status, ...nextStatuses].map((st) => ({
                  value: st,
                  label: formatEnumSentence(st),
                }))}
              />
            </label>
            <label className="op-field">
              <span>Priority</span>
              <Select
                ariaLabel="Ticket priority"
                disabled={editTicket.isPending || isClosed}
                value={selected.priority}
                onChange={(v) => {
                  if (v === selected.priority) return;
                  editTicket.mutate({ priority: v as Priority });
                }}
                options={PRIORITIES.map((p) => ({ value: p, label: formatEnumSentence(p) }))}
              />
            </label>
            <label className="op-field">
              <span>Agent</span>
              <Select
                searchable
                ariaLabel="Ticket agent"
                disabled={editTicket.isPending || isClosed}
                value={selected.assignee_id ?? ''}
                onChange={(v) => {
                  if (v === (selected.assignee_id ?? '')) return;
                  editTicket.mutate({ assignee_id: v || null });
                }}
                options={[
                  { value: '', label: 'Unassigned' },
                  ...(selected.assignee_id && !staffUsers.some((u) => u.id === selected.assignee_id)
                    ? [{ value: selected.assignee_id, label: selected.assignee_name ?? 'Current assignee' }]
                    : []),
                  ...staffUsers.map((u) => ({ value: u.id, label: `${u.name} (${u.department})` })),
                ]}
              />
              {users.data && users.data.total > users.data.items.length && (
                <span className="op-quiet">Showing first 200 of {plural(users.data.total, 'user')}</span>
              )}
            </label>
          </div>
          {users.isError && <PickerLoadError label="users" error={users.error} onRetry={() => void users.refetch()} />}
        </>
      )}

      {isStaff && !isClosed && me && selected.assignee_id !== me.id && (
        <div className="op-tkt-actions">
          <button
            type="button"
            className="op-btn"
            disabled={editTicket.isPending}
            onClick={() => editTicket.mutate({ assignee_id: me.id })}
          >
            Assign to me
          </button>
        </div>
      )}

      <TicketThread
        key={selected.id}
        ticket={selected}
        isAdmin={getCachedUser()?.role === 'ADMIN'}
        readOnly={isClosed}
        canResolve={canResolve}
        resolvePending={advance.isPending}
        onResolve={() => advance.mutate({ id: selected.id, st: 'RESOLVED' })}
        onPendingChange={setThreadPending}
      />
      {isClosed && <p className="op-quiet">Ticket is closed. Reopen it to edit or comment.</p>}

      <Reveal as="section" className="op-tkt-part">
        <h3>Connected</h3>
        <ul className="op-tkt-links">
          <li>
            <div className="op-tkt-link-row">
              <span className="op-tkt-link-main">
                <b>{selected.requester_name}</b>
                <small>{requesterSub}</small>
              </span>
            </div>
          </li>
          {selected.asset_id && (
            <li>
              <button type="button" className="op-tkt-link-row" onClick={openLinkedAsset}>
                <span className="op-tkt-link-main">
                  <b>{selected.asset_name}</b>
                  <small>{selected.asset_tag}</small>
                </span>
                {assetCover && <Badge v={assetCover} />}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </li>
          )}
        </ul>
      </Reveal>

      <Reveal as="section" className="op-tkt-part">
        <h3>SLA</h3>
        <SlaBar dueAt={selected.sla_due_at} policyHours={slaHours(selected.priority)} status={selected.status} />
        <dl className="facts">
          <div><dt>Policy</dt><dd>{slaHours(selected.priority)}h</dd></div>
          <div><dt>Status</dt><dd><SlaBadge dueAt={selected.sla_due_at} policyHours={slaHours(selected.priority)} status={selected.status} /></dd></div>
          <div><dt>Due</dt><dd>{slaDueText}</dd></div>
        </dl>
      </Reveal>

      <Reveal as="section" className="op-tkt-part">
        <h3>Details</h3>
        <dl className="facts">
          {!isStaff && (
            <>
              <div><dt>Priority</dt><dd><Badge v={PRIO_BADGE[selected.priority] ?? formatEnumSentence(selected.priority)} /></dd></div>
              <div><dt>Assignee</dt><dd>{selected.assignee_name ?? 'Unassigned'}</dd></div>
            </>
          )}
          <div><dt>Type</dt><dd title={selected.ticket_type}>{formatEnumSentence(selected.ticket_type)}</dd></div>
          <div><dt>Created</dt><dd>{formatDate(selected.created_at)}</dd></div>
          <div><dt>Updated</dt><dd>{formatDate(selected.updated_at)}</dd></div>
        </dl>

        {isStaff && (
          <label className="op-field">
            <span>Linked asset</span>
            <Select
              ariaLabel="Ticket linked asset"
              disabled={editTicket.isPending || isClosed}
              value={selected.asset_id ?? ''}
              onChange={(v) => {
                if (v === (selected.asset_id ?? '')) return;
                editTicket.mutate({ asset_id: v || null });
              }}
              options={assetPickerOptions}
            />
            {assets.isError && <PickerLoadError label="assets" error={assets.error} onRetry={() => void assets.refetch()} />}
            {assets.data && assets.data.total > assets.data.items.length && (
              <span className="op-quiet">Showing first {assets.data.items.length} of {plural(assets.data.total, 'asset')}</span>
            )}
          </label>
        )}

        {isStaff && !isClosed && !editingDetails && (
          <div className="op-tkt-actions">
            <button type="button" className="op-btn" onClick={openDetailsEditor}>Edit title, type &amp; description</button>
          </div>
        )}
        {isStaff && !isClosed && editingDetails && (
          <form
            className="op-tkt-editor"
            onSubmit={(e) => {
              e.preventDefault();
              if (saveDetails.isPending) return;
              if (!detailsDraft.title.trim()) {
                setTitleError('Title is required.');
                titleRef.current?.focus();
                return;
              }
              setTitleError(null);
              saveDetails.mutate({
                title: detailsDraft.title.trim(),
                description: detailsDraft.description,
                ticket_type: detailsDraft.ticket_type,
              });
            }}
          >
            <label className="op-field">
              <span>Title</span>
              <input
                ref={titleRef}
                name="title"
                id={`op-ticket-edit-title-${selected.id}`}
                value={detailsDraft.title}
                maxLength={255}
                disabled={saveDetails.isPending}
                onChange={(e) => {
                  setDetailsDraft((d) => ({ ...d, title: e.target.value }));
                  if (titleError) setTitleError(null);
                }}
                {...errProps(`op-ticket-edit-title-${selected.id}`, titleError)}
              />
              <FieldError id={`op-ticket-edit-title-${selected.id}-error`} error={titleError} />
            </label>
            <label className="op-field">
              <span>Type</span>
              <Select
                ariaLabel="Ticket type"
                disabled={saveDetails.isPending}
                value={detailsDraft.ticket_type}
                onChange={(v) => setDetailsDraft((d) => ({ ...d, ticket_type: v }))}
                options={TICKET_TYPES.map((t) => ({ value: t, label: formatEnumSentence(t) }))}
              />
            </label>
            <label className="op-field">
              <span>Description</span>
              <textarea
                name="description"
                id={`op-ticket-edit-description-${selected.id}`}
                rows={3}
                maxLength={4000}
                value={detailsDraft.description}
                disabled={saveDetails.isPending}
                onChange={(e) => setDetailsDraft((d) => ({ ...d, description: e.target.value }))}
              />
            </label>
            <AiWriteAssist
              value={detailsDraft.description}
              onApply={(suggestion) => setDetailsDraft((d) => ({ ...d, description: suggestion }))}
              field="ticket_description"
              textareaId={`op-ticket-edit-description-${selected.id}`}
              disabled={saveDetails.isPending}
            />
            <p className="op-quiet op-tkt-count">{detailsDraft.description.length}/4000</p>
            {saveDetails.isError && (
              <FieldError id="op-ticket-details-error" error={errText(saveDetails.error, 'Failed to save changes.')} />
            )}
            <div className="op-tkt-actions">
              <button type="button" className="op-btn" disabled={saveDetails.isPending} onClick={() => setEditingDetails(false)}>
                Cancel
              </button>
              <button type="submit" className="op-btn primary" disabled={saveDetails.isPending}>
                {saveDetails.isPending ? 'Saving…' : 'Save changes'}
              </button>
            </div>
          </form>
        )}

        {isStaff && (selected.status === 'RESOLVED' || selected.status === 'CLOSED') && (
          <div className="op-tkt-convert">
            {!convertConfirming ? (
              <div className="op-tkt-actions">
                <button
                  type="button"
                  className="op-btn"
                  disabled={convert.isPending}
                  onClick={() => setConvertConfirming(true)}
                  title="Capture this resolution as a knowledge-base article"
                >
                  <BookOpen className="h-4 w-4" aria-hidden="true" /> Convert to KB article
                </button>
              </div>
            ) : (
              <div role="group" aria-label="Convert to KB article" className="op-tkt-convert-box">
                <p>
                  Capture <span className="op-tkt-num">{selected.ticket_number}</span> as a knowledge-base article?
                  You&apos;ll be taken to the new article.
                </p>
                {convert.isError && (
                  <FieldError id="op-ticket-convert-error" error={errText(convert.error, 'Conversion failed.')} />
                )}
                <div className="op-tkt-actions">
                  <button
                    type="button"
                    className="op-btn"
                    disabled={convert.isPending}
                    onClick={() => {
                      convert.reset();
                      setConvertConfirming(false);
                    }}
                  >
                    Cancel
                  </button>
                  <button type="button" className="op-btn primary" disabled={convert.isPending} onClick={() => convert.mutate()}>
                    {convert.isPending ? 'Converting…' : 'Convert'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </Reveal>
    </OpusSheet>
  );
}

// ── Conversation thread: requester entry + comments + reply + history ────────

function TicketThread({
  ticket,
  isAdmin,
  readOnly = false,
  canResolve = false,
  resolvePending = false,
  onResolve,
  onPendingChange,
}: {
  ticket: Ticket;
  isAdmin: boolean;
  readOnly?: boolean;
  canResolve?: boolean;
  resolvePending?: boolean;
  onResolve?: () => void;
  onPendingChange?: (pending: boolean) => void;
}) {
  const qc = useQueryClient();
  const me = getCachedUser();
  const ticketId = ticket.id;
  const [draft, setDraft] = useState('');
  // ONE confirm set at a time across comments + attachments (task §5).
  const [confirmDel, setConfirmDel] = useState<{ kind: 'comment' | 'attachment'; id: string } | null>(null);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploadErr, setUploadErr] = useState('');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [cannedValue, setCannedValue] = useState('');

  const tl = useQuery({
    queryKey: ['ticket-timeline', ticketId],
    queryFn: () => getTicketTimeline(ticketId, { limit: TIMELINE_LIMIT }),
  });

  const invalidateThread = () => qc.invalidateQueries({ queryKey: ['ticket-timeline', ticketId] });
  const post = useMutation({
    mutationFn: (body: string) => createTicketComment(ticketId, { body }),
    onSuccess: () => {
      setDraft('');
      invalidateThread();
    },
  });
  const delComment = useMutation({
    mutationFn: (id: string) => deleteTicketComment(ticketId, id),
    onSuccess: () => {
      setConfirmDel(null);
      setDeleteErr(null);
      invalidateThread();
    },
    onError: (e) => {
      setConfirmDel(null);
      setDeleteErr(errText(e, 'Failed to delete comment.'));
    },
  });
  const upload = useMutation({
    mutationFn: (f: File) => uploadTicketAttachment(ticketId, f),
    onSuccess: () => {
      setUploadErr('');
      invalidateThread();
    },
    onError: (e) => setUploadErr(errText(e, 'upload failed')),
  });
  const delAtt = useMutation({
    mutationFn: (id: string) => deleteTicketAttachment(ticketId, id),
    onSuccess: () => {
      setConfirmDel(null);
      setDeleteErr(null);
      invalidateThread();
    },
    onError: (e) => {
      setConfirmDel(null);
      setDeleteErr(errText(e, 'Failed to delete attachment.'));
    },
  });

  const anyPending = post.isPending || upload.isPending || delComment.isPending || delAtt.isPending || downloadingId !== null;
  useEffect(() => {
    onPendingChange?.(anyPending);
  }, [anyPending, onPendingChange]);

  const canned = useQuery({
    queryKey: ['kb-canned'],
    queryFn: () => listCanned(),
    enabled: me?.role !== 'EMPLOYEE',
  });

  const comments = tl.data?.comments ?? [];
  const changes = tl.data?.changes ?? [];
  const attachments = tl.data?.attachments ?? [];

  // New-comment slide-in (mirrors components/TicketThread): the first
  // timeline load seeds the seen-set (existing history gets no entrance);
  // ids arriving later keep the shared rise-sm class, full mode only.
  const motionMode = useMotionMode();
  const seenCommentIdsRef = useRef<Set<string> | null>(null);
  const animateCommentIdsRef = useRef<Set<string>>(new Set());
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

  const timelineTruncated =
    comments.length >= TIMELINE_LIMIT || changes.length >= TIMELINE_LIMIT || attachments.length >= TIMELINE_LIMIT;
  const truncatedSections = [
    ...(comments.length >= TIMELINE_LIMIT ? ['comments'] : []),
    ...(changes.length >= TIMELINE_LIMIT ? ['ticket updates'] : []),
    ...(attachments.length >= TIMELINE_LIMIT ? ['attachments'] : []),
  ];

  const firstName = (ticket.requester_name ?? '').split(/\s+/).filter(Boolean)[0] ?? 'requester';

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
      setUploadErr(errText(e, 'download failed'));
    } finally {
      setDownloadingId(null);
    }
  };

  const deleteConfirm = (kind: 'comment' | 'attachment', id: string, pending: boolean) => (
    <span className="op-tkt-delconfirm">
      <button type="button" className="op-btn" disabled={pending} onClick={() => setConfirmDel(null)}>Cancel</button>
      <button
        type="button"
        className="op-btn primary op-tkt-danger"
        disabled={pending}
        onClick={() => (kind === 'comment' ? delComment.mutate(id) : delAtt.mutate(id))}
      >
        Delete
      </button>
    </span>
  );

  return (
    <>
      {deleteErr && <FieldError id="op-ticket-delete-error" error={deleteErr} />}

      <ol className="thread op-tkt-threadlist" aria-label="Conversation">
        <li>
          <Who name={ticket.requester_name} />
          <time dateTime={ticket.created_at}>{fmtThreadTime(ticket.created_at)}</time>
          <p className="op-tkt-thread-body">{ticket.description || 'No details given.'}</p>
        </li>
        {tl.isLoading && (
          <li className="op-tkt-thread-empty" data-testid="thread-skeleton" aria-busy="true" aria-label="Loading conversation">
            <p className="op-quiet">Loading conversation…</p>
          </li>
        )}
        {tl.isError && (
          <li className="op-tkt-thread-empty">
            <div role="alert" className="op-tkt-state">
              <p><strong>Couldn&apos;t load comments</strong></p>
              <p className="op-quiet">{errText(tl.error, 'Something went wrong while fetching the ticket activity.')}</p>
              <button type="button" className="op-btn" onClick={() => void tl.refetch()}>Retry</button>
            </div>
          </li>
        )}
        {!tl.isLoading &&
          !tl.isError &&
          comments.map((c) => (
            <li
              key={c.id}
              className={
                [
                  c.author_id !== ticket.requester_id ? 'ours' : '',
                  motionMode === 'full' && animateCommentIdsRef.current.has(c.id) ? 'mo-reveal-sm' : '',
                ]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
            >
              <Who name={c.author_name ?? 'Unknown'} />
              <span className="op-tkt-thread-tools">
                <time dateTime={c.created_at}>{fmtThreadTime(c.created_at)}</time>
                {(isAdmin || me?.id === c.author_id) &&
                  !readOnly &&
                  (confirmDel?.kind === 'comment' && confirmDel.id === c.id ? (
                    deleteConfirm('comment', c.id, delComment.isPending)
                  ) : (
                    <button
                      type="button"
                      className="op-iconbtn"
                      onClick={() => setConfirmDel({ kind: 'comment', id: c.id })}
                      aria-label="Delete comment"
                      title="Delete comment"
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </button>
                  ))}
              </span>
              <p className="op-tkt-thread-body">{c.body}</p>
            </li>
          ))}
      </ol>
      {timelineTruncated && (
        <p className="op-quiet">{`Showing the latest ${TIMELINE_LIMIT} ${truncatedSections.join(', ')} — earlier items are hidden.`}</p>
      )}

      {!readOnly && (
        <form
          className="op-tkt-reply"
          onSubmit={(e) => {
            e.preventDefault();
            if (draft.trim() && !post.isPending) post.mutate(draft.trim());
          }}
        >
          {me?.role !== 'EMPLOYEE' && (canned.data?.length ?? 0) > 0 && (
            <label className="op-field">
              <span>Canned response</span>
              <Select
                ariaLabel="Canned response"
                disabled={post.isPending}
                value={cannedValue}
                onChange={(v) => {
                  const c = canned.data?.find((x) => x.id === v);
                  setCannedValue(v);
                  if (c) setDraft((d) => (d ? `${d}\n\n${c.body}` : c.body));
                }}
                options={(canned.data ?? []).map((c) => ({ value: c.id, label: c.title }))}
                placeholder="Choose a canned response…"
              />
            </label>
          )}
          <label className="op-field">
            <span>Reply to {firstName}</span>
            <textarea
              id="op-ticket-reply"
              name="comment"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Write a reply…"
              aria-label={`Reply to ${firstName}`}
              rows={draft ? 6 : 3}
              maxLength={4000}
              disabled={post.isPending}
            />
          </label>
          <AiWriteAssist
            value={draft}
            onApply={setDraft}
            field="ticket_reply"
            textareaId="op-ticket-reply"
            disabled={post.isPending}
          />
          <p className="op-quiet op-tkt-count">{draft.length}/4000</p>
          {post.isError && (
            <FieldError id="op-ticket-comment-error" error={errText(post.error, 'Failed to post comment.')} />
          )}
          {uploadErr && <FieldError id="op-ticket-upload-error" error={uploadErr} />}
          <div className="op-tkt-actions">
            <button
              type="button"
              className="op-btn"
              disabled={upload.isPending}
              onClick={() => fileRef.current?.click()}
              title="Attach file (max 10 MB)"
            >
              <Paperclip className="h-4 w-4" aria-hidden="true" />
              {upload.isPending ? 'Uploading…' : 'Attach file'}
            </button>
            <input
              name="attachment"
              ref={fileRef}
              type="file"
              className="op-tkt-fileinput"
              accept={ATTACHMENT_ACCEPT}
              aria-label="Attach file"
              onChange={(e) => {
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
            <button type="submit" className="op-btn primary" disabled={!draft.trim() || post.isPending}>
              <Send className="h-4 w-4" aria-hidden="true" />
              Send reply
            </button>
            {canResolve && (
              <button type="button" className="op-btn" disabled={resolvePending} onClick={() => onResolve?.()}>
                <Check className="h-4 w-4" aria-hidden="true" />
                Resolve
              </button>
            )}
          </div>
          <p className="op-quiet">Max 10 MB · PDF, images, Office docs, text &amp; archives</p>
        </form>
      )}

      {changes.length > 0 && (
        <section className="op-tkt-part">
          <h3>History</h3>
          <ul className="op-tkt-history">
            {changes.map((h, idx) => {
              const edit = h.action === 'TICKET_EDIT' ? editDiffs(h.details ?? {}) : [];
              return (
                <li key={`h-${h.id ?? idx}-${h.at}-${h.action}`} className="op-tkt-change">
                  <span>
                    <strong>{h.actor || 'System'}</strong>{' '}
                    {CHANGE_LABEL[h.action] ?? formatEnumSentence(h.action)}
                    {(h.action === 'TICKET_STATUS' || h.action === 'TICKET_PRIORITY') && Boolean(h.details?.from && h.details?.to) && (
                      <span> ({formatEnumSentence(String(h.details.from))} → {formatEnumSentence(String(h.details.to))})</span>
                    )}
                    {h.action === 'TICKET_ASSET' && h.details && ('from' in h.details || 'to' in h.details) && (
                      <span> ({h.details.from == null ? 'none' : String(h.details.from)} → {h.details.to == null ? 'none' : String(h.details.to)})</span>
                    )}
                    {h.action === 'TICKET_EDIT' && edit.length > 0 && <span> ({edit.join('; ')})</span>}
                  </span>
                  <time dateTime={h.at}>{formatDate(h.at)}</time>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {!tl.isLoading && !tl.isError && (
        <section className="op-tkt-part">
          <h3>Attachments</h3>
          {attachments.length === 0 ? (
            <p className="op-quiet">No attachments yet.</p>
          ) : (
            <ul className="op-tkt-attachments">
              {attachments.map((a) => (
                <li key={a.id}>
                  <Paperclip className="h-4 w-4" aria-hidden="true" />
                  <span className="op-tkt-att-main">
                    <button
                      type="button"
                      className="op-text-btn"
                      disabled={downloadingId === a.id}
                      onClick={() => void downloadAttachment(a)}
                      title={downloadingId === a.id ? `Downloading ${a.file_name}…` : `Download ${a.file_name}`}
                    >
                      {a.file_name}
                    </button>
                    <span className="op-quiet">by {a.uploader_name ?? 'Unknown'} · {formatDate(a.created_at)}</span>
                  </span>
                  <span className="op-quiet">{fmtBytes(a.size_bytes)}</span>
                  {(isAdmin || me?.id === a.uploader_id) &&
                    !readOnly &&
                    (confirmDel?.kind === 'attachment' && confirmDel.id === a.id ? (
                      deleteConfirm('attachment', a.id, delAtt.isPending)
                    ) : (
                      <button
                        type="button"
                        className="op-iconbtn"
                        onClick={() => setConfirmDel({ kind: 'attachment', id: a.id })}
                        aria-label={`Delete attachment ${a.file_name}`}
                        title="Delete attachment"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    ))}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
