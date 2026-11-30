import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearSession,
  getLicenseAlerts,
  getVelocity,
  getWarrantyAlerts,
  listLocations,
  listOverdueTickets,
  listTemplates,
  setSession,
  suggestArticles,
} from '@/api/client';

const USER = { id: 'u-1', email: 't@itms.local', name: 'T User', role: 'ADMIN', department: 'IT' };

function freshSession(token = 'mem-token') {
  setSession(token, { ...USER });
}

function jsonResponse(body: unknown, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubFetch(body: unknown = []) {
  const fetchMock = vi.fn().mockResolvedValue(jsonResponse(body, 200));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function lastUrl(fetchMock: ReturnType<typeof vi.fn>): string {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return String(fetchMock.mock.calls[0][0]);
}

/**
 * MWG wave-B group 3: every manual query-string construction in api/client.ts
 * was rewritten with URLSearchParams. These tests pin the produced URLs and
 * verify decoded param values match the pre-rewrite (encodeURIComponent /
 * template-literal) constructions. NOTE: URLSearchParams encodes a space as
 * `+` where encodeURIComponent emits `%20` — both decode to the same value
 * server-side (axum/serde_urlencoded), asserted via round-trip below.
 */
describe('MWG-B3 URLSearchParams conversions in api/client', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    localStorage.clear();
    await clearSession();
  });

  it('suggestArticles encodes the search param', async () => {
    freshSession();
    const fetchMock = stubFetch();
    await suggestArticles('vpn setup');
    expect(lastUrl(fetchMock)).toBe('/api/v1/kb/suggest?search=vpn+setup');
  });

  it('suggestArticles preserves values needing encoding (space/@) vs the old construction', async () => {
    freshSession();
    const fetchMock = stubFetch();
    const input = 'a b@c.com';
    await suggestArticles(input);
    const url = lastUrl(fetchMock);
    expect(url).toBe('/api/v1/kb/suggest?search=a+b%40c.com');
    // Old construction: '/kb/suggest?search=' + encodeURIComponent(query)
    const oldQs = 'search=' + encodeURIComponent(input);
    const newQs = url.split('?')[1];
    expect(new URLSearchParams(newQs).get('search')).toBe(input);
    expect(new URLSearchParams(newQs).get('search')).toBe(new URLSearchParams(oldQs).get('search'));
  });

  it('listTemplates(true) appends ?active_only=1, otherwise bare path', async () => {
    freshSession();
    let fetchMock = stubFetch();
    await listTemplates(true);
    expect(lastUrl(fetchMock)).toBe('/api/v1/templates?active_only=1');

    vi.restoreAllMocks();
    fetchMock = stubFetch();
    await listTemplates();
    expect(lastUrl(fetchMock)).toBe('/api/v1/templates');

    vi.restoreAllMocks();
    fetchMock = stubFetch();
    await listTemplates(false);
    expect(lastUrl(fetchMock)).toBe('/api/v1/templates');
  });

  it('getVelocity passes the range param through', async () => {
    freshSession();
    let fetchMock = stubFetch({});
    await getVelocity('7d');
    expect(lastUrl(fetchMock)).toBe('/api/v1/dashboard/velocity?range=7d');

    vi.restoreAllMocks();
    fetchMock = stubFetch({});
    await getVelocity('30d');
    expect(lastUrl(fetchMock)).toBe('/api/v1/dashboard/velocity?range=30d');
  });

  it('getWarrantyAlerts keeps scope+limit order, limit always present', async () => {
    freshSession();
    let fetchMock = stubFetch();
    await getWarrantyAlerts('expiring');
    expect(lastUrl(fetchMock)).toBe('/api/v1/assets/alerts?scope=expiring&limit=500');

    vi.restoreAllMocks();
    fetchMock = stubFetch();
    await getWarrantyAlerts();
    expect(lastUrl(fetchMock)).toBe('/api/v1/assets/alerts?limit=500');

    vi.restoreAllMocks();
    fetchMock = stubFetch();
    await getWarrantyAlerts('all');
    expect(lastUrl(fetchMock)).toBe('/api/v1/assets/alerts?scope=all&limit=500');
  });

  it('getLicenseAlerts omits scope when unset or "all"', async () => {
    freshSession();
    let fetchMock = stubFetch({});
    await getLicenseAlerts('expired');
    expect(lastUrl(fetchMock)).toBe('/api/v1/licenses/alerts?scope=expired');

    vi.restoreAllMocks();
    fetchMock = stubFetch({});
    await getLicenseAlerts();
    expect(lastUrl(fetchMock)).toBe('/api/v1/licenses/alerts');

    vi.restoreAllMocks();
    fetchMock = stubFetch({});
    await getLicenseAlerts('all');
    expect(lastUrl(fetchMock)).toBe('/api/v1/licenses/alerts');
  });

  it('listOverdueTickets keeps overdue+limit order and default limit 10', async () => {
    freshSession();
    let fetchMock = stubFetch();
    await listOverdueTickets();
    expect(lastUrl(fetchMock)).toBe('/api/v1/tickets?overdue=true&limit=10');

    vi.restoreAllMocks();
    fetchMock = stubFetch();
    await listOverdueTickets(5);
    expect(lastUrl(fetchMock)).toBe('/api/v1/tickets?overdue=true&limit=5');
  });

  it('listLocations omits the query string without search', async () => {
    freshSession();
    const fetchMock = stubFetch();
    await listLocations();
    expect(lastUrl(fetchMock)).toBe('/api/v1/locations');
  });

  it('listLocations preserves encoded values (space/@) vs the old construction', async () => {
    freshSession();
    const fetchMock = stubFetch();
    const input = 'a@b c';
    await listLocations(input);
    const url = lastUrl(fetchMock);
    expect(url).toBe('/api/v1/locations?search=a%40b+c');
    // Old construction: `?search=${encodeURIComponent(search)}`
    const oldQs = `search=${encodeURIComponent(input)}`;
    const newQs = url.split('?')[1];
    expect(new URLSearchParams(newQs).get('search')).toBe(input);
    expect(new URLSearchParams(newQs).get('search')).toBe(new URLSearchParams(oldQs).get('search'));
  });
});
