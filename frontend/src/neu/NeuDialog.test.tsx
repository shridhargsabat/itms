import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NeuDrawer, NeuModal } from './NeuDialog';
import { flushGhosts, setMotionMode } from '@/motion/testing';

/**
 * C13 family-dialog motion: neu modal/drawer take the shared mo-*
 * entrances (neu tempo — slower overlays via motion tokens; the neu
 * shadow-press identity is untouched) and close through inert exit
 * ghosts in full mode; reduced mode renders final state, no ghost.
 */

beforeEach(() => {
  vi.useRealTimers();
  setMotionMode('off');
});

afterEach(() => {
  cleanup();
  flushGhosts();
  setMotionMode('off');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const flushMicro = () => act(async () => {});

function expectGhostsGone() {
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(document.querySelector('.mo-ghost')).toBeNull();
}

function ModalHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open neu modal
      </button>
      {open && (
        <NeuModal label="Neu motion modal" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </NeuModal>
      )}
    </>
  );
}

function DrawerHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open neu drawer
      </button>
      {open && (
        <NeuDrawer label="Neu motion drawer" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </NeuDrawer>
      )}
    </>
  );
}

describe('NeuDialog motion (C13)', () => {
  it('modal: mo-modal/mo-scrim entrance, ghost without dialog role on close, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<ModalHarness />);
    const opener = screen.getByRole('button', { name: 'Open neu modal' });
    opener.focus();
    fireEvent.click(opener);
    await flushMicro();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('mo-modal');
    expect(dialog.className).toContain('neu-modal');
    expect(document.querySelector('.neu-modal-scrim.mo-scrim')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.mo-ghost')).not.toBeNull();
    expect(document.activeElement).toBe(opener);
    expectGhostsGone();
  });

  it('drawer: mo-drawer/mo-scrim entrance and ghost exit', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<DrawerHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open neu drawer' }));
    await flushMicro();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('mo-drawer');
    expect(document.querySelector('.neu-drawer-scrim.mo-scrim')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expectGhostsGone();
  });

  it('reduced mode: dialog at final state, no ghost on close', async () => {
    setMotionMode('reduced');
    render(<ModalHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open neu modal' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('mo-modal');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.mo-ghost')).toBeNull();
  });
});
