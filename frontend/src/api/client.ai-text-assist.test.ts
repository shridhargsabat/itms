import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiTextAssist, clearSession, setSession } from '@/api/client';

const USER = { id: 'u-1', email: 't@itms.local', name: 'T User', role: 'AGENT', department: 'IT' };

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sentCall(fetchMock: ReturnType<typeof vi.fn>) {
  const call = fetchMock.mock.calls[0];
  return { url: call[0] as string, init: call[1] as RequestInit };
}

describe('aiTextAssist client', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    setSession('tok-1', USER);
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    localStorage.clear();
    await clearSession();
  });

  it('POSTs {mode,text,field} to /ai/text-assist and resolves the suggestion payload', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ suggestion: 'Fixed text.', mode: 'proofread', model: 'mimo-v2.5' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await aiTextAssist({ mode: 'concise', text: 'a very long typed sentence here', field: 'kb_body' });

    expect(result).toEqual({ suggestion: 'Fixed text.', mode: 'proofread', model: 'mimo-v2.5' });
    const { url, init } = sentCall(fetchMock);
    expect(url).toBe('/api/v1/ai/text-assist');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      mode: 'concise',
      text: 'a very long typed sentence here',
      field: 'kb_body',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal?.aborted).toBe(false);
  });

  it('a caller abort propagates to the combined fetch signal', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    const pending = aiTextAssist(
      { mode: 'reframe', text: 'some text to rewrite here', field: 'ticket_reply' },
      { signal: controller.signal },
    );
    const assertion = expect(pending).rejects.toThrow('aborted');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    controller.abort();
    await assertion;
    expect(sentCall(fetchMock).init.signal?.aborted).toBe(true);
  });

  it('times out at a short injected deadline (real timers) and aborts the fetch signal', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init: RequestInit) => {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      aiTextAssist(
        { mode: 'formal', text: 'hey this is quite informal text', field: 'portal_request' },
        { timeoutMs: 30 },
      ),
    ).rejects.toThrow('aborted');
    expect(sentCall(fetchMock).init.signal?.aborted).toBe(true);
  });
});
