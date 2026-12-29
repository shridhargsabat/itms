import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import NewTicketForm from './NewTicketForm';
import { setMotionMode } from '@/motion/testing';
import { aiTextAssist, createTicket, listAssets, listTemplates, listUsers, suggestArticles } from '@/api/client';
import type { TicketTemplate, UserRecord } from '@/api/types';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  setMotionMode('off');
  delete (window as unknown as Record<string, unknown>).matchMedia;
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    createTicket: vi.fn(),
    aiTextAssist: vi.fn(),
    listAssets: vi.fn(),
    listTemplates: vi.fn(),
    listUsers: vi.fn(),
    suggestArticles: vi.fn(),
  };
});

// jsdom lacks Element.scrollIntoView (Select.toggle calls it on open).
window.HTMLElement.prototype.scrollIntoView = vi.fn();

function queryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function setUser(role: string, id = 'u-self') {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id, email: 't@itms.local', name: 'T User', role, department: 'IT' }),
  );
}

function user(over: Partial<UserRecord> & Pick<UserRecord, 'id' | 'name'>): UserRecord {
  return {
    email: `${over.id}@itms.local`,
    role: 'EMPLOYEE',
    department: 'IT',
    active: true,
    created_at: '2026-11-20T10:00:00Z',
    ...over,
  };
}

beforeEach(() => {
  vi.mocked(listAssets).mockResolvedValue({ items: [], total: 0 });
  vi.mocked(listTemplates).mockResolvedValue([]);
  vi.mocked(suggestArticles).mockResolvedValue([]);
});

function renderForm() {
  render(
    <QueryClientProvider client={queryClient()}>
      <MemoryRouter initialEntries={['/']}>
        <NewTicketForm onDone={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('NewTicketForm requester picker offers only active users (CT-03, issue 157)', () => {
  it('excludes inactive users the backend would 422', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({
      items: [user({ id: 'u-active', name: 'Active Ana' }), user({ id: 'u-inactive', name: 'Inactive Ian', active: false })],
      total: 2,
    });
    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Requester' }));

    expect(await screen.findByRole('option', { name: /Active Ana/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Inactive Ian/ })).not.toBeInTheDocument();
  });

  it('hides the (You) fallback when the page knows self as inactive', async () => {
    setUser('ADMIN', 'u-self');
    vi.mocked(listUsers).mockResolvedValue({
      items: [
        user({ id: 'u-self', name: 'T User', active: false }),
        user({ id: 'u-active', name: 'Active Ana' }),
      ],
      total: 2,
    });
    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Requester' }));

    expect(await screen.findByRole('option', { name: /Active Ana/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /\(You\)/ })).not.toBeInTheDocument();
  });

  it('keeps the (You) fallback when self is missing from the page', async () => {
    setUser('ADMIN', 'u-self');
    vi.mocked(listUsers).mockResolvedValue({
      items: [user({ id: 'u-active', name: 'Active Ana' })],
      total: 1,
    });
    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Requester' }));

    expect(await screen.findByRole('option', { name: /T User \(You\)/ })).toBeInTheDocument();
  });
});

describe('NewTicketForm label associations (UX-02, issue 176)', () => {
  it('associates the Title label with its input via id/htmlFor', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    renderForm();

    const title = await screen.findByLabelText(/title/i);
    expect(title).toHaveAttribute('id', 'new-ticket-title');
    expect(title).toHaveAttribute('placeholder', "What's the issue?");
  });

  it('associates the Description label with its textarea via id/htmlFor', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    renderForm();

    const desc = await screen.findByLabelText(/description/i);
    expect(desc.tagName).toBe('TEXTAREA');
    expect(desc).toHaveAttribute('id', 'new-ticket-description');
  });

  it('passes ids to the Type/Priority/Requester/Asset pickers matching their labels', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    renderForm();

    await screen.findByRole('button', { name: 'Create Ticket' });
    const pairs = [
      ['Type', 'new-ticket-type'],
      ['Priority', 'new-ticket-priority'],
      ['Requester', 'new-ticket-requester'],
      ['Linked Asset', 'new-ticket-asset'],
    ] as const;
    for (const [text, id] of pairs) {
      const label = screen.getByText(text);
      expect(label.tagName).toBe('LABEL');
      expect(label).toHaveAttribute('for', id);
      // The Select trigger carries the id the label points at.
      expect(document.getElementById(id)?.tagName).toBe('BUTTON');
    }
  });

  it('associates the template picker label via id passthrough', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    const tpl: TicketTemplate = {
      id: 'tpl-1',
      name: 'VPN fix',
      ticket_type: 'INCIDENT',
      priority: 'HIGH',
      description: 'Template-provided steps',
      active: true,
      created_by: null,
      updated_by: null,
      created_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    };
    vi.mocked(listTemplates).mockResolvedValue([tpl]);
    renderForm();

    const trigger = await screen.findByRole('button', { name: 'Choose a template' });
    expect(trigger).toHaveAttribute('id', 'new-ticket-template');
    expect(screen.getByText('Start from a template')).toHaveAttribute('for', 'new-ticket-template');
  });
});

describe('NewTicketForm title validation (UX-03, issue 177)', () => {
  it('disables native validation (noValidate) so errors surface through the FieldError live region', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    renderForm();

    const submit = await screen.findByRole('button', { name: 'Create Ticket' });
    expect(submit.closest('form')).toHaveAttribute('novalidate');
  });

  it('validates the trimmed title on blur with the same announced error as submit', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    renderForm();

    const title = (await screen.findByLabelText(/title/i)) as HTMLInputElement;
    // Empty blur → announced alert wired via errProps.
    fireEvent.blur(title);
    const emptyAlert = await screen.findByRole('alert');
    expect(emptyAlert).toHaveTextContent('Title is required.');
    expect(emptyAlert).toHaveAttribute('id', 'new-ticket-title-error');
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(title).toHaveAttribute('aria-describedby', 'new-ticket-title-error');
    const emptyHtml = emptyAlert.outerHTML;
    // Fix, then whitespace-only blur → identical styled announced error.
    fireEvent.change(title, { target: { value: 'A real title' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.change(title, { target: { value: '   ' } });
    fireEvent.blur(title);
    const wsAlert = await screen.findByRole('alert');
    expect(wsAlert.outerHTML).toBe(emptyHtml);
    expect(createTicket).not.toHaveBeenCalled();
  });

  it('submit with an empty title focuses the title field (focus-first-invalid)', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Create Ticket' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Title is required.');
    expect(document.activeElement).toBe(await screen.findByLabelText(/title/i));
    expect(createTicket).not.toHaveBeenCalled();
  });
});

describe('NewTicketForm searchable pickers (UX-04 core, issue 178)', () => {
  it('enables the searchable filter on the requester and asset pickers only', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [user({ id: 'u-1', name: 'Ana' })], total: 1 });
    renderForm();

    // Requester: searchable.
    fireEvent.click(await screen.findByRole('button', { name: 'Requester' }));
    expect(await screen.findByRole('textbox', { name: 'Filter options' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Filter options' }), { key: 'Escape' });
    // Asset: searchable.
    fireEvent.click(await screen.findByRole('button', { name: 'Linked Asset' }));
    expect(await screen.findByRole('textbox', { name: 'Filter options' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Filter options' }), { key: 'Escape' });
    // Type: short list stays non-searchable.
    fireEvent.click(await screen.findByRole('button', { name: 'Type' }));
    expect(await screen.findByRole('listbox')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Filter options' })).not.toBeInTheDocument();
  });

  it('coarse pointer: Requester and Linked Asset are combobox inputs in the sheet, listbox has no filter input', async () => {
    // iOS Safari never raises the keyboard for an input inside the
    // top-layer popover — on touch the editable field is the trigger
    // itself (normal DOM in the sheet), labelled by the existing <label>.
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes('pointer: coarse'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });
    try {
      setUser('ADMIN');
      vi.mocked(listUsers).mockResolvedValue({ items: [user({ id: 'u-1', name: 'Ana' })], total: 1 });
      renderForm();

      const requester = (await screen.findByRole('combobox', { name: 'Requester' })) as HTMLInputElement;
      expect(requester.id).toBe('new-ticket-requester');
      expect(screen.getByLabelText('Requester')).toBe(requester);
      fireEvent.click(requester);
      const menu = document.body.querySelector('[role="listbox"]') as HTMLElement;
      expect(menu).not.toBeNull();
      expect(menu.querySelector('input')).toBeNull();
      expect(screen.queryByRole('textbox', { name: 'Filter options' })).not.toBeInTheDocument();
      fireEvent.change(requester, { target: { value: 'ana' } });
      expect(await screen.findByRole('option', { name: /Ana/ })).toBeInTheDocument();
      fireEvent.keyDown(requester, { key: 'Escape' });
      expect(document.body.querySelector('[role="listbox"]')).toBeNull();

      const asset = screen.getByRole('combobox', { name: 'Linked Asset' }) as HTMLInputElement;
      expect(asset.id).toBe('new-ticket-asset');
      expect(screen.getByLabelText('Linked Asset')).toBe(asset);
    } finally {
      delete (window as unknown as Record<string, unknown>).matchMedia;
    }
  });

  it('keeps the Showing-X-of-Y truncation notice under the pickers', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [user({ id: 'u-1', name: 'Ana' })], total: 42 });
    renderForm();

    expect(await screen.findByText('Showing 1 active of 42 users')).toBeInTheDocument();
  });
});

describe('NewTicketForm UX minors (issues 187/188/214-216)', () => {
  function tpl(): TicketTemplate {
    return {
      id: 'tpl-1',
      name: 'VPN fix',
      ticket_type: 'INCIDENT',
      priority: 'HIGH',
      description: 'Template-provided steps',
      active: true,
      created_by: null,
      updated_by: null,
      created_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    };
  }

  it('UX-40 (#214): users note counts the active subset against the total', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({
      items: [user({ id: 'u-1', name: 'Ana' }), user({ id: 'u-2', name: 'Ian', active: false })],
      total: 2,
    });
    renderForm();

    // 1 active shown of 2 total — the copy matches the filtered math.
    expect(await screen.findByText('Showing 1 active of 2 users')).toBeInTheDocument();
  });

  it('UX-13b (#187): count notes render at the 12px floor', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [user({ id: 'u-1', name: 'Ana' })], total: 42 });
    vi.mocked(listAssets).mockResolvedValue({ items: [], total: 5 });
    renderForm();

    const usersNote = await screen.findByText('Showing 1 active of 42 users');
    const assetsNote = await screen.findByText('Showing first 0 of 5 assets');
    for (const note of [usersNote, assetsNote]) {
      expect(note.className).toContain('text-xs');
      expect(note.className).not.toContain('text-[11px]');
    }
  });

  it('UX-41 (#215): exactly one self option when self is on the page', async () => {
    setUser('ADMIN', 'u-self');
    vi.mocked(listUsers).mockResolvedValue({
      items: [user({ id: 'u-self', name: 'T User' }), user({ id: 'u-1', name: 'Ana' })],
      total: 2,
    });
    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Requester' }));
    expect(await screen.findAllByRole('option', { name: /T User/ })).toHaveLength(1);
    expect(screen.queryByRole('option', { name: /Current user/ })).not.toBeInTheDocument();
  });

  it('UX-41 (#215): the (You) fallback is the single self option when self is off-page', async () => {
    setUser('ADMIN', 'u-self');
    vi.mocked(listUsers).mockResolvedValue({ items: [user({ id: 'u-1', name: 'Ana' })], total: 1 });
    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Requester' }));
    expect(await screen.findByRole('option', { name: /T User \(You\)/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Current user/ })).not.toBeInTheDocument();
  });

  it('UX-42 (#216): the applied template name stays visible', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(listTemplates).mockResolvedValue([tpl()]);
    renderForm();

    fireEvent.click(await screen.findByRole('button', { name: 'Choose a template' }));
    fireEvent.click(await screen.findByRole('option', { name: /VPN fix/ }));

    // Persistent select value + caption name the applied template.
    expect(await screen.findByText('Applied template: VPN fix')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Choose a template' })).toHaveTextContent('VPN fix');
  });

  it('UX-14b (#188): modal actions reach the 44px target', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    renderForm();

    for (const name of ['Cancel', 'Create Ticket']) {
      expect((await screen.findByRole('button', { name })).className).toContain('min-h-[44px]');
    }
  });
});

describe('NewTicketForm pending dismissal (R4-FE-05, issue 313)', () => {
  it('disables Cancel while create is pending and reports pending to the parent', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    let resolveCreate!: (v: unknown) => void;
    vi.mocked(createTicket).mockReturnValue(
      new Promise((res) => { resolveCreate = res as (v: unknown) => void; }) as unknown as ReturnType<typeof createTicket>,
    );
    const onDone = vi.fn();
    const onNewTicket = vi.fn();
    const onPendingChange = vi.fn();
    render(
      <QueryClientProvider client={queryClient()}>
        <MemoryRouter initialEntries={['/']}>
          <NewTicketForm onDone={onDone} onNewTicket={onNewTicket} onPendingChange={onPendingChange} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByPlaceholderText("What's the issue?"), { target: { value: 'Broken VPN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Ticket' }));

    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(onPendingChange).toHaveBeenCalledWith(true);
    // A Cancel attempt mid-flight must not dismiss (onDone stays uncalled)
    // and fires no navigation hook.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onDone).not.toHaveBeenCalled();
    expect(onNewTicket).not.toHaveBeenCalled();

    resolveCreate({ id: 't-new' });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(onNewTicket).toHaveBeenCalledWith('t-new');
  });

  it('GL-TKT-FE-02 (#343): freezes every field while create is pending so mid-flight edits cannot be discarded', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [user({ id: 'u-1', name: 'Ana' })], total: 1 });
    const tpl: TicketTemplate = {
      id: 'tpl-1',
      name: 'VPN fix',
      ticket_type: 'INCIDENT',
      priority: 'HIGH',
      description: 'Template-provided steps',
      active: true,
      created_by: null,
      updated_by: null,
      created_at: '2026-11-20T00:00:00Z',
      updated_at: '2026-11-20T00:00:00Z',
    };
    vi.mocked(listTemplates).mockResolvedValue([tpl]);
    let resolveCreate!: (v: unknown) => void;
    vi.mocked(createTicket).mockReturnValue(
      new Promise((res) => { resolveCreate = res as (v: unknown) => void; }) as unknown as ReturnType<typeof createTicket>,
    );
    const onDone = vi.fn();
    render(
      <QueryClientProvider client={queryClient()}>
        <MemoryRouter initialEntries={['/']}>
          <NewTicketForm onDone={onDone} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.change(await screen.findByPlaceholderText("What's the issue?"), { target: { value: 'Broken VPN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Ticket' }));

    // Every field is natively disabled while pending (not aria-only).
    expect(await screen.findByLabelText(/title/i)).toBeDisabled();
    expect(screen.getByLabelText(/description/i)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Type' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Priority' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Requester' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Linked Asset' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Choose a template' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Create Ticket' })).toBeDisabled();
    // The mutation snapshot carries the submitted title exactly once.
    expect(vi.mocked(createTicket).mock.calls).toHaveLength(1);
    expect(vi.mocked(createTicket).mock.calls[0][0]).toMatchObject({ title: 'Broken VPN' });

    resolveCreate({ id: 't-new' });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });
});

describe('NewTicketForm picker fetch failures (GL-TKT-FE-03, issue 344)', () => {
  it('shows an inline users error with Retry instead of silently degrading to self-only', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(listUsers).mockRejectedValueOnce(new Error('users boom'));
    renderForm();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load users.");
    expect(alert).toHaveTextContent('users boom');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't load users/)).not.toBeInTheDocument());
    expect(vi.mocked(listUsers)).toHaveBeenCalledTimes(2);
  });

  it('shows an inline assets error with Retry instead of silently degrading to None-only', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(listAssets).mockRejectedValueOnce(new Error('assets boom'));
    renderForm();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load assets.");
    expect(alert).toHaveTextContent('assets boom');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't load assets/)).not.toBeInTheDocument());
    expect(vi.mocked(listAssets)).toHaveBeenCalledTimes(2);
  });

  it('shows an inline templates error with Retry instead of vanishing silently', async () => {
    setUser('ADMIN');
    vi.mocked(listUsers).mockResolvedValue({ items: [], total: 0 });
    vi.mocked(listTemplates).mockRejectedValueOnce(new Error('templates boom'));
    renderForm();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load templates.");
    expect(alert).toHaveTextContent('templates boom');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(/Couldn't load templates/)).not.toBeInTheDocument());
    expect(vi.mocked(listTemplates)).toHaveBeenCalledTimes(2);
  });
});

describe('NewTicketForm AI writing assistant (description)', () => {
  it('renders the Improve writing trigger on the description and applies a suggestion', async () => {
    setUser('EMPLOYEE');
    vi.mocked(aiTextAssist).mockResolvedValue({
      suggestion: 'The printer on the third floor is broken.',
      mode: 'proofread',
      model: 'mimo-v2.5',
    });
    renderForm();

    const description = screen.getByLabelText(/Description/);
    const trigger = await screen.findByRole('button', { name: 'Improve writing' });
    // Empty description: trigger present but disabled until 10+ chars exist.
    expect(trigger).toBeDisabled();

    fireEvent.change(description, { target: { value: 'printer third floor brokn agian' } });
    expect(screen.getByRole('button', { name: 'Improve writing' })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));

    expect(vi.mocked(aiTextAssist).mock.calls[0][0]).toEqual({
      mode: 'proofread',
      text: 'printer third floor brokn agian',
      field: 'ticket_description',
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Use suggestion' }));
    await waitFor(() => expect(description).toHaveValue('The printer on the third floor is broken.'));
  });
});

describe('NewTicketForm motion adoption (C6)', () => {
  it('C6: KB suggestions expand/collapse via the shared Collapsible', async () => {
    setUser('EMPLOYEE');
    vi.mocked(suggestArticles).mockResolvedValue([
      {
        id: 'kb1', ticket_type: 'INCIDENT', title: 'VPN fixes', body: 'Restart it',
        source_ticket_id: null, created_by: null, updated_by: null,
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      },
    ]);
    renderForm();
    const panel = document.querySelector('[data-mo-collapsible]')!;
    expect(panel).not.toBeNull();
    expect(panel).toHaveAttribute('data-open', 'false');

    fireEvent.change(await screen.findByPlaceholderText("What's the issue?"), { target: { value: 'vpn broken again' } });
    const link = await screen.findByRole('link', { name: /VPN fixes/ }, { timeout: 3000 });
    expect(link).toBeInTheDocument();
    expect(panel).toHaveAttribute('data-open', 'true');
  });

  it('C6: submit button morphs to a spinner while the create is pending', async () => {
    setUser('EMPLOYEE');
    let resolveCreate!: (v: unknown) => void;
    vi.mocked(createTicket).mockReturnValue(
      new Promise((res) => { resolveCreate = res as (v: unknown) => void; }) as unknown as ReturnType<typeof createTicket>,
    );
    renderForm();
    fireEvent.change(await screen.findByPlaceholderText("What's the issue?"), { target: { value: 'Broken VPN' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create Ticket' }));

    const submit = await screen.findByRole('button', { name: 'Create Ticket' });
    await waitFor(() => expect(submit).toHaveAttribute('aria-busy', 'true'));
    expect(submit.querySelector('svg.animate-spin')).not.toBeNull();
    expect(submit).toBeDisabled();

    resolveCreate({ id: 't-new' });
    await waitFor(() => expect(vi.mocked(createTicket)).toHaveBeenCalledTimes(1));
  });

  it('C6/F3: KB suggestions still expand via Collapsible in reduced mode', async () => {
    setMotionMode('reduced');
    setUser('EMPLOYEE');
    vi.mocked(suggestArticles).mockResolvedValue([
      {
        id: 'kb1', ticket_type: 'INCIDENT', title: 'VPN fixes', body: 'Restart it',
        source_ticket_id: null, created_by: null, updated_by: null,
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
      },
    ]);
    renderForm();
    expect(document.documentElement.dataset.motion).toBe('reduced');
    const panel = document.querySelector('[data-mo-collapsible]')!;
    expect(panel).not.toBeNull();
    expect(panel).toHaveAttribute('data-open', 'false');

    fireEvent.change(await screen.findByPlaceholderText("What's the issue?"), { target: { value: 'vpn broken again' } });
    const link = await screen.findByRole('link', { name: /VPN fixes/ }, { timeout: 3000 });
    expect(link).toBeInTheDocument();
    expect(panel).toHaveAttribute('data-open', 'true');
    // Form controls stay live in reduced mode (no animation gating).
    expect(screen.getByRole('button', { name: 'Create Ticket' })).not.toBeDisabled();
  });
});
