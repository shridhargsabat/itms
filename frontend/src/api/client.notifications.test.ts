import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markAllNotificationsRead, markNotificationRead } from '@/api/client';

// GL-TKT-BE-07 (#347): mark-read / mark-all-read mutate state, so the
// client must POST them — a GET let pre-fetchers/link-scanners trigger them.
describe('GL-TKT-BE-07: notification mark-read calls use POST', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  function stubFetch() {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('markNotificationRead POSTs to /notifications/{id}/read', async () => {
    const fetchMock = stubFetch();

    await markNotificationRead('n-1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/notifications/n-1/read');
    expect(init.method).toBe('POST');
  });

  it('markAllNotificationsRead POSTs to /notifications/read-all', async () => {
    const fetchMock = stubFetch();

    await markAllNotificationsRead();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/notifications/read-all');
    expect(init.method).toBe('POST');
  });
});
