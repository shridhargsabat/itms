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
    deleteStagedDocument: vi.fn(),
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
  vi.mocked(api.deleteStagedDocument).mockResolvedValue(undefined);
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
    // A linked document must never be deleted on unmount.
    expect(vi.mocked(api.deleteStagedDocument)).not.toHaveBeenCalled();
  });
});

describe('InvoiceAssetUpload unit cost rendering', () => {
  it('renders unit cost via the shared money helper (₹, en-IN grouping — not browser locale)', async () => {
    vi.mocked(api.parseInvoicePdf).mockResolvedValue({
      drafts: [
        { name: 'Dell XPS 15', serialNumber: 'SN-XPS', category: 'LAPTOP', confidence: {}, unitCost: 1234567 },
      ],
      source: 'digital',
      rawPreview: '',
      documentId: 'doc-1',
    });
    const { container } = renderUpload();
    pickPdf(container);
    expect(await screen.findByText('₹12,34,567')).toBeInTheDocument();
  });
});

describe('InvoiceAssetUpload staged-document removal (#424 follow-through)', () => {
  async function stageOneDraft(container: HTMLElement) {
    vi.mocked(api.parseInvoicePdf).mockResolvedValue({
      drafts: [
        { name: 'Dell XPS 15', serialNumber: 'SN-XPS', category: 'LAPTOP', confidence: {} },
      ],
      source: 'digital',
      rawPreview: '',
      documentId: 'doc-1',
    });
    pickPdf(container);
    return screen.findByRole('button', { name: /remove file/i });
  }

  it('shows Remove file only once a document is staged, then resets to step 1 on 204', async () => {
    const { container } = renderUpload();
    expect(screen.queryByRole('button', { name: /remove file/i })).not.toBeInTheDocument();
    const removeBtn = await stageOneDraft(container);
    fireEvent.click(removeBtn);
    expect(await screen.findByText('Upload an invoice PDF')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('File removed.');
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledWith('doc-1');
    expect(screen.queryByRole('button', { name: /remove file/i })).not.toBeInTheDocument();
  });

  it('409 (linked) surfaces the server message inline and preserves the drafts', async () => {
    vi.mocked(api.deleteStagedDocument).mockRejectedValue(
      new api.ApiError(409, 'document is linked to an asset — unlink it from the asset instead'),
    );
    const { container } = renderUpload();
    const removeBtn = await stageOneDraft(container);
    // Edit a draft first so preservation is observable.
    const nameInput = screen.getByDisplayValue('Dell XPS 15');
    fireEvent.change(nameInput, { target: { value: 'Edited Name' } });
    fireEvent.click(removeBtn);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('document is linked to an asset');
    // Form preserved: edited draft still present, Remove re-enabled for retry.
    expect(screen.getByDisplayValue('Edited Name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /remove file/i })).not.toBeDisabled();
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledTimes(1);
  });

  it('404 resets quietly — back to step 1 with no alert', async () => {
    vi.mocked(api.deleteStagedDocument).mockRejectedValue(
      new api.ApiError(404, 'document not found'),
    );
    const { container } = renderUpload();
    const removeBtn = await stageOneDraft(container);
    fireEvent.click(removeBtn);
    expect(await screen.findByText('Upload an invoice PDF')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledWith('doc-1');
  });

  it('network error keeps entered data and shows an inline alert with retry', async () => {
    vi.mocked(api.deleteStagedDocument).mockRejectedValue(new Error('Failed to fetch'));
    const { container } = renderUpload();
    const removeBtn = await stageOneDraft(container);
    fireEvent.change(screen.getByDisplayValue('Dell XPS 15'), {
      target: { value: 'Edited Name' },
    });
    fireEvent.click(removeBtn);
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to fetch');
    expect(screen.getByDisplayValue('Edited Name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /remove file/i })).not.toBeDisabled();
  });

  it('pending guard prevents a double DELETE', async () => {
    let resolveDelete!: () => void;
    vi.mocked(api.deleteStagedDocument).mockImplementation(
      () => new Promise<void>((resolve) => { resolveDelete = resolve; }),
    );
    const { container } = renderUpload();
    const removeBtn = await stageOneDraft(container);
    fireEvent.click(removeBtn);
    await waitFor(() => expect(removeBtn).toHaveAttribute('aria-busy', 'true'));
    expect(removeBtn).toBeDisabled();
    fireEvent.click(removeBtn);
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveDelete();
    });
    expect(await screen.findByText('Upload an invoice PDF')).toBeInTheDocument();
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledTimes(1);
  });

  it('never deletes after a successful link (button hides, unmount is a no-op)', async () => {
    vi.mocked(api.parseInvoicePdf).mockResolvedValue({
      drafts: [
        { name: 'Dell XPS 15', serialNumber: 'SN-XPS', category: 'LAPTOP', confidence: {} },
        { name: 'HP Monitor', serialNumber: 'SN-MON', category: 'LAPTOP', confidence: {} },
      ],
      source: 'digital',
      rawPreview: '',
      documentId: 'doc-1',
    });
    vi.mocked(api.createAsset).mockResolvedValue(CREATED);
    const { container, unmount } = renderUpload();
    pickPdf(container);
    const [firstCreate] = await screen.findAllByRole('button', { name: /add this asset/i });
    fireEvent.click(firstCreate);
    expect(await screen.findByText(/asset created and invoice attached/i)).toBeInTheDocument();
    expect(vi.mocked(api.linkInvoiceDocument)).toHaveBeenCalledWith('doc-1', 'a-new');
    expect(screen.queryByRole('button', { name: /remove file/i })).not.toBeInTheDocument();
    unmount();
    expect(vi.mocked(api.deleteStagedDocument)).not.toHaveBeenCalled();
  });

  it('unmount with a staged (unlinked) document cleans it up best-effort', async () => {
    const { container, unmount } = renderUpload();
    await stageOneDraft(container);
    unmount();
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledWith('doc-1');
  });

  it('switching to manual entry from a staged-but-unusable parse cleans up best-effort', async () => {
    vi.mocked(api.parseInvoicePdf).mockResolvedValue({
      drafts: [],
      source: 'digital',
      rawPreview: '',
      documentId: 'doc-unusable',
      parseError: 'No readable text found in the PDF',
    });
    const { container, onSwitchManual } = renderUpload();
    pickPdf(container);
    expect(await screen.findByText(/couldn't auto-extract this invoice/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /fill manually/i }));
    expect(onSwitchManual).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.deleteStagedDocument)).toHaveBeenCalledWith('doc-unusable');
  });
});
