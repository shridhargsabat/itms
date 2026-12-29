import { cleanup, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
const twentyRows: Row[] = Array.from({ length: 20 }, (_, i) => ({ id: `r${i}`, name: `Row ${i}` }));

afterEach(() => {
  cleanup();
  setMotionMode('off');
  vi.restoreAllMocks();
});

// M12: DataTable no longer reads the motion library's module-cached
// useReducedMotion(). Every mode is driven through the shared
// useMotionMode, so reduced/off/full can be exercised in ONE file and
// switching modes takes effect immediately (no per-file matchMedia stub
// needed to prime a stale cache).
describe('DataTable reduced motion', () => {
  it('renders zero staggered rows when the OS prefers reduced motion... via forced reduced', () => {
    setMotionMode('reduced');
    const { container } = render(<DataTable columns={columns} rows={twentyRows} />);
    expect(container.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-motion-row]')).toHaveLength(0);
    // Content still renders, instantly and fully.
    expect(within(container).getByText('Row 19')).toBeInTheDocument();
  });

  it('renders zero staggered rows in off mode (tests / disabled motion)', () => {
    setMotionMode('off');
    const { container } = render(<DataTable columns={columns} rows={twentyRows} />);
    expect(container.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(within(container).getByText('Row 19')).toBeInTheDocument();
  });

  it('staggers the first 12 rows in full mode — same file, no stale cache', () => {
    setMotionMode('full');
    const { container } = render(<DataTable columns={columns} rows={twentyRows} />);
    expect(container.querySelectorAll('[data-mo-item]')).toHaveLength(12);
  });

  it('OS reduced-motion wins over a forced full mode', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string): MediaQueryList => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      setMotionMode('full');
      const { container } = render(<DataTable columns={columns} rows={twentyRows} />);
      expect(container.querySelectorAll('[data-mo-item]')).toHaveLength(0);
      expect(within(container).getByText('Row 19')).toBeInTheDocument();
    } finally {
      window.matchMedia = original;
    }
  });
});
