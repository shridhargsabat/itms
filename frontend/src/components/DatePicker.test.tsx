import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DatePicker, { addDays, addMonths, formatIsoDate, parseIsoDate } from './DatePicker';

afterEach(() => {
  cleanup();
});

// jsdom lacks Element.scrollIntoView (opening the picker calls it on the wrapper).
window.HTMLElement.prototype.scrollIntoView = vi.fn();

function dayBtn(iso: string): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(`[data-date="${iso}"]`);
  if (!el) throw new Error(`day button ${iso} not rendered`);
  return el;
}

function dialog(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[role="dialog"]');
  if (!el) throw new Error('dialog not rendered');
  return el;
}

describe('DatePicker trigger', () => {
  it('shows the placeholder when the value is empty', () => {
    render(<DatePicker value="" onChange={vi.fn()} ariaLabel="Expiry date" />);
    expect(screen.getByRole('button', { name: 'Expiry date' })).toHaveTextContent('Select a date');
  });

  it('shows the formatted date for an ISO value', () => {
    render(<DatePicker value="2026-01-05" onChange={vi.fn()} ariaLabel="Expiry date" />);
    expect(screen.getByRole('button', { name: 'Expiry date' })).toHaveTextContent('5 Jan 2026');
  });

  it('forwards id and aria-label to the trigger button', () => {
    render(<DatePicker id="amc-expiry" aria-label="AMC expiry" value="" onChange={vi.fn()} />);
    const trigger = screen.getByRole('button', { name: 'AMC expiry' });
    expect(trigger).toHaveAttribute('id', 'amc-expiry');
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('disables the trigger when disabled and does not open', () => {
    render(<DatePicker value="" onChange={vi.fn()} ariaLabel="Expiry date" disabled />);
    const trigger = screen.getByRole('button', { name: 'Expiry date' });
    expect(trigger).toBeDisabled();
    fireEvent.click(trigger);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('renders a hidden input carrying name + ISO value for form readers', () => {
    render(<DatePicker name="amc-expiry" value="2026-01-05" onChange={vi.fn()} ariaLabel="Expiry date" />);
    const hidden = document.querySelector<HTMLInputElement>('input[name="amc-expiry"]');
    expect(hidden).not.toBeNull();
    expect(hidden?.type).toBe('hidden');
    expect(hidden?.value).toBe('2026-01-05');
  });
});

describe('DatePicker calendar panel', () => {
  it('opens on the selected month and clicking a day selects it and closes', () => {
    const onChange = vi.fn();
    render(<DatePicker value="2026-01-05" onChange={onChange} ariaLabel="Expiry date" />);
    fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
    expect(dialog()).toBeInTheDocument();
    expect(dialog()).toHaveTextContent('January 2026');
    fireEvent.click(dayBtn('2026-01-12'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('2026-01-12');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('marks the selected day aria-pressed and today aria-current', () => {
    render(<DatePicker value="2026-01-05" onChange={vi.fn()} ariaLabel="Expiry date" />);
    fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
    expect(dayBtn('2026-01-05').getAttribute('aria-pressed')).toBe('true');
    expect(dayBtn('2026-01-06').getAttribute('aria-pressed')).toBe('false');
    const todayIso = formatIsoDate(new Date());
    // Only assert when today happens to be in the visible grid.
    const todayBtn = document.querySelector(`[data-date="${todayIso}"]`);
    if (todayBtn) expect(todayBtn.getAttribute('aria-current')).toBe('date');
  });

  it('renders days outside min/max disabled and ignores clicks on them', () => {
    const onChange = vi.fn();
    render(
      <DatePicker value="2026-01-05" onChange={onChange} ariaLabel="Expiry date" min="2026-01-10" max="2026-01-20" />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
    expect(dayBtn('2026-01-09')).toBeDisabled();
    expect(dayBtn('2026-01-21')).toBeDisabled();
    expect(dayBtn('2026-01-15')).not.toBeDisabled();
    fireEvent.click(dayBtn('2026-01-09'));
    fireEvent.click(dayBtn('2026-01-21'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Previous/Next month buttons move the visible month', () => {
    render(<DatePicker value="2026-01-05" onChange={vi.fn()} ariaLabel="Expiry date" />);
    fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next month' }));
    expect(dialog()).toHaveTextContent('February 2026');
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(dialog()).toHaveTextContent('January 2026');
  });
});

describe('DatePicker clear', () => {
  it('Clear calls onChange with an empty string and closes', () => {
    const onChange = vi.fn();
    render(<DatePicker value="2026-01-05" onChange={onChange} ariaLabel="Expiry date" />);
    fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('hides Clear when clearable is false', () => {
    render(<DatePicker value="2026-01-05" onChange={vi.fn()} ariaLabel="Expiry date" clearable={false} />);
    fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  });
});

describe('DatePicker keyboard model', () => {
  function openPicker(value = '2026-01-05', onChange = vi.fn()) {
    render(<DatePicker value={value} onChange={onChange} ariaLabel="Expiry date" />);
    const trigger = screen.getByRole('button', { name: 'Expiry date' });
    fireEvent.click(trigger);
    expect(dialog()).toBeInTheDocument();
    return { trigger, onChange };
  }

  it('focuses the selected day on open with a roving tabindex', () => {
    openPicker('2026-01-05');
    expect(document.activeElement).toBe(dayBtn('2026-01-05'));
    expect(dayBtn('2026-01-05').tabIndex).toBe(0);
    expect(dayBtn('2026-01-06').tabIndex).toBe(-1);
  });

  it('ArrowRight moves focus to the next day and Enter selects it', () => {
    const { trigger, onChange } = openPicker('2026-01-05');
    fireEvent.keyDown(dayBtn('2026-01-05'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(dayBtn('2026-01-06'));
    fireEvent.keyDown(dayBtn('2026-01-06'), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2026-01-06');
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('ArrowDown moves a week, Home/End move within the week', () => {
    const { onChange } = openPicker('2026-01-05'); // a Monday
    fireEvent.keyDown(dayBtn('2026-01-05'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(dayBtn('2026-01-12'));
    fireEvent.keyDown(dayBtn('2026-01-12'), { key: 'Home' });
    expect(document.activeElement).toBe(dayBtn('2026-01-12')); // already Monday
    fireEvent.keyDown(dayBtn('2026-01-12'), { key: 'End' });
    expect(document.activeElement).toBe(dayBtn('2026-01-18')); // Sunday
    fireEvent.keyDown(dayBtn('2026-01-18'), { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2026-01-18');
  });

  it('PageDown moves to the same day next month (and flips the heading)', () => {
    openPicker('2026-01-05');
    fireEvent.keyDown(dayBtn('2026-01-05'), { key: 'PageDown' });
    expect(dialog()).toHaveTextContent('February 2026');
    expect(document.activeElement).toBe(dayBtn('2026-02-05'));
  });

  it('Escape closes and returns focus to the trigger', () => {
    const { trigger, onChange } = openPicker('2026-01-05');
    fireEvent.keyDown(dayBtn('2026-01-05'), { key: 'Escape' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Tab closes and returns focus to the trigger (natural order resumes there)', () => {
    const { trigger } = openPicker('2026-01-05');
    fireEvent.keyDown(dayBtn('2026-01-05'), { key: 'Tab' });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('DatePicker date helpers (timezone safety)', () => {
  it('parses ISO into LOCAL date components, never UTC midnight', () => {
    const d = parseIsoDate('2026-01-05');
    expect(d).not.toBeNull();
    expect(d?.getFullYear()).toBe(2026);
    expect(d?.getMonth()).toBe(0);
    expect(d?.getDate()).toBe(5);
    expect(d?.getTime()).toBe(new Date(2026, 0, 5).getTime());
  });

  it('round-trips ISO strings', () => {
    for (const iso of ['2026-01-05', '2026-03-01', '2025-12-31']) {
      const d = parseIsoDate(iso);
      expect(d).not.toBeNull();
      expect(formatIsoDate(d as Date)).toBe(iso);
    }
  });

  it('returns null for empty/invalid input', () => {
    expect(parseIsoDate('')).toBeNull();
    expect(parseIsoDate('2026-13-40')).toBeNull();
    expect(parseIsoDate('not-a-date')).toBeNull();
  });

  it('addDays crosses month/year boundaries locally', () => {
    expect(formatIsoDate(addDays(parseIsoDate('2026-01-31') as Date, 1))).toBe('2026-02-01');
    expect(formatIsoDate(addDays(parseIsoDate('2025-12-31') as Date, 1))).toBe('2026-01-01');
    expect(formatIsoDate(addDays(parseIsoDate('2026-03-01') as Date, -1))).toBe('2026-02-28');
  });

  it('addMonths clamps the day to the target month', () => {
    expect(formatIsoDate(addMonths(parseIsoDate('2026-01-31') as Date, 1))).toBe('2026-02-28');
    expect(formatIsoDate(addMonths(parseIsoDate('2026-01-31') as Date, -1))).toBe('2025-12-31');
    expect(formatIsoDate(addMonths(parseIsoDate('2026-02-28') as Date, 12))).toBe('2027-02-28');
  });
});

// iOS visual-viewport placement (t_4d7cf722): same stub pattern as Select.
describe('DatePicker iOS visual viewport (soft keyboard)', () => {
  it('clamps the panel top inside a stubbed visualViewport box', () => {
    const vv = Object.assign(new EventTarget(), { width: 375, height: 400, offsetTop: 100, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    // Trigger y=300..340 inside vv box [100,500): only 160px below, so the
    // panel flips above with preferred top 300-340-6=-46 → clamped to 108.
    const gbr = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 20, top: 300, right: 180, bottom: 340, width: 160, height: 40, x: 20, y: 300, toJSON: () => {},
    } as DOMRect);
    try {
      render(<DatePicker value="2026-01-05" onChange={vi.fn()} ariaLabel="Expiry date" />);
      fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
      const panel = dialog();
      const top = parseFloat(panel.style.top);
      expect(top).toBe(108);
      expect(top).toBeGreaterThanOrEqual(100 + 8);
      expect(top).toBeLessThanOrEqual(500 - 340 - 8);
    } finally {
      gbr.mockRestore();
      delete (window as unknown as Record<string, unknown>).visualViewport;
      delete (window as unknown as Record<string, unknown>).innerHeight;
    }
  });

  it('blurs a focused textarea on open (dismisses the soft keyboard)', () => {
    render(
      <>
        <textarea aria-label="Notes" />
        <DatePicker value="" onChange={vi.fn()} ariaLabel="Expiry date" />
      </>,
    );
    const ta = screen.getByLabelText('Notes');
    ta.focus();
    expect(document.activeElement).toBe(ta);
    fireEvent.click(screen.getByRole('button', { name: 'Expiry date' }));
    expect(dialog()).toBeInTheDocument();
    expect(document.activeElement).not.toBe(ta);
  });
});
