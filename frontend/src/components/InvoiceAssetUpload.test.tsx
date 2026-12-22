import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import InvoiceAssetUpload from './InvoiceAssetUpload';
import * as api from '@/api/client';
import type { Asset } from '@/api/types';

// RTL auto-cleanup is off in this repo — clean up explicitly.
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom lacks ResizeObserver; the per-draft Selects mount one.
if (!window.ResizeObserver) {
  window.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return {
    ...mod,
    parseInvoicePdf: vi.fn(),
    createAsset: vi.fn(),
    linkInvoiceDocument: vi.fn(),
  };
});

const CREATED: Asset = {
  id: 'a-new',
  asset_tag: 'AST-20001',
  name: 'Dell XPS 15',
  category: 'LAPTOP',
  serial_number: 'SN-XPS',
  status: 'IN_STOCK',
  assigned_to_user_id: null,
  assigned_user_name: null,
  specs: {},
  purchase_date: null,
  warranty_expiry: null,
  unit_cost: null,
  expected_eol: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

beforeEach(() => {
  vi.mocked(api.linkInvoiceDocument).mockResolvedValue({ ok: true });
});

function renderUpload(onDone = vi.fn(), onSwitchManual = vi.fn()) {
  const utils = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <InvoiceAssetUpload onDone={onDone} onSwitchManual={onSwitchManual} />
    </QueryClientProvider>,
  );
  return { ...utils, onDone, onSwitchManual };
}

function pickPdf(container: HTMLElement) {
  const input = container.querySelector<HTMLInputElement>('input[name="invoice-pdf"]')!;
  fireEvent.change(input, {
    target: { files: [new File(['%PDF-1.4'], 'invoice.pdf', { type: 'application/pdf' })] },
  });
}

describe('InvoiceAssetUpload parse failure (#338)', () => {
  it('lands on the parse-failed panel with the error when parsing rejects', async () => {
    vi.mocked(api.parseInvoicePdf).mockRejectedValue(new Error('parse failed: 500'));
    const { container, onSwitchManual } = renderUpload();
    pickPdf(container);
    expect(await screen.findByText(/couldn't auto-extract this invoice/i)).toBeInTheDocument();
    expect(screen.getByText(/parse failed: 500/)).toBeInTheDocument();
    expect(screen.queryByText('Upload an invoice PDF')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try another file/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /fill manually/i }));
    expect(onSwitchManual).toHaveBeenCalledTimes(1);
  });
});

describe('InvoiceAssetUpload per-draft create guard (#339)', () => {
  it('disables sibling create buttons and spins only the pending draft', async () => {
    vi.mocked(api.parseInvoicePdf).mockResolvedValue({
      drafts: [
        { name: 'Dell XPS 15', serialNumber: 'SN-XPS', category: 'LAPTOP', confidence: {} },
        { name: 'HP Monitor', serialNumber: 'SN-MON', category: 'LAPTOP', confidence: {} },
      ],
      source: 'digital',
      rawPreview: '',
      documentId: 'doc-1',
    });
    let resolveCreate!: (a: Asset) => void;
    vi.mocked(api.createAsset).mockImplementation(
      () => new Promise<Asset>((resolve) => { resolveCreate = resolve; }),
    );
    const { container } = renderUpload();
    pickPdf(container);
    const buttons = await screen.findAllByRole('button', { name: /add this asset/i });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);
    // Pending: the clicked draft spins (aria-busy via Button loading), every
    // create button is disabled, and a second click cannot re-fire.
    await waitFor(() => expect(buttons[0]).toHaveAttribute('aria-busy', 'true'));
    expect(buttons[0]).toBeDisabled();
    expect(buttons[1]).toBeDisabled();
    fireEvent.click(buttons[1]);
    expect(vi.mocked(api.createAsset)).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveCreate(CREATED);
    });
    expect(await screen.findByText(/asset created and invoice attached/i)).toBeInTheDocument();
    await waitFor(() => expect(buttons[1]).not.toBeDisabled());
    expect(vi.mocked(api.linkInvoiceDocument)).toHaveBeenCalledWith('doc-1', 'a-new');
  });
});
