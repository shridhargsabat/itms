import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode, useRef } from 'react';
import { useExitGhost } from './useExitGhost';
import { flushGhosts, setMotionMode } from './testing';

function Surface({ heavy = false }: { heavy?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useExitGhost(ref, 'modal');
  return (
    <div
      ref={ref}
      data-testid="surface"
      id="surf"
      role="dialog"
      aria-label="Surface"
      className="mo-modal mo-sheet"
      style={{ transform: 'translateY(30px)' }}
    >
      <button type="button">Inside button</button>
      <textarea aria-label="note" defaultValue="" />
      <div data-scrollbox="" className="mo-stagger-item mo-scrim" data-mo-item="" style={{ overflow: 'auto' }}>
        {heavy
          ? Array.from({ length: 1505 }, (_, i) => <span key={i}>{i}</span>)
          : 'body copy'}
      </div>
    </div>
  );
}

function Host({ show, heavy }: { show: boolean; heavy?: boolean }) {
  return (
    <div>
      <button type="button">Opener</button>
      {show ? <Surface heavy={heavy} /> : null}
    </div>
  );
}

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => {
  cleanup();
  flushGhosts();
  setMotionMode('off');
  vi.useRealTimers();
});

const flushMicrotasks = () => act(async () => {});

describe('useExitGhost', () => {
  it('clones the closing surface inert, strips ids/roles, copies values, times out', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    const { rerender } = render(<Host show />);
    const textarea = screen.getByLabelText('note') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'typed text' } });
    const scrollbox = document.querySelector('[data-scrollbox]') as HTMLElement;
    Object.defineProperty(scrollbox, 'scrollTop', { value: 42, configurable: true });
    screen.getByRole('button', { name: 'Inside button' }).focus();

    rerender(<Host show={false} />);
    await flushMicrotasks();

    const ghost = document.querySelector('.mo-ghost') as HTMLElement;
    expect(ghost).not.toBeNull();
    expect(ghost.classList.contains('mo-ghost-modal')).toBe(true);
    expect(ghost.getAttribute('aria-hidden')).toBe('true');
    expect(ghost.hasAttribute('inert')).toBe(true);
    expect(ghost.style.pointerEvents).toBe('none');
    expect(ghost.id).toBe('');
    expect(ghost.querySelector('[id]')).toBeNull();
    expect(ghost.querySelector('[role]')).toBeNull();
    // Live textarea value + scroll position copied (cloneNode misses both).
    expect(ghost.querySelector('textarea')?.value).toBe('typed text');
    expect((ghost.querySelector('[data-scrollbox]') as HTMLElement).scrollTop).toBe(42);
    // Drag-dismiss continues from the last inline transform.
    expect(ghost.style.transform).toContain('translateY(30px)');
    // Focus is never inside the ghost.
    expect(ghost.contains(document.activeElement)).toBe(false);

    // Timeout guarantees removal even if WAAPI never finishes.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(document.querySelector('.mo-ghost')).toBeNull();
    vi.useRealTimers();
  });

  it('focus restore: opener can take focus immediately while the ghost plays', async () => {
    setMotionMode('full');
    const { rerender } = render(<Host show />);
    rerender(<Host show={false} />);
    await flushMicrotasks();
    const opener = screen.getByRole('button', { name: 'Opener' });
    opener.focus();
    expect(document.activeElement).toBe(opener);
    expect(document.querySelector('.mo-ghost')?.contains(opener)).toBe(false);
  });

  it('StrictMode simulated unmount leaves no ghost and keeps the surface', async () => {
    setMotionMode('full');
    render(
      <StrictMode>
        <Host show />
      </StrictMode>,
    );
    await flushMicrotasks();
    expect(screen.getByTestId('surface')).toBeTruthy();
    expect(document.querySelector('.mo-ghost')).toBeNull();
  });

  it('skips surfaces over the 1500-node cap', async () => {
    setMotionMode('full');
    const { rerender } = render(<Host show heavy />);
    rerender(<Host show={false} />);
    await flushMicrotasks();
    expect(document.querySelector('.mo-ghost')).toBeNull();
  });

  it('strips entrance classes/attrs so the ghost never replays its entrance', async () => {
    setMotionMode('full');
    const { rerender } = render(<Host show />);
    rerender(<Host show={false} />);
    await flushMicrotasks();
    const ghost = document.querySelector('.mo-ghost') as HTMLElement;
    expect(ghost).not.toBeNull();
    const entrance = [
      'mo-modal', 'mo-sheet', 'mo-scrim', 'mo-drawer', 'mo-menu', 'mo-toast',
      'mo-pop', 'mo-page', 'mo-reveal', 'mo-reveal-sm', 'mo-stagger-item',
      'mo-page-reveal', 'mo-empty-reveal',
    ];
    for (const cls of entrance) {
      expect(ghost.classList.contains(cls), `root ${cls}`).toBe(false);
      expect(ghost.querySelector(`.${cls}`), `descendant ${cls}`).toBeNull();
    }
    expect(ghost.querySelector('[data-mo-item]')).toBeNull();
    // No z-index on the surface: the ghost gets the shared 56 floor (above
    // the BottomNav sheet z-[55]) instead of sinking behind the nav.
    expect(ghost.style.zIndex).toBe('56');
    // The ghost's own marker classes survive (WAAPI exit targets them).
    expect(ghost.classList.contains('mo-ghost')).toBe(true);
    expect(ghost.classList.contains('mo-ghost-modal')).toBe(true);
  });

  it('produces no ghost in reduced/off modes', async () => {
    for (const mode of ['reduced', 'off'] as const) {
      setMotionMode(mode);
      const { rerender, unmount } = render(<Host show />);
      rerender(<Host show={false} />);
      await flushMicrotasks();
      expect(document.querySelector('.mo-ghost')).toBeNull();
      unmount();
    }
  });
});
