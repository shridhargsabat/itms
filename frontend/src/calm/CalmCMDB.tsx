import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GitBranch, MoveRight, Network, Search } from 'lucide-react';
import { getImpact, getTopology } from '@/api/client';
import type { TopologyNode } from '@/api/types';
import { AssetStatusBadge } from '@/components/TicketBadge';
import { formatEnum } from '@/lib/formatEnum';

/** Calm CMDB — parity with glass views/CMDB.tsx: topology list + CI detail +
 *  downstream impact + relationships. Glass exposes no CI/relationship
 *  mutations, so none are offered here. Search is debounced ~300ms. */
const PAGE_SIZE = 20;

function LoadError({ title, error, onRetry }: { title: string; error: unknown; onRetry: () => void }) {
  return (
    <div role="alert" className="calm-panel calm-empty">
      <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>{title}</p>
      <p style={{ margin: '6px 0 12px' }}>{error instanceof Error ? error.message : 'Something went wrong while fetching the topology.'}</p>
      <button type="button" className="calm-btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

export default function CalmCMDB() {
  const topology = useQuery({ queryKey: ['topology'], queryFn: getTopology });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');

  // Debounce search ~300ms before it narrows the list (P2-B requirement).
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
      <button type="button" className="calm-sortbtn" onClick={() => toggleSort(key)} aria-label={`Sort by ${label}`}>
        {label}{sort?.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  return (
    <div>
      <div className="calm-top">
        <div>
          <h1>CMDB</h1>
          <p>Configuration items and dependency impact analysis.</p>
        </div>
      </div>

      <div className="calm-cmdb-grid">
        <div className="calm-panel" style={{ padding: 14, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
            <Network className="h-4 w-4" aria-hidden="true" />
            <h2 style={{ fontSize: 13, fontWeight: 650 }}>Configuration Items</h2>
          </div>
          <form role="search" onSubmit={(e) => e.preventDefault()}>
            <label className="calm-fsearch">
              <Search className="h-4 w-4" aria-hidden="true" style={{ flexShrink: 0 }} />
              <input
                name="search" type="search" inputMode="search"
                aria-label="Search configuration items"
                placeholder="Search by name, tag, or type…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </label>
          </form>

          {topology.isLoading ? (
            <div style={{ display: 'grid', gap: 8, marginTop: 12 }} aria-label="Loading configuration items">
              {[0, 1, 2, 3].map((i) => <div key={i} className="calm-skel" style={{ height: 32 }} />)}
            </div>
          ) : topology.isError ? (
            <div style={{ marginTop: 12 }}>
              <LoadError title="Couldn't load configuration items" error={topology.error} onRetry={() => void topology.refetch()} />
            </div>
          ) : sorted.length === 0 ? (
            <div className="calm-empty">
              <Network className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
              <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No configuration items</p>
              <p style={{ marginTop: 6 }}>No configuration items found in the topology yet.</p>
            </div>
          ) : (
            <div style={{ marginTop: 12 }}>
              <div className="calm-tblscroll">
                <table className="calm-tbl" style={{ minWidth: 0 }}>
                  <caption className="sr-only">Configuration items</caption>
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
                        className={selectedId === n.id ? 'sel' : undefined}
                        aria-selected={selectedId === n.id}
                        onClick={() => setSelectedId(n.id)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedId(n.id); }
                        }}
                      >
                        <td><span className="calm-tag">{n.asset_tag}</span></td>
                        <td><span style={{ fontWeight: 550, color: 'var(--calm-ink)' }}>{n.name}</span></td>
                        <td>{formatEnum(n.category)}</td>
                        <td><AssetStatusBadge status={n.status} /></td>
                      </tr>
                    ))}
                    {pageRows.length === 0 && (
                      <tr><td colSpan={4} style={{ textAlign: 'center' }}>{query.trim() ? `No configuration items match "${query.trim()}".` : 'No configuration items found.'}</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="calm-pager" style={{ border: 0, padding: '12px 2px 0' }}>
                <span>{filtered.length.toLocaleString()} items · page {page} of {pages}</span>
                <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button type="button" className="calm-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
                  <button type="button" className="calm-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
                </span>
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          {impact.isLoading && (
            <div className="calm-panel calm-empty" aria-label="Loading impact analysis">
              <div className="calm-skel" style={{ height: 80 }} />
            </div>
          )}
          {impact.isError && (
            <LoadError title="Couldn't load impact analysis" error={impact.error} onRetry={() => void impact.refetch()} />
          )}
          {impact.data && (
            <section className="calm-panel" aria-label="Impact analysis" style={{ padding: '16px 18px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <span className="calm-tag">{root?.asset_tag ?? impact.data.root_asset_id}</span>
                {root && <AssetStatusBadge status={root.status} />}
                <span className="calm-pill ok" style={{ marginLeft: 'auto' }}>{impact.data.impact_count} impacted</span>
              </div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginTop: 6 }}>{root?.name ?? 'Root asset'}</h2>
              {root && <p className="calm-mut" style={{ fontSize: 12, textTransform: 'uppercase' }}>{formatEnum(root.category)}</p>}
              <div style={{ marginTop: 12 }}>
                {impact.data.impacted.length === 0 ? (
                  <div className="calm-empty" style={{ padding: '24px 12px' }}>
                    <GitBranch className="h-7 w-7" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
                    <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No downstream impact</p>
                    <p style={{ marginTop: 6 }}>No downstream impact found for this asset.</p>
                  </div>
                ) : (
                  impact.data.impacted.map((a) => (
                    <div key={a.asset_id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 0 8px 10px', marginLeft: a.depth * 18, borderBottom: '1px solid var(--calm-line-soft)', minWidth: 0 }}>
                      <span className="calm-tag" style={{ flexShrink: 0 }}>{a.asset_tag}</span>
                      <span style={{ color: 'var(--calm-ink)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.name}</span>
                      <span className="calm-mut" style={{ fontSize: 11, flexShrink: 0 }}>{formatEnum(a.category)}</span>
                      <span className="calm-pill neutral" style={{ marginLeft: 'auto', flexShrink: 0 }}>depth {a.depth}</span>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {selected && (
            <section data-testid="ci-detail" className="calm-panel" aria-label="CI Detail" style={{ padding: '16px 18px' }}>
              <h2 style={{ fontSize: 14, fontWeight: 650 }}>CI Detail</h2>
              <div style={{ marginTop: 8, display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                <span className="calm-tag">{selected.asset_tag}</span>
                <AssetStatusBadge status={selected.status} />
              </div>
              <p style={{ marginTop: 4, fontSize: 17, fontWeight: 700, color: 'var(--calm-ink)' }}>{selected.name}</p>
              <p className="calm-mut" style={{ fontSize: 12, textTransform: 'uppercase' }}>{formatEnum(selected.category)}</p>
            </section>
          )}

          <section className="calm-panel" aria-label="Relationships">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '14px 18px', borderBottom: '1px solid var(--calm-line)' }}>
              <GitBranch className="h-4 w-4" aria-hidden="true" />
              <h2 style={{ fontSize: 14, fontWeight: 650 }}>Relationships</h2>
              <span className="calm-mut" style={{ marginLeft: 'auto', fontSize: 12 }}>
                {query.trim() ? `${visibleEdges.length} of ${allEdges.length} edges` : `${allEdges.length} edges`}
              </span>
            </div>
            <div style={{ padding: 14, display: 'grid', gap: 8, maxHeight: 320, overflowY: 'auto' }}>
              {topology.isError ? (
                <LoadError title="Couldn't load relationships" error={topology.error} onRetry={() => void topology.refetch()} />
              ) : allEdges.length === 0 ? (
                <div className="calm-empty" style={{ padding: '24px 12px' }}>
                  <GitBranch className="h-7 w-7" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
                  <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No relationships</p>
                  <p style={{ marginTop: 6 }}>No relationships defined between configuration items yet.</p>
                </div>
              ) : visibleEdges.length === 0 ? (
                <p className="calm-mut" style={{ textAlign: 'center', fontSize: 13 }}>{`No relationships match "${query.trim()}".`}</p>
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
                      className="calm-relbtn"
                    >
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'block', fontWeight: 600, color: 'var(--calm-ink)' }}>{parent?.name ?? e.parent_asset_id}</span>
                        <span className="calm-tag" style={{ display: 'block' }}>{parent?.asset_tag ?? e.parent_asset_id}</span>
                      </span>
                      <span className="calm-pill neutral" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                        {formatEnum(e.relationship_type)} <MoveRight className="h-3 w-3" aria-hidden="true" />
                      </span>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: 'block', fontWeight: 600, color: 'var(--calm-ink)' }}>{child?.name ?? e.child_asset_id}</span>
                        <span className="calm-tag" style={{ display: 'block' }}>{child?.asset_tag ?? e.child_asset_id}</span>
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
