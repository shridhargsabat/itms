import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useSearchParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusKnowledgeBase from './OpusKnowledgeBase';
import type { KbArticle } from '@/api/types';
import { setMotionMode } from '@/motion/testing';

afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); setMotionMode('off'); });
if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const h = vi.hoisted(() => ({
  listKbArticles: vi.fn(), getKbArticle: vi.fn(), listCanned: vi.fn(), getRoles: vi.fn(),
  createKbArticle: vi.fn(), updateKbArticle: vi.fn(), createCanned: vi.fn(),
  deleteKbArticle: vi.fn(), deleteCanned: vi.fn(), aiTextAssist: vi.fn(),
}));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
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
function setRole(role: string) {
  localStorage.setItem('itms_user', JSON.stringify({ id: 'u1', email: 'a@x.com', name: 'A', role, department: 'IT' }));
}
function renderKb(entry = '/kb') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <LocationProbe />
        <OpusKnowledgeBase />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  setRole('ADMIN');
  h.getRoles.mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
    { code: 'AGENT', name: 'IT Support Engineer', description: '', tier: 'staff', is_system: true, active: true, user_count: 1 },
    { code: 'EMPLOYEE', name: 'Employee', description: '', tier: 'requester', is_system: true, active: true, user_count: 1 },
  ]);
  h.listKbArticles.mockResolvedValue({ items: [ON_PAGE], total: 1 });
  h.listCanned.mockResolvedValue([]);
  h.getKbArticle.mockResolvedValue(OFF_PAGE);
  h.createKbArticle.mockResolvedValue(ON_PAGE);
  h.updateKbArticle.mockResolvedValue(ON_PAGE);
  h.createCanned.mockResolvedValue(undefined);
  h.deleteKbArticle.mockResolvedValue(undefined);
  h.deleteCanned.mockResolvedValue(undefined);
});

describe('OpusKnowledgeBase articles', () => {
  it('renders articles and opens the reader drawer on card Enter', async () => {
    renderKb();
    const title = await screen.findByText('VPN reset steps');
    const card = title.closest('article') as HTMLElement;
    fireEvent.keyDown(card, { key: 'Enter' });
    const drawer = await screen.findByRole('dialog', { name: 'VPN reset steps' });
    expect(within(drawer).getByText('Solution body')).toBeTruthy();
    expect(within(drawer).getByText(/IT Admin/)).toBeTruthy();
  });

  it('keyboard guard: Enter on the inner Edit button edits, never opens the reader', async () => {
    renderKb();
    await screen.findByText('VPN reset steps');
    const editBtn = screen.getByRole('button', { name: 'Edit VPN reset steps' });
    fireEvent.keyDown(editBtn, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: 'VPN reset steps' })).toBeNull();
    fireEvent.click(editBtn);
    expect(await screen.findByRole('dialog', { name: 'Edit article' })).toBeTruthy();
  });

  it('debounces search ~300ms into the URL param (functional, preserving ?open=)', async () => {
    renderKb('/kb?open=kb-1');
    await screen.findByText('VPN reset steps');
    fireEvent.change(screen.getByLabelText('Search articles'), { target: { value: 'vpn' } });
    await waitFor(
      () => expect(h.listKbArticles.mock.calls.some((c) => c[0]?.search === 'vpn')).toBe(true),
      { timeout: 3000 },
    );
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('search=vpn'));
    expect(screen.getByTestId('location-search')).toHaveTextContent('open=kb-1');
  });

  it('type filter chip refetches with that ticket_type', async () => {
    renderKb();
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: 'Service Request', pressed: false }));
    await waitFor(() =>
      expect(h.listKbArticles.mock.calls.some((c) => c[0]?.ticket_type === 'SERVICE_REQUEST')).toBe(true));
  });

  it('creates an article through the OpusModal with the glass payload', async () => {
    renderKb();
    fireEvent.click(await screen.findByRole('button', { name: /New article/ }));
    await screen.findByRole('dialog', { name: 'New article' });
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Proxy fix' } });
    fireEvent.change(screen.getByLabelText(/Solution/), { target: { value: 'Restart the proxy service.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create article' }));
    await waitFor(() => expect(h.createKbArticle).toHaveBeenCalled());
    expect(h.createKbArticle.mock.calls[0][0]).toEqual({ title: 'Proxy fix', body: 'Restart the proxy service.', ticket_type: 'INCIDENT' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New article' })).toBeNull());
  });

  it('empty submit shows inline validation, no API call', async () => {
    renderKb();
    fireEvent.click(await screen.findByRole('button', { name: /New article/ }));
    await screen.findByRole('dialog', { name: 'New article' });
    fireEvent.click(screen.getByRole('button', { name: 'Create article' }));
    expect(await screen.findByText('Title is required')).toBeTruthy();
    expect(screen.getByText('Solution is required')).toBeTruthy();
    expect(h.createKbArticle).not.toHaveBeenCalled();
  });

  it('a failed update surfaces the error in the modal and keeps it open', async () => {
    h.updateKbArticle.mockRejectedValue(new Error('HTTP 404: article not found'));
    renderKb();
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: 'Edit VPN reset steps' }));
    await screen.findByRole('dialog', { name: 'Edit article' });
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'VPN reset steps v2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('HTTP 404: article not found');
    expect(screen.getByRole('dialog', { name: 'Edit article' })).toBeTruthy();
  });

  it('pending create freezes inputs and blocks Escape/scrim dismissal', async () => {
    h.createKbArticle.mockReturnValue(new Promise(() => {}));
    renderKb();
    fireEvent.click(await screen.findByRole('button', { name: /New article/ }));
    await screen.findByRole('dialog', { name: 'New article' });
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText(/Solution/), { target: { value: 'Y' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create article' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy());
    expect(screen.getByLabelText(/Title/)).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(document.querySelector('.op-modal-scrim') as HTMLElement);
    expect(screen.getByRole('dialog', { name: 'New article' })).toBeTruthy();
  });

  it('off-page ?open= article opens from the deep link', async () => {
    renderKb('/kb?open=kb-99');
    expect(await screen.findByRole('region', { name: 'Article: Legacy printer fix' })).toBeTruthy();
    expect(h.getKbArticle.mock.calls[0][0]).toBe('kb-99');
  });

  it('delete needs the two-step confirm and clears ?open= for the off-page article', async () => {
    renderKb('/kb?open=kb-99');
    const region = await screen.findByRole('region', { name: 'Article: Legacy printer fix' });
    fireEvent.click(within(region).getByRole('button', { name: 'Delete Legacy printer fix' }));
    expect(h.deleteKbArticle).not.toHaveBeenCalled();
    fireEvent.click(within(region).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(h.deleteKbArticle).toHaveBeenCalledWith('kb-99'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Article: Legacy printer fix' })).toBeNull());
    await waitFor(() => expect(screen.getByTestId('location-search')).not.toHaveTextContent('open'));
    expect(h.getKbArticle.mock.calls.length).toBe(1);
    expect(screen.getByText('VPN reset steps')).toBeTruthy();
  });

  it('a rejected delete shows an inline alert above the list (not swallowed)', async () => {
    h.deleteKbArticle.mockRejectedValue(new Error('HTTP 500: delete failed'));
    renderKb();
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: 'Delete VPN reset steps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('HTTP 500: delete failed');
    expect(alert.textContent).toContain('The article is unchanged.');
  });

  it('a delete failed from the reader drawer shows the alert inside the drawer', async () => {
    h.deleteKbArticle.mockRejectedValue(new Error('HTTP 500: drawer delete failed'));
    renderKb();
    const title = await screen.findByText('VPN reset steps');
    fireEvent.keyDown(title.closest('article') as HTMLElement, { key: 'Enter' });
    const drawer = await screen.findByRole('dialog', { name: 'VPN reset steps' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Delete VPN reset steps' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Confirm' }));
    const alert = await within(drawer).findByRole('alert');
    expect(alert.textContent).toContain('HTTP 500: drawer delete failed');
    expect(drawer.contains(alert)).toBe(true);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('drawer open leaves exactly one Confirm/No set and freezes buttons while delete is pending', async () => {
    h.deleteKbArticle.mockReturnValue(new Promise(() => {}));
    renderKb();
    const title = await screen.findByText('VPN reset steps');
    fireEvent.keyDown(title.closest('article') as HTMLElement, { key: 'Enter' });
    const drawer = await screen.findByRole('dialog', { name: 'VPN reset steps' });
    fireEvent.click(within(drawer).getByRole('button', { name: 'Delete VPN reset steps' }));
    expect(screen.getAllByRole('button', { name: 'Confirm' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'No' })).toHaveLength(1);
    fireEvent.click(within(drawer).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(within(drawer).getByRole('button', { name: 'Deleting…' })).toBeTruthy());
    expect(within(drawer).getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    expect(within(drawer).getByRole('button', { name: 'No' })).toBeDisabled();
    expect(within(drawer).getByRole('button', { name: /Edit article/ })).toBeDisabled();
    expect(screen.queryAllByRole('button', { name: 'Confirm' })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'No' })).toHaveLength(1);
  });

  it('card delete pending freezes No/Confirm and other cards\' Edit/Delete icons', async () => {
    const OTHER = article({ id: 'kb-2', title: 'Other article' });
    h.listKbArticles.mockResolvedValue({ items: [ON_PAGE, OTHER], total: 2 });
    h.deleteKbArticle.mockReturnValue(new Promise(() => {}));
    renderKb();
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: 'Delete VPN reset steps' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Deleting…' })).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'No' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Edit Other article' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete Other article' })).toBeDisabled();
  });

  it('empty state (with Clear filters when filtered) and error+Retry states', async () => {
    h.listKbArticles.mockResolvedValueOnce({ items: [], total: 0 });
    renderKb('/kb?search=vpn');
    expect(await screen.findByText('No articles yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy();

    cleanup();
    h.listKbArticles.mockRejectedValueOnce(new Error('boom-kb'));
    renderKb();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-kb');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('VPN reset steps')).toBeTruthy();
  });
});

describe('OpusKnowledgeBase canned responses', () => {
  it('creates a canned response through the modal', async () => {
    renderKb();
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: /Canned responses/ }));
    expect(await screen.findByText('No canned responses yet')).toBeTruthy();
    fireEvent.click((await screen.findAllByRole('button', { name: /New canned response/ }))[0]);
    await screen.findByRole('dialog', { name: 'New canned response' });
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: 'Password reset steps' } });
    fireEvent.change(screen.getByLabelText(/^Body/), { target: { value: 'Use the self-service portal.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(h.createCanned).toHaveBeenCalled());
    expect(h.createCanned.mock.calls[0][0]).toEqual({ title: 'Password reset steps', body: 'Use the self-service portal.' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New canned response' })).toBeNull());
  });

  it('writing assistant on the canned body requests kb_body and applies into the template body', async () => {
    h.aiTextAssist.mockResolvedValue({ suggestion: 'Use the self-service portal to reset your password.', mode: 'proofread', model: 'mimo-v2.5' });
    renderKb();
    await screen.findByText('VPN reset steps');
    fireEvent.click(screen.getByRole('button', { name: /Canned responses/ }));
    expect(await screen.findByText('No canned responses yet')).toBeTruthy();
    fireEvent.click((await screen.findAllByRole('button', { name: /New canned response/ }))[0]);
    const dialog = await screen.findByRole('dialog', { name: 'New canned response' });
    const body = within(dialog).getByLabelText(/^Body/) as HTMLTextAreaElement;
    fireEvent.change(body, { target: { value: 'use self-servise portal to reset pasword' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Improve writing' }));
    await waitFor(() => expect(h.aiTextAssist).toHaveBeenCalled());
    expect(h.aiTextAssist.mock.calls[0][0]).toEqual({
      mode: 'proofread',
      text: 'use self-servise portal to reset pasword',
      field: 'kb_body',
    });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Use suggestion' }));
    await waitFor(() => expect(body).toHaveValue('Use the self-service portal to reset your password.'));
  });

  it('shows a role=status loading skeleton while canned responses load', async () => {
    h.listCanned.mockReturnValue(new Promise(() => {}));
    const { container } = renderKb();
    fireEvent.click(await screen.findByRole('button', { name: /Canned responses/ }));
    await waitFor(() => {
      expect(container.querySelector('[role="status"][aria-label="Loading canned responses"]')).not.toBeNull();
    });
    expect(screen.queryByText('No canned responses yet')).toBeNull();
  });
});

describe('OpusKnowledgeBase (employee gate)', () => {
  beforeEach(() => setRole('EMPLOYEE'));
  it('hides create/edit/delete and the canned tab for employees', async () => {
    renderKb();
    expect(await screen.findByText('VPN reset steps')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /New article/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit VPN reset steps' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete VPN reset steps' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Canned responses/ })).toBeNull();
  });
});

describe('OpusKnowledgeBase motion adoption (C10)', () => {
  it('C10: full mode cascades only the first 12 cards, hero reveals, tab pill tracks the Choice', async () => {
    setMotionMode('full');
    const many = Array.from({ length: 15 }, (_, i) =>
      article({ id: `kb-m${i}`, title: `Bulk article ${i}` }),
    );
    h.listKbArticles.mockResolvedValue({ items: many, total: 15 });
    renderKb();
    expect(await screen.findByText('Bulk article 0')).toBeTruthy();
    const cards = document.querySelectorAll('.op-kb-cards article');
    expect(cards).toHaveLength(15);
    cards.forEach((c, i) => {
      if (i < 12) expect(c).toHaveAttribute('data-mo-item');
      else expect(c).not.toHaveAttribute('data-mo-item');
    });
    expect(document.querySelector('[data-mo-reveal].op-kb-hero')).not.toBeNull();
    const tabs = screen.getByRole('group', { name: 'Knowledge base views' });
    expect(tabs.querySelectorAll('[data-mo-indicator]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Articles' })).toHaveAttribute('data-mo-key', 'articles');
    expect(screen.getByRole('button', { name: 'Canned responses' })).toHaveAttribute('data-mo-key', 'canned');
  });

  it('C10: reduced mode renders cards + reader drawer content with no entrances', async () => {
    setMotionMode('reduced');
    renderKb();
    const title = await screen.findByText('VPN reset steps');
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    document
      .querySelectorAll('[data-mo-reveal]')
      .forEach((el) => expect(el).toHaveAttribute('data-mo-state', 'static'));
    const card = title.closest('article')!;
    fireEvent.keyDown(card, { key: 'Enter' });
    const dialog = await screen.findByRole('dialog', { name: 'VPN reset steps' });
    expect(dialog).toHaveClass('mo-drawer');
    expect(within(dialog).getByText('Solution body')).toBeTruthy();
    expect(dialog.querySelectorAll('[data-mo-item]')).toHaveLength(0);
  });
});
