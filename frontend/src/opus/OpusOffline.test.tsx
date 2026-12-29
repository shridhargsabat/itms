import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OpusOffline from './OpusOffline';
import { setMotionMode } from '@/motion/testing';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setMotionMode('off');
});

describe('OpusOffline', () => {
  it('renders the glass-parity offline copy inside an Opus center block', () => {
    const { container } = render(
      <MemoryRouter>
        <OpusOffline />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: "You're offline" })).toBeInTheDocument();
    expect(
      screen.getByText(/The app shell is cached and works without a connection/),
    ).toBeInTheDocument();
    expect(container.querySelector('.op-center')).not.toBeNull();
    // C9: content rides the shared EmptyReveal sequence.
    expect(container.querySelector('[data-mo-empty]')).not.toBeNull();
    expect(container.querySelector('.op-center-icon.warn')).not.toBeNull();
    // No glass surfaces leak into the Opus page.
    expect(container.querySelector('.glass-card')).toBeNull();
  });

  it('renders final content synchronously in reduced mode (F3)', () => {
    setMotionMode('reduced');
    const { container } = render(
      <MemoryRouter>
        <OpusOffline />
      </MemoryRouter>,
    );

    // Reduced mode is explicit at the root; EmptyReveal stays mounted
    // (its entrance is CSS-gated to full mode, pinned in motion-css),
    // and every piece of content is present with no animation gating.
    expect(document.documentElement.dataset.motion).toBe('reduced');
    expect(container.querySelector('[data-mo-empty]')).not.toBeNull();
    expect(screen.getByRole('heading', { name: "You're offline" })).toBeInTheDocument();
    expect(
      screen.getByText(/The app shell is cached and works without a connection/),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('Try again triggers a reload (works without network)', () => {
    const reload = vi.fn();
    // jsdom freezes Location.prototype.reload; the component only reads
    // window.location.reload, so swap the whole location object per-test.
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { ...originalLocation, reload },
    });
    try {
      render(
        <MemoryRouter>
          <OpusOffline />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        writable: true,
        value: originalLocation,
      });
    }
  });
});
