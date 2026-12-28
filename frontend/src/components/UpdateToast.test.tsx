import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UpdateToast from './UpdateToast';
import { WhatsNewHost } from './WhatsNewSheet';
import { resetWhatsNewForTests, seenKeyFor, type WhatsNewManifest } from '@/lib/whatsNew';
import type { AuthUser } from '@/api/types';

const MANIFEST: WhatsNewManifest = {
  build: 'itms-abcdef12',
  generatedAt: '2026-12-27T00:00:00.000Z',
  items: [
    { sha: 'abc1234', pr: 532, title: 'fix(opus): stop iOS dropdown self-close on keyboard pan', date: '2026-12-26' },
  ],
};

const reload = vi.fn();
vi.mock('@/lib/pwa', async (importOriginal) => {
  const orig = await importOriginal<typeof import('@/lib/pwa')>();
  return { ...orig, useUpdatePrompt: () => ({ updateAvailable: true, reload }) };
});

const user: AuthUser = { id: 'u-admin', email: 'a@itms.local', name: 'Admin', role: 'ADMIN', department: '' };
vi.mock('@/lib/useMe', () => ({ useMe: () => user }));

function stubManifestFetch() {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url.includes('whats-new.json')) {
      return { ok: true, status: 200, json: async () => MANIFEST };
    }
    return { ok: true, status: 200, json: async () => [] };
  }));
}

function renderToast() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/account']}>
        <UpdateToast />
        <WhatsNewHost />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetWhatsNewForTests();
  localStorage.clear();
  reload.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetWhatsNewForTests();
  localStorage.clear();
});

describe('UpdateToast + WhatsNew', () => {
  it('keeps Reload and adds a secondary What\'s new action that opens the sheet', async () => {
    stubManifestFetch();
    // Same build already seen -> no auto-open; the click is what opens it.
    localStorage.setItem(seenKeyFor('u-admin'), MANIFEST.build);
    renderToast();

    expect(screen.getByText('A new version is available.')).toBeTruthy();
    const whatsNew = await screen.findByRole('button', { name: /what's new/i });
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(whatsNew);
    const dialog = await screen.findByRole('dialog', { name: /what's new/i });
    expect(dialog.textContent).toContain('Stop iOS dropdown self-close on keyboard pan');

    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(localStorage.getItem(seenKeyFor('u-admin'))).toBe(MANIFEST.build);
  });

  it('auto-opens once on an unseen build without any click', async () => {
    stubManifestFetch();
    localStorage.setItem(seenKeyFor('u-admin'), 'itms-old00000');
    renderToast();
    const dialog = await screen.findByRole('dialog', { name: /what's new/i });
    expect(dialog.textContent).toContain('build itms-abcdef12');
  });
});
