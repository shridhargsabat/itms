import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import KnowledgeBase from './KnowledgeBase';
import * as api from '@/api/client';
import type { KbArticle } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    listKbArticles: vi.fn(),
    getKbArticle: vi.fn(),
    listCanned: vi.fn(),
    createKbArticle: vi.fn(),
    updateKbArticle: vi.fn(),
    createCanned: vi.fn(),
    deleteKbArticle: vi.fn(),
    deleteCanned: vi.fn(),
  };
});

function article(over: Partial<KbArticle> & Pick<KbArticle, 'id' | 'title'>): KbArticle {
  return {
    body: 'Solution body',
    ticket_type: 'INCIDENT',
    source_ticket_id: null,
    created_by: null,
    created_by_name: null,
    updated_by: null,
    updated_by_name: 'IT Admin',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    ...over,
  };
}

const ON_PAGE = article({ id: 'kb-1', title: 'VPN reset steps' });
const OFF_PAGE = article({ id: 'kb-99', title: 'Legacy printer fix', body: 'Unstick the tray…' });

function renderKb(entry: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <KnowledgeBase />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-admin', email: 'admin@itms.local', name: 'IT Admin', role: 'ADMIN', department: 'IT' }),
  );
  vi.mocked(api.listKbArticles).mockResolvedValue({ items: [ON_PAGE], total: 25 });
  vi.mocked(api.listCanned).mockResolvedValue([]);
  vi.mocked(api.getKbArticle).mockResolvedValue(OFF_PAGE);
});

describe('KnowledgeBase ?open= deep link (R4-CT-06, #325)', () => {
  it('fetches and highlights an off-page target article', async () => {
    renderKb('/kb?open=kb-99');
    const title = await screen.findByText('Legacy printer fix');
    expect(api.getKbArticle).toHaveBeenCalledWith('kb-99');
    // Highlighted card: same chrome as a list row plus the accent ring.
    const card = title.closest('div.rounded-xl') as HTMLElement;
    expect(card.className).toContain('ring-1');
    expect(card.className).toContain('border-accent');
    // The on-page list still renders alongside it.
    expect(screen.getByText('VPN reset steps')).toBeInTheDocument();
  });

  it('does not fetch when the target is already on the page (single card)', async () => {
    renderKb('/kb?open=kb-1');
    const title = await screen.findByText('VPN reset steps');
    await waitFor(() => expect(screen.getAllByText('VPN reset steps')).toHaveLength(1));
    expect(api.getKbArticle).not.toHaveBeenCalled();
    const card = title.closest('div.rounded-xl') as HTMLElement;
    expect(card.className).toContain('ring-1');
  });

  it('shows a graceful note when the linked article cannot be loaded', async () => {
    vi.mocked(api.getKbArticle).mockRejectedValue(new Error('not found'));
    renderKb('/kb?open=kb-missing');
    expect(await screen.findByText('Linked article could not be loaded.')).toBeInTheDocument();
    expect(screen.getByText('VPN reset steps')).toBeInTheDocument();
  });
});
