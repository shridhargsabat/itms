import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import jsQR from 'jsqr';
import { CheckCircle2, CircleAlert, Flag, ScanLine, Video, XCircle } from 'lucide-react';
import { listAssets, scanAudit } from '@/api/client';
import type { Asset, QrScanResult } from '@/api/types';
import { cn, inputCls, labelCls } from '@/lib/utils';
import { parsePayload } from '@/lib/qr';
import EmptyState from '@/components/EmptyState';
import PageHeader from '@/components/PageHeader';
import { Button } from '@/components/Button';

/**
 * Phase 2 (#65): mobile QR scan audit mode.
 * - Camera decode loop (jsQR) → POST /assets/{id}/scan-audit.
 * - Audit-run reconciliation: targets picked on /labels; found/expected/missing
 *   tally persists in localStorage (PWA/offline friendly).
 * - Offline outbox (R3-FE-02): scans failing with a network error queue in
 *   localStorage and flush on reconnect (mount + 'online' + Sync now).
 * - Manual tag fallback for cameras without QR support (iOS + Safari quirks).
 */
interface RunState {
  startedAt: string;
  found: { tag: string; name: string; at: string }[];
}

interface Target { id: string; tag: string; name: string }

const loadTargets = (): Target[] => {
  try { return JSON.parse(localStorage.getItem('itms-audit-targets') ?? '[]') as Target[]; } catch { return []; }
};
const loadRun = (): RunState | null => {
  try { return JSON.parse(localStorage.getItem('itms-audit-run') ?? 'null') as RunState | null; } catch { return null; }
};

// R3-FE-02: offline outbox — scans that fail with a network error persist to
// localStorage and flush on reconnect (mount + 'online' event + manual sync).
// The old code showed "recorded locally, will sync" while persisting nothing.
export interface PendingScan { id: string; tag: string; at: string }
const OUTBOX_KEY = 'itms-audit-outbox';
export const loadOutbox = (): PendingScan[] => {
  try {
    const v = JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]') as PendingScan[];
    return Array.isArray(v) ? v : [];
  } catch { return []; }
};
const saveOutbox = (items: PendingScan[]) => {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(items)); } catch { /* quota — banner still shows the count */ }
};
export const isOfflineError = (e: Error): boolean =>
  e.message.includes('Failed to fetch') ||
  (typeof navigator !== 'undefined' && !navigator.onLine);

export default function Scan() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const [camError, setCamError] = useState('');
  const [camActive, setCamActive] = useState(false);
  const [last, setLast] = useState<{ ok: boolean; msg: string; tag?: string; name?: string } | null>(null);
  const [manual, setManual] = useState('');
  // R3-FE-35 (#285): manual lookup pending + failure were silent — an
  // unhandled listAssets rejection left zero UI feedback.
  const [lookupPending, setLookupPending] = useState(false);
  const [run, setRun] = useState<RunState | null>(() => loadRun());
  const [targets] = useState<Target[]>(loadTargets);
  const [ended, setEnded] = useState(false);
  const [pendingCount, setPendingCount] = useState(() => loadOutbox().length);
  const lastDecodeRef = useRef('');
  const flushingRef = useRef(false);

  // Functional tally update — safe for rapid successive scans AND the flush
  // loop (a closure over `run` would drop entries under quick succession).
  const applyScanSuccess = useCallback((res: QrScanResult) => {
    const found = { tag: res.asset_tag, name: res.name, at: new Date().toISOString() };
    setRun((prev) => {
      const next: RunState = {
        startedAt: prev?.startedAt ?? new Date().toISOString(),
        found: [...(prev?.found ?? []).filter((f) => f.tag !== res.asset_tag), found],
      };
      try { localStorage.setItem('itms-audit-run', JSON.stringify(next)); } catch { /* private mode */ }
      return next;
    });
    setLast({ ok: true, msg: `Audit logged — ${res.asset_tag}`, tag: res.asset_tag, name: res.name });
  }, []);

  const record = useMutation({
    mutationFn: (v: { id: string; tag?: string }) => scanAudit(v.id),
    onSuccess: (res: QrScanResult) => applyScanSuccess(res),
    onError: (e: Error, v) => {
      if (!isOfflineError(e)) {
        setLast({ ok: false, msg: e.message });
        return;
      }
      // Offline (factory floor): persist to the outbox; flush on reconnect.
      const box = loadOutbox();
      if (!box.some((p) => p.id === v.id)) {
        box.push({ id: v.id, tag: v.tag ?? v.id.slice(0, 8), at: new Date().toISOString() });
        saveOutbox(box);
      }
      setPendingCount(box.length);
      setLast({ ok: false, msg: `Offline — recorded locally, will sync (${box.length} pending)` });
    },
  });

  const flushOutbox = useCallback(async () => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    try {
      let box = loadOutbox();
      for (const p of box) {
        try {
          // applyScanSuccess posts the per-scan "Audit logged" confirmation;
          // the pending banner clearing is the sync feedback (no summary).
          applyScanSuccess(await scanAudit(p.id));
          box = box.filter((x) => x.id !== p.id);
          saveOutbox(box);
        } catch {
          break; // still offline — keep the rest queued, retry later
        }
      }
      setPendingCount(box.length);
    } finally {
      flushingRef.current = false;
    }
  }, [applyScanSuccess]);

  const flash = (raw: string) => {
    const p = parsePayload(raw);
    if (!p) {
      setLast({ ok: false, msg: 'Not an ITMS label — check the asset was labelled with this system' });
      return;
    }
    // Dedupe: ignore repeated scans of the same label within 1.5s
    if (raw === lastDecodeRef.current) return;
    lastDecodeRef.current = raw;
    setTimeout(() => { lastDecodeRef.current = ''; }, 1500);
    record.mutate({ id: p.id, tag: p.tag });
  };

  const tick = useCallback(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || video.readyState < 2) { rafRef.current = requestAnimationFrame(tick); return; }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) { rafRef.current = requestAnimationFrame(tick); return; }
    if (canvas.width !== video.videoWidth) { canvas.width = video.videoWidth; canvas.height = video.videoHeight; }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (code?.data) flash(code.data);
    } catch { /* frame skipped */ }
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const startCamera = useCallback(async () => {
    try {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        setCamError('');
        setCamActive(true);
        rafRef.current = requestAnimationFrame(tick);
      }
    } catch {
      setCamActive(false);
      setCamError('Camera unavailable — use the manual tag field below (or grant camera permission).');
    }
  }, [tick]);

  useEffect(() => {
    startCamera();
    return () => {
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [startCamera]);

  // R3-FE-02: flush leftovers from a previous session on mount + on reconnect.
  useEffect(() => {
    if (loadOutbox().length > 0) void flushOutbox();
    const onOnline = () => void flushOutbox();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flushOutbox]);

  const manualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const tag = manual.trim().toUpperCase();
    if (!tag || lookupPending) return;
    setLookupPending(true);
    try {
      const res = await listAssets({ search: tag, limit: 3 });
      const hit = (res.items ?? []).find((a: Asset) => a.asset_tag.toUpperCase() === tag || a.serial_number?.toUpperCase() === tag);
      if (!hit) { setLast({ ok: false, msg: `No asset found for "${tag}"` }); return; }
      record.mutate({ id: hit.id, tag: hit.asset_tag });
      setManual('');
    } catch (err) {
      // R3-FE-35 (#285): surface lookup resolution failures in the result
      // flash instead of dying with an unhandled rejection. (Offline scan
      // queueing stays in record.onError — untouched R3-FE-02 behavior.)
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setLast({ ok: false, msg: `Lookup failed — ${msg}` });
    } finally {
      setLookupPending(false);
    }
  };

  const foundTags = new Set(run?.found.map((f) => f.tag) ?? []);
  const expected = targets.length;
  const found = foundTags.size;
  const missing = Math.max(0, expected - found);
  const pct = expected > 0 ? Math.round((found / expected) * 100) : 0;

  return (
    <div className="glass-refined mx-auto max-w-2xl space-y-5 lg:max-w-5xl">
      <PageHeader
        title="Scan Audit"
        description="Point the camera at an ITMS label. Each scan records an audit entry on the asset; the run tally reconciles found vs expected."
      />

      {/* Result flash */}
      {last && (
        <div className={`flex items-center gap-2 rounded-xl border p-3 text-sm ${last.ok ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400' : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400'}`}>
          {last.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <CircleAlert className="h-4 w-4 shrink-0" />}
          <div className="min-w-0">
            <p>{last.msg}</p>
            {last.tag && <p className="truncate font-mono text-[11px] opacity-80">{last.tag} · {last.name}</p>}
          </div>
        </div>
      )}

      {/* Pending-sync banner (R3-FE-02 outbox) */}
      {pendingCount > 0 && (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-700 dark:text-amber-400">
          <p>{pendingCount} scan{pendingCount === 1 ? '' : 's'} waiting to sync</p>
          <Button type="button" variant="secondary" size="sm" onClick={() => void flushOutbox()}>
            Sync now
          </Button>
        </div>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-2">
        {/* Camera card */}
        <div className="relative overflow-hidden rounded-xl border border-edge bg-black">
          <video ref={videoRef} playsInline muted className="aspect-[4/3] w-full object-cover" />
          <canvas ref={canvasRef} className="hidden" />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="flex h-40 w-40 items-center justify-center rounded-2xl border-2 border-dashed border-accent/60">
              <ScanLine className="h-14 w-14 text-accent/70" />
            </div>
          </div>
          {!camActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 p-6 text-center">
              <Video className="h-10 w-10 text-accent/80" />
              <div>
                <p className="text-sm font-medium text-white">Camera is off</p>
                <p className="mx-auto mt-1 max-w-xs text-xs leading-relaxed text-white/70">
                  Tap Enable Camera, then choose Allow when your browser asks for camera permission.
                  If you blocked it before, re-enable it in your browser&apos;s site settings
                  (on iOS: Settings → Safari → Camera).
                </p>
              </div>
              <Button type="button" variant="primary" size="sm" onClick={startCamera}>
                Enable Camera
              </Button>
              {camError && <p className="max-w-xs text-[11px] text-white/50">{camError}</p>}
            </div>
          )}
          <div className="absolute bottom-3 left-3 rounded-lg bg-black/60 px-2.5 py-1 text-[11px] text-white backdrop-blur">
            {camError ? 'camera off — manual mode' : run && targets.length > 0 ? `Audit run: ${found}/${expected} found` : 'scan mode'}
          </div>
        </div>

        <div className="space-y-5">
          <form onSubmit={manualSubmit} className="space-y-2 rounded-xl glass-card p-3">
            <label className={labelCls} htmlFor="scan-manual">Manual tag lookup</label>
            <div className="flex gap-2">
              <input
                id="scan-manual"
                name="scan-manual"
                value={manual}
                onChange={(e) => setManual(e.target.value)}
                placeholder="e.g. AST-0012 or serial"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className={cn(inputCls, 'min-w-0 flex-1 font-mono')}
              />
              <Button type="submit" variant="primary" size="sm" className="shrink-0" loading={lookupPending}>Enter</Button>
            </div>
          </form>

          {/* Audit run card */}
          <div className="rounded-xl glass-card p-4">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-secondary"><Flag className="h-3.5 w-3.5" /> Audit run</h2>
          {run && expected > 0 && !ended && (
            <Button
              onClick={() => setEnded(true)}
              variant="secondary"
              size="sm"
            >
              End run & see result
            </Button>
          )}
        </div>

        {expected === 0 ? (
          <div className="mt-3">
            <EmptyState
              icon={ScanLine}
              title="No targets picked"
              description="Select assets on the QR Labels page and hit Start audit run to reconcile a run here."
            />
          </div>
        ) : ended ? (
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            <div className="rounded-lg glass-dense p-3">
              <div className="text-xl font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{pct}%</div>
              <div className="text-[10px] text-muted">found</div>
            </div>
            <div className="rounded-lg glass-dense p-3">
              <div className="text-xl font-semibold tabular-nums">{found}</div>
              <div className="text-[10px] text-muted">of {expected} expected</div>
            </div>
            <div className={`rounded-lg glass-dense p-3 ${missing > 0 ? 'border-amber-500/40 text-amber-700 dark:text-amber-400' : 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400'}`}>
              <div className="text-xl font-semibold tabular-nums">{missing}</div>
              <div className="text-[10px] text-muted">missing ({missing > 0 ? 'investigate ghosts' : 'all present'})</div>
            </div>
            {run && (
              <p className="col-span-3 text-center text-[11px] text-muted">
                Started {new Date(run.startedAt).toLocaleString()} · {run.found.length} scan{run.found.length === 1 ? '' : 's'} — target: 5% monthly / 100% annual &lt;3% ghost.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-3 space-y-1.5">
            {targets.slice(0, 3).map((t) => (
              <div key={t.id} className="flex items-center justify-between gap-2 rounded-lg glass-dense px-3 py-2 text-xs">
                <span className="font-mono">{t.tag}</span>
                <span className="truncate text-secondary">{t.name}</span>
                {foundTags.has(t.tag) ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" /> : <XCircle className="h-4 w-4 shrink-0 text-muted" />}
              </div>
            ))}
            {targets.length > 3 && <p className="text-[11px] text-muted">… and {targets.length - 3} more targets</p>}
          </div>
        )}
          </div>
        </div>
      </div>
    </div>
  );
}