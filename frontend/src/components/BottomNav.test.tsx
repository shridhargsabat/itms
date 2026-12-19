import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import BottomNav from './BottomNav';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);
afterEach(() => {
  localStorage.clear();
  document.documentElement.style.scrollPaddingBottom = '';
});

function setUser() {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u1', email: 'a@itms.local', name: 'A User', role: 'ADMIN', department: 'IT' }),
  );
}

describe('BottomNav scroll clearance (UX-45, issue 219)', () => {
  it('sets bottom scroll-padding while mounted so mid-scroll content clears the capsule', () => {
    setUser();
    const { unmount } = render(
      <MemoryRouter initialEntries={['/']}>
        <BottomNav />
      </MemoryRouter>,
    );

    expect(screen.getByRole('navigation')).toBeInTheDocument();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('6rem');

    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe('');
  });
});

describe('BottomNav More sheet dialog (R4-FE-06, issue 314)', () => {
  function renderNav() {
    setUser();
    render(
      <MemoryRouter initialEntries={['/tickets']}>
        <BottomNav />
      </MemoryRouter>,
    );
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
