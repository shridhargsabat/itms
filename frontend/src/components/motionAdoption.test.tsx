import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PageHeader from './PageHeader';
import EmptyState from './EmptyState';
import { Button, BUTTON } from './Button';
import BentoCard, { BucketBar } from './BentoCard';
import FilterBar from './FilterBar';
import ChangelogPage from './ChangelogPage';
import { TicketThread } from './TicketThread';
import { setMotionMode } from '@/motion/testing';
import { resetWhatsNewForTests, type WhatsNewManifest } from '@/lib/whatsNew';
import type { TicketTimeline } from '@/api/types';

const timeline1: TicketTimeline = {
  comments: [
    {
      id: 'c1',
      ticket_id: 't1',
      author_id: 'u1',
      author_name: 'Ada',
      body: 'First comment',
      mentions: [],
      created_at: '2026-12-28T09:00:00Z',
    },
  ],
  changes: [],
  attachments: [],
};

vi.mock('@/api/client', () => ({
  getCachedUser: () => ({ id: 'u1', role: 'AGENT', email: 'a@test.local' }),
  getTicketTimeline: vi.fn(async () => timeline1),
  getRoles: vi.fn(async () => []),
  getSlaPolicy: vi.fn(async () => ({})),
  listCanned: vi.fn(async () => []),
  createTicketComment: vi.fn(async () => ({})),
  deleteTicketComment: vi.fn(async () => undefined),
  deleteTicketAttachment: vi.fn(async () => undefined),
  downloadTicketAttachment: vi.fn(async () => new Blob([])),
  uploadTicketAttachment: vi.fn(async () => ({})),
  convertTicketToArticle: vi.fn(async () => ({})),
}));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('itms_theme', 'light'); // glass family for ChangelogPage
  resetWhatsNewForTests();
});

afterEach(() => {
  cleanup();
  setMotionMode('off');
  vi.unstubAllGlobals();
  vi.useRealTimers();
  resetWhatsNewForTests();
  localStorage.clear();
});

describe('shared component motion bindings', () => {
  it('PageHeader renders through PageReveal (data-mo-page-reveal)', () => {
    render(
      <PageHeader
        title="Assets"
        description="Everything"
        actions={<button type="button">Add</button>}
      />,
    );
    const header = screen.getByRole('heading', { level: 1, name: 'Assets' }).closest('header');
    expect(header?.hasAttribute('data-mo-page-reveal')).toBe(true);
    expect(screen.getByText('Everything')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeInTheDocument();
  });

  it('EmptyState renders through EmptyReveal', () => {
    const { container } = render(
      <EmptyState icon={Activity} title="Nothing here" description="Try again later" />,
    );
    expect(container.querySelector('[data-mo-empty]')).not.toBeNull();
    expect(screen.getByText('Nothing here')).toBeInTheDocument();
    expect(screen.getByText('Try again later')).toBeInTheDocument();
  });

  it('Button carries the shared press binding', () => {
    render(<Button type="button">Save</Button>);
    const btn = screen.getByRole('button', { name: 'Save' });
    expect(btn.hasAttribute('data-mo-press')).toBe(true);
    expect(btn.className).toContain('mo-pressable');
    expect(BUTTON.base).toContain('mo-pressable');
  });

  it('BentoCard lifts via the shared binding (hover-capable only) and BucketBar grows', () => {
    setMotionMode('full');
    const { container } = render(
      <BentoCard>
        <BucketBar
          buckets={[
            { key: 'URGENT', count: 2 },
            { key: 'LOW', count: 1 },
          ]}
          total={3}
          onSelect={() => {}}
        />
      </BentoCard>,
    );
    const card = container.querySelector('[data-mo-lift]');
    expect(card).not.toBeNull();
    expect(card?.className).toContain('mo-pressable');
    expect(card?.className).not.toContain('hover:-translate-y-0.5');
    expect(container.querySelectorAll('[data-mo-grow]')).toHaveLength(2);
    setMotionMode('off');
  });

  it('FilterBar carries the token-paced child transition', () => {
    const { container } = render(
      <FilterBar>
        <button type="button">Chip</button>
      </FilterBar>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.hasAttribute('data-mo-filterbar')).toBe(true);
    expect(root.className).toContain('duration-[var(--mo-fast)]');
  });
});

describe('ChangelogPage group reveal cap', () => {
  function manifestWithGroups(n: number): WhatsNewManifest {
    const items = Array.from({ length: n }, (_, i) => ({
      sha: `sha${i}`,
      pr: 100 + i,
      title: `feat: change number ${i}`,
      date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    }));
    return { build: 'itms-test', generatedAt: '2026-12-28T00:00:00.000Z', items };
  }

  function stubFetch(manifest: WhatsNewManifest) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => manifest })));
  }

  it('reveals at most 12 date groups at once, then releases the queue as reveals finish', async () => {
    setMotionMode('full');
    stubFetch(manifestWithGroups(20));

    // Capture the page's single shared observer instead of auto-firing it.
    let ioCallback: IntersectionObserverCallback | null = null;
    const observed = new Set<Element>();
    class CaptureIO {
      constructor(cb: IntersectionObserverCallback) {
        ioCallback = cb;
      }
      observe(el: Element) {
        observed.add(el);
      }
      unobserve(el: Element) {
        observed.delete(el);
      }
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', CaptureIO);

    const { container } = render(<ChangelogPage />);
    expect(await screen.findByText('Change number 0')).toBeTruthy();
    const sections = container.querySelectorAll('[data-changelog-group]');
    expect(sections).toHaveLength(20);
    expect(ioCallback).not.toBeNull();

    // Fire every group intersecting in one batch (a fast flick): the cap
    // must hold at 12 concurrent animations.
    vi.useFakeTimers();
    act(() => {
      ioCallback?.(
        Array.from(sections).map((el) => ({ isIntersecting: true, target: el }) as IntersectionObserverEntry),
        {} as IntersectionObserver,
      );
    });
    expect(container.querySelectorAll('[data-mo-state="revealed"]')).toHaveLength(12);
    expect(container.querySelectorAll('[data-mo-state="pending"]')).toHaveLength(8);

    // Releasing the first window (one DUR.slow = 340ms) admits the rest.
    act(() => {
      vi.advanceTimersByTime(340);
    });
    expect(container.querySelectorAll('[data-mo-state="revealed"]')).toHaveLength(20);
    vi.useRealTimers();
  });

  it('round-tripping Fix→All re-enters remounted groups through the 12-cap pump (≤12 fresh reveals)', async () => {
    setMotionMode('full');
    // 30 date groups: the first 15 carry a Fix item (their section persists
    // across the Fix filter), the last 15 are Feature-only (their section
    // unmounts under Fix and remounts on the way back to All).
    const items = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-11-${String(i + 1).padStart(2, '0')}`;
      const list = [{ sha: `sha-feat-${i}`, pr: 200 + i, title: `feat: feature change ${i}`, date }];
      if (i < 15) list.unshift({ sha: `sha-fix-${i}`, pr: 300 + i, title: `fix: mixed change ${i}`, date });
      return list;
    }).flat();
    stubFetch({ build: 'itms-test', generatedAt: '2026-12-28T00:00:00.000Z', items });

    const ioCallbacks: IntersectionObserverCallback[] = [];
    class CaptureIO {
      constructor(cb: IntersectionObserverCallback) {
        ioCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', CaptureIO);
    const fireIntersecting = (els: Element[]) => {
      const cb = ioCallbacks[ioCallbacks.length - 1];
      expect(cb).toBeTruthy();
      act(() => {
        cb?.(els.map((el) => ({ isIntersecting: true, target: el }) as IntersectionObserverEntry), {} as IntersectionObserver);
      });
    };

    const { container } = render(<ChangelogPage />);
    expect(await screen.findByText('Mixed change 0')).toBeTruthy();
    expect(container.querySelectorAll('[data-changelog-group]')).toHaveLength(30);

    vi.useFakeTimers();
    const allSections = () => Array.from(container.querySelectorAll('[data-changelog-group]'));
    fireIntersecting(allSections());
    act(() => {
      vi.advanceTimersByTime(340);
      vi.advanceTimersByTime(340);
    });
    expect(container.querySelectorAll('[data-mo-state="revealed"]')).toHaveLength(30);

    // Fix→All round-trip: Feature-only groups unmount under Fix, then remount.
    fireEvent.click(screen.getByRole('button', { name: 'Fix' }));
    expect(allSections()).toHaveLength(15);
    const persisting = new Set<Element>(allSections());
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    const afterAll = allSections();
    expect(afterAll).toHaveLength(30);
    const fresh = afterAll.filter((el) => !persisting.has(el));
    expect(fresh).toHaveLength(15);
    // Remounted groups must NOT mount already carrying mo-reveal: they are
    // forgotten at unmount, so before the observer fires zero fresh reveals
    // animate — and in any case never more than the 12-node pump cap.
    const freshRevealed = () =>
      fresh.filter((el) => el.getAttribute('data-mo-state') === 'revealed' || el.classList.contains('mo-reveal'));
    expect(freshRevealed().length).toBeLessThanOrEqual(12);
    expect(freshRevealed()).toHaveLength(0);
    expect(fresh.filter((el) => el.getAttribute('data-mo-state') === 'pending')).toHaveLength(15);

    // Re-entering through the pump: one intersecting batch admits ≤12, the
    // rest release as the first window finishes (one DUR.slow each).
    fireIntersecting(afterAll);
    expect(freshRevealed()).toHaveLength(12);
    expect(fresh.filter((el) => el.getAttribute('data-mo-state') === 'pending')).toHaveLength(3);
    act(() => {
      vi.advanceTimersByTime(340);
    });
    expect(freshRevealed()).toHaveLength(15);
    expect(container.querySelectorAll('[data-mo-state="revealed"]')).toHaveLength(30);
    vi.useRealTimers();
  });

  it('renders plain static groups with no observer in reduced mode', async () => {
    setMotionMode('reduced');
    stubFetch(manifestWithGroups(3));
    const ioSpy = vi.fn();
    class SpyIO {
      constructor() {
        ioSpy();
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', SpyIO);

    const { container } = render(<ChangelogPage />);
    expect(await screen.findByText('Change number 0')).toBeTruthy();
    expect(container.querySelectorAll('[data-mo-state="static"]')).toHaveLength(3);
    expect(container.querySelectorAll('[data-mo-state="pending"]')).toHaveLength(0);
    expect(ioSpy).not.toHaveBeenCalled();
  });

  it('reveals a tall group on first intersection (threshold 0, not 15%)', async () => {
    setMotionMode('full');
    // One date group taller than any viewport: 15% of it can never be on
    // screen at once, so the old threshold left it faded forever (R2).
    const items = Array.from({ length: 40 }, (_, i) => ({
      sha: `tall${i}`,
      pr: 400 + i,
      title: `feat: tall change ${i}`,
      date: '2026-12-28',
    }));
    stubFetch({ build: 'itms-test', generatedAt: '2026-12-28T00:00:00.000Z', items });

    let ioCallback: IntersectionObserverCallback | null = null;
    let ioOptions: IntersectionObserverInit | undefined;
    class CaptureIO {
      constructor(cb: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        ioCallback = cb;
        ioOptions = options;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    }
    vi.stubGlobal('IntersectionObserver', CaptureIO);

    const { container } = render(<ChangelogPage />);
    expect(await screen.findByText('Tall change 0')).toBeTruthy();
    const section = container.querySelector('[data-changelog-group]');
    expect(section).not.toBeNull();
    expect(section?.getAttribute('data-mo-state')).toBe('pending');
    // First-intersection reveal: the observer must ask for threshold 0 so a
    // tall group fires as soon as any pixel of it enters the viewport.
    expect(ioOptions?.threshold).toBe(0);

    // Simulate that first pixel entering (intersectionRatio far below 0.15).
    act(() => {
      ioCallback?.(
        [{ isIntersecting: true, intersectionRatio: 0.01, target: section } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    });
    expect(section?.getAttribute('data-mo-state')).toBe('revealed');
    expect((section as HTMLElement).style.opacity).toBe('');
  });

  it('renders groups at full opacity with no fade style in reduced mode', async () => {
    setMotionMode('reduced');
    stubFetch(manifestWithGroups(3));
    const { container } = render(<ChangelogPage />);
    expect(await screen.findByText('Change number 0')).toBeTruthy();
    for (const section of Array.from(container.querySelectorAll<HTMLElement>('[data-changelog-group]'))) {
      expect(section.getAttribute('data-mo-state')).toBe('static');
      expect(section.style.opacity).toBe('');
      expect(section.className).not.toContain('mo-reveal');
    }
  });

  it('keeps filter chips working (aria-pressed) alongside the motion bindings', async () => {
    setMotionMode('off');
    stubFetch(manifestWithGroups(3));
    render(<ChangelogPage />);
    expect(await screen.findByText('Change number 0')).toBeTruthy();
    const featureChip = screen.getByRole('button', { name: 'Feature' });
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('true');
    expect(featureChip.getAttribute('aria-pressed')).toBe('false');
    expect(featureChip.className).toContain('mo-pressable');
    fireEvent.click(featureChip);
    expect(featureChip.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Change number 0')).toBeTruthy();
  });
});

describe('TicketThread new-comment slide-in', () => {
  it('animates only comments that arrive after the first load, in full mode', async () => {
    setMotionMode('full');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (
      <QueryClientProvider client={qc}>
        <TicketThread ticketId="t1" variant="calm" isAdmin={false} isStaff={false} />
      </QueryClientProvider>
    );
    const { container } = render(ui);
    expect(await screen.findByText('First comment')).toBeTruthy();
    // Existing history does not animate on first load.
    expect(container.querySelectorAll('[data-mo-new-comment]')).toHaveLength(0);

    const timeline2: TicketTimeline = {
      ...timeline1,
      comments: [
        ...timeline1.comments,
        {
          id: 'c2',
          ticket_id: 't1',
          author_id: 'u2',
          author_name: 'Bo',
          body: 'Second comment',
          mentions: [],
          created_at: '2026-12-28T10:00:00Z',
        },
      ],
    };
    act(() => {
      qc.setQueryData(['ticket-timeline', 't1'], timeline2);
    });
    expect(await screen.findByText('Second comment')).toBeTruthy();
    const fresh = container.querySelectorAll('[data-mo-new-comment]');
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.textContent).toContain('Second comment');
    expect(fresh[0]?.className).toContain('mo-reveal-sm');
  });

  it('never animates new comments in reduced mode', async () => {
    setMotionMode('reduced');
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TicketThread ticketId="t1" variant="calm" isAdmin={false} isStaff={false} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('First comment')).toBeTruthy();
    act(() => {
      qc.setQueryData(['ticket-timeline', 't1'], {
        ...timeline1,
        comments: [
          ...timeline1.comments,
          {
            id: 'c9',
            ticket_id: 't1',
            author_id: 'u2',
            author_name: 'Bo',
            body: 'Reduced comment',
            mentions: [],
            created_at: '2026-12-28T10:00:00Z',
          },
        ],
      } satisfies TicketTimeline);
    });
    expect(await screen.findByText('Reduced comment')).toBeTruthy();
    expect(container.querySelectorAll('[data-mo-new-comment]')).toHaveLength(0);
  });
});
