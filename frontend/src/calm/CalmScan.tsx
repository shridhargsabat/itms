import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import jsQR from 'jsqr';
import { CheckCircle2, CircleAlert, Flag, ScanLine, Video, XCircle } from 'lucide-react';
import { listAssets, scanAudit } from '@/api/client';
import type { Asset, QrScanResult } from '@/api/types';
import { parsePayload } from '@/lib/qr';

/**
 * Calm Scan Audit — behaviour parity with views/Scan.tsx:
 * - Camera decode loop (jsQR) → POST /assets/{id}/scan-audit.
 * - Audit-run reconciliation: targets picked on /labels; found/expected/missing
 *   tally persists in localStorage (PWA/offline friendly).
 * - Offline outbox (R3-FE-02): scans failing with a network error queue in
 *   localStorage and flush on reconnect (mount + 'online' + Sync now).
 * - Manual tag fallback for cameras without QR support (iOS + Safari quirks),
 *   with pending/failure surfaced (R3-FE-35 / #285).
 * Mobile-first: single column under lg, camera card first, manual lookup and
 * run tally below it. No horizontal overflow at 375/390 (grid min-width:0).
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

export default function CalmScan() {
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
      setLast({ ok: false, msg: 'Not an ITMS label — check the asset was labelled with this system' });
      return;
    }
    // Dedupe: ignore repeated scans of the same label within 1.5s
    if (raw === lastDecodeRef.current) return;
    lastDecodeRef.current = raw;
    setTimeout(() => { lastDecodeRef.current = ''; }, 1500);
    record.mutate({ id: p.id, tag: p.tag });
  }, [record]);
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
      if (!hit) { setLast({ ok: false, msg: `No asset found for "${tag}"` }); return; }
      record.mutate({ id: hit.id, tag: hit.asset_tag });
      setManual('');
    } catch (err) {
      // Surface lookup resolution failures in the result flash instead of
      // dying with an unhandled rejection. (Offline scan queueing stays in
      // record.onError — untouched R3-FE-02 behavior.)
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
  const recentScans = [...(run?.found ?? [])].slice(-10).reverse();

  return (
    <div style={{ maxWidth: 1024, margin: '0 auto', width: '100%', boxSizing: 'border-box' }}>
      <div className="calm-top">
        <div>
          <h1>Scan Audit</h1>
          <p>Point the camera at an ITMS label. Each scan records an audit entry on the asset; the run tally reconciles found vs expected.</p>
        </div>
      </div>

      {/* Result flash */}
      {last && (
        <div aria-live="polite" className={`calm-scan-flash ${last.ok ? 'ok' : 'bad'}`} style={{ marginBottom: 16 }}>
          {last.ok
            ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />
            : <CircleAlert className="h-4 w-4" aria-hidden="true" style={{ flexShrink: 0, marginTop: 1 }} />}
          <div style={{ minWidth: 0 }}>
            <p style={{ margin: 0 }}>{last.msg}</p>
            {last.tag && (
              <p className="calm-mono" style={{ margin: '2px 0 0', fontSize: 11, opacity: 0.85, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {last.tag} · {last.name}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Pending-sync banner (R3-FE-02 outbox) */}
      {pendingCount > 0 && (
        <div className="calm-scan-flash bad" style={{ marginBottom: 16, alignItems: 'center', justifyContent: 'space-between' }}>
          <p style={{ margin: 0 }}>{pendingCount} scan{pendingCount === 1 ? '' : 's'} waiting to sync</p>
          <button
            type="button" className="calm-btn" style={{ flexShrink: 0 }}
            disabled={flushing} aria-busy={flushing}
            onClick={() => void flushOutbox()}
          >
            {flushing ? 'Syncing…' : 'Sync now'}
          </button>
        </div>
      )}

      <div className="calm-scan-grid">
        {/* Camera card */}
        <div className="calm-scan-cam">
          <video ref={videoRef} playsInline muted className="calm-scan-video" aria-label="Camera preview" />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
          <div className="calm-scan-frame" aria-hidden="true">
            <div className="calm-scan-frame-box">
              <ScanLine className="h-14 w-14" aria-hidden="true" />
            </div>
          </div>
          {!camActive && (
            <div className="calm-scan-off">
              <Video className="h-10 w-10" aria-hidden="true" style={{ color: 'var(--calm-accent)' }} />
              <div>
                <p style={{ margin: 0, fontSize: 14, fontWeight: 600 }}>Camera is off</p>
                <p style={{ margin: '6px auto 0', maxWidth: 320, fontSize: 12, lineHeight: 1.6 }}>
                  Tap Enable Camera, then choose Allow when your browser asks for camera permission.
                  If you blocked it before, re-enable it in your browser&apos;s site settings
                  (on iOS: Settings → Safari → Camera).
                </p>
              </div>
              <button type="button" className="calm-btn primary" onClick={() => void startCamera()}>
                Enable Camera
              </button>
              {camError && <p style={{ margin: 0, maxWidth: 320, fontSize: 11 }}>{camError}</p>}
            </div>
          )}
          {/* Status chip only while the camera is live — the camera-off
              overlay already carries the state + error text, and the chip
              would overlap it at phone widths. */}
          {camActive && (
            <div className="calm-scan-chip">
              {run && targets.length > 0 ? `Audit run: ${found}/${expected} found` : 'scan mode'}
            </div>
          )}
        </div>

        <div style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          <form onSubmit={manualSubmit} className="calm-panel" style={{ padding: 14 }}>
            <label className="calm-field" htmlFor="scan-manual" style={{ marginBottom: 8, display: 'block' }}>Manual tag lookup</label>
            <div style={{ display: 'flex', gap: 8 }}>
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
                className="calm-input calm-mono"
                style={{ minWidth: 0, flex: 1 }}
              />
              <button
                type="submit" className="calm-btn primary" style={{ flexShrink: 0, minHeight: 44 }}
                disabled={lookupPending} aria-busy={lookupPending}
              >
                Enter
              </button>
            </div>
          </form>

          {/* Audit run card */}
          <section className="calm-panel" aria-label="Audit run" style={{ padding: '16px 18px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <h2 style={{ fontSize: 12, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--calm-muted)', margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Flag className="h-3.5 w-3.5" aria-hidden="true" /> Audit run
              </h2>
              {run && expected > 0 && !ended && (
                <button type="button" className="calm-btn" style={{ minHeight: 32, padding: '4px 12px' }} onClick={() => setEnded(true)}>
                  End run &amp; see result
                </button>
              )}
            </div>

            {expected === 0 ? (
              <div className="calm-empty" style={{ padding: '24px 12px' }}>
                <ScanLine className="h-8 w-8" style={{ margin: '0 auto 8px' }} aria-hidden="true" />
                <p style={{ fontWeight: 600, color: 'var(--calm-ink)' }}>No targets picked</p>
                <p style={{ marginTop: 6 }}>Select assets on the QR Labels page and hit Start audit run to reconcile a run here.</p>
              </div>
            ) : ended ? (
              <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, textAlign: 'center' }}>
                <div className="calm-panel" style={{ padding: 12 }}>
                  <div style={{ fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--calm-accent-deep)' }}>{pct}%</div>
                  <div className="calm-mut" style={{ fontSize: 10 }}>found</div>
                </div>
                <div className="calm-panel" style={{ padding: 12 }}>
                  <div style={{ fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: 'var(--calm-ink)' }}>{found}</div>
                  <div className="calm-mut" style={{ fontSize: 10 }}>of {expected} expected</div>
                </div>
                <div className="calm-panel" style={{ padding: 12, borderColor: missing > 0 ? 'var(--calm-warn)' : 'var(--calm-accent)' }}>
                  <div style={{ fontSize: 20, fontWeight: 700, fontVariantNumeric: 'tabular-nums', color: missing > 0 ? 'var(--calm-warn)' : 'var(--calm-accent-deep)' }}>{missing}</div>
                  <div className="calm-mut" style={{ fontSize: 10 }}>missing ({missing > 0 ? 'investigate ghosts' : 'all present'})</div>
                </div>
                {run && (
                  <p className="calm-mut" style={{ gridColumn: 'span 3', textAlign: 'center', fontSize: 11, margin: 0 }}>
                    Started {new Date(run.startedAt).toLocaleString()} · {run.found.length} scan{run.found.length === 1 ? '' : 's'} — target: 5% monthly / 100% annual &lt;3% ghost.
                  </p>
                )}
              </div>
            ) : (
              <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
                {targets.slice(0, 3).map((t) => (
                  <div key={t.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, border: '1px solid var(--calm-line-soft)', borderRadius: 8, padding: '8px 12px', fontSize: 12, minWidth: 0 }}>
                    <span className="calm-mono">{t.tag}</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--calm-body)' }}>{t.name}</span>
                    {foundTags.has(t.tag)
                      ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" style={{ flexShrink: 0, color: 'var(--calm-accent-deep)' }} />
                      : <XCircle className="h-4 w-4" aria-hidden="true" style={{ flexShrink: 0, color: 'var(--calm-muted)' }} />}
                  </div>
                ))}
                {targets.length > 3 && <p className="calm-mut" style={{ fontSize: 11, margin: 0 }}>… and {targets.length - 3} more targets</p>}
              </div>
            )}

            {/* Recent scans (run.found, newest first) — includes manual scans
                of assets that were not picked targets. */}
            {run && run.found.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <h3 style={{ fontSize: 12, fontWeight: 600, color: 'var(--calm-ink)', margin: '0 0 8px' }}>Recently scanned</h3>
                <div style={{ display: 'grid', gap: 6 }}>
                  {recentScans.map((f) => (
                    <div key={`${f.tag}-${f.at}`} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, minWidth: 0, borderBottom: '1px solid var(--calm-line-soft)', paddingBottom: 6 }}>
                      <span className="calm-tag" style={{ flexShrink: 0 }}>{f.tag}</span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--calm-body)' }}>{f.name}</span>
                      <span className="calm-mut" style={{ marginLeft: 'auto', flexShrink: 0, fontSize: 11 }}>{new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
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
