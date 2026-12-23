import { createPortal } from 'react-dom';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import QRCode from 'qrcode';
import { CheckCircle2, Download, Printer, QrCode, Search } from 'lucide-react';
import { getMasters, listAssets } from '@/api/client';
import type { Asset } from '@/api/types';
import { ASSET_STATUSES, assetCategoryOptions } from '@/api/types';
import { formatEnum } from '@/lib/formatEnum';
import { payloadFor } from '@/lib/qr';
import Select from '@/components/Select';
import { useClientPagination } from '@/lib/usePagination';
import { LabelPrinter, type LabelPrinterStage } from '@/components/LabelPrinter';
import { CalmModal } from './CalmDialog';

/**
 * Calm QR Labels — behaviour parity with views/Labels.tsx: debounced search,
 * masters-driven categories, 500-row fetch with client pagination, selection
 * spanning all fetched rows (RETIRED rows unselectable), audit-run targets,
 * and the LabelPrinter stage machine + .print-area sheets (code generation
 * stays in lib/qr + LabelPrinter — nothing reimplemented here).
 */
const PRINT_STATUS: Record<LabelPrinterStage, string> = {
  processing: 'Generating QR label…',
  printing: 'Printing label…',
  complete: 'Label printed',
};
const BATCH_STATUS: Record<LabelPrinterStage, string> = {
  processing: 'Generating QR labels…',
  printing: 'Printing labels…',
  complete: 'Labels printed',
};
const PAPER_PREVIEW_MAX = 12;

export default function CalmLabels() {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('ALL');
  const [status, setStatus] = useState('ALL');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [printAsset, setPrintAsset] = useState<Asset | null>(null);
  const [printStage, setPrintStage] = useState<LabelPrinterStage>('processing');
  const [printRun, setPrintRun] = useState(0);
  const [printBatch, setPrintBatch] = useState<Asset[] | null>(null);
  const [batchStage, setBatchStage] = useState<LabelPrinterStage>('processing');
  const [batchRun, setBatchRun] = useState(0);

  const [debouncedSearch, setDebouncedSearch] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const assets = useQuery({
    queryKey: ['assets', debouncedSearch, category, status],
    queryFn: () =>
      listAssets({
        search: debouncedSearch || undefined,
        category: category === 'ALL' ? undefined : category,
        status: status === 'ALL' ? undefined : status,
        limit: 500,
      }),
  });

  const mastersQ = useQuery({ queryKey: ['masters'], queryFn: getMasters, staleTime: 30_000 });
  const categoryOptions = (() => {
    const base = assetCategoryOptions(mastersQ.data?.asset_category);
    const seen = new Set(base.map((o) => o.value));
    const extra: { value: string; label: string }[] = [];
    const rowsToScan = [...(assets.data?.items ?? []), ...(category !== 'ALL' ? [{ category } as Asset] : [])];
    for (const r of rowsToScan) {
      if (r.category && !seen.has(r.category)) {
        seen.add(r.category);
        extra.push({ value: r.category, label: formatEnum(r.category) });
      }
    }
    return [...base, ...extra];
  })();

  const allRows: Asset[] = assets.data?.items ?? [];
  const { page, setPage, reset, pageRows } = useClientPagination(allRows, 20);
  const pages = Math.max(1, Math.ceil(allRows.length / 20));
  useEffect(() => { reset(); }, [search, category, status]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectedRows = allRows.filter((a) => selected.has(a.id));
  const pageSelectable = pageRows.filter((a) => a.status !== 'RETIRED');
  const allPageSelected = pageSelectable.length > 0 && pageSelectable.every((a) => selected.has(a.id));

  const toggleRow = (a: Asset, on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(a.id); else next.delete(a.id);
      return next;
    });
  };
  const togglePage = (on: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const a of pageSelectable) {
        if (on) next.add(a.id); else next.delete(a.id);
      }
      return next;
    });
  };

  useEffect(() => {
    if (!printAsset) return;
    setPrintStage('processing');
    const t1 = setTimeout(() => setPrintStage('printing'), 650);
    const t2 = setTimeout(() => setPrintStage('complete'), 650 + 1750);
    const t3 = setTimeout(() => window.print(), 650 + 1750 + 350);
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3); };
  }, [printAsset, printRun]);

  useEffect(() => {
    if (!printBatch || printBatch.length === 0) return;
    setBatchStage('processing');
    const t1 = setTimeout(() => setBatchStage('printing'), 650);
    const t2 = setTimeout(() => setBatchStage('complete'), 650 + 1750);
    const t3 = setTimeout(() => window.print(), 650 + 1750 + 350);
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3); };
  }, [printBatch, batchRun]);

  const closePrint = () => { setPrintAsset(null); setPrintStage('processing'); };
  const closeBatch = () => { setPrintBatch(null); setBatchStage('processing'); };

  const startRun = () => {
    const targets = allRows
      .filter((a) => selected.has(a.id) && a.status !== 'RETIRED')
      .map((a) => ({ id: a.id, tag: a.asset_tag, name: a.name }));
    try {
      localStorage.setItem('itms-audit-targets', JSON.stringify(targets));
      localStorage.removeItem('itms-audit-run');
    } catch { /* storage unavailable */ }
    window.location.href = '/scan';
  };

  return (
    <div>
      <div className="calm-top">
        <div>
          <h1>QR Labels</h1>
          <p>Pick assets and print an A4 label sheet (38×21 mm, 3×8 grid), or start an audit run for the factory floor.</p>
        </div>
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="calm-btn" disabled={selectedRows.length === 0} onClick={startRun}>
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Start audit run → Scan
          </button>
          <button
            type="button" className="calm-btn primary" disabled={selectedRows.length === 0}
            onClick={() => { setPrintBatch(selectedRows); setBatchRun((n) => n + 1); }}
          >
            <Printer className="h-4 w-4" aria-hidden="true" /> Print labels ({selectedRows.length})
          </button>
        </span>
      </div>

      <div className="calm-filters">
        <form
          role="search"
          onSubmit={(e) => { e.preventDefault(); setDebouncedSearch(search.trim()); }}
          className="calm-fsearch"
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
          <input
            type="search" inputMode="search" aria-label="Search assets for labels"
            value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tag / name / serial…"
          />
        </form>
        <Select ariaLabel="Category" value={category} onChange={setCategory} options={[{ value: 'ALL', label: 'All categories' }, ...categoryOptions]} />
        <Select
          ariaLabel="Status" value={status} onChange={setStatus}
          options={[{ value: 'ALL', label: 'All statuses' }, ...ASSET_STATUSES.map((s) => ({ value: s, label: formatEnum(s) }))]}
        />
      </div>

      {(assets.data?.total ?? 0) > allRows.length && (
        <p className="calm-mut" style={{ fontSize: 12, marginBottom: 12 }}>
          Showing first 500 of {assets.data!.total} assets — narrow the search or filters to reach the rest.
        </p>
      )}

      {assets.isError ? (
        <div role="alert" className="calm-panel calm-empty">
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>Couldn&apos;t load assets</p>
          <p style={{ margin: '6px 0 12px' }}>
            {assets.error instanceof Error ? assets.error.message : 'Something went wrong while fetching assets for labels.'}
          </p>
          <button type="button" className="calm-btn" onClick={() => void assets.refetch()}>Retry</button>
        </div>
      ) : !assets.isLoading && pageRows.length === 0 ? (
        <div className="calm-panel calm-empty">
          <QrCode className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
          <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No assets match</p>
          <p style={{ margin: '6px 0 12px' }}>Widen the search or category filters to find assets for labels or an audit run.</p>
          <button type="button" className="calm-btn" onClick={() => { setSearch(''); setCategory('ALL'); setStatus('ALL'); }}>Clear filters</button>
        </div>
      ) : (
        <div className="calm-tblwrap">
          <div className="calm-tblscroll">
            <table className="calm-tbl" style={{ minWidth: 680 }}>
              <caption className="sr-only">Assets for labels</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <input
                      type="checkbox" className="calm-checkbox" aria-label="Select all assets on this page"
                      checked={allPageSelected} disabled={pageSelectable.length === 0}
                      onChange={(e) => togglePage(e.target.checked)}
                    />
                  </th>
                  <th scope="col">Tag</th><th scope="col">Name</th><th scope="col">Category</th>
                  <th scope="col">Status</th><th scope="col">Serial</th><th scope="col">Print</th>
                </tr>
              </thead>
              <tbody>
                {assets.isLoading && [0, 1, 2].map((i) => (
                  <tr key={i}><td colSpan={7}><div className="calm-skel" style={{ width: '60%' }} /></td></tr>
                ))}
                {pageRows.map((a) => {
                  const selectable = a.status !== 'RETIRED';
                  return (
                    <tr key={a.id}>
                      <td>
                        <input
                          type="checkbox" className="calm-checkbox"
                          aria-label={`Select ${a.asset_tag}`}
                          checked={selected.has(a.id)} disabled={!selectable}
                          onChange={(e) => toggleRow(a, e.target.checked)}
                        />
                      </td>
                      <td><span className="calm-tag">{a.asset_tag}</span></td>
                      <td style={{ fontWeight: 550, color: 'var(--calm-ink)' }}>{a.name}</td>
                      <td>{formatEnum(a.category)}</td>
                      <td><span className="calm-pill neutral">{a.status.replace(/_/g, ' ')}</span></td>
                      <td className="calm-mono">{a.serial_number ?? '—'}</td>
                      <td>
                        <button
                          type="button" className="calm-iconbtn" aria-label={`Print label for ${a.asset_tag}`}
                          title="Animated single-label print"
                          onClick={() => { setPrintAsset(a); setPrintRun((n) => n + 1); }}
                        >
                          <Printer className="h-4 w-4" aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="calm-pager">
            <span>{allRows.length} assets · {selectedRows.length} selected · page {page} of {pages}</span>
            <span style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button type="button" className="calm-pgb" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</button>
              <button type="button" className="calm-pgb" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>Next</button>
            </span>
          </div>
        </div>
      )}

      {printAsset && (
        <CalmModal label={`Print label — ${printAsset.asset_tag}`} onClose={closePrint}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
            <LabelPrinter.Root stage={printStage}>
              <LabelPrinter.Machine>
                <LabelPrinter.Header>
                  <span className="mt-1 font-mono text-[10px] uppercase tracking-widest text-secondary">ITMS · Label printer</span>
                </LabelPrinter.Header>
                <LabelPrinter.Screen>
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-100">{printAsset.asset_tag}</p>
                      <p className="truncate text-[10px] text-slate-400">{printAsset.name}</p>
                    </div>
                    <LabelPrinter.Status>{PRINT_STATUS[printStage]}</LabelPrinter.Status>
                  </div>
                </LabelPrinter.Screen>
              </LabelPrinter.Machine>
              <LabelPrinter.Output>
                <LabelPrinter.Paper className="flex items-center gap-3">
                  <QrCanvas asset={printAsset} width={112} className="h-16 w-16 shrink-0" />
                  <div className="min-w-0">
                    <div className="truncate font-mono text-sm font-bold">{printAsset.asset_tag}</div>
                    <div className="truncate text-[11px] text-slate-600">{printAsset.name}</div>
                    {printAsset.serial_number ? (
                      <div className="truncate font-mono text-[10px] text-slate-400">{printAsset.serial_number}</div>
                    ) : null}
                  </div>
                </LabelPrinter.Paper>
              </LabelPrinter.Output>
            </LabelPrinter.Root>
            {printStage === 'complete' && (
              <button type="button" className="calm-btn primary" onClick={() => window.print()}>
                <Printer className="h-4 w-4" aria-hidden="true" /> Print again
              </button>
            )}
          </div>
        </CalmModal>
      )}

      {printBatch && printBatch.length > 0 && (
        <CalmModal label={`Print labels — ${printBatch.length} assets`} onClose={closeBatch}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16 }}>
            <LabelPrinter.Root stage={batchStage}>
              <LabelPrinter.Machine>
                <LabelPrinter.Header>
                  <span className="mt-1 font-mono text-[10px] uppercase tracking-widest text-secondary">ITMS · Label printer</span>
                </LabelPrinter.Header>
                <LabelPrinter.Screen>
                  <div className="flex min-w-0 items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-slate-100">
                        {printBatch.length} label{printBatch.length === 1 ? '' : 's'} selected
                      </p>
                      <p className="truncate text-[10px] text-slate-400">A4 sheet — 38×21 mm labels</p>
                    </div>
                    <LabelPrinter.Status>{BATCH_STATUS[batchStage]}</LabelPrinter.Status>
                  </div>
                </LabelPrinter.Screen>
              </LabelPrinter.Machine>
              <LabelPrinter.Output className="h-80">
                <LabelPrinter.Paper className="w-full">
                  <div className="grid grid-cols-3 gap-x-3 gap-y-2">
                    {printBatch.slice(0, PAPER_PREVIEW_MAX).map((a) => (
                      <div key={a.id} className="flex min-w-0 items-center gap-1.5">
                        <QrCanvas asset={a} width={64} className="h-9 w-9 shrink-0" />
                        <div className="min-w-0">
                          <div className="truncate font-mono text-[9px] font-bold">{a.asset_tag}</div>
                          <div className="truncate text-[8px] text-slate-500">{a.name}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                  {printBatch.length > PAPER_PREVIEW_MAX && (
                    <p className="mt-2 text-center font-mono text-[10px] text-slate-500">
                      … and {printBatch.length - PAPER_PREVIEW_MAX} more
                    </p>
                  )}
                </LabelPrinter.Paper>
              </LabelPrinter.Output>
            </LabelPrinter.Root>
            {batchStage === 'complete' && (
              <button type="button" className="calm-btn primary" onClick={() => window.print()}>
                <Printer className="h-4 w-4" aria-hidden="true" /> Print again
              </button>
            )}
          </div>
        </CalmModal>
      )}

      {printAsset && createPortal(
        <div className="print-area hidden print:block">
          <div className="flex items-center gap-3 p-2">
            <QrCanvas asset={printAsset} width={92} className="h-[92px] w-[92px]" />
            <div className="min-w-0">
              <div className="font-mono text-sm font-bold">{printAsset.asset_tag}</div>
              <div className="text-xs">{printAsset.name}</div>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {printBatch && printBatch.length > 0 && createPortal(
        <div className="print-area hidden print:block">
          <div className="grid grid-cols-3 gap-3 p-2">
            {printBatch.map((a) => <LabelCard key={a.id} asset={a} />)}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Renders an asset's QR payload onto a canvas; CSS controls display size. */
function QrCanvas({ asset, width, className }: { asset: Asset; width: number; className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvasRef.current) {
      QRCode.toCanvas(canvasRef.current, payloadFor(asset), {
        width, margin: 1, color: { dark: '#111827', light: '#ffffff' },
      }).catch(() => {});
    }
  }, [asset, width]);
  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}

function LabelCard({ asset }: { asset: Asset }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [downloading, setDownloading] = useState(false);
  useEffect(() => {
    if (canvasRef.current) {
      QRCode.toCanvas(canvasRef.current, payloadFor(asset), { width: 92, margin: 1, color: { dark: '#111827', light: '#ffffff' } }).catch(() => {});
    }
  }, [asset]);

  const download = async () => {
    try {
      setDownloading(true);
      const url = await QRCode.toDataURL(payloadFor(asset), { width: 512, margin: 2 });
      const a = document.createElement('a');
      a.href = url;
      a.download = `${asset.asset_tag}.png`;
      a.click();
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex items-center gap-2 rounded-lg border border-edge2 p-2 print:break-inside-avoid" title={asset.serial_number ?? ''}>
      <canvas ref={canvasRef} className="h-[46px] w-[46px] shrink-0 print:h-[92px] print:w-[92px]" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="truncate font-mono text-[10px] font-semibold print:text-xs">{asset.asset_tag}</div>
        <div className="truncate text-[10px] text-secondary print:text-[11px]">{asset.name}</div>
        <div className="truncate font-mono text-[9px] text-muted print:hidden">{asset.serial_number ?? ''}</div>
        <button onClick={download} disabled={downloading} className="mt-0.5 hidden items-center gap-1 text-[10px] text-accent hover:underline print:hidden sm:flex">
          <Download className="h-3 w-3" /> PNG
        </button>
      </div>
    </div>
  );
}
