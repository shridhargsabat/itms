import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpusPagination } from './ui';

afterEach(() => cleanup());

// The shared Select can reach for scrollIntoView when its menu opens.
window.HTMLElement.prototype.scrollIntoView = vi.fn();

describe('OpusPagination (audit #23: the one shared pagination bar)', () => {
  it('renders nothing on a single page (or no pages at all)', () => {
    const { container } = render(
      <OpusPagination page={1} totalPages={1} onPageChange={vi.fn()} summary="3 users" />,
    );
    expect(container.querySelector('nav')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    cleanup();
    render(<OpusPagination page={1} totalPages={0} onPageChange={vi.fn()} summary="0 users" />);
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('uses Previous/Next wording everywhere (never the abbreviated "Prev")', () => {
    render(<OpusPagination page={2} totalPages={5} onPageChange={vi.fn()} summary="45 users" />);
    expect(screen.getByRole('button', { name: 'Previous' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Prev' })).toBeNull();
    expect(screen.getByText('Page 2 of 5')).toBeTruthy();
    expect(screen.getByText('45 users')).toBeTruthy();
  });

  it('Previous/Next call onPageChange with the clamped neighbour page', () => {
    const onPageChange = vi.fn();
    render(<OpusPagination page={2} totalPages={5} onPageChange={onPageChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(onPageChange).toHaveBeenCalledWith(3);
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    expect(onPageChange).toHaveBeenCalledWith(1);
  });

  it('disables Previous on the first page and Next on the last', () => {
    render(<OpusPagination page={1} totalPages={3} onPageChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Previous' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Next' })).toHaveProperty('disabled', false);
    cleanup();
    render(<OpusPagination page={3} totalPages={3} onPageChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Previous' })).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: 'Next' })).toHaveProperty('disabled', true);
  });

  it('renders the page-size Select only when pageSize props are given', () => {
    render(<OpusPagination page={1} totalPages={4} onPageChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Rows per page' })).toBeNull();
    cleanup();
    const onPageSizeChange = vi.fn();
    render(
      <OpusPagination
        page={1}
        totalPages={4}
        onPageChange={vi.fn()}
        pageSize={20}
        onPageSizeChange={onPageSizeChange}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Rows per page' }));
    fireEvent.click(screen.getByRole('option', { name: '50 per page' }));
    expect(onPageSizeChange).toHaveBeenCalledWith(50);
  });
});
