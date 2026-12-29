import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import DataTable, { type Column } from './DataTable';
import { setMotionMode } from '@/motion/testing';

// jsdom lacks ResizeObserver; DataTable's fill-height effect mounts one.
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

interface Row {
  id: string;
  name: string;
}

const columns: Column<Row>[] = [{ key: 'name', header: 'Name' }];

const rows = (n: number, offset = 0): Row[] =>
  Array.from({ length: n }, (_, i) => ({ id: `r${offset + i}`, name: `Row ${offset + i}` }));

function bodyRows(container: HTMLElement): HTMLElement[] {
  const tbody = container.querySelector('tbody');
  if (!tbody) return [];
  return Array.from(tbody.querySelectorAll(':scope > tr'));
}

beforeEach(() => {
  setMotionMode('full');
});

afterEach(() => {
  cleanup();
  setMotionMode('off');
});

describe('DataTable row motion', () => {
  it('staggers only the first 12 rows via the shared CSS stagger (capped --mo-i)', () => {
    const { container } = render(<DataTable columns={columns} rows={rows(50)} />);
    const body = bodyRows(container);
    expect(body).toHaveLength(50);
    expect(body.filter((r) => r.hasAttribute('data-mo-item'))).toHaveLength(12);
    expect(body.filter((r) => !r.hasAttribute('data-mo-item'))).toHaveLength(38);
    // --mo-i is the capped stagger index: 0,1,...,8,8,8,8 for rows 0..11.
    expect(body[0]!.style.getPropertyValue('--mo-i')).toBe('0');
    expect(body[1]!.style.getPropertyValue('--mo-i')).toBe('1');
    expect(body[8]!.style.getPropertyValue('--mo-i')).toBe('8');
    expect(body[11]!.style.getPropertyValue('--mo-i')).toBe('8');
    expect(body[12]!.style.getPropertyValue('--mo-i')).toBe('');
  });

  it('never starts a row hidden or blurred (M14: no opacity-0, no blur)', () => {
    const { container } = render(<DataTable columns={columns} rows={rows(20)} />);
    for (const row of bodyRows(container)) {
      const style = row.getAttribute('style') ?? '';
      expect(style).not.toContain('opacity');
      expect(style).not.toContain('blur');
      expect((row as HTMLElement).style.opacity).toBe('');
      expect((row as HTMLElement).style.filter).toBe('');
    }
  });

  it('unmounts rows removed by a filter change synchronously (no exit stacking)', () => {
    const { container, rerender } = render(<DataTable columns={columns} rows={rows(3)} />);
    expect(within(container).getByText('Row 2')).toBeInTheDocument();
    rerender(<DataTable columns={columns} rows={rows(1)} />);
    // No AnimatePresence exit: the removed rows are gone in the same tick.
    expect(screen.queryByText('Row 2')).not.toBeInTheDocument();
    expect(within(container).getByText('Row 0')).toBeInTheDocument();
  });

  it('page change never shows more rows than the new page (old page gone instantly)', () => {
    const { container, rerender } = render(
      <DataTable columns={columns} rows={rows(3, 0)} page={1} />,
    );
    rerender(<DataTable columns={columns} rows={rows(2, 3)} page={2} />);
    const body = bodyRows(container);
    expect(body).toHaveLength(2);
    expect(within(container).getByText('Row 3')).toBeInTheDocument();
    expect(screen.queryByText('Row 0')).not.toBeInTheDocument();
    expect(screen.queryByText('Row 2')).not.toBeInTheDocument();
  });

  it('keeps row DOM identity when reordering moves rows across the stagger boundary', () => {
    const thirteen = rows(13);
    const { container, rerender } = render(<DataTable columns={columns} rows={thirteen} />);
    const before = within(container).getByText('Row 11').closest('tr');
    expect(before).not.toBeNull();
    // Rotate right: Row 11 moves from index 11 (staggered) to index 12 (plain).
    const rotated = [thirteen[12], ...thirteen.slice(0, 12)];
    rerender(<DataTable columns={columns} rows={rotated} />);
    const after = within(container).getByText('Row 11').closest('tr');
    expect(after).toBe(before);
  });

  it('clears instantly on empty and re-enters on refill with no stuck rows', () => {
    const { container, rerender } = render(
      <DataTable columns={columns} rows={rows(3)} emptyMessage="Nothing here." />,
    );
    rerender(<DataTable columns={columns} rows={[]} emptyMessage="Nothing here." />);
    expect(within(container).getByText('Nothing here.')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    rerender(<DataTable columns={columns} rows={rows(3)} emptyMessage="Nothing here." />);
    expect(within(container).getByText('Row 2')).toBeInTheDocument();
    expect(container.querySelectorAll('[data-mo-item]')).toHaveLength(3);
  });
});
