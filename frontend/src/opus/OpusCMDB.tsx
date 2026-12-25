import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitBranch, MoveRight, Network } from 'lucide-react';
import { getImpact, getTopology } from '@/api/client';
import type { TopologyNode } from '@/api/types';
import { AssetStatusBadge } from '@/components/TicketBadge';
import { formatEnum } from '@/lib/formatEnum';
import { Find } from '@/opus/ui';

/**
 * Opus CMDB (F9a, #455) — behaviour ported from the fixed calm/CalmCMDB.tsx
 * (glass views/CMDB.tsx is the parity reference): topology list + CI
 * detail + downstream impact + relationships. No CI/relationship
 * mutations exist in glass or calm, so none are offered here. Search is
 * debounced ~300ms and narrows both the CI table and Relationships.
 * Selection is component state only — no ?asset= deep link exists in any
 * family, so none is invented. Changing selection refetches impact only
 * (['impact', selectedId]), never topology. Relationship click selects
 * the CHILD edge endpoint (calm parity).
 */
const PAGE_SIZE = 20;

function LoadError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="op-cmdb-panel op-cmdb-empty">
      <p className="op-cmdb-panel-title">{title}</p>
      <p>{error instanceof Error ? error.message : 'Something went wrong while fetching the topology.'}</p>
      <button type="button" className="op-btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

export default function OpusCMDB() {
  const topology = useQuery({ queryKey: ['topology'], queryFn: getTopology });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');

  // Debounce search ~300ms before it narrows the list.
  useEffect(() => {
    const t = window.setTimeout(() => { setQuery(searchInput); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (!selectedId && topology.data?.nodes.length) setSelectedId(topology.data.nodes[0].id);
  }, [selectedId, topology.data]);

  const impact = useQuery({
    queryKey: ['impact', selectedId],
    queryFn: () => getImpact(selectedId as string),
    enabled: !!selectedId,
  });

  const nodeById = useMemo(() => new Map((topology.data?.nodes ?? []).map((n) => [n.id, n])), [topology.data]);

  const sorted = useMemo(() => {
    const nodes = topology.data?.nodes ?? [];
    if (!sort) return nodes;
    const dir = sort.dir === 'asc' ? 1 : -1;
    return [...nodes].sort((a, b) => String(a[sort.key as keyof TopologyNode] ?? '').localeCompare(String(b[sort.key as keyof TopologyNode] ?? '')) * dir);
  }, [topology.data, sort]);

  const q = query.trim().toLowerCase();
  const matches = (n: TopologyNode | undefined) =>
    !q || !n || n.name.toLowerCase().includes(q) || n.asset_tag.toLowerCase().includes(q) || n.category.toLowerCase().includes(q);
  const filtered = sorted.filter(matches);
  const allEdges = topology.data?.edges ?? [];
  const visibleEdges = allEdges.filter((e) => matches(nodeById.get(e.parent_asset_id)) || matches(nodeById.get(e.child_asset_id)));
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const selected = selectedId ? nodeById.get(selectedId) : undefined;
  const root = impact.data ? nodeById.get(impact.data.root_asset_id) : undefined;

  const toggleSort = (key: string) => {
    setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }));
    setPage(1);
  };
  const sortHeader = (key: string, label: string) => (
    <th scope="col" aria-sort={sort?.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="op-tkt-sortbtn" onClick={() => toggleSort(key)} aria-label={`Sort by ${label}`}>
        {label}{sort?.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  return (
    <div className="op-cmdb">
      <div className="op-page-head">
        <div>
          <h1>CMDB</h1>
          <p>Configuration items and dependency impact analysis.</p>
        </div>
      </div>

      <div className="op-cmdb-grid">
        <div className="op-cmdb-panel">
          <div className="op-cmdb-panelhead">
            <Network className="h-4 w-4" aria-hidden="true" />
            <h2>Configuration Items</h2>
          </div>
          <form role="search" onSubmit={(e) => e.preventDefault()}>
            <Find
              value={searchInput}
              onChange={setSearchInput}
              label="Search by name, tag, or type…"
              ariaLabel="Search configuration items"
            />
          </form>

          {topology.isLoading ? (
            <div className="op-cmdb-skelbox" aria-label="Loading configuration items">
              {[0, 1, 2, 3].map((i) => <div key={i} className="op-cmdb-skel" />)}
            </div>
          ) : topology.isError ? (
            <div className="op-cmdb-stack">
              <LoadError title="Couldn't load configuration items" error={topology.error} onRetry={() => void topology.refetch()} />
            </div>
          ) : sorted.length === 0 ? (
            <div className="op-cmdb-empty">
              <Network className="h-8 w-8" aria-hidden="true" />
              <p className="op-cmdb-panel-title">No configuration items</p>
              <p>No configuration items found in the topology yet.</p>
            </div>
          ) : (
            <div className="op-cmdb-stack">
              <div className="op-tkt-tablewrap op-cmdb-tblwrap">
                <table className="op-tkt-table op-cmdb-table" aria-label="Configuration items">
                  <thead>
                    <tr>
                      {sortHeader('asset_tag', 'Tag')}
                      {sortHeader('name', 'Name')}
                      {sortHeader('category', 'Category')}
                      {sortHeader('status', 'Status')}
                    </tr>
                  </thead>
                  <tbody>
                    {pageRows.map((n) => (
                      <tr
                        key={n.id}
                        tabIndex={0}
                        className={`op-tkt-row${selectedId === n.id ? ' on' : ''}`}
                        aria-selected={selectedId === n.id}
                        onClick={() => setSelectedId(n.id)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedId(n.id); }
                        }}
                      >
                        <td><span className="op-cmdb-tag">{n.asset_tag}</span></td>
                        <td><span className="op-cmdb-name">{n.name}</span></td>
                        <td>{formatEnum(n.category)}</td>
                        <td><AssetStatusBadge status={n.status} /></td>
                      </tr>
                    ))}
                    {pageRows.length === 0 && (
                      <tr><td colSpan={4} className="op-quiet op-cmdb-emptycell">{query.trim() ? `No configuration items match "${query.trim()}".` : 'No configuration items found.'}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="op-tkt-pager">
                <span>{filtered.length.toLocaleString()} items · page {page} of {pages}</span>
                <span className="op-tkt-pager-tools">
                  <button type="button" className="op-btn" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
                  <button type="button" className="op-btn" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="op-cmdb-side">
          {impact.isLoading && (
            <div className="op-cmdb-panel op-cmdb-empty" aria-label="Loading impact analysis">
              <div className="op-cmdb-skel op-cmdb-skel-lg" />
            </div>
          )}
          {impact.isError && (
            <LoadError title="Couldn't load impact analysis" error={impact.error} onRetry={() => void impact.refetch()} />
          )}
          {impact.data && (
            <section className="op-cmdb-panel" aria-label="Impact analysis">
              <div className="op-cmdb-impacthead">
                <span className="op-cmdb-tag">{root?.asset_tag ?? impact.data.root_asset_id}</span>
                {root && <AssetStatusBadge status={root.status} />}
                <span className="op-cmdb-countpill">{impact.data.impact_count} impacted</span>
              </div>
              <h2 className="op-cmdb-roottitle">{root?.name ?? 'Root asset'}</h2>
              {root && <p className="op-quiet op-cmdb-rootcat">{formatEnum(root.category)}</p>}
              <div className="op-cmdb-impactlist">
                {impact.data.impacted.length === 0 ? (
                  <div className="op-cmdb-empty">
                    <GitBranch className="h-7 w-7" aria-hidden="true" />
                    <p className="op-cmdb-panel-title">No downstream impact</p>
                    <p>No downstream impact found for this asset.</p>
                  </div>
                ) : (
                  impact.data.impacted.map((a, i) => (
                    <div key={`${a.asset_id}-${i}`} className="op-cmdb-impactrow" style={{ marginLeft: Math.min(a.depth * 18, 144) }}>
                      <span className="op-cmdb-tag op-cmdb-noshink">{a.asset_tag}</span>
                      <span className="op-cmdb-impactname">{a.name}</span>
                      <span className="op-quiet op-cmdb-impactcat">{formatEnum(a.category)}</span>
                      <span className="op-cmdb-depthpill">depth {a.depth}</span>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {selected && (
            <section data-testid="ci-detail" className="op-cmdb-panel" aria-label="CI Detail">
              <h2 className="op-cmdb-detailhead">CI Detail</h2>
              <div className="op-cmdb-impacthead">
                <span className="op-cmdb-tag">{selected.asset_tag}</span>
                <AssetStatusBadge status={selected.status} />
              </div>
              <p className="op-cmdb-detailname">{selected.name}</p>
              <p className="op-quiet op-cmdb-rootcat">{formatEnum(selected.category)}</p>
            </section>
          )}

          <section className="op-cmdb-panel" aria-label="Relationships">
            <div className="op-cmdb-panelhead op-cmdb-relhead">
              <GitBranch className="h-4 w-4" aria-hidden="true" />
              <h2>Relationships</h2>
              <span className="op-quiet op-cmdb-relcount">
                {query.trim() ? `${visibleEdges.length} of ${allEdges.length} edges` : `${allEdges.length} edges`}
              </span>
            </div>
            <div className="op-cmdb-rellist">
              {topology.isError ? (
                <LoadError title="Couldn't load relationships" error={topology.error} onRetry={() => void topology.refetch()} />
              ) : allEdges.length === 0 ? (
                <div className="op-cmdb-empty">
                  <GitBranch className="h-7 w-7" aria-hidden="true" />
                  <p className="op-cmdb-panel-title">No relationships</p>
                  <p>No relationships defined between configuration items yet.</p>
                </div>
              ) : visibleEdges.length === 0 ? (
                <p className="op-quiet op-cmdb-nomatch">{`No relationships match "${query.trim()}".`}</p>
              ) : (
                visibleEdges.map((e) => {
                  const parent = nodeById.get(e.parent_asset_id);
                  const child = nodeById.get(e.child_asset_id);
                  return (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => setSelectedId(e.child_asset_id)}
                      aria-label={`${parent?.name ?? e.parent_asset_id} (${parent?.asset_tag ?? '?'}) ${formatEnum(e.relationship_type)} ${child?.name ?? e.child_asset_id} (${child?.asset_tag ?? '?'})`}
                      className="op-cmdb-relbtn"
                    >
                      <span className="op-cmdb-relside">
                        <span className="op-cmdb-relname">{parent?.name ?? e.parent_asset_id}</span>
                        <span className="op-cmdb-tag">{parent?.asset_tag ?? e.parent_asset_id}</span>
                      </span>
                      <span className="op-cmdb-relpill">
                        {formatEnum(e.relationship_type)} <MoveRight className="h-3 w-3" aria-hidden="true" />
                      </span>
                      <span className="op-cmdb-relside">
                        <span className="op-cmdb-relname">{child?.name ?? e.child_asset_id}</span>
                        <span className="op-cmdb-tag">{child?.asset_tag ?? e.child_asset_id}</span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
