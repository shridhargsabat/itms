import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MasterToolbar from './MasterToolbar';
import { Button } from './Button';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(cleanup);
// jsdom lacks scrollIntoView; the shared Select calls it on open.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

describe('MasterToolbar', () => {
  it('renders search in a role="search" form, filters and the primary action', () => {
    const onSearch = vi.fn();
    const onFilter = vi.fn();
    const onNew = vi.fn();
    render(
      <MasterToolbar
        search={{ value: '', onChange: onSearch, placeholder: 'Search things…', label: 'Search things' }}
        filters={[
          {
            value: '',
            onChange: onFilter,
            ariaLabel: 'Filter by kind',
            options: [
              { value: '', label: 'All Kinds' },
              { value: 'a', label: 'Kind A' },
            ],
          },
        ]}
        actions={
          <Button type="button" onClick={onNew}>
            New thing
          </Button>
        }
      />,
    );

    const landmark = screen.getByRole('search');
    expect(landmark.tagName).toBe('FORM');
    const box = screen.getByRole('searchbox', { name: /search things/i });
    expect(landmark).toContainElement(box);
    expect(box).toHaveAttribute('placeholder', 'Search things…');
    expect(box).toHaveAttribute('type', 'search');
    expect(box).toHaveAttribute('inputmode', 'search');

    fireEvent.change(box, { target: { value: 'pen' } });
    expect(onSearch).toHaveBeenCalledWith('pen');
    // Submit is a no-op (live filtering) — it must not navigate/reload.
    fireEvent.submit(landmark);

    expect(screen.getByRole('button', { name: /filter by kind/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /new thing/i }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it('wires filter onChange through the shared Select', async () => {
    const onFilter = vi.fn();
    render(
      <MasterToolbar
        filters={[
          {
            value: '',
            onChange: onFilter,
            ariaLabel: 'Filter by kind',
            options: [
              { value: '', label: 'All Kinds' },
              { value: 'a', label: 'Kind A' },
            ],
          },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /filter by kind/i }));
    fireEvent.click(await screen.findByRole('option', { name: /kind a/i }));
    expect(onFilter).toHaveBeenCalledWith('a');
  });

  it('merges className onto the bar and carries the shared master-toolbar class', () => {
    const { container } = render(<MasterToolbar className="mb-4" search={{ value: '', onChange: () => {} }} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.getAttribute('class')).toContain('master-toolbar');
    expect(root.getAttribute('class')).toContain('mb-4');
    expect(root.getAttribute('class')).toContain('glass-card');
  });

  it('renders a leading search icon only when search.icon is set (R27)', () => {
    const { container, rerender } = render(
      <MasterToolbar search={{ value: '', onChange: () => {}, label: 'Search users' }} />,
    );
    expect(container.querySelector('.master-search-icon')).toBeNull();
    rerender(<MasterToolbar search={{ value: '', onChange: () => {}, label: 'Search users', icon: true }} />);
    const icon = container.querySelector('.master-search-icon');
    expect(icon).toBeTruthy();
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    const box = screen.getByRole('searchbox', { name: /search users/i });
    expect(box).toHaveClass('pl-10');
    expect(box.parentElement).toContainElement(icon as SVGElement);
  });

  it('renders with no search/filters/actions (actions-only bar)', () => {
    render(
      <MasterToolbar
        actions={
          <Button type="button">New role</Button>
        }
      />,
    );
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('button', { name: /new role/i })).toBeTruthy();
  });
});
