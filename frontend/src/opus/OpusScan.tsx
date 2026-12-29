import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import jsQR from 'jsqr';
import { CircleAlert, Flag, ScanLine, Video, XCircle } from 'lucide-react';
import { listAssets, scanAudit } from '@/api/client';
import type { Asset, QrScanResult } from '@/api/types';
import { parsePayload } from '@/lib/qr';
import { OpusEmptyState } from '@/opus/ui';
import { AnimatedNumber, DrawPath, useMotionMode } from '@/motion';

/**
 * Opus Scan Audit (F10, #456) — port of the fixed CalmScan (incl. its two
 * glass fixes: the unsupported-media guard and the flashRef stale-closure
 * pattern). Camera decode is jsQR + canvas (there is no BarcodeDetector
 * anywhere in this repo — parity target is the jsQR pipeline).
 * - Camera decode loop → POST /assets/{id}/scan-audit (no body).
 * - Audit-run reconciliation: targets picked on /labels; found/expected/
 *   missing tally persists in localStorage.
 * - Offline outbox: scans failing with a network error queue in
 *   localStorage and flush on reconnect (mount + 'online' + Sync now).
 * - Manual tag fallback for cameras without QR support.
 * The localStorage keys (`itms-audit-targets`, `itms-audit-run`,
 * `itms-audit-outbox`) are IDENTICAL to glass/calm/console/neu — a run
 * started in another family must read here.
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

// Offline outbox — scans that fail with a network error persist to
// localStorage and flush on reconnect (mount + 'online' event + manual sync).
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

export default function OpusScan() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rafRef = useRef(0);
  const streamRef = useRef<MediaStream | null>(null);
  const [camError, setCamError] = useState('');
  const [camActive, setCamActive] = useState(false);
  const [last, setLast] = useState<{ ok: boolean; msg: string; tag?: string; name?: string } | null>(null);
  const [manual, setManual] = useState('');
  // Manual lookup pending + failure were silent in early versions — an
  // unhandled listAssets rejection left zero UI feedback (R3-FE-35 / #285).
  const [lookupPending, setLookupPending] = useState(false);
  const [run, setRun] = useState<RunState | null>(() => loadRun());
  const [targets] = useState<Target[]>(loadTargets);
  const [ended, setEnded] = useState(false);
  const [pendingCount, setPendingCount] = useState(() => loadOutbox().length);
  const [flushing, setFlushing] = useState(false);
  const lastDecodeRef = useRef('');
  const flushingRef = useRef(false);
  const motionMode = useMotionMode();
  // Motion only (C10): every result flash bumps this nonce so the shared
  // pop/tick entrances replay per scan (incl. repeats of the same tag).
  // It never feeds the camera loop — tick/flashRef identities are unchanged.
  const [flashNonce, setFlashNonce] = useState(0);
  const showLast = useCallback(
    (next: { ok: boolean; msg: string; tag?: string; name?: string }) => {
      setFlashNonce((n) => n + 1);
      setLast(next);
    },
    [],
  );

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
    showLast({ ok: true, msg: `Audit logged — ${res.asset_tag}`, tag: res.asset_tag, name: res.name });
  }, [showLast]);

  const record = useMutation({
    mutationFn: (v: { id: string; tag?: string }) => scanAudit(v.id),
    onSuccess: (res: QrScanResult) => applyScanSuccess(res),
    onError: (e: Error, v) => {
      if (!isOfflineError(e)) {
        showLast({ ok: false, msg: e.message });
        return;
      }
      // Offline (factory floor): persist to the outbox; flush on reconnect.
      const box = loadOutbox();
      if (!box.some((p) => p.id === v.id)) {
        box.push({ id: v.id, tag: v.tag ?? v.id.slice(0, 8), at: new Date().toISOString() });
        saveOutbox(box);
      }
      setPendingCount(box.length);
      showLast({ ok: false, msg: `Offline — recorded locally, will sync (${box.length} pending)` });
    },
  });

  const flushOutbox = useCallback(async () => {
    if (flushingRef.current) return;
    flushingRef.current = true;
    setFlushing(true);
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
      setFlushing(false);
    }
  }, [applyScanSuccess]);

  const flash = useCallback((raw: string) => {
    const p = parsePayload(raw);
    if (!p) {
      showLast({ ok: false, msg: 'Not an ITMS label — check the asset was labelled with this system' });
      return;
    }
    // Dedupe: ignore repeated scans of the same label within 1.5s
    if (raw === lastDecodeRef.current) return;
    lastDecodeRef.current = raw;
    setTimeout(() => { lastDecodeRef.current = ''; }, 1500);
    record.mutate({ id: p.id, tag: p.tag });
  }, [record, showLast]);
  // The rAF loop is mount-stable; it reaches the latest flash via a ref so
  // the loop never resubscribes (and never closes over a stale record).
  const flashRef = useRef(flash);
  flashRef.current = flash;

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
      if (code?.data) flashRef.current(code.data);
    } catch { /* frame skipped */ }
    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const startCamera = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('getUserMedia unsupported');
      }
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
      setCamError('Camera unavailable — use Manual tag lookup (or grant camera permission).');
    }
  }, [tick]);

  useEffect(() => {
    startCamera();
    return () => {
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [startCamera]);

  // Flush leftovers from a previous session on mount + on reconnect.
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
      if (!hit) { showLast({ ok: false, msg: `No asset found for "${tag}"` }); return; }
      record.mutate({ id: hit.id, tag: hit.asset_tag });
      setManual('');
    } catch (err) {
      // Surface lookup resolution failures in the result flash instead of
      // dying with an unhandled rejection. (Offline scan queueing stays in
      // record.onError — untouched R3-FE-02 behavior.)
      const msg = err instanceof Error ? err.message : 'Unknown error';
      showLast({ ok: false, msg: `Lookup failed — ${msg}` });
    } finally {
      setLookupPending(false);
    }
  };

  const foundTags = new Set(run?.found.map((f) => f.tag) ?? []);
  const expected = targets.length;
  const found = foundTags.size;
  const missing = Math.max(0, expected - found);
  const pct = expected > 0 ? Math.round((found / expected) * 100) : 0;
  const recentScans = [...(run?.found ?? [])].slice(-10).reverse();

  return (
    <div className="op-scan">
      <div className="op-page-head">
        <div>
          <h1>Scan Audit</h1>
          <p>Point the camera at an ITMS label. Each scan records an audit entry on the asset; the run tally reconciles found vs expected.</p>
        </div>
      </div>

      {/* Result flash — role=status on success, role=alert on failure so
          the outcome is announced in the surface that holds it. */}
      {last && (
        <div
          key={flashNonce}
          role={last.ok ? 'status' : 'alert'}
          className={`op-scan-flash ${last.ok ? 'ok' : 'bad'}${motionMode === 'full' ? ' mo-pop' : ''}`}
        >
          {last.ok
            ? <DrawPath points="18,54 42,76 84,28" strokeWidth={12} className="mt-px h-4 w-4 shrink-0" />
            : <CircleAlert className="h-4 w-4" aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />}
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: 0 }}>{last.msg}</p>
            {last.tag && (
              <p className="op-scan-mono-sub">
                {last.tag} · {last.name}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Pending-sync banner (R3-FE-02 outbox) */}
      {pendingCount > 0 && (
        <div role="status" className="op-scan-flash bad op-scan-banner">
          <p style={{ margin: 0 }}>{pendingCount} scan{pendingCount === 1 ? '' : 's'} waiting to sync</p>
          <button
            type="button" className="op-btn op-scan-bannerbtn"
            disabled={flushing} aria-busy={flushing}
            onClick={() => void flushOutbox()}
          >
            {flushing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      )}

      <div className="op-scan-grid">
        {/* Camera card */}
        <div className="op-scan-cam">
          <video ref={videoRef} playsInline muted className="op-scan-video" aria-label="Camera preview" />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
          <div className="op-scan-frame" aria-hidden="true">
            <div className="op-scan-frame-box">
              <ScanLine className="h-14 w-14" aria-hidden="true" />
            </div>
          </div>
          {!camActive && (
            <div className="op-scan-off">
              <Video className="h-10 w-10 op-scan-officon" aria-hidden="true" />
              <div>
                <p className="op-scan-offtitle">Camera is off</p>
                <p className="op-scan-offsub">
                  Tap Enable Camera, then choose Allow when your browser asks for camera permission.
                  If you blocked it before, re-enable it in your browser&apos;s site settings
                  (on iOS: Settings → Safari → Camera).
                </p>
              </div>
              <button type="button" className="op-btn primary" onClick={() => void startCamera()}>
                Enable Camera
              </button>
              {camError && <p className="op-scan-offerr">{camError}</p>}
            </div>
          )}
          {/* Status chip only while the camera is live — the camera-off
              overlay already carries the state + error text, and the chip
              would overlap it at phone widths. */}
          {camActive && (
            <div className="op-scan-chip">
              {run && targets.length > 0 ? `Audit run: ${found}/${expected} found` : 'scan mode'}
            </div>
          )}
        </div>

        <div className="op-scan-side">
          <form onSubmit={manualSubmit} className="op-scan-panel">
            <label className="op-scan-manlabel" htmlFor="scan-manual">Manual tag lookup</label>
            <div className="op-scan-manrow">
              <input
                id="scan-manual"
                name="scan-manual"
                value={manual}
                onChange={(e) => setManual(e.target.value)}
                placeholder="e.g. AST-0012 or serial"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                disabled={lookupPending}
                className="op-scan-maninput"
              />
              <button
                type="submit" className="op-btn primary op-scan-manbtn"
                disabled={lookupPending} aria-busy={lookupPending}
              >
                Enter
              </button>
            </div>
          </form>

          {/* Audit run card */}
          <section className="op-scan-panel op-scan-run" aria-label="Audit run">
            <div className="op-scan-runhead">
              <h2 className="op-scan-h2">
                <Flag className="h-3.5 w-3.5" aria-hidden="true" /> Audit run
              </h2>
              {run && expected > 0 && !ended && (
                <button type="button" className="op-btn op-scan-endbtn" onClick={() => setEnded(true)}>
                  End run &amp; see result
                </button>
              )}
            </div>

            {expected === 0 ? (
              <OpusEmptyState compact icon={ScanLine} title="No targets picked" description="Select assets on the QR Labels page and hit Start audit run to reconcile a run here." />
            ) : ended ? (
              <div className="op-scan-stats">
                <div className="op-scan-stat">
                  <div className="op-scan-statnum accent"><AnimatedNumber value={pct} format={(n) => `${n}%`} /></div>
                  <div className="op-scan-statlabel">found</div>
                </div>
                <div className="op-scan-stat">
                  <div className="op-scan-statnum"><AnimatedNumber value={found} /></div>
                  <div className="op-scan-statlabel">of {expected} expected</div>
                </div>
                <div className={`op-scan-stat ${missing > 0 ? 'warn' : 'ok'}`}>
                  <div className="op-scan-statnum"><AnimatedNumber value={missing} /></div>
                  <div className="op-scan-statlabel">missing ({missing > 0 ? 'investigate ghosts' : 'all present'})</div>
                </div>
                {run && (
                  <p className="op-scan-statmeta">
                    Started {new Date(run.startedAt).toLocaleString()} · {run.found.length} scan{run.found.length === 1 ? '' : 's'} — target: 5% monthly / 100% annual &lt;3% ghost.
                  </p>
                )}
              </div>
            ) : (
              <div className="op-scan-targets">
                {targets.slice(0, 3).map((t) => (
                  <div key={t.id} className="op-scan-target">
                    <span className="op-scan-targettag">{t.tag}</span>
                    <span className="op-scan-targetname">{t.name}</span>
                    {foundTags.has(t.tag)
                      ? <DrawPath points="18,54 42,76 84,28" strokeWidth={12} className="op-scan-foundicon h-4 w-4 shrink-0" />
                      : <XCircle className="h-4 w-4 op-scan-missicon" aria-hidden="true" />}
                  </div>
                ))}
                {targets.length > 3 && <p className="op-quiet op-scan-more">… and {targets.length - 3} more targets</p>}
              </div>
            )}

            {/* Recent scans (run.found, newest first) — includes manual scans
                of assets that were not picked targets. */}
            {run && run.found.length > 0 && (
              <div className="op-scan-recentwrap">
                <h3 className="op-scan-recenth">Recently scanned</h3>
                <div className="op-scan-recent">
                  {recentScans.map((f) => (
                    <div key={`${f.tag}-${f.at}`} className="op-scan-recentrow">
                      <span className="op-mst-tag op-scan-recenttag">{f.tag}</span>
                      <span className="op-scan-recentname">{f.name}</span>
                      <span className="op-quiet op-scan-recenttime">{new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
