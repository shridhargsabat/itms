import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Badge } from './ui';

// Audit #9/#10 (t_56f7e924): ONE semantic badge for the opus family.
// Pins the tone meaning + sentence case so the five drifting badge systems
// (CMDB green pill, Masters pink pill, Audit mono chip, SLA grey pill,
// Tickets outline) cannot creep back.
afterEach(() => cleanup());

const badge = (text: string) => screen.getByText(text);

describe('Opus Badge semantic tones (audit #9)', () => {
  it('maps ticket lifecycle to info/success/neutral/warning and sentence-cases raw codes', () => {
    render(
      <>
        <Badge v="OPEN" />
        <Badge v="IN_PROGRESS" />
        <Badge v="RESOLVED" />
        <Badge v="CLOSED" />
        <Badge v="Waiting" />
      </>,
    );
    expect(badge('Open')).toHaveClass('op-badge', 'info');
    expect(badge('In progress')).toHaveClass('op-badge', 'info');
    expect(badge('Resolved')).toHaveClass('op-badge', 'success');
    expect(badge('Closed')).toHaveClass('op-badge', 'neutral');
    expect(badge('Waiting')).toHaveClass('op-badge', 'warning');
    // Raw codes never reach the user verbatim.
    expect(screen.queryByText('OPEN')).toBeNull();
    expect(screen.queryByText('IN_PROGRESS')).toBeNull();
  });

  it('maps priorities so only Urgent is danger', () => {
    render(
      <>
        <Badge v="Urgent" />
        <Badge v="High" />
        <Badge v="Medium" />
        <Badge v="Low" />
      </>,
    );
    expect(badge('Urgent')).toHaveClass('danger');
    expect(badge('High')).toHaveClass('warning');
    expect(badge('Medium')).toHaveClass('warning');
    expect(badge('Low')).toHaveClass('neutral');
  });

  it('keeps the same asset status meaning on every page (In stock = info, In use = good)', () => {
    render(
      <>
        <Badge v="IN_STOCK" />
        <Badge v="In stock" />
        <Badge v="ASSIGNED" />
        <Badge v="MAINTENANCE" />
        <Badge v="RETIRED" />
      </>,
    );
    // Both the raw-code and friendly-label forms agree — Labels and CMDB
    // used to disagree (grey vs green) for the same "In stock".
    expect(screen.getAllByText('In stock')).toHaveLength(2);
    for (const el of screen.getAllByText('In stock')) expect(el).toHaveClass('info');
    expect(badge('In use')).toHaveClass('success');
    expect(badge('In repair')).toHaveClass('warning');
    expect(badge('Retired')).toHaveClass('neutral');
  });

  it('makes Out of cover danger — never calmer than Ends within 90 days (warning)', () => {
    render(
      <>
        <Badge v="Out of cover" />
        <Badge v="Ends within 90 days" />
        <Badge v="Expired" />
        <Badge v="Covered" />
      </>,
    );
    expect(badge('Out of cover')).toHaveClass('danger');
    expect(badge('Ends within 90 days')).toHaveClass('warning');
    expect(badge('Expired')).toHaveClass('danger');
    expect(badge('Covered')).toHaveClass('success');
  });

  it('renders roles neutral even when forced, and Active as success (not pink)', () => {
    render(
      <>
        <Badge v="Administrator" tone="neutral" />
        <Badge v="Active" />
        <Badge v="Disabled" />
      </>,
    );
    expect(badge('Administrator')).toHaveClass('neutral');
    expect(badge('Active')).toHaveClass('success');
    expect(badge('Disabled')).toHaveClass('neutral');
  });

  it('audit #17: raw codes passed to Badge keep the code as the tooltip', () => {
    render(
      <>
        <Badge v="ONBOARDING" />
        <Badge v="INCIDENT" />
        <Badge v="Closed" />
      </>,
    );
    expect(badge('Onboarding')).toHaveAttribute('title', 'ONBOARDING');
    expect(badge('Incident')).toHaveAttribute('title', 'INCIDENT');
    // Friendly labels pass through with no synthetic tooltip.
    expect(badge('Closed')).not.toHaveAttribute('title');
    expect(screen.queryByText('ONBOARDING')).toBeNull();
    expect(screen.queryByText('INCIDENT')).toBeNull();
  });

  it('defaults unknown values to a neutral pill and humanises unknown codes', () => {
    render(<Badge v="SOMETHING_ELSE" />);
    expect(badge('Something else')).toHaveClass('neutral');
  });

  it('lets children override the label while keeping the forced tone (audit raw actions)', () => {
    render(
      <Badge tone="danger" title="TICKET_DELETED">
        TICKET_DELETED
      </Badge>,
    );
    const el = badge('TICKET_DELETED');
    expect(el).toHaveClass('op-badge', 'danger');
    expect(el).toHaveAttribute('title', 'TICKET_DELETED');
  });
});
