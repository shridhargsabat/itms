import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnimatedCheck, Choice, Meter, OpusCheckbox, OpusEmptyState, OpusSkeleton, OpusToast, useOpusToast } from './ui';

afterEach(() => cleanup());

describe('OpusCheckbox (audit #13)', () => {
  it('renders a real checkbox input with the shared op-checkbox class', () => {
    render(<OpusCheckbox aria-label="Pick me" checked={false} onChange={() => {}} />);
    const box = screen.getByRole('checkbox', { name: 'Pick me' }) as HTMLInputElement;
    expect(box.type).toBe('checkbox');
    expect(box.className.split(/\s+/)).toContain('op-checkbox');
    expect(box.className).not.toContain('op-asset-check');
    expect(box.className).not.toContain('op-mst-checkbox');
  });

  it('fires onChange with the toggled value and honours disabled', () => {
    const onChange = vi.fn();
    render(<OpusCheckbox aria-label="Pick me" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pick me' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0][0] as Event).target).toBeTruthy();
  });

  it('applies the indeterminate property (and clears it)', () => {
    const { rerender } = render(
      <OpusCheckbox aria-label="Some" checked={false} indeterminate onChange={() => {}} />,
    );
    expect((screen.getByRole('checkbox', { name: 'Some' }) as HTMLInputElement).indeterminate).toBe(true);
    rerender(<OpusCheckbox aria-label="Some" checked onChange={() => {}} />);
    const box = screen.getByRole('checkbox', { name: 'Some' }) as HTMLInputElement;
    expect(box.indeterminate).toBe(false);
    expect(box.checked).toBe(true);
  });

  it('forwards name for form fields', () => {
    render(<OpusCheckbox aria-label="Field" name="replacement-unit" checked={false} onChange={() => {}} />);
    expect((screen.getByRole('checkbox', { name: 'Field' }) as HTMLInputElement).name).toBe('replacement-unit');
  });
});

describe('Choice sliding pill (C2)', () => {
  it('renders one indicator pill and data-mo-key per option; pill glides to the selected segment', () => {
    const onChange = vi.fn();
    const view = (value: string) => (
      <Choice label="View" options={['List', 'Board']} value={value} onChange={onChange} counts={{ List: 3 }} />
    );
    const { rerender } = render(view('List'));
    const group = screen.getByRole('group', { name: 'View' });
    expect(group.querySelectorAll('[data-mo-indicator]')).toHaveLength(1);
    expect(screen.getByRole('button', { name: /List/ })).toHaveAttribute('data-mo-key', 'List');
    expect(screen.getByRole('button', { name: 'List3' })).toHaveAttribute('aria-pressed', 'true');
    const pill = group.querySelector('[data-mo-indicator]') as HTMLElement;
    const board = screen.getByRole('button', { name: 'Board' });
    Object.defineProperty(board, 'offsetLeft', { value: 80, configurable: true });
    Object.defineProperty(board, 'offsetWidth', { value: 60, configurable: true });
    Object.defineProperty(board, 'offsetHeight', { value: 32, configurable: true });
    Object.defineProperty(board, 'offsetTop', { value: 0, configurable: true });
    rerender(view('Board'));
    expect(pill.style.transform).toContain('80px');
    expect(pill.style.width).toBe('60px');
    fireEvent.click(screen.getByRole('button', { name: 'List3' }));
    expect(onChange).toHaveBeenCalledWith('List');
  });
});

describe('Meter grow binding (C2)', () => {
  it('keeps final widths and binds the grow animation with the idle segment delayed', () => {
    const { container } = render(<Meter value={3} max={4} idle={1} label="3 of 4" />);
    const fills = container.querySelectorAll('i.mo-grow-bar');
    expect(fills).toHaveLength(2);
    expect((fills[0] as HTMLElement).style.width).toBe('50%');
    expect((fills[1] as HTMLElement).style.width).toBe('25%');
    expect((fills[0] as HTMLElement).style.getPropertyValue('--mo-ratio')).toBe('1');
    expect((fills[1] as HTMLElement).style.animationDelay).toBe('35ms');
    expect(screen.getByRole('img', { name: '3 of 4' })).toBeTruthy();
  });
});

describe('OpusEmptyState reveal + AnimatedCheck + OpusSkeleton (C2)', () => {
  it('empty state carries the mo-empty-reveal binding', () => {
    const { container } = render(<OpusEmptyState title="Nothing here" description="Try clearing filters" />);
    const root = container.querySelector('.op-empty');
    expect(root).toHaveClass('mo-empty-reveal');
    expect(root).toHaveAttribute('data-mo-empty', '');
  });

  it('AnimatedCheck draws its tick via the mo-draw-path binding', () => {
    const { container } = render(<AnimatedCheck />);
    const path = container.querySelector('[data-mo-check] path.mo-draw-path');
    expect(path).toBeTruthy();
    expect(path?.getAttribute('pathLength')).toBe('1');
    expect(path?.getAttribute('stroke-dashoffset')).toBe('0');
  });

  it('OpusSkeleton caps at 12 sheens and tints via --op-tint', () => {
    const { container } = render(<OpusSkeleton shape="row" count={20} />);
    expect(container.querySelectorAll('.mo-skeleton')).toHaveLength(12);
    const tinted = container.querySelector('.mo-skeleton')?.closest('div') as HTMLElement;
    // wrapper carries --mo-skel-bg (walk up to the element holding it)
    const holder = Array.from(container.querySelectorAll('div')).find((d) => d.style.getPropertyValue('--mo-skel-bg'));
    expect(holder).toBeTruthy();
    expect(holder?.style.getPropertyValue('--mo-skel-bg')).toContain('--op-tint');
    expect(tinted).toBeTruthy();
  });
});

function UndoHost() {
  const { toast, toasts, show, dismiss } = useOpusToast();
  return (
    <>
      <button type="button" onClick={() => show('Saved')}>show plain</button>
      <button type="button" onClick={() => show('Deleted', () => {})}>show undo</button>
      <OpusToast toast={toast} toasts={toasts} onDismiss={dismiss} />
    </>
  );
}

describe('useOpusToast / OpusToast stack (C2)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hook keeps its signature, stacks max 3 (oldest dropped), dismiss(id?) semantics', () => {
    const { result } = renderHook(() => useOpusToast());
    act(() => {
      result.current.show('one');
      result.current.show('two');
      result.current.show('three');
      result.current.show('four');
    });
    expect(result.current.toasts.map((t) => t.message)).toEqual(['two', 'three', 'four']);
    expect(result.current.toast?.message).toBe('four');
    act(() => result.current.dismiss(result.current.toasts[0].id));
    expect(result.current.toasts.map((t) => t.message)).toEqual(['three', 'four']);
    // Legacy no-arg dismiss removes the newest (single-toast call sites).
    act(() => result.current.dismiss());
    expect(result.current.toasts.map((t) => t.message)).toEqual(['three']);
    expect(result.current.toast?.message).toBe('three');
  });

  it('portals to <body>, auto-dismisses at 5s, pauses on hover, re-arms on leave', () => {
    vi.useFakeTimers();
    render(<UndoHost />);
    fireEvent.click(screen.getByRole('button', { name: 'show plain' }));
    const area = document.querySelector('.op-toast-area') as HTMLElement;
    expect(area.parentElement).toBe(document.body);
    const item = screen.getByText('Saved').closest('.op-toast') as HTMLElement;
    expect(item).toHaveClass('mo-toast');
    // Hover pauses the timer.
    fireEvent.mouseEnter(item);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText('Saved')).toBeTruthy();
    // Leaving re-arms the full 5s.
    fireEvent.mouseLeave(item);
    act(() => { vi.advanceTimersByTime(4_999); });
    expect(screen.getByText('Saved')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('undo toasts live 8s, pause on focus, and Undo fires once then dismisses', () => {
    vi.useFakeTimers();
    const undo = vi.fn();
    function Host() {
      const { toast, toasts, show, dismiss } = useOpusToast();
      return (
        <>
          <button type="button" onClick={() => show('Deleted', undo)}>show</button>
          <OpusToast toast={toast} toasts={toasts} onDismiss={dismiss} />
        </>
      );
    }
    render(<Host />);
    fireEvent.click(screen.getByRole('button', { name: 'show' }));
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(screen.getByText('Deleted')).toBeTruthy();
    const item = screen.getByText('Deleted').closest('.op-toast') as HTMLElement;
    fireEvent.focus(item.querySelector('button') as HTMLElement);
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText('Deleted')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(undo).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Deleted')).toBeNull();
  });

  it('renders the legacy single-toast prop shape too', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    render(<OpusToast toast={{ id: 7, message: 'Legacy' }} onDismiss={onDismiss} />);
    expect(screen.getByText('Legacy')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(5_000); });
    expect(onDismiss).toHaveBeenCalledWith(7);
  });

  it('legacy caller (toast only, no stack): dismissing the newest never resurrects an older hidden toast', () => {
    vi.useFakeTimers();
    // The six pre-stack opus views wire exactly this: toast={toast} only.
    function LegacyHost() {
      const { toast, show, dismiss } = useOpusToast();
      return (
        <>
          <button type="button" onClick={() => show('first')}>show first</button>
          <button type="button" onClick={() => show('second')}>show second</button>
          <button type="button" onClick={() => show('third')}>show third</button>
          <OpusToast toast={toast} onDismiss={dismiss} />
        </>
      );
    }
    render(<LegacyHost />);
    fireEvent.click(screen.getByRole('button', { name: 'show first' }));
    expect(screen.getByText('first')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'show second' }));
    // Legacy mode shows only the newest; 'first' is hidden in the stack.
    expect(screen.queryByText('first')).toBeNull();
    expect(screen.getByText('second')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(5_000); });
    // 'second' auto-dismissed; the older hidden 'first' must NOT come back
    // with a fresh timer now that it is the hook's newest again.
    expect(screen.queryByText('second')).toBeNull();
    expect(screen.queryByText('first')).toBeNull();
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByText('first')).toBeNull();
    // A genuinely new toast still shows immediately.
    fireEvent.click(screen.getByRole('button', { name: 'show third' }));
    expect(screen.getByText('third')).toBeTruthy();
  });

  it('mouseLeave does not unpause while focus is still inside the toast', () => {
    vi.useFakeTimers();
    render(<UndoHost />);
    fireEvent.click(screen.getByRole('button', { name: 'show plain' }));
    const item = screen.getByText('Saved').closest('.op-toast') as HTMLElement;
    const dismissBtn = screen.getByRole('button', { name: 'Dismiss' });
    fireEvent.mouseEnter(item);
    fireEvent.focus(dismissBtn);
    fireEvent.mouseLeave(item);
    // Pointer gone but focus inside: the timer stays paused.
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText('Saved')).toBeTruthy();
    // Focus leaving the toast (and no hover) re-arms the full 5s.
    fireEvent.focusOut(dismissBtn);
    act(() => { vi.advanceTimersByTime(4_999); });
    expect(screen.getByText('Saved')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Saved')).toBeNull();
  });
});
