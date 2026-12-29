import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BottomNav from './BottomNav';
import { flushGhosts, setMotionMode } from '@/motion/testing';

const { mockRoles } = vi.hoisted(() => ({ mockRoles: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getRoles: (...a: unknown[]) => mockRoles(...a) };
});

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  document.documentElement.style.scrollPaddingBottom = '';
});

function setUser(role = 'ADMIN') {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u1', email: 'a@itms.local', name: 'A User', role, department: 'IT' }),
  );
}

function renderBottomNav(entry = '/') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[entry]}>
        <BottomNav />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockRoles.mockResolvedValue([
    { code: 'ADMIN', name: 'Administrator', description: '', tier: 'admin', is_system: true, active: true, user_count: 1 },
  ]);
});

describe('BottomNav scroll clearance (UX-45, issue 219)', () => {
  it('sets bottom scroll-padding while mounted so mid-scroll content clears the capsule', () => {
    setUser();
    const { unmount } = renderBottomNav('/');

    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('6rem');

    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
  });
});

describe('BottomNav More sheet dialog (R4-FE-06, issue 314)', () => {
  function renderNav() {
    setUser();
    renderBottomNav('/tickets');
    return screen.getByRole('button', { name: 'More sections' }) as HTMLElement;
  }

  it('opens as a labelled modal dialog and moves focus into the sheet', () => {
    const more = renderNav();
    fireEvent.click(more);

    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('traps Tab inside the sheet', () => {
    const more = renderNav();
    fireEvent.click(more);
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    const links = within(dialog).getAllByRole('link');
    expect(links.length).toBeGreaterThan(1);
    const first = links[0];
    const last = links[links.length - 1];

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    first.focus();
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('Escape closes the sheet and returns focus to the More trigger', () => {
    const more = renderNav();
    fireEvent.click(more);
    expect(screen.getByRole('dialog', { name: 'All sections' })).toBeInTheDocument();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'All sections' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(more);
  });

  it('still closes on scrim click and returns focus to the More trigger', () => {
    const more = renderNav();
    fireEvent.click(more);
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    const scrim = dialog.parentElement?.querySelector('.backdrop-blur-sm') as HTMLElement;
    expect(scrim).not.toBeNull();
    fireEvent.click(scrim);
    expect(screen.queryByRole('dialog', { name: 'All sections' })).not.toBeInTheDocument();
    // R4 review (#314): the focused sheet link unmounted on close — focus
    // must land back on More, not fall to <body>.
    expect(document.activeElement).toBe(more);
  });
});

// #277 prod path: BottomNav must fetch roles itself (shared ['roles'] key)
// or a custom staff-tier role never sees Audit Log in the More sheet.
describe('BottomNav Audit Log nav wiring (#277)', () => {
  it('shows Audit Log in the More sheet to a custom staff-tier role', async () => {
    setUser('OPS_LEAD');
    mockRoles.mockResolvedValue([
      { code: 'OPS_LEAD', name: 'Ops Lead', description: '', tier: 'staff', is_system: false, active: true, user_count: 1 },
    ]);
    renderBottomNav('/tickets');
    fireEvent.click(await screen.findByRole('button', { name: 'More sections' }));
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    const audit = await within(dialog).findByRole('link', { name: /Audit Log/ });
    expect(audit.getAttribute('href')).toBe('/audit');
  });

  it('hides Audit Log when getRoles returns only a requester-tier role', async () => {
    setUser('HELPDESK');
    mockRoles.mockResolvedValue([
      { code: 'HELPDESK', name: 'Helpdesk', description: '', tier: 'requester', is_system: false, active: true, user_count: 1 },
    ]);
    renderBottomNav('/tickets');
    // Wait for the roles query to settle (More button always renders here),
    // then open the sheet and confirm Audit Log is absent rather than racing it.
    const more = await screen.findByRole('button', { name: 'More sections' });
    await vi.waitFor(() => expect(mockRoles).toHaveBeenCalled());
    fireEvent.click(more);
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    expect(within(dialog).queryByRole('link', { name: /Audit Log/ })).toBeNull();
  });
});

describe('BottomNav More sheet motion (C13)', () => {
  afterEach(() => {
    flushGhosts();
    setMotionMode('off');
    vi.useRealTimers();
  });

  const flushMicro = () => act(async () => {});

  it('full mode: mo-sheet/mo-scrim entrance, inert ghost on close, focus back on trigger, ghost gone within 1s', async () => {
    setMotionMode('full');
    setUser();
    renderBottomNav('/tickets');
    const more = await screen.findByRole('button', { name: 'More sections' });
    await vi.waitFor(() => expect(mockRoles).toHaveBeenCalled());
    more.focus();
    fireEvent.click(more);
    await flushMicro();
    const dialog = screen.getByRole('dialog', { name: 'All sections' });
    expect(dialog.className).toContain('mo-sheet');
    expect(document.querySelector('.mo-scrim')).not.toBeNull();
    // Fake timers only around the close: the ghost guarantee timer must be
    // fake-controlled, but earlier async finds need real timers.
    vi.useFakeTimers();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'All sections' })).toBeNull();
    expect(document.querySelector('.mo-ghost')).not.toBeNull();
    // Exactly one ghost, carrying exactly one scrim copy: the wrap ghost
    // already contains the scrim, so a standalone scrim ghost would
    // double-composite it (gate t_c0223b17 finding). useExitGhost strips
    // the mo-scrim entrance class from clones, so count scrim copies by
    // their surviving backdrop-blur-sm class (root or descendant).
    expect(document.querySelectorAll('.mo-ghost')).toHaveLength(1);
    expect(
      document.querySelectorAll('.mo-ghost.backdrop-blur-sm, .mo-ghost .backdrop-blur-sm'),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(more);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(document.querySelector('.mo-ghost')).toBeNull();
  });

  it('reduced mode: sheet at final state, no ghost on close', async () => {
    setMotionMode('reduced');
    setUser();
    renderBottomNav('/tickets');
    const more = await screen.findByRole('button', { name: 'More sections' });
    await vi.waitFor(() => expect(mockRoles).toHaveBeenCalled());
    fireEvent.click(more);
    const dialog = await screen.findByRole('dialog', { name: 'All sections' });
    expect(dialog.className).toContain('mo-sheet');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'All sections' })).toBeNull();
    expect(document.querySelectorAll('.mo-ghost')).toHaveLength(0);
    expect(
      document.querySelectorAll('.mo-ghost.backdrop-blur-sm, .mo-ghost .backdrop-blur-sm'),
    ).toHaveLength(0);
  });
});
