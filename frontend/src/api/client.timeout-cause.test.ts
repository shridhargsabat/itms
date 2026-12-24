import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  clearSession,
  combineWithTimeout,
  demoLogin,
  downloadTicketAttachment,
  getMasters,
  parseInvoicePdf,
  setSession,
  uploadTicketAttachment,
} from '@/api/client';

const USER = { id: 'u-1', email: 't@itms.local', name: 'T User', role: 'ADMIN', department: 'IT' };

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sentInit(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls[0]?.[1] as RequestInit;
}

describe('MWG wave-A: GET timeout combining (AbortSignal.any)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    localStorage.clear();
    await clearSession();
  });

  it('combineWithTimeout() yields a live timeout-anchored signal', () => {
    const signal = combineWithTimeout();
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
  });

  it('treats null/undefined caller signals as absent (any needs ≥1 signal)', () => {
    for (const caller of [undefined, null] as const) {
      const signal = combineWithTimeout(caller);
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal.aborted).toBe(false);
    }
  });

  it('honors an already-aborted caller signal, preserving its reason', () => {
    const controller = new AbortController();
    const reason = new Error('user cancel');
    controller.abort(reason);
    const combined = combineWithTimeout(controller.signal);
    expect(combined.aborted).toBe(true);
    expect(combined.reason).toBe(reason);
  });

  it('propagates a later caller abort to the composite', () => {
    const controller = new AbortController();
    const combined = combineWithTimeout(controller.signal);
    expect(combined.aborted).toBe(false);
    controller.abort();
    expect(combined.aborted).toBe(true);
  });

  it('times out with a TimeoutError reason (short deadline, real timers)', async () => {
    // AbortSignal.timeout() uses an internal timer that fake timers do not
    // advance — exercise the timeout leg with a short real deadline instead.
    const signal = combineWithTimeout(undefined, 30);
    expect(signal.aborted).toBe(false);
    await vi.waitFor(() => expect(signal.aborted).toBe(true), { timeout: 5000 });
    expect((signal.reason as DOMException)?.name).toBe('TimeoutError');
  });

  it('GETs via apiFetchRaw carry a combined timeout signal', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}, 200));
    vi.stubGlobal('fetch', fetchMock);

    await getMasters();

    const signal = sentInit(fetchMock).signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect((signal as AbortSignal).aborted).toBe(false);
  });

  it('mutations pass the caller signal through with no timeout attached', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ ok: true }, 200));
    vi.stubGlobal('fetch', fetchMock);

    await demoLogin();

    expect(sentInit(fetchMock).signal).toBeUndefined();
  });

  it('downloadTicketAttachment carries the standard 20s timeout signal', async () => {
    setSession('mem-dl', { ...USER });
    const fetchMock = vi.fn().mockResolvedValue(new Response('bytes', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await downloadTicketAttachment('a-1');

    const signal = sentInit(fetchMock).signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect((signal as AbortSignal).aborted).toBe(false);
  });
});

describe('MWG wave-A: ApiError cause forwarding', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    localStorage.clear();
    await clearSession();
  });

  it('ApiError forwards { cause } to Error as a non-enumerable spec property', () => {
    const cause = new SyntaxError('not json');
    const err = new ApiError(500, 'boom', { cause });
    expect(err).toBeInstanceOf(Error);
    expect(err.status).toBe(500);
    expect(err.message).toBe('boom');
    expect(err.cause).toBe(cause);
    expect(Object.keys(err)).not.toContain('cause');
  });

  it('ApiError without options has no cause (legacy shape preserved)', () => {
    const err = new ApiError(401, 'Session expired — please sign in again');
    expect('cause' in err).toBe(false);
    expect(err.cause).toBeUndefined();
  });

  it('apiFetchRaw: JSON error body keeps its message with no cause', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'db down' }, 500)));

    const err = await getMasters().catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(500);
    expect(err.message).toBe('db down');
    expect('cause' in err).toBe(false);
  });

  it('apiFetchRaw: non-JSON error body keeps the default message + parse cause', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>nope</html>', { status: 500 })));

    const err = await getMasters().catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(500);
    expect(err.message).toBe('Request failed (500)');
    expect(err.cause).toBeInstanceOf(Error);
  });

  it('upload: non-JSON failure keeps the fallback message + parse cause', async () => {
    setSession('mem-up', { ...USER });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>nope</html>', { status: 500 })));

    const err = await uploadTicketAttachment('t-1', new File(['x'], 'x.txt')).catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(500);
    expect(err.message).toBe('upload failed: 500');
    expect(err.cause).toBeInstanceOf(Error);
  });

  it('download: JSON error keeps its message with no cause', async () => {
    setSession('mem-dl', { ...USER });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'gone' }, 404)));

    const err = await downloadTicketAttachment('a-1').catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(404);
    expect(err.message).toBe('gone');
    expect('cause' in err).toBe(false);
  });

  it('parseInvoicePdf: non-JSON failure keeps its message + parse cause', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>nope</html>', { status: 500 })));

    const err = await parseInvoicePdf(new File(['%PDF'], 'inv.pdf')).catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('parse failed: 500');
    expect(err.cause).toBeInstanceOf(Error);
  });

  it('parseInvoicePdf: JSON error keeps the server message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ error: 'no pages' }, 422)));

    const err = await parseInvoicePdf(new File(['%PDF'], 'inv.pdf')).catch((e) => e);

    expect(err.message).toBe('no pages');
    expect('cause' in err).toBe(false);
  });

  it('parseInvoicePdf 401 purges a cookie-only session (no memory token) (#286)', async () => {
    // Post-reload shape: httpOnly cookie may auth, Bearer string is gone —
    // cached user present, memory token null. The purge must still run.
    localStorage.setItem('itms_user', JSON.stringify(USER));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({}, 401)));

    const err = await parseInvoicePdf(new File(['%PDF'], 'inv.pdf')).catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(localStorage.getItem('itms_user')).toBeNull();
  });
});
