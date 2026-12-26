import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Columns3, Download, Plus, Table as TableIcon } from 'lucide-react';
import { PRIORITIES, TICKET_STATUSES, TICKET_TYPES } from '@/api/types';
import type { Ticket } from '@/api/types';
import Select from '@/components/Select';

/**
 * Shared ticket-LIST controls for the Calm / Console / Neu families
 * (glass keeps its own inline implementation in views/Tickets.tsx).
 * Behaviour mirrors glass exactly: same URL params, same localStorage
 * recent-searches convention, same kanban sort encoding.
 */

export type TicketListView = 'table' | 'kanban';
export type TicketFamilyPrefix = 'calm' | 'con' | 'neu';

// UX-12 (#186) kanban sort — value encodes `sort:order` (mirrors glass).
export const KANBAN_SORT_OPTIONS = [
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

export const KANBAN_LIMIT = 200;

// UX-19 (#193): recent ticket searches — same key as glass views/Tickets.tsx.
const RECENT_SEARCHES_KEY = 'itms-ticket-recent-searches';
const MAX_RECENT_SEARCHES = 5;

export function loadRecentSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * URL-param state for a family ticket list. All writes go through
 * functional setParams so sibling params (e.g. ?open=) survive.
 */
export function useTicketListParams() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const priority = params.get('priority') ?? '';
  const type = params.get('type') ?? '';
  const search = params.get('search') ?? '';
  const sort = params.get('sort') ?? null;
  const order = (params.get('order') as 'asc' | 'desc' | null) ?? null;
  const overdueOnly = params.get('overdue') === 'true';
  const view: TicketListView = params.get('view') === 'kanban' ? 'kanban' : 'table';
  const openParam = params.get('open');

  const activeFilterCount =
    [status, priority, type, search].filter(Boolean).length + (overdueOnly ? 1 : 0);

  const [searchInput, setSearchInput] = useState(search);
  const [recentSearches, setRecentSearches] = useState<string[]>(loadRecentSearches);
  useEffect(() => {
    setSearchInput(search);
  }, [search]);

  const recordRecent = useCallback((term: string) => {
    const t = term.trim();
    if (!t) return;
    setRecentSearches((prev) => {
      const nextRecent = [t, ...prev.filter((r) => r !== t)].slice(0, MAX_RECENT_SEARCHES);
      try {
        localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(nextRecent));
      } catch {
        // storage unavailable — recent searches just won't persist.
      }
      return nextRecent;
    });
  }, []);

  const clearRecentSearches = useCallback(() => {
    setRecentSearches([]);
    try {
      localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch {
      // storage unavailable — the list is already cleared in state.
    }
  }, []);

  // Debounce-commit AND Enter-submit share this (glass M9 pattern).
  const commitSearch = useCallback(
    (term: string) => {
      if (term) recordRecent(term);
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (term) next.set('search', term);
          else next.delete('search');
          return next;
        },
        { replace: true },
      );
    },
    [recordRecent, setParams],
  );

  useEffect(() => {
    if (searchInput === search) return;
    const t = setTimeout(() => commitSearch(searchInput), 300);
    return () => clearTimeout(t);
  }, [searchInput, search, commitSearch]);

  const update = useCallback(
    (key: string, value: string) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (value) next.set(key, value);
          else next.delete(key);
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const clearFilters = useCallback(() => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const k of ['status', 'priority', 'type', 'search', 'overdue']) next.delete(k);
        return next;
      },
      { replace: true },
    );
  }, [setParams]);

  const setView = useCallback(
    (v: TicketListView) => update('view', v === 'kanban' ? 'kanban' : ''),
    [update],
  );

  const onSortChange = useCallback(
    (s: { key: string; dir: 'asc' | 'desc' } | null) => {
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
    },
    [setParams],
  );

  const kanbanSortValue = sort ? `${sort}:${order ?? 'asc'}` : '';
  const onKanbanSortChange = useCallback(
    (v: string) => {
      if (!v) {
        onSortChange(null);
        return;
      }
      const [key, dir] = v.split(':');
      onSortChange({ key, dir: dir === 'desc' ? 'desc' : 'asc' });
    },
    [onSortChange],
  );

  const setOpenParam = useCallback(
    (id: string | null) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (id) next.set('open', id);
          else next.delete('open');
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  const filters = {
    status: status || undefined,
    priority: priority || undefined,
    type: type || undefined,
    search: search || undefined,
    overdue: overdueOnly ? true : undefined,
    sort: sort ?? undefined,
    order: order ?? undefined,
  };

  return {
    status,
    priority,
    type,
    search,
    sort,
    order,
    overdueOnly,
    view,
    openParam,
    activeFilterCount,
    searchInput,
    setSearchInput,
    commitSearch,
    recentSearches,
    clearRecentSearches,
    update,
    clearFilters,
    setView,
    onSortChange,
    kanbanSortValue,
    onKanbanSortChange,
    setOpenParam,
    filters,
  };
}

export interface TicketListToolbarProps {
  prefix: TicketFamilyPrefix;
  /** Shared list state from useTicketListParams. */
  list: ReturnType<typeof useTicketListParams>;
  isStaff: boolean;
  exporting: boolean;
  exportError: string | null;
  onExport: () => void;
  onNewTicket: () => void;
}

/**
 * family class prefix + system Select primitives; buttons use the
 * family's own *-btn / *-chip classes so the look stays native.
 */
export function TicketListToolbar({
  prefix: p,
  list,
  isStaff,
  exporting,
  exportError,
  onExport,
  onNewTicket,
}: TicketListToolbarProps) {
  return (
    <div style={{ display: 'grid', gap: 10, marginBottom: 12 }}>
      {list.recentSearches.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <span className={`${p}-mut`} style={{ fontSize: 12.5 }}>Recent:</span>
          {list.recentSearches.map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => list.setSearchInput(r)}
              title={`Search for ${r}`}
              className={`${p}-chip`}
            >
              {r}
            </button>
          ))}
          <button type="button" onClick={list.clearRecentSearches} className={`${p}-btn`}>
            Clear
          </button>
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <button type="button" className={`${p}-btn primary`} onClick={onNewTicket}>
          <Plus className="h-4 w-4" aria-hidden="true" /> New Ticket
        </button>
        {isStaff && (
          <button type="button" className={`${p}-btn`} onClick={onExport} disabled={exporting}>
            <Download className="h-4 w-4" aria-hidden="true" /> {exporting ? 'Exporting…' : 'Export'}
          </button>
        )}
        <div style={{ display: 'flex', gap: 6 }} role="group" aria-label="Ticket view">
          <button
            type="button"
            className={`${p}-chip${list.view === 'table' ? ' on' : ''}`}
            aria-pressed={list.view === 'table'}
            onClick={() => list.setView('table')}
          >
            <TableIcon className="h-4 w-4" aria-hidden="true" /> Table
          </button>
          <button
            type="button"
            className={`${p}-chip${list.view === 'kanban' ? ' on' : ''}`}
            aria-pressed={list.view === 'kanban'}
            onClick={() => list.setView('kanban')}
          >
            <Columns3 className="h-4 w-4" aria-hidden="true" /> Kanban
          </button>
        </div>
        <button
          type="button"
          className={`${p}-chip${list.overdueOnly ? ' on' : ''}`}
          onClick={() => list.update('overdue', list.overdueOnly ? '' : 'true')}
          aria-pressed={list.overdueOnly}
          aria-label="Show overdue only"
        >
          Overdue
        </button>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <div style={{ flex: '1 1 160px', minWidth: 0 }}>
          <Select
            ariaLabel="Filter tickets by priority"
            value={list.priority}
            onChange={(v) => list.update('priority', v)}
            options={[{ value: '', label: 'All Priorities' }, ...PRIORITIES.map((pr) => ({ value: pr, label: pr }))]}
          />
        </div>
        <div style={{ flex: '1 1 160px', minWidth: 0 }}>
          <Select
            ariaLabel="Filter tickets by type"
            value={list.type}
            onChange={(v) => list.update('type', v)}
            options={[
              { value: '', label: 'All Types' },
              ...TICKET_TYPES.map((t) => ({ value: t, label: t.replace('_', ' ') })),
            ]}
          />
        </div>
        {list.view === 'kanban' && (
          <div style={{ flex: '1 1 180px', minWidth: 0 }}>
            <Select
              ariaLabel="Sort kanban tickets"
              value={list.kanbanSortValue}
              onChange={list.onKanbanSortChange}
              options={KANBAN_SORT_OPTIONS}
            />
          </div>
        )}
      </div>

      {(list.activeFilterCount > 0 || exportError) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          {list.activeFilterCount > 0 && (
            <>
              <span className={`${p}-pill neutral`}>
                {list.activeFilterCount} filter{list.activeFilterCount === 1 ? '' : 's'} active
              </span>
              <button type="button" className={`${p}-btn`} onClick={list.clearFilters}>
                Clear all
              </button>
            </>
          )}
          {exportError && (
            <span role="alert" className={`${p}-alert`}>
              Export failed: {exportError}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export interface TicketKanbanBoardProps {
  prefix: TicketFamilyPrefix;
  rows: Ticket[];
  total: number;
  onOpen: (t: Ticket) => void;
  onViewTable: () => void;
  prioPill: (p: string) => string;
  slaText: (t: Ticket) => { text: string; cls: string };
}

/** Presentational kanban board (glass UX-12/16/23 semantics, family classes). */
export function TicketKanbanBoard({ prefix: p, rows, total, onOpen, onViewTable, prioPill, slaText }: TicketKanbanBoardProps) {
  const truncated = total > rows.length;
  return (
    <div>
      <div className={`${p}-kanban`} aria-label="Kanban board">
        {TICKET_STATUSES.map((st) => {
          const items = rows.filter((t) => t.status === st);
          return (
            <div key={st} className={`${p}-kanban-col`}>
              <div className={`${p}-kanban-head`}>
                <h3 style={{ margin: 0, fontSize: 12, fontWeight: 650, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  {st.replace('_', ' ')}
                </h3>
                <span
                  className={`${p}-pill neutral`}
                  title={truncated ? `${items.length} of newest ${rows.length} loaded` : `${items.length} tickets`}
                >
                  {truncated ? `${items.length} of newest ${rows.length}` : items.length}
                </span>
              </div>
              <div className={`${p}-kanban-stack`}>
                {items.map((t) => {
                  const sla = slaText(t);
                  return (
                    <button key={t.id} type="button" className={`${p}-card`} onClick={() => onOpen(t)}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', minWidth: 0 }}>
                        <span className={`${p}-tag`}>{t.ticket_number}</span>
                        <span className={`${p}-pill ${prioPill(t.priority)}`}>{t.priority}</span>
                        <span className={`${p}-pill ${sla.cls}`} style={{ marginLeft: 'auto' }}>{sla.text}</span>
                      </div>
                      <div style={{ fontWeight: 600, fontSize: 14, marginTop: 8, overflowWrap: 'anywhere', minWidth: 0 }}>{t.title}</div>
                      <div className={`${p}-mut`} style={{ fontSize: 12.5, marginTop: 4, overflowWrap: 'anywhere' }}>
                        {t.assignee_name ?? 'Unassigned'}
                      </div>
                    </button>
                  );
                })}
                {items.length === 0 && (
                  <p className={`${p}-mut`} style={{ fontSize: 12.5, textAlign: 'center', padding: '10px 0' }}>Empty</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {truncated && (
        <p className={`${p}-mut`} style={{ fontSize: 12.5, marginTop: 8 }}>
          Kanban is capped at the newest {rows.length} of {total} — refine the filters or{' '}
          <button type="button" className={`${p}-btn`} onClick={onViewTable} style={{ minHeight: 0, padding: '2px 8px' }}>
            open in table view
          </button>{' '}
          for the full list.
        </p>
      )}
    </div>
  );
}
