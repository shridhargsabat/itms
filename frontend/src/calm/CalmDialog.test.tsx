import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalmDrawer, CalmModal } from './CalmDialog';
import { flushGhosts, setMotionMode } from '@/motion/testing';

/**
 * C13 family-dialog motion: calm modal/drawer take the shared mo-*
 * entrances (calm tempo via motion tokens) and close through inert exit
 * ghosts in full mode; reduced mode renders the final state with no
 * ghost. Focus trap / pending contract stays covered by the view suites.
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
        Open calm modal
      </button>
      {open && (
        <CalmModal label="Calm motion modal" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </CalmModal>
      )}
    </>
  );
}

function DrawerHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open calm drawer
      </button>
      {open && (
        <CalmDrawer label="Calm motion drawer" onClose={() => setOpen(false)}>
          <button type="button" onClick={() => setOpen(false)}>
            Done
          </button>
        </CalmDrawer>
      )}
    </>
  );
}

describe('CalmDialog motion (C13)', () => {
  it('modal: mo-modal/mo-scrim entrance, ghost without dialog role on close, removed within 1s', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<ModalHarness />);
    const opener = screen.getByRole('button', { name: 'Open calm modal' });
    opener.focus();
    fireEvent.click(opener);
    await flushMicro();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('mo-modal');
    expect(dialog.className).toContain('calm-modal');
    expect(document.querySelector('.calm-modal-scrim.mo-scrim')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    // Real node unmounts same tick: no dialog role remains (ghost is inert/role-stripped).
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.mo-ghost')).not.toBeNull();
    expect(document.activeElement).toBe(opener);
    expectGhostsGone();
  });

  it('drawer: mo-drawer/mo-scrim entrance and ghost exit', async () => {
    vi.useFakeTimers();
    setMotionMode('full');
    render(<DrawerHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open calm drawer' }));
    await flushMicro();
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('mo-drawer');
    expect(document.querySelector('.calm-drawer-scrim.mo-scrim')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expectGhostsGone();
  });

  it('reduced mode: dialog at final state, no ghost on close', async () => {
    setMotionMode('reduced');
    render(<ModalHarness />);
    fireEvent.click(screen.getByRole('button', { name: 'Open calm modal' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog.className).toContain('mo-modal');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.mo-ghost')).toBeNull();
  });
});
