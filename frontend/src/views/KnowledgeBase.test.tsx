import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useSearchParams } from 'react-router-dom';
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

function LocationProbe() {
  const [params] = useSearchParams();
  return <span data-testid="location-search">{params.toString()}</span>;
}

function renderKb(entry: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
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

  it('shows the saved title in the highlighted card after editing the off-page article', async () => {
    const updated = article({ id: 'kb-99', title: 'Legacy printer fix updated', body: 'Unstick and reseat…' });
    vi.mocked(api.getKbArticle)
      .mockResolvedValueOnce(OFF_PAGE)
      .mockResolvedValue(updated);
    vi.mocked(api.updateKbArticle).mockResolvedValue(updated);
    renderKb('/kb?open=kb-99');
    const title = await screen.findByText('Legacy printer fix');
    const card = title.closest('div.rounded-xl') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Edit' }));

    const titleInput = document.getElementById('kb-article-title') as HTMLInputElement;
    expect(titleInput).not.toBeNull();
    fireEvent.change(titleInput, { target: { value: 'Legacy printer fix updated' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(api.updateKbArticle).toHaveBeenCalled());
    expect(vi.mocked(api.updateKbArticle).mock.calls[0][0]).toBe('kb-99');
    // The off-page card refetches / updates instead of staying stale.
    expect(await screen.findByText('Legacy printer fix updated')).toBeInTheDocument();
    expect(screen.queryByText('Legacy printer fix')).not.toBeInTheDocument();
    expect(vi.mocked(api.getKbArticle).mock.calls.length).toBeGreaterThan(1);
  });

  it('removes the highlighted card and clears ?open= after deleting the off-page article', async () => {
    vi.mocked(api.deleteKbArticle).mockResolvedValue(undefined);
    renderKb('/kb?open=kb-99');
    const title = await screen.findByText('Legacy printer fix');
    const card = title.closest('div.rounded-xl') as HTMLElement;
    // Card buttons: Edit (text) + the icon-only delete button. R3-FE-11
    // (#261): the trash click arms an inline Confirm — deletion fires only
    // from Confirm, never from the trash click itself.
    const buttons = within(card).getAllByRole('button');
    fireEvent.click(buttons[buttons.length - 1]);
    expect(api.deleteKbArticle).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole('button', { name: /^confirm$/i }));

    await waitFor(() => expect(api.deleteKbArticle).toHaveBeenCalledWith('kb-99'));
    await waitFor(() => expect(screen.queryByText('Legacy printer fix')).not.toBeInTheDocument());
    expect(screen.queryByText('Linked article could not be loaded.')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location-search')).not.toHaveTextContent('open'));
    // No refetch into an error for the just-deleted article.
    expect(vi.mocked(api.getKbArticle).mock.calls.length).toBe(1);
    expect(screen.getByText('VPN reset steps')).toBeInTheDocument();
  });
});

// #259: a failed articles fetch must render error + Retry — never the
// "No articles yet" empty state — and Retry recovers.
describe('KnowledgeBase articles failure (#259)', () => {
  it('shows error + Retry instead of the empty state, and Retry recovers', async () => {
    vi.mocked(api.listKbArticles)
      .mockRejectedValueOnce(new Error('kb unavailable'))
      .mockResolvedValue({ items: [ON_PAGE], total: 1 });
    renderKb('/kb');
    expect(await screen.findByText(/couldn't load articles/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('kb unavailable');
    expect(screen.queryByText(/no articles yet/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('VPN reset steps')).toBeInTheDocument();
    expect(screen.queryByText(/couldn't load articles/i)).not.toBeInTheDocument();
  });

  it('empty success still shows "No articles yet" (distinct from error)', async () => {
    vi.mocked(api.listKbArticles).mockResolvedValue({ items: [], total: 0 });
    renderKb('/kb');
    expect(await screen.findByText(/no articles yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// #259 gate minor: the canned-responses error branch needs its own test —
// a failed listCanned must render error + Retry, never the empty state.
describe('KnowledgeBase canned failure (#259)', () => {
  it('shows canned error + Retry instead of the empty state, and Retry recovers', async () => {
    vi.mocked(api.listCanned)
      .mockRejectedValueOnce(new Error('canned unavailable'))
      .mockResolvedValue([]);
    renderKb('/kb');
    fireEvent.click(await screen.findByRole('button', { name: /canned responses for agents/i }));
    expect(await screen.findByText(/couldn't load canned responses/i)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('canned unavailable');
    expect(screen.queryByText(/no canned responses yet/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText(/no canned responses yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/couldn't load canned responses/i)).not.toBeInTheDocument();
  });

  // #260 (R3-FE-10): while listCanned is in flight the tab must show a
  // loading status, not a blank pane (undefined data hit neither branch).
  it('shows a role=status loading state while canned responses load (#260)', async () => {
    vi.mocked(api.listCanned).mockReturnValue(new Promise(() => {}));
    renderKb('/kb');
    fireEvent.click(await screen.findByRole('button', { name: /canned responses for agents/i }));
    const loading = await screen.findByText(/loading canned responses/i);
    expect(loading.getAttribute('role')).toBe('status');
    expect(screen.queryByText(/no canned responses yet/i)).not.toBeInTheDocument();
  });
});

describe('KnowledgeBase article/canned submit-time validation (R3-FE-36, #293)', () => {
  it('empty article submit shows FieldErrors instead of a silent disabled Save', async () => {
    renderKb('/kb');
    await screen.findByText('VPN reset steps');
    fireEvent.click(await screen.findByRole('button', { name: /^new article$/i }));
    const createBtn = await screen.findByRole('button', { name: 'Create article' });
    expect(createBtn).not.toBeDisabled();
    fireEvent.click(createBtn);
    expect(await screen.findByText('Title is required')).toBeInTheDocument();
    expect(screen.getByText('Solution is required')).toBeInTheDocument();
    expect(api.createKbArticle).not.toHaveBeenCalled();
    expect(document.getElementById('kb-article-title')).toHaveAttribute('aria-invalid', 'true');
    expect(document.getElementById('kb-article-title')).toHaveAttribute('aria-describedby', 'kb-article-title-error');
  });

  it('filled article submit saves trimmed values', async () => {
    vi.mocked(api.createKbArticle).mockResolvedValue(article({ id: 'kb-2', title: 'T' }));
    renderKb('/kb');
    await screen.findByText('VPN reset steps');
    fireEvent.click(await screen.findByRole('button', { name: /^new article$/i }));
    fireEvent.change(document.getElementById('kb-article-title')!, { target: { value: '  New title  ' } });
    fireEvent.change(document.getElementById('kb-article-body')!, { target: { value: '  Steps  ' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Create article' }));
    await waitFor(() => expect(api.createKbArticle).toHaveBeenCalled());
    expect(vi.mocked(api.createKbArticle).mock.calls[0][0]).toMatchObject({ title: 'New title', body: 'Steps' });
  });

  it('empty canned-response submit shows FieldErrors instead of a silent disabled Save', async () => {
    renderKb('/kb');
    await screen.findByText('VPN reset steps');
    // Canned responses live on the canned tab (bottom link on articles tab).
    fireEvent.click(await screen.findByRole('button', { name: /canned responses for agents/i }));
    // Header toggle + empty-state action share the label — click the first.
    const [cannedNew] = await screen.findAllByRole('button', { name: /new canned response/i });
    fireEvent.click(cannedNew);
    const saveBtn = await screen.findByRole('button', { name: /^save$/i });
    expect(saveBtn).not.toBeDisabled();
    fireEvent.click(saveBtn);
    expect(await screen.findByText('Title is required')).toBeInTheDocument();
    expect(screen.getByText('Body is required')).toBeInTheDocument();
    expect(api.createCanned).not.toHaveBeenCalled();
  });
});

// R3-FE-11 (#261): KB deletes require an inline confirm, fire once even on
// a double-clicked Confirm, and surface failures instead of dead-clicking.
describe('KnowledgeBase delete confirm + pending guard + feedback (#261)', () => {
  it('article delete: trash alone does not delete; double-clicked Confirm fires once', async () => {
    let resolveDel!: (v?: void) => void;
    vi.mocked(api.deleteKbArticle).mockReturnValue(new Promise<void>((r) => { resolveDel = r; }));
    renderKb('/kb');
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: /delete vpn reset steps/i }));
    expect(api.deleteKbArticle).not.toHaveBeenCalled();
    const confirm = await screen.findByRole('button', { name: /^confirm$/i });
    fireEvent.click(confirm);
    await waitFor(() => expect(api.deleteKbArticle).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('button', { name: /deleting/i })).toBeDisabled();
    fireEvent.click(confirm);
    expect(api.deleteKbArticle).toHaveBeenCalledTimes(1);
    resolveDel(undefined);
  });

  it('article delete failure renders an alert that can be dismissed', async () => {
    vi.mocked(api.deleteKbArticle).mockRejectedValue(new Error('article is linked from a ticket'));
    renderKb('/kb');
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: /delete vpn reset steps/i }));
    fireEvent.click(await screen.findByRole('button', { name: /^confirm$/i }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/couldn't delete article/i);
    expect(alert).toHaveTextContent('article is linked from a ticket');
    fireEvent.click(within(alert).getByRole('button', { name: /dismiss/i }));
    await waitFor(() => expect(screen.queryByText(/couldn't delete article/i)).not.toBeInTheDocument());
  });

  it('canned delete also requires confirm and fires once', async () => {
    vi.mocked(api.listCanned).mockResolvedValue([
      { id: 'c-1', title: 'Greeting', body: 'Hello there', created_by: null, created_at: '2026-01-01T00:00:00Z' },
    ]);
    vi.mocked(api.deleteCanned).mockResolvedValue(undefined);
    renderKb('/kb');
    await screen.findByText('VPN reset steps');
    fireEvent.click(await screen.findByRole('button', { name: /canned responses for agents/i }));
    await screen.findByText('Greeting');
    fireEvent.click(screen.getByRole('button', { name: /delete canned response greeting/i }));
    expect(api.deleteCanned).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: /^confirm$/i }));
    await waitFor(() => expect(api.deleteCanned).toHaveBeenCalledWith('c-1'));
    expect(api.deleteCanned).toHaveBeenCalledTimes(1);
  });
});
