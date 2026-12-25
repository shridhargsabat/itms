import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bars, Columns, Donut, Lines } from './charts';

// jsdom lacks ResizeObserver; Lines measures its plot with one.
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    private cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) {
      this.cb = cb;
    }
    observe() {
      this.cb([{ contentRect: { width: 600 } }] as unknown as ResizeObserverEntry[], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Lines', () => {
  const chart = (
    <Lines
      title="Tickets opened and solved per weekday"
      labels={['Dec 1', 'Dec 2', 'Dec 3']}
      series={[
        { name: 'Opened', values: [3, 5, 2] },
        { name: 'Solved', values: [1, 4, 2] },
      ]}
    />
  );

  it('carries an accessible label naming the arrow-key reading', () => {
    render(chart);
    expect(screen.getByRole('img', { name: /tickets opened and solved per weekday/i })).toBeTruthy();
    expect(screen.getByText('Opened')).toBeTruthy();
    expect(screen.getByText('Solved')).toBeTruthy();
  });

  it('moves the crosshair with arrow keys and shows the day values', () => {
    render(chart);
    const plot = screen.getByRole('img', { name: /arrow keys/i });
    const tip = () => plot.querySelector('.op-tip')?.textContent ?? '';
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    // First step lands on the first day: tooltip shows it with both series.
    expect(tip()).toContain('Dec 1');
    expect(tip()).toContain('Opened3');
    expect(tip()).toContain('Solved1');
    fireEvent.keyDown(plot, { key: 'ArrowRight' });
    expect(tip()).toContain('Dec 2');
    expect(tip()).toContain('Opened5');
    // ArrowLeft steps back; extra steps clamp at the ends.
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(tip()).toContain('Dec 1');
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(tip()).toContain('Dec 1');
  });

  it('renders a quiet empty note with no labels instead of dividing by zero', () => {
    render(<Lines title="Empty" labels={[]} series={[{ name: 'Opened', values: [] }]} />);
    expect(screen.getByText('No data yet.')).toBeTruthy();
    expect(screen.queryByRole('img')).toBeNull();
  });
});

describe('Donut', () => {
  it('labels every part and puts the first share in the middle', () => {
    render(
      <Donut
        word="covered"
        parts={[
          { name: 'Covered', value: 3, color: 'var(--op-s1)' },
          { name: 'Ends within 90 days', value: 1, color: 'var(--op-s2)' },
          { name: 'Out of cover', value: 1, color: 'var(--op-s3)' },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: /Covered: 3/ })).toBeTruthy();
    expect(screen.getByRole('img', { name: /Out of cover: 1/ })).toBeTruthy();
    expect(screen.getByText('60%')).toBeTruthy();
    expect(screen.getByText('covered')).toBeTruthy();
  });
});

describe('Columns', () => {
  it('labels each column with its formatted value and note', () => {
    render(
      <Columns
        label="Costs by month"
        format={(n) => `$${n}K`}
        items={[
          { label: 'Dec', value: 3, note: 'Devices $2,000, renewals $1,000' },
          { label: 'Jan', value: 6, note: 'Devices $0, renewals $6,000' },
        ]}
      />,
    );
    expect(screen.getByRole('group', { name: 'Costs by month' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Dec: \$3K\. Devices \$2,000/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Jan: \$6K\. Devices \$0/ })).toBeTruthy();
  });
});

describe('Bars', () => {
  it('fires onClick on clickable rows and renders plain rows otherwise', () => {
    const onClick = vi.fn();
    render(
      <Bars
        rows={[
          { key: 'a', label: 'Ada Agent', value: 4, show: '4', onClick },
          { key: 'i', label: 'Incident', value: 9, show: '9' },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Ada Agent/ }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Incident')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Incident/ })).toBeNull();
  });
});
