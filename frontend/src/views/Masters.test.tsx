import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Masters from './Masters';
import * as api from '@/api/client';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

// jsdom lacks ResizeObserver; ScrollX mounts one.
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    getMasters: vi.fn(),
    listUsers: vi.fn(),
    listLocations: vi.fn(),
    listVendors: vi.fn(),
    listTemplates: vi.fn(),
    listClaims: vi.fn(),
  };
});

beforeEach(() => {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-admin', email: 'admin@itms.local', name: 'IT Admin', role: 'ADMIN', department: 'IT' }),
  );
  vi.mocked(api.getMasters).mockResolvedValue({
    department: [],
    asset_category: [],
    ticket_type: [],
    ticket_priority: [],
    ticket_status: [],
  });
  vi.mocked(api.listUsers).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(api.listLocations).mockResolvedValue([]);
  vi.mocked(api.listVendors).mockResolvedValue([]);
  vi.mocked(api.listTemplates).mockResolvedValue([]);
  vi.mocked(api.listClaims).mockResolvedValue([]);
});

function renderMasters() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <Masters />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Masters tabs (task 17)', () => {
  it('masters defaults to the first tab and never clips tab labels', async () => {
    renderMasters();
    expect(await screen.findByRole('tab', { selected: true })).toHaveTextContent('Users');
    expect(screen.queryByText(/statuse\.\.\./i)).not.toBeInTheDocument();
  });
});

describe('Masters M9 search landmarks', () => {
  it('wraps the users search box in a search landmark; submit keeps the filter', async () => {
    renderMasters();
    const box = (await screen.findByRole('searchbox', { name: /search users/i })) as HTMLInputElement;
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
    fireEvent.change(box, { target: { value: 'priya' } });
    fireEvent.submit(landmark);
    expect(box.value).toBe('priya');
  });

  it('wraps the locations search box in a search landmark; submit keeps the filter', async () => {
    renderMasters();
    fireEvent.click(screen.getByRole('tab', { name: /locations/i }));
    const box = (await screen.findByRole('searchbox', { name: /search locations/i })) as HTMLInputElement;
    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    expect(landmark).toContainElement(box);
    fireEvent.change(box, { target: { value: 'hq' } });
    fireEvent.submit(landmark);
    expect(box.value).toBe('hq');
  });
});

describe('Masters tab load failures (#276)', () => {
  it('Users tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listUsers).mockRejectedValueOnce(new Error('users unavailable'));
    renderMasters();
    expect(await screen.findByText(/couldn't load users/i)).toBeInTheDocument();
    expect(screen.getByText(/users unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load users/i)).not.toBeInTheDocument();
    });
  });

  it('lookup tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.getMasters).mockRejectedValueOnce(new Error('masters unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /departments/i }));
    expect(await screen.findByText(/couldn't load options/i)).toBeInTheDocument();
    expect(screen.getByText(/masters unavailable/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load options/i)).not.toBeInTheDocument();
    });
  });

  it('Vendors tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listVendors).mockRejectedValueOnce(new Error('vendors unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /vendors/i }));
    expect(await screen.findByText(/couldn't load vendors/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load vendors/i)).not.toBeInTheDocument();
    });
  });

  it('Locations tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listLocations).mockRejectedValueOnce(new Error('locations unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /locations/i }));
    expect(await screen.findByText(/couldn't load locations/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load locations/i)).not.toBeInTheDocument();
    });
  });

  it('Templates tab failure renders an error panel with Retry, and Retry recovers', async () => {
    vi.mocked(api.listTemplates).mockRejectedValueOnce(new Error('templates unavailable'));
    renderMasters();
    fireEvent.click(await screen.findByRole('tab', { name: /ticket templates/i }));
    expect(await screen.findByText(/couldn't load templates/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    await waitFor(() => {
      expect(screen.queryByText(/couldn't load templates/i)).not.toBeInTheDocument();
    });
  });
});
