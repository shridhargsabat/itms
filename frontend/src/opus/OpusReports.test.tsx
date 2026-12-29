import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OpusReports, { formatCell, toText } from './OpusReports';
import { ApiError } from '@/api/client';
import type { ReportPayload, RepeatIncident, ReportColumn } from '@/api/types';
import { setMotionMode } from '@/motion/testing';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (!window.ResizeObserver) {
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}
window.HTMLElement.prototype.scrollIntoView = vi.fn();

const h = vi.hoisted(() => ({ getReport: vi.fn(), getRepeatIncidents: vi.fn() }));
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, ...h };
});

const TEAM: ReportPayload = {
  id: 'team-performance',
  title: 'Team performance',
  about: 'How many tickets each agent solved, how fast, and how many were on time.',
  group: 'Tickets',
  dated: true,
  columns: [
    { name: 'Agent', type: 'text' },
    { name: 'Solved', type: 'number' },
    { name: 'Typical hours to solve (median)', type: 'number' },
    { name: 'Solved on time', type: 'percent' },
    { name: 'Open now', type: 'number' },
  ],
  rows: [
    ['Ada Agent', 12, 5, 83, 3],
    ['Ben Agent', 0, null, null, 1],
  ],
  summary: '12 solved, 83% on time.',
  generated_for: 'Last 28 days, up to Dec 26, 2026',
};

const ASSETS: ReportPayload = {
  id: 'asset-register',
  title: 'Asset register',
  about: 'Every device with its owner, price and dates, for finance or an audit.',
  group: 'Devices',
  dated: false,
  columns: [
    { name: 'Tag', type: 'text' },
    { name: 'Category', type: 'text' },
    { name: 'Name', type: 'text' },
    { name: 'Serial', type: 'text' },
    { name: 'Assigned to', type: 'text' },
    { name: 'Status', type: 'text' },
    { name: 'Bought', type: 'date' },
    { name: 'Price', type: 'money' },
    { name: 'Cover ends', type: 'date' },
  ],
  rows: [
    ['AST-1', 'LAPTOP', 'ThinkPad X1', 'SN1', 'Ada', 'IN_STOCK', '2024-03-02', 1200, '2027-03-02'],
    ['AST-2', 'MONITOR', '=2+5 formula', 'SN2', null, 'RETIRED', '2022-01-15', 250, null],
  ],
  summary: '2 devices bought for ₹1,450, including retired ones.',
  generated_for: 'As of Dec 26, 2026',
};

const REPLACEMENT_EMPTY: ReportPayload = {
  id: 'replacement-plan',
  title: 'Replacement plan',
  about: "Devices to replace in the next 12 months, for next year's budget.",
  group: 'Devices',
  dated: false,
  columns: [
    { name: 'Tag', type: 'text' },
    { name: 'Name', type: 'text' },
    { name: 'Replace by', type: 'date' },
    { name: 'Price when bought', type: 'money' },
  ],
  rows: [],
  summary: 'No device is due for replacement.',
  generated_for: 'As of Dec 26, 2026',
};

const PAYLOADS: Record<string, ReportPayload> = {
  'team-performance': TEAM,
  'asset-register': ASSETS,
  'replacement-plan': REPLACEMENT_EMPTY,
};

const FINDINGS: RepeatIncident[] = [
  {
    title: 'Printer jam',
    ticketType: 'INCIDENT',
    count: 3,
    lastAt: '2026-11-20T10:00:00Z',
    assetTag: 'PRN-01',
    assetId: 'asset-1',
    ticketNumbers: ['T-1', 'T-2', 'T-3'],
  },
];

let writeText: ReturnType<typeof vi.fn>;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  setMotionMode('off');
});

beforeEach(() => {
  h.getReport.mockImplementation(async (id: string) => PAYLOADS[id] ?? TEAM);
  h.getRepeatIncidents.mockResolvedValue(FINDINGS);
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
});

function renderReports() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <OpusReports />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('OpusReports suite', () => {
  it('uses the shared page-head: one h1 "Reports", report title stays an h2 (audit #16)', async () => {
    renderReports();
    expect(await screen.findByText('12 solved, 83% on time.')).toBeTruthy();
    const h1s = screen.getAllByRole('heading', { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0].textContent).toBe('Reports');
    expect(h1s[0].closest('.op-page-head')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Team performance' })).toBeTruthy();
  });

  it('banner says "no on-time data" (never "0% on time") when every percent cell is null (audit #16)', async () => {
    h.getReport.mockResolvedValue({
      ...TEAM,
      rows: [['Ada Agent', 1, 2, null, 0]],
      summary: '1 ticket solved, with no on-time data.',
    });
    renderReports();
    expect(await screen.findByText('1 ticket solved, with no on-time data.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('0% on time');
    expect(screen.getAllByText('–').length).toBeGreaterThanOrEqual(1);
  });

  it('renders a dated payload: server summary verbatim, typed formatting, right-aligned numerics, null as –, footer with generated_for', async () => {
    renderReports();
    expect(await screen.findByText('12 solved, 83% on time.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Team performance' })).toBeTruthy();
    expect(screen.getByText('How many tickets each agent solved, how fast, and how many were on time.')).toBeTruthy();
    // percent + null
    expect(screen.getByText('83%')).toBeTruthy();
    expect(screen.getAllByText('–').length).toBeGreaterThanOrEqual(2);
    // numeric column right-aligned, text column not
    expect(screen.getByText('83%').closest('td')?.className).toContain('op-reports-num');
    expect(screen.getByText('Solved on time').className).toContain('op-reports-num');
    expect(screen.getByText('Ada Agent').closest('td')?.className).not.toContain('op-reports-num');
    // footer: filtered count + server generated_for
    expect(screen.getByText(/2 rows\. Last 28 days, up to Dec 26, 2026/)).toBeTruthy();
    expect(h.getReport).toHaveBeenCalledWith('team-performance', 28);
  });

  it('period Choice refetches with days=7', async () => {
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: 'Last 7 days' }));
    await waitFor(() => expect(h.getReport).toHaveBeenCalledWith('team-performance', 7));
  });

  it('undated report: no days sent, Find filters client-side over formatted rows, Clear restores, filtered-zero copy', async () => {
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: 'Asset register' }));
    expect(await screen.findByText('₹1,200')).toBeTruthy();
    expect(screen.getByText('2 Mar 2024')).toBeTruthy();
    expect(h.getReport.mock.calls.some((c) => c[0] === 'asset-register' && c[1] === undefined)).toBe(true);

    const find = screen.getByRole('searchbox', { name: 'Filter this report' });
    fireEvent.change(find, { target: { value: 'thinkpad' } });
    await waitFor(() => expect(screen.queryByText('AST-2')).toBeNull());
    expect(screen.getByText('ThinkPad X1')).toBeTruthy();
    expect(screen.getByText(/1 row of 2\. As of Dec 26, 2026/)).toBeTruthy();

    fireEvent.change(find, { target: { value: 'no-such-row' } });
    expect(await screen.findByText('No rows match your filter')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('ThinkPad X1')).toBeTruthy();
  });

  it('empty payload renders the server summary + "Nothing to report." (never an error) with all actions disabled', async () => {
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: 'Replacement plan' }));
    expect(await screen.findByText('No device is due for replacement.')).toBeTruthy();
    expect(screen.getByText('Nothing to report')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: /Copy for a spreadsheet/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Download CSV/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Print/ })).toBeDisabled();
  });

  it('Copy TSV copies the filtered rows, percent header suffixed, success state + role=status', async () => {
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: /Copy for a spreadsheet/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const tsv = String(writeText.mock.calls[0][0]);
    expect(tsv).toContain('Solved on time (%)');
    expect(tsv).toContain('Ada Agent\t12\t5\t83\t3');
    expect(tsv).toContain('\r\n');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Report copied');
  });

  it('Copy acts on FILTERED rows only', async () => {
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: 'Asset register' }));
    await screen.findByText('ThinkPad X1');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter this report' }), {
      target: { value: 'thinkpad' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Copy for a spreadsheet/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const tsv = String(writeText.mock.calls[0][0]);
    expect(tsv).toContain('ThinkPad X1');
    expect(tsv).not.toContain('MONITOR');
  });

  it('copy failure shows the exact inline role=status error', async () => {
    writeText.mockRejectedValue(new Error('denied'));
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: /Copy for a spreadsheet/ }));
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe(
        'Your browser blocked copying. Select the table and copy it by hand.',
      ),
    );
  });

  it('Download CSV writes BOM + escaped content, anchor attached before click, filename id-date', async () => {
    let capturedBlob: Blob | null = null;
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn((b: Blob) => {
        capturedBlob = b;
        return 'blob:fake-url';
      }),
      revokeObjectURL: vi.fn(),
    });
    let attachedAtClick = false;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      attachedAtClick = document.body.contains(this);
    });

    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: 'Asset register' }));
    await screen.findByText('ThinkPad X1');
    fireEvent.click(screen.getByRole('button', { name: /Download CSV/ }));

    expect(attachedAtClick).toBe(true);
    expect(capturedBlob).toBeTruthy();
    // Blob.text() decodes with BOM-stripping, so assert the BOM on raw bytes.
    const bytes = new Uint8Array(await (capturedBlob as unknown as Blob).arrayBuffer());
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf]);
    const text = await (capturedBlob as unknown as Blob).text();
    // formula-injection: the '=2+5 formula' string cell is apostrophe-prefixed
    expect(text).toContain("'=2+5 formula");
    // money stays raw numeric in the export
    expect(text).toContain(',1200,');
    const anchor = document.querySelector('a[href="blob:fake-url"]');
    expect(anchor).toBeNull();
  });

  it('Print calls window.print', async () => {
    const printSpy = vi.fn();
    vi.stubGlobal('print', printSpy);
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: /Print/ }));
    expect(printSpy).toHaveBeenCalledTimes(1);
  });

  it('switching report resets the Find filter and copied state', async () => {
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    fireEvent.click(screen.getByRole('button', { name: 'Asset register' }));
    await screen.findByText('ThinkPad X1');
    fireEvent.click(screen.getByRole('button', { name: /Copy for a spreadsheet/ }));
    await screen.findByRole('button', { name: 'Copied' });
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter this report' }), {
      target: { value: 'thinkpad' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Replacement plan' }));
    await screen.findByText('No device is due for replacement.');
    const find = screen.getByRole('searchbox', { name: 'Filter this report' }) as HTMLInputElement;
    expect(find.value).toBe('');
    expect(screen.getByRole('button', { name: /Copy for a spreadsheet/ })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it('403 renders the staff-only panel, not the generic error', async () => {
    h.getReport.mockRejectedValue(new ApiError(403, 'staff role required'));
    renderReports();
    expect(await screen.findByRole('heading', { name: 'Reports are for IT staff.' })).toBeTruthy();
    expect(screen.getByText(/Your role can't open reports/)).toBeTruthy();
    expect(screen.queryByText(/Couldn't load this report/)).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Today' }).getAttribute('href')).toBe('/');
  });

  it('generic load error shows the message with Retry and recovers', async () => {
    h.getReport.mockRejectedValueOnce(new Error('boom-reports'));
    renderReports();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-reports');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('12 solved, 83% on time.')).toBeTruthy();
  });

  it('mobile Report picker (ITMS Select) is present with grouped labels', async () => {
    renderReports();
    await screen.findByText('12 solved, 83% on time.');
    expect(screen.getByRole('button', { name: 'Report' })).toBeTruthy();
  });
});

describe('OpusReports repeat-incidents branch', () => {
  it('renders findings cards with counts, asset tag and ticket numbers', async () => {
    renderReports();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat incidents' }));
    expect(await screen.findByText('Printer jam')).toBeTruthy();
    expect(screen.getByText('PRN-01')).toBeTruthy();
    expect(screen.getByText('T-1')).toBeTruthy();
    expect(screen.getByText('1 finding')).toBeTruthy();
  });

  it('look-back Select refetches with the chosen window', async () => {
    renderReports();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat incidents' }));
    await screen.findByText('Printer jam');
    fireEvent.click(screen.getByRole('button', { name: 'Look back' }));
    fireEvent.click(await screen.findByRole('option', { name: '30 days' }));
    await waitFor(() =>
      expect(h.getRepeatIncidents.mock.calls.some((c) => c[0]?.days === 30 && c[0]?.min_count === 2)).toBe(true),
    );
  });

  it('Download CSV attaches the anchor before clicking and keeps the glass filename', async () => {
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:fake-url'),
      revokeObjectURL: vi.fn(),
    });
    let clickedAnchor: HTMLAnchorElement | null = null;
    let attachedAtClick = false;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clickedAnchor = this;
      attachedAtClick = document.body.contains(this);
    });

    renderReports();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat incidents' }));
    await screen.findByText('Printer jam');
    fireEvent.click(screen.getByRole('button', { name: /Download CSV/ }));

    expect(attachedAtClick).toBe(true);
    expect(clickedAnchor!.getAttribute('download')).toBe('repeat-incidents-90d.csv');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:fake-url');
  });

  it('empty findings render the glass empty copy with export disabled', async () => {
    h.getRepeatIncidents.mockResolvedValue([]);
    renderReports();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat incidents' }));
    expect(await screen.findByText(/No repeat patterns/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Download CSV/ })).toBeDisabled();
  });

  it('error state shows message + Retry and recovers', async () => {
    h.getRepeatIncidents.mockRejectedValueOnce(new Error('boom-repeat'));
    renderReports();
    fireEvent.click(screen.getByRole('button', { name: 'Repeat incidents' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('boom-repeat');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Printer jam')).toBeTruthy();
  });
});

describe('report text helpers (CSV/TSV escaping)', () => {
  const cols: ReportColumn[] = [
    { name: 'Word', type: 'text' },
    { name: 'On time', type: 'percent' },
    { name: 'Amount', type: 'money' },
  ];

  it('formula-injection escapes string cells starting = + - @ tab CR, in order before quoting', () => {
    const rows = [
      ['=2+5', 83, -5],
      ['+cmd', 1, 1],
      ['-2+3', 1, 1],
      ['@SUM(A1)', 1, 1],
      ['\t=x', 1, 1],
      ['\r=x', 1, 1],
      ['=a,b', 1, 1],
    ] as const;
    const lines = toText(cols, rows.map((r) => [...r]), ',').split('\r\n');
    expect(lines[0]).toBe('Word,On time (%),Amount');
    expect(lines[1]).toBe("'=2+5,83,-5");
    expect(lines[2]).toBe("'+cmd,1,1");
    expect(lines[3]).toBe("'-2+3,1,1");
    expect(lines[4]).toBe("'@SUM(A1),1,1");
    expect(lines[5]).toBe("'\t=x,1,1");
    // a CR cell is also quoted (the quote rule fires on \r) — escape, then quote
    expect(lines[6]).toBe("\"'\r=x\",1,1");
    // escape THEN quote: the prefixed cell still gets quoted for its comma
    expect(lines[7]).toBe("\"'=a,b\",1,1");
  });

  it('numbers are never formula-escaped; null exports empty; money stays raw', () => {
    const text = toText(cols, [[-5, null, 1200]], ',');
    expect(text.split('\r\n')[1]).toBe('-5,,1200');
  });

  it('quotes cells containing the separator, quotes or newlines, doubling quotes', () => {
    const text = toText(
      [{ name: 'C', type: 'text' }],
      [['a,b'], ['say "hi"'], ['a\nb'], ['plain']],
      ',',
    );
    const lines = text.split('\r\n');
    expect(lines[1]).toBe('"a,b"');
    expect(lines[2]).toBe('"say ""hi"""');
    expect(lines[3]).toBe('"a\nb"');
    expect(lines[4]).toBe('plain');
  });

  it('TSV joins with tabs and quotes on tab presence', () => {
    const text = toText([{ name: 'C', type: 'text' }], [['a\tb'], ['x']], '\t');
    expect(text).toBe('C\r\n"a\tb"\r\nx');
  });
});

describe('formatCell', () => {
  it('formats money, date, percent, number and text; null/empty is an en dash', () => {
    expect(formatCell(1200, { name: 'Price', type: 'money' })).toBe('₹1,200');
    expect(formatCell(1200.6, { name: 'Price', type: 'money' })).toBe('₹1,200.6');
    expect(formatCell('2024-03-02', { name: 'Bought', type: 'date' })).toBe('2 Mar 2024');
    expect(formatCell(83, { name: 'On time', type: 'percent' })).toBe('83%');
    expect(formatCell(5, { name: 'Solved', type: 'number' })).toBe('5');
    expect(formatCell('Ada', { name: 'Agent', type: 'text' })).toBe('Ada');
    expect(formatCell(null, { name: 'Agent', type: 'text' })).toBe('–');
    expect(formatCell('', { name: 'Agent', type: 'text' })).toBe('–');
  });
});

describe('OpusReports motion adoption (C10)', () => {
  const here = dirname(fileURLToPath(import.meta.url));

  it('C10: full mode reveals summary + panel and cascades only the first 12 rows', async () => {
    setMotionMode('full');
    h.getReport.mockResolvedValue({
      ...TEAM,
      rows: Array.from({ length: 15 }, (_, i) => [`Agent ${i}`, i, 5, 83, 3]),
    });
    renderReports();
    expect(await screen.findByText('12 solved, 83% on time.')).toBeTruthy();
    // Summary rides the immediate-animation StaggerItem (no Reveal pending state).
    expect(document.querySelector('.op-reports-finding')).toHaveAttribute('data-mo-item');
    // Panel-swap StaggerItem wraps the table body.
    expect(document.querySelector('.op-reports-scroll')?.closest('[data-mo-item]')).not.toBeNull();
    expect(document.querySelector('[data-mo-reveal]')).toBeNull();
    const rows = document.querySelectorAll('.op-reports tbody tr');
    expect(rows).toHaveLength(15);
    rows.forEach((r, i) => {
      if (i < 12) expect(r).toHaveAttribute('data-mo-item');
      else expect(r).not.toHaveAttribute('data-mo-item');
    });
  });

  it('C10: reduced mode renders summary + rows with no entrances', async () => {
    setMotionMode('reduced');
    renderReports();
    expect(await screen.findByText('12 solved, 83% on time.')).toBeTruthy();
    expect(await screen.findByText('Ada Agent')).toBeTruthy();
    expect(document.querySelectorAll('[data-mo-item]')).toHaveLength(0);
    expect(document.querySelector('[data-mo-reveal]')).toBeNull();
  });

  it('C10: report print output is unchanged — print block intact, entrances finite backwards-only', () => {
    const opusCss = readFileSync(resolve(here, 'opus.css'), 'utf8');
    const printBlock = opusCss.match(/@media print\s*{([\s\S]*?)\n}/)?.[1] ?? '';
    // Existing print contract (also pinned in opus-css.test.ts) still holds.
    expect(printBlock).toContain('[data-family="opus"] .op-reports-nav');
    expect(printBlock).toContain('[data-family="opus"] .op-reports-tools');
    expect(printBlock).toContain('display: none !important');
    expect(printBlock).toContain('overflow: visible');
    expect(printBlock).toContain('[data-family="opus"] .op-reports-finding');
    expect(printBlock).toContain('background: none');
    // No entrance opacity/transform is applied by the print rules themselves.
    expect(printBlock).not.toMatch(/opacity|transform/);
    // Reports must not use Reveal: its pending state (.mo-reveal:not(.mo-revealed))
    // statically applies opacity/transform with no @media print reset anywhere,
    // so a tall/unrevealed panel would print faded+offset. StaggerItem is an
    // immediate finite animation with no pending state.
    const reportsSrc = readFileSync(resolve(here, 'OpusReports.tsx'), 'utf8');
    expect(reportsSrc).not.toContain('<Reveal');
    expect(reportsSrc).not.toMatch(/import \{[^}]*\bReveal\b/);
    expect(reportsSrc).toContain('<StaggerItem');
    // The shared entrances Reports uses are finite backwards-only: at rest
    // (incl. print) elements carry their own styles — no forwards fill.
    const motionCss = readFileSync(resolve(here, '../motion/motion.css'), 'utf8');
    expect(motionCss).toMatch(/\.mo-stagger-item,[\s\S]*?animation: mo-rise-sm var\(--mo-base\) var\(--mo-ease-enter\) backwards;/);
    expect(motionCss).not.toMatch(/animation:[^;]*(forwards|both)/);
  });
});
