import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GitBranch, Link2, MoveRight, Network } from 'lucide-react';
import { createCiRelationship, deleteCiRelationship, getCachedUser, getImpact, getRoles, getTopology } from '@/api/client';
import type { CreateCiRelationshipInput, TopologyNode } from '@/api/types';
import { FieldError, errProps } from '@/components/FieldError';
import Select from '@/components/Select';
import { formatEnum } from '@/lib/formatEnum';
import { OpusModal } from '@/opus/OpusDialog';
import { Badge, Choice, Find, OpusEmptyState, OpusPagination, OpusToast, plural, useOpusToast } from '@/opus/ui';
import { Stagger } from '@/motion';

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
 *
 * A1 (admin-only): "Link" opens an OpusModal picking the other configuration item
 * + a relationship type; each Relationships row gets an Unlink control
 * with an inline two-step confirm. Non-admins see the read-only view
 * unchanged (the glass CMDB view stays read-only too — opus family only).
 */
const PAGE_SIZE = 20;
const REL_TYPE_PRESETS = ['RUNS_ON', 'CONNECTS_TO', 'DEPENDS_ON'] as const;
const REL_TYPE_RE = /^[A-Z0-9_]{1,50}$/;
type LinkDirection = 'depends_on' | 'depended_on_by';
type RelTypeChoice = (typeof REL_TYPE_PRESETS)[number] | 'CUSTOM';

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
  const qc = useQueryClient();
  const { toast, show: showToast, dismiss } = useOpusToast();
  const user = getCachedUser();
  const rolesQ = useQuery({ queryKey: ['roles'], queryFn: getRoles, staleTime: 30_000 });
  const adminRole = rolesQ.data?.find((r) => r.code === user?.role);
  const isAdmin = adminRole ? adminRole.tier === 'admin' : user?.role === 'ADMIN';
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

  // ── A1 link/unlink (admin only) ──────────────────────────────────────────
  const [linkOpen, setLinkOpen] = useState(false);
  const [direction, setDirection] = useState<LinkDirection>('depends_on');
  const [otherId, setOtherId] = useState('');
  const [relChoice, setRelChoice] = useState<RelTypeChoice>('DEPENDS_ON');
  const [customRel, setCustomRel] = useState('');
  const [customRelError, setCustomRelError] = useState<string | null>(null);
  const [linkFormError, setLinkFormError] = useState<string | null>(null);
  const [confirmingUnlinkId, setConfirmingUnlinkId] = useState<string | null>(null);

  const invalidateCmdb = () => {
    void qc.invalidateQueries({ queryKey: ['topology'] });
    if (selectedId) void qc.invalidateQueries({ queryKey: ['impact', selectedId] });
    void qc.invalidateQueries({ queryKey: ['impact'] });
  };

  const createRel = useMutation({
    mutationFn: (input: CreateCiRelationshipInput) => createCiRelationship(input),
    onSuccess: () => {
      invalidateCmdb();
      setLinkOpen(false);
      showToast('Configuration item linked');
    },
  });

  const deleteRel = useMutation({
    mutationFn: (id: string) => deleteCiRelationship(id),
    onSuccess: () => {
      invalidateCmdb();
      setConfirmingUnlinkId(null);
      showToast('Configuration item unlinked');
    },
  });

  const openLink = () => {
    setDirection('depends_on');
    setOtherId('');
    setRelChoice('DEPENDS_ON');
    setCustomRel('');
    setCustomRelError(null);
    setLinkFormError(null);
    createRel.reset();
    setLinkOpen(true);
  };

  const submitLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId) return;
    setLinkFormError(null);
    setCustomRelError(null);
    if (!otherId || otherId === selectedId) {
      setLinkFormError('Pick another configuration item to link to.');
      return;
    }
    let relationshipType: string = relChoice;
    if (relChoice === 'CUSTOM') {
      const custom = customRel.trim();
      if (!REL_TYPE_RE.test(custom)) {
        setCustomRelError('Use uppercase letters, digits, and underscores only (1–50 characters).');
        return;
      }
      relationshipType = custom;
    }
    // depends_on: this CI is the parent, the picked CI is the child.
    // depended_on_by: the picked CI is the parent, this CI is the child.
    const input: CreateCiRelationshipInput =
      direction === 'depends_on'
        ? { parent_asset_id: selectedId, child_asset_id: otherId, relationship_type: relationshipType }
        : { parent_asset_id: otherId, child_asset_id: selectedId, relationship_type: relationshipType };
    createRel.mutate(input);
  };

  const cancelUnlink = (edgeId: string) => {
    setConfirmingUnlinkId(null);
    deleteRel.reset();
    // Focus returns to the row's Unlink button once it remounts.
    window.setTimeout(() => document.getElementById(`unlink-${edgeId}`)?.focus(), 0);
  };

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
        <div className="op-cmdb-main">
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
            <OpusEmptyState icon={Network} title="No configuration items" description="No configuration items found in the topology yet." />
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
                        <td><Badge v={n.status} /></td>
                      </tr>
                    ))}
                    {pageRows.length === 0 && (
                      <tr><td colSpan={4}><OpusEmptyState compact icon={Network} title={query.trim() ? `No configuration items match "${query.trim()}"` : 'No configuration items found'} description={query.trim() ? 'Try a different search.' : 'No configuration items found in the topology yet.'} /></td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
        <OpusPagination
          page={page}
          totalPages={pages}
          onPageChange={(p) => setPage(p)}
          summary={<>{plural(filtered.length, 'item')}</>}
        />
        </div>

        <div className="op-cmdb-side">
          {/* Audit #26: one header for the selected configuration item —
              identity shown once, Link action beside it, impact below. */}
          {/* Blank the detail pane when the search matches nothing — the
              previously selected CI would otherwise linger beside an empty list. */}
          {(filtered.length > 0 && (selected || root)) && (
            <section data-testid="ci-detail" className="op-cmdb-panel" aria-label="Selected configuration item">
              <div className="op-cmdb-impacthead">
                <span className="op-cmdb-tag">{selected?.asset_tag ?? root?.asset_tag ?? impact.data?.root_asset_id}</span>
                {selected && <Badge v={selected.status} />}
                <span className="op-cmdb-headright">
                  {impact.data && <Badge tone="neutral">{impact.data.impact_count} impacted</Badge>}
                  {isAdmin && selected && (
                    <button type="button" className="op-btn op-cmdb-linkbtn" onClick={openLink}>
                      <Link2 className="h-4 w-4" aria-hidden="true" /> Link
                    </button>
                  )}
                </span>
              </div>
              <h2 className="op-cmdb-roottitle">{selected?.name ?? root?.name ?? 'Root asset'}</h2>
              {(selected ?? root) && <p className="op-quiet op-cmdb-rootcat">{formatEnum((selected ?? root)!.category)}</p>}
              {impact.isLoading && (
                <div className="op-cmdb-skelbox" aria-label="Loading impact analysis">
                  <div className="op-cmdb-skel op-cmdb-skel-lg" />
                </div>
              )}
              {impact.isError && (
                <LoadError title="Couldn't load impact analysis" error={impact.error} onRetry={() => void impact.refetch()} />
              )}
              {impact.data && (
                <div className="op-cmdb-impactlist">
                  {impact.data.impacted.length === 0 ? (
                    <OpusEmptyState compact icon={GitBranch} title="No downstream impact" description="No downstream impact found for this asset." />
                  ) : (
                    // Depth cascade (C11): rows are ordered by depth (stable
                    // sort keeps the API's within-depth order) so Stagger's
                    // per-index delay reads as a wave outward from the root.
                    // Capped at 12 animated nodes by Stagger; replayKey is
                    // the root id so a background refetch of the same CI
                    // never replays the cascade, and graph/edges below are
                    // untouched. Reduced/off: Stagger renders plain rows.
                    <Stagger replayKey={impact.data.root_asset_id}>
                      {[...impact.data.impacted]
                        .sort((a, b) => a.depth - b.depth)
                        .map((a, i) => (
                          <div key={`${a.asset_id}-${i}`} className="op-cmdb-impactrow" data-mo-depth={a.depth} style={{ marginLeft: Math.min(a.depth * 18, 144) }}>
                            <span className="op-cmdb-tag op-cmdb-noshink">{a.asset_tag}</span>
                            <span className="op-cmdb-impactname">{a.name}</span>
                            <span className="op-quiet op-cmdb-impactcat">{formatEnum(a.category)}</span>
                            <span style={{ marginInlineStart: 'auto' }}><Badge tone="neutral">depth {a.depth}</Badge></span>
                          </div>
                        ))}
                    </Stagger>
                  )}
                </div>
              )}
            </section>
          )}

          <section className="op-cmdb-panel" aria-label="Relationships">
            <div className="op-cmdb-panelhead op-cmdb-relhead">
              <GitBranch className="h-4 w-4" aria-hidden="true" />
              <h2>Relationships</h2>
              <span className="op-quiet op-cmdb-relcount">
                {query.trim()
                  ? `${visibleEdges.length} of ${allEdges.length} ${allEdges.length === 1 ? 'connection' : 'connections'}`
                  : allEdges.length === 0
                    ? 'No connections'
                    : `${allEdges.length} ${allEdges.length === 1 ? 'connection' : 'connections'}`}
              </span>
            </div>
            <div className="op-cmdb-rellist">
              {topology.isError ? (
                <LoadError title="Couldn't load relationships" error={topology.error} onRetry={() => void topology.refetch()} />
              ) : allEdges.length === 0 ? (
                <OpusEmptyState compact icon={GitBranch} title="No relationships" description="No relationships defined between configuration items yet." />
              ) : visibleEdges.length === 0 ? (
                <p className="op-quiet op-cmdb-nomatch">{`No relationships match "${query.trim()}".`}</p>
              ) : (
                visibleEdges.map((e) => {
                  const parent = nodeById.get(e.parent_asset_id);
                  const child = nodeById.get(e.child_asset_id);
                  const unlinkLabel = `Unlink relationship between ${parent?.name ?? e.parent_asset_id} and ${child?.name ?? e.child_asset_id}`;
                  const pendingThis = deleteRel.isPending && deleteRel.variables === e.id;
                  return (
                    <div key={e.id} className="op-cmdb-relitem">
                    <button
                      type="button"
                      onClick={() => setSelectedId(e.child_asset_id)}
                      aria-label={`${parent?.name ?? e.parent_asset_id} (${parent?.asset_tag ?? '?'}) ${formatEnum(e.relationship_type)} ${child?.name ?? e.child_asset_id} (${child?.asset_tag ?? '?'})`}
                      className="op-cmdb-relbtn"
                    >
                      <span className="op-cmdb-relside">
                        <span className="op-cmdb-relname">{parent?.name ?? e.parent_asset_id}</span>
                        <span className="op-cmdb-tag">{parent?.asset_tag ?? e.parent_asset_id}</span>
                      </span>
                      <Badge tone="neutral">
                        {formatEnum(e.relationship_type)} <MoveRight className="h-3 w-3" aria-hidden="true" />
                      </Badge>
                      <span className="op-cmdb-relside">
                        <span className="op-cmdb-relname">{child?.name ?? e.child_asset_id}</span>
                        <span className="op-cmdb-tag">{child?.asset_tag ?? e.child_asset_id}</span>
                      </span>
                    </button>
                    {isAdmin && confirmingUnlinkId === e.id ? (
                      <div className="op-cmdb-relconfirm">
                        <span className="op-cmdb-relconfirmq">Remove link?</span>
                        <button type="button" className="op-btn" disabled={pendingThis} onClick={() => cancelUnlink(e.id)}>Cancel</button>
                        <button type="button" className="op-btn danger" disabled={pendingThis} onClick={() => deleteRel.mutate(e.id)}>Confirm</button>
                        {deleteRel.isError && deleteRel.variables === e.id && (
                          <p role="alert" className="op-dialog-error op-cmdb-relerr">
                            {deleteRel.error instanceof Error ? deleteRel.error.message : 'Something went wrong while removing the link.'}
                          </p>
                        )}
                      </div>
                    ) : isAdmin ? (
                      <div className="op-cmdb-reltools">
                        <button
                          type="button"
                          id={`unlink-${e.id}`}
                          className="op-btn op-cmdb-unlinkbtn"
                          aria-label={unlinkLabel}
                          disabled={deleteRel.isPending}
                          onClick={() => { deleteRel.reset(); setConfirmingUnlinkId(e.id); }}
                        >
                          Unlink
                        </button>
                      </div>
                    ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>
      </div>

      {isAdmin && linkOpen && selected && (
        <OpusModal label="Link configuration item" onClose={() => setLinkOpen(false)} pending={createRel.isPending}>
          <form onSubmit={submitLink} noValidate className="op-req-form op-cmdb-linkform">
            <fieldset disabled={createRel.isPending} className="op-field op-cmdb-fieldset">
              <span>Direction</span>
              <Choice
                label="Link direction"
                options={['depends_on', 'depended_on_by'] as const}
                value={direction}
                onChange={setDirection}
                optionLabels={{ depends_on: 'This configuration item depends on', depended_on_by: 'This configuration item is depended on by' }}
              />
            </fieldset>
            <label className="op-field" htmlFor="opus-cmdb-other-ci">
              <span>{direction === 'depends_on' ? 'Depends on' : 'Depended on by'}</span>
              <Select
                id="opus-cmdb-other-ci"
                ariaLabel="Other configuration item"
                value={otherId}
                onChange={(v) => { setOtherId(v); setLinkFormError(null); }}
                options={(topology.data?.nodes ?? [])
                  .filter((n) => n.id !== selected.id)
                  .map((n) => ({ value: n.id, label: `${n.name} (${n.asset_tag})` }))}
                searchable
                disabled={createRel.isPending}
                placeholder="Pick a configuration item…"
              />
            </label>
            <fieldset disabled={createRel.isPending} className="op-field op-cmdb-fieldset">
              <span>Relationship type</span>
              <Choice
                label="Relationship type"
                options={[...REL_TYPE_PRESETS, 'CUSTOM'] as const}
                value={relChoice}
                onChange={(v) => { setRelChoice(v); setCustomRelError(null); }}
                optionLabels={{ RUNS_ON: 'Runs on', CONNECTS_TO: 'Connects to', DEPENDS_ON: 'Depends on', CUSTOM: 'Custom…' }}
              />
            </fieldset>
            {relChoice === 'CUSTOM' && (
              <label className="op-field" htmlFor="opus-cmdb-custom-rel-type">
                <span>Custom relationship type</span>
                <input
                  id="opus-cmdb-custom-rel-type"
                  name="cmdb-custom-relationship-type"
                  placeholder="e.g. HOSTS"
                  value={customRel}
                  disabled={createRel.isPending}
                  aria-required="true"
                  {...errProps('opus-cmdb-custom-rel-type', customRelError)}
                  onChange={(e) => { setCustomRel(e.target.value); setCustomRelError(null); }}
                />
                <FieldError id="opus-cmdb-custom-rel-type-error" error={customRelError} />
              </label>
            )}
            {linkFormError && (
              <p role="alert" className="op-dialog-error">{linkFormError}</p>
            )}
            {createRel.isError && (
              <p role="alert" className="op-dialog-error">
                {createRel.error instanceof Error ? createRel.error.message : 'Something went wrong while linking the configuration item.'}
              </p>
            )}
            <div className="op-dialog-actions">
              <button type="button" className="op-btn" disabled={createRel.isPending} onClick={() => setLinkOpen(false)}>Cancel</button>
              <button type="submit" className="op-btn primary" disabled={createRel.isPending}>
                {createRel.isPending ? 'Linking…' : 'Link'}
              </button>
            </div>
          </form>
        </OpusModal>
      )}
      <OpusToast toast={toast} onDismiss={dismiss} />
    </div>
  );
}
