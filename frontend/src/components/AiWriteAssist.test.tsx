import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AiWriteAssist, {
  AI_ASSIST_MIN_CHARS,
  aiAssistSummary,
  countWords,
  isAiAssistReady,
} from './AiWriteAssist';
import Modal from './Modal';
import { aiTextAssist } from '@/api/client';
import type { AiAssistField } from '@/api/types';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, aiTextAssist: vi.fn() };
});

window.HTMLElement.prototype.scrollIntoView = vi.fn();

const mockAssist = vi.mocked(aiTextAssist);

function setUser() {
  localStorage.setItem(
    'itms_user',
    JSON.stringify({ id: 'u-1', email: 't@itms.local', name: 'T User', role: 'AGENT', department: 'IT' }),
  );
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Harness({ field = 'ticket_reply' as AiAssistField, initial = '' }: { field?: AiAssistField; initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <label htmlFor="harness-text">Reply</label>
      <textarea id="harness-text" value={value} onChange={(e) => setValue(e.target.value)} />
      <AiWriteAssist value={value} onApply={setValue} field={field} textareaId="harness-text" />
    </div>
  );
}

const LONG = 'please fix my lapttop it is brokn';

beforeEach(() => {
  setUser();
});

describe('AiWriteAssist pure helpers', () => {
  it('counts words across whitespace runs', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('  one  two\nthree ')).toBe(3);
  });

  it(`enables the trigger only at >= ${AI_ASSIST_MIN_CHARS} trimmed chars`, () => {
    expect(isAiAssistReady('short')).toBe(false);
    expect(isAiAssistReady('  1234567890  ')).toBe(true);
    expect(isAiAssistReady('         ')).toBe(false);
  });

  it('summarises no-change vs word count', () => {
    expect(aiAssistSummary('hello world', 'hello world ')).toBe('No changes suggested');
    expect(aiAssistSummary('hello world', 'Hello brave new world')).toBe('4 words');
  });
});

describe('AiWriteAssist trigger', () => {
  it('is disabled under 10 chars with a title saying why', () => {
    render(<Harness initial="too short" />);
    const trigger = screen.getByRole('button', { name: 'Improve writing' });
    expect(trigger).toBeDisabled();
    expect(trigger.getAttribute('title')).toMatch(/at least 10 characters/);
  });

  it('enables at 10+ chars', () => {
    render(<Harness initial={LONG} />);
    expect(screen.getByRole('button', { name: 'Improve writing' })).not.toBeDisabled();
  });

  it('renders nothing when signed out', () => {
    localStorage.clear();
    render(<Harness initial={LONG} />);
    expect(screen.queryByRole('button', { name: 'Improve writing' })).toBeNull();
  });
});

describe('AiWriteAssist panel', () => {
  it('opens with 4 modes, requests proofread first, shows loading, never auto-applies', async () => {
    const pending = deferred<{ suggestion: string; mode: 'proofread'; model: string }>();
    mockAssist.mockReturnValue(pending.promise);
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));

    expect(mockAssist).toHaveBeenCalledTimes(1);
    expect(mockAssist.mock.calls[0][0]).toEqual({ mode: 'proofread', text: LONG, field: 'ticket_reply' });
    const panel = screen.getByRole('region', { name: 'Writing assistant' });
    expect(screen.getByRole('button', { name: 'Fix spelling & grammar' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Rewrite' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Shorter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More formal' })).toBeInTheDocument();
    // Loading state + focus moved into the panel.
    expect(panel.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(withinPanel(panel).getByText(/Checking your writing/)).toBeInTheDocument();
    expect(panel.contains(document.activeElement)).toBe(true);

    pending.resolve({ suggestion: 'Please fix my laptop, it is broken.', mode: 'proofread', model: 'mimo-v2.5' });
    expect(await screen.findByText('Please fix my laptop, it is broken.')).toBeInTheDocument();
    expect(screen.getByText('Suggestion ready')).toBeInTheDocument();
    // Never auto-applied: the textarea still holds the original text.
    expect(screen.getByLabelText('Reply')).toHaveValue(LONG);
  });

  it('mode switch re-requests with the new mode on the same snapshot', async () => {
    mockAssist
      .mockResolvedValueOnce({ suggestion: 'Fixed.', mode: 'proofread', model: 'mimo-v2.5' })
      .mockResolvedValueOnce({ suggestion: 'Rewritten.', mode: 'reframe', model: 'mimo-v2.5' });
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    expect(await screen.findByText('Fixed.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Rewrite' }));
    await waitFor(() => expect(mockAssist).toHaveBeenCalledTimes(2));
    expect(mockAssist.mock.calls[1][0]).toEqual({ mode: 'reframe', text: LONG, field: 'ticket_reply' });
    expect(screen.getByRole('button', { name: 'Rewrite' })).toHaveAttribute('aria-pressed', 'true');
    expect(await screen.findByText('Rewritten.')).toBeInTheDocument();
  });

  it('Use suggestion applies, closes, and returns focus to the textarea', async () => {
    mockAssist.mockResolvedValue({ suggestion: 'Please fix my laptop.', mode: 'proofread', model: 'mimo-v2.5' });
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use suggestion' }));

    await waitFor(() => expect(screen.queryByRole('region', { name: 'Writing assistant' })).toBeNull());
    expect(screen.getByLabelText('Reply')).toHaveValue('Please fix my laptop.');
    expect(document.activeElement).toBe(screen.getByLabelText('Reply'));
  });

  it('Try again re-requests the current mode', async () => {
    mockAssist
      .mockResolvedValueOnce({ suggestion: 'First pass.', mode: 'proofread', model: 'mimo-v2.5' })
      .mockResolvedValueOnce({ suggestion: 'Second pass.', mode: 'proofread', model: 'mimo-v2.5' });
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    expect(await screen.findByText('First pass.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Second pass.')).toBeInTheDocument();
    expect(mockAssist).toHaveBeenCalledTimes(2);
  });

  it('error state shows the plain message (never the raw error) + Retry re-requests', async () => {
    mockAssist
      .mockRejectedValueOnce(new Error('provider exploded: secret-token-123'))
      .mockResolvedValueOnce({ suggestion: 'Recovered text.', mode: 'proofread', model: 'mimo-v2.5' });
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Writing assistant is unavailable right now — try again');
    expect(screen.queryByText(/secret-token-123/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Recovered text.')).toBeInTheDocument();
    expect(mockAssist).toHaveBeenCalledTimes(2);
  });

  it('Escape closes and returns focus to the trigger; close aborts the in-flight call', async () => {
    const pending = deferred<{ suggestion: string; mode: 'proofread'; model: string }>();
    mockAssist.mockReturnValue(pending.promise);
    render(<Harness initial={LONG} />);
    const trigger = screen.getByRole('button', { name: 'Improve writing' });
    fireEvent.click(trigger);
    const panel = screen.getByRole('region', { name: 'Writing assistant' });
    const signal = mockAssist.mock.calls[0][1]?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    fireEvent.keyDown(panel, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Writing assistant' })).toBeNull());
    expect(signal?.aborted).toBe(true);
    expect(document.activeElement).toBe(trigger);
  });

  it('Dismiss aborts an in-flight call too', async () => {
    const pending = deferred<{ suggestion: string; mode: 'proofread'; model: string }>();
    mockAssist.mockReturnValue(pending.promise);
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(mockAssist.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.queryByRole('region', { name: 'Writing assistant' })).toBeNull();
  });

  it('editing the source while open closes the panel without stealing focus', async () => {
    mockAssist.mockResolvedValue({ suggestion: 'Fixed text here.', mode: 'proofread', model: 'mimo-v2.5' });
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    expect(await screen.findByText('Fixed text here.')).toBeInTheDocument();

    const textarea = screen.getByLabelText('Reply');
    fireEvent.change(textarea, { target: { value: `${LONG} now with more detail` } });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Writing assistant' })).toBeNull());
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Improve writing' }));
  });

  it('out-of-order responses: a stale first reply never overwrites the latest mode', async () => {
    const first = deferred<{ suggestion: string; mode: 'proofread'; model: string }>();
    const second = deferred<{ suggestion: string; mode: 'reframe'; model: string }>();
    mockAssist.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    // Mode switch while the proofread request is still in flight.
    fireEvent.click(screen.getByRole('button', { name: 'Rewrite' }));
    expect(mockAssist).toHaveBeenCalledTimes(2);
    expect(mockAssist.mock.calls[0][1]?.signal?.aborted).toBe(true);

    // The second (latest) response lands first…
    await act(async () => {
      second.resolve({ suggestion: 'Rewritten latest text.', mode: 'reframe', model: 'mimo-v2.5' });
    });
    expect(await screen.findByText('Rewritten latest text.')).toBeInTheDocument();

    // …then the stale first response arrives — it must be dropped.
    await act(async () => {
      first.resolve({ suggestion: 'Stale proofread text.', mode: 'proofread', model: 'mimo-v2.5' });
    });
    expect(screen.queryByText('Stale proofread text.')).toBeNull();
    expect(screen.getByText('Rewritten latest text.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rewrite' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('Escape inside a glass Modal closes only the panel; a second Escape closes the modal', async () => {
    const onClose = vi.fn();
    mockAssist.mockResolvedValue({ suggestion: 'Fixed inside modal.', mode: 'proofread', model: 'mimo-v2.5' });
    render(
      <Modal title="New Ticket" onClose={onClose}>
        <Harness initial={LONG} />
      </Modal>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    expect(await screen.findByText('Fixed inside modal.')).toBeInTheDocument();
    expect(document.querySelector('[data-ai-panel-open]')).not.toBeNull();

    // Escape #1 (real sequence): window keydown, then the browser's cancel.
    fireEvent.keyDown(window, { key: 'Escape' });
    const dialog = screen.getByRole('dialog') as HTMLDialogElement;
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('region', { name: 'Writing assistant' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog.open).toBe(true);

    // Escape #2: panel closed — the modal closes normally.
    fireEvent.keyDown(window, { key: 'Escape' });
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows "No changes suggested" and disables Use when the suggestion equals the input', async () => {
    mockAssist.mockResolvedValue({ suggestion: LONG, mode: 'proofread', model: 'mimo-v2.5' });
    render(<Harness initial={LONG} />);
    fireEvent.click(screen.getByRole('button', { name: 'Improve writing' }));
    expect(await screen.findByText('No changes suggested')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use suggestion' })).toBeDisabled();
  });
});

// Small local helper so the loading assertion reads inside the panel subtree.
function withinPanel(panel: HTMLElement) {
  return {
    getByText: (matcher: RegExp) => {
      const matches = Array.from(panel.querySelectorAll('p')).filter((el) => matcher.test(el.textContent ?? ''));
      if (!matches.length) throw new Error(`no <p> matching ${matcher} in panel`);
      return matches[0];
    },
  };
}
