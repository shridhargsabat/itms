import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ticket } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Empty, OpusEmptyState } from './ui';

afterEach(() => cleanup());

const opusDir = dirname(fileURLToPath(import.meta.url));

describe('OpusEmptyState (audit #14: the one shared empty state)', () => {
  it('renders icon, title, one line and a centred action together', () => {
    const onNew = vi.fn();
    const { container } = render(
      <OpusEmptyState
        icon={Ticket}
        title="No tickets match the current filters"
        description="Adjust the filters or create a new ticket."
        action={
          <button type="button" className="op-btn primary" onClick={onNew}>
            New ticket
          </button>
        }
      />,
    );
    expect(screen.getByText('No tickets match the current filters')).toBeTruthy();
    expect(screen.getByText('Adjust the filters or create a new ticket.')).toBeTruthy();
    // Decorative icon lives in the tinted circle, hidden from AT.
    const icon = container.querySelector('.op-empty-icon');
    expect(icon?.getAttribute('aria-hidden')).toBe('true');
    expect(icon?.querySelector('svg')).toBeTruthy();
    // Title/line carry the shared classes every adopted page uses.
    expect(container.querySelector('.op-empty-title')?.textContent).toBe('No tickets match the current filters');
    expect(container.querySelector('.op-empty-line')?.textContent).toBe('Adjust the filters or create a new ticket.');
    // The action sits in the shared centred action row (the Requests
    // left-pinned-button layout bug cannot recur through this component).
    const actionRow = container.querySelector('.op-empty-action');
    expect(actionRow?.contains(screen.getByRole('button', { name: 'New ticket' }))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'New ticket' }));
    expect(onNew).toHaveBeenCalledTimes(1);
  });

  it('renders Clear filters next to the action when onClear is given', () => {
    const onClear = vi.fn();
    render(
      <OpusEmptyState
        title="No licenses match “abc”"
        onClear={onClear}
        action={<button type="button">Register License</button>}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Register License' })).toBeTruthy();
  });

  it('compact variant keeps the same structure with the compact class', () => {
    const { container } = render(<OpusEmptyState compact title="No downstream impact" description="No downstream impact found for this asset." />);
    expect(container.querySelector('.op-empty.compact')).toBeTruthy();
    expect(screen.getByText('No downstream impact')).toBeTruthy();
    expect(screen.getByText('No downstream impact found for this asset.')).toBeTruthy();
  });

  it('title-only renders no line and no action row', () => {
    const { container } = render(<OpusEmptyState title="Nothing to check yet" />);
    expect(container.querySelector('.op-empty-line')).toBeNull();
    expect(container.querySelector('.op-empty-action')).toBeNull();
  });

  it('deprecated Empty alias renders the same shared layout (children as the line)', () => {
    const onClear = vi.fn();
    const { container } = render(<Empty onClear={onClear}>No assets found.</Empty>);
    expect(container.querySelector('.op-empty-icon')).toBeTruthy();
    expect(container.querySelector('.op-empty-line')?.textContent).toBe('No assets found.');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

// Audit #14 adoption pin: the named admin lists + portal pages render the
// shared component, and the retired per-page empty layouts stay retired.
const ADOPTED = [
  'OpusTickets.tsx',
  'OpusAssets.tsx',
  'OpusWarranty.tsx',
  'OpusLicenses.tsx',
  'OpusOnboarding.tsx',
  'OpusApps.tsx',
  'OpusKnowledgeBase.tsx',
  'OpusRequests.tsx',
  'OpusLabels.tsx',
  'OpusCMDB.tsx',
  'OpusNotifications.tsx',
  'OpusPortalDevices.tsx',
  'OpusPortalCover.tsx',
  'OpusPortalRequests.tsx',
  'OpusPortalTeam.tsx',
  'OpusPortalApps.tsx',
  'OpusPortalSoftware.tsx',
  'OpusPortalHome.tsx',
];

describe('OpusEmptyState adoption (audit #14)', () => {
  it('every adopted page renders OpusEmptyState', () => {
    for (const file of ADOPTED) {
      const src = readFileSync(join(opusDir, file), 'utf8');
      expect(src, file).toContain('<OpusEmptyState');
    }
  });

  it('empty title carries the shared 16px size (not inherited table size)', () => {
    const css = readFileSync(join(opusDir, 'opus.css'), 'utf8');
    expect(css).toMatch(/\.op-empty-title\s*{[^}]*font-size:\s*16px/);
  });

  it('retired empty-layout classes do not come back', () => {
    const css = readFileSync(join(opusDir, 'opus.css'), 'utf8');
    for (const cls of ['op-scan-empty', 'op-cmdb-emptycell', 'op-tkt-emptycell', 'op-asset-empty-action']) {
      expect(css, cls).not.toContain(cls);
    }
    for (const file of ADOPTED) {
      const src = readFileSync(join(opusDir, file), 'utf8');
      expect(src, file).not.toMatch(/op-scan-empty|op-cmdb-emptycell|op-tkt-emptycell|op-asset-empty-action/);
    }
  });
});
