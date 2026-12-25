import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, clearSession, deleteStagedDocument } from '@/api/client';

// #424 follow-through: DELETE /api/v1/assets/parse-invoice/{doc_id} answers
// 204 No Content on success — the client must resolve without trying to
// parse a JSON body — and surfaces 404/409 as ApiError with the server
// message so the upload UI can branch on status.

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('deleteStagedDocument (#424)', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    localStorage.clear();
    await clearSession();
  });

  it('DELETEs the staged document and resolves undefined on 204 (no body parsed)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(deleteStagedDocument('doc-1')).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/assets/parse-invoice/doc-1');
    expect(init.method).toBe('DELETE');
  });

  it('409 surfaces the server message as ApiError(status=409)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(
          { error: 'document is linked to an asset — unlink it from the asset instead' },
          409,
        ),
      ),
    );

    const err = await deleteStagedDocument('doc-linked').catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(409);
    expect(err.message).toBe(
      'document is linked to an asset — unlink it from the asset instead',
    );
  });

  it('404 surfaces as ApiError(status=404) so callers can treat it as already gone', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ error: 'document not found' }, 404)),
    );

    const err = await deleteStagedDocument('doc-missing').catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(404);
    expect(err.message).toBe('document not found');
  });
});
