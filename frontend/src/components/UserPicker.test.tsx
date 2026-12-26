import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UserPicker from './UserPicker';
import * as api from '@/api/client';
import type { UserRecord } from '@/api/types';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, listUsers: vi.fn() };
});

const PRIYA: UserRecord = {
  id: 'u-priya',
  email: 'priya.sharma@example.com',
  name: 'Priya Sharma',
  role: 'AGENT',
  department: 'IT',
  active: true,
  created_at: '',
};
const ARJUN: UserRecord = {
  id: 'u-arjun',
  email: 'arjun.mehta@example.com',
  name: 'Arjun Mehta',
  role: 'EMPLOYEE',
  department: 'HR',
  active: true,
  created_at: '',
};

beforeEach(() => {
  vi.mocked(api.listUsers).mockResolvedValue({ items: [PRIYA, ARJUN], total: 2 });
});

/** Controlled harness so selections flow back through `value` like a real parent. */
function Harness({
  onChangeSpy,
  initial = null,
  disabled = false,
  required = false,
}: {
  onChangeSpy?: (id: string | null) => void;
  initial?: string | null;
  disabled?: boolean;
  required?: boolean;
}) {
  const [value, setValue] = useState<string | null>(initial);
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <UserPicker
        idPrefix="test-user"
        ariaLabel="Assigned to"
        value={value}
        onChange={(id) => {
          setValue(id);
          onChangeSpy?.(id);
        }}
        disabled={disabled}
        required={required}
      />
      <button type="button" onClick={() => setValue(null)}>
        external-clear
      </button>
    </QueryClientProvider>
  );
}

describe('UserPicker', () => {
  it('filters by name and email as you type, and says when nothing matches', async () => {
    render(<Harness />);
    const combo = await screen.findByRole('combobox', { name: /assigned to/i });
    expect(combo).toHaveAttribute('placeholder', 'Search users…');

    fireEvent.change(combo, { target: { value: 'priya' } });
    expect(await screen.findByRole('option', { name: /priya sharma/i })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /arjun/i })).not.toBeInTheDocument();

    fireEvent.change(combo, { target: { value: 'arjun.mehta@' } });
    expect(await screen.findByRole('option', { name: /arjun mehta/i })).toBeInTheDocument();

    fireEvent.change(combo, { target: { value: 'nobody-xyz' } });
    expect(await screen.findByText(/no users match “nobody-xyz”/i)).toBeInTheDocument();
  });

  it('selects with ArrowDown + Enter and shows "Name (email)"', async () => {
    const onChange = vi.fn();
    render(<Harness onChangeSpy={onChange} />);
    const combo = (await screen.findByRole('combobox', { name: /assigned to/i })) as HTMLInputElement;

    fireEvent.focus(combo);
    expect(await screen.findAllByRole('option')).toHaveLength(2);
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(combo).toHaveAttribute('aria-activedescendant', 'test-user-opt-u-arjun');
    fireEvent.keyDown(combo, { key: 'Enter' });

    await waitFor(() => expect(onChange).toHaveBeenCalledWith('u-arjun'));
    expect(combo.value).toBe('Arjun Mehta (arjun.mehta@example.com)');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('does not select on the IME-confirming Enter (keyCode 229)', async () => {
    const onChange = vi.fn();
    render(<Harness onChangeSpy={onChange} />);
    const combo = await screen.findByRole('combobox', { name: /assigned to/i });
    fireEvent.focus(combo);
    await screen.findAllByRole('option');

    fireEvent.keyDown(combo, { key: 'Enter', keyCode: 229 });
    expect(onChange).not.toHaveBeenCalledWith(expect.anything());
    expect(screen.getByRole('listbox')).toBeInTheDocument();
  });

  it('selects on option mousedown and clearing the text clears the selection', async () => {
    const onChange = vi.fn();
    render(<Harness onChangeSpy={onChange} />);
    const combo = (await screen.findByRole('combobox', { name: /assigned to/i })) as HTMLInputElement;

    fireEvent.change(combo, { target: { value: 'priya' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: /priya sharma/i }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('u-priya'));
    expect(combo.value).toBe('Priya Sharma (priya.sharma@example.com)');

    onChange.mockClear();
    fireEvent.change(combo, { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('Escape closes the list without selecting', async () => {
    const onChange = vi.fn();
    render(<Harness onChangeSpy={onChange} />);
    const combo = await screen.findByRole('combobox', { name: /assigned to/i });
    fireEvent.focus(combo);
    await screen.findAllByRole('option');

    fireEvent.keyDown(combo, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(combo).toHaveAttribute('aria-expanded', 'false');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('shows the label for a preset value and clears when the parent clears it', async () => {
    render(<Harness initial="u-priya" />);
    const combo = (await screen.findByRole('combobox', { name: /assigned to/i })) as HTMLInputElement;
    await waitFor(() => expect(combo.value).toBe('Priya Sharma (priya.sharma@example.com)'));

    fireEvent.click(screen.getByRole('button', { name: /external-clear/i }));
    await waitFor(() => expect(combo.value).toBe(''));
  });

  it('reopening after selection resets the query but keeps the selection', async () => {
    render(<Harness />);
    const combo = (await screen.findByRole('combobox', { name: /assigned to/i })) as HTMLInputElement;
    fireEvent.change(combo, { target: { value: 'priya' } });
    fireEvent.mouseDown(await screen.findByRole('option', { name: /priya sharma/i }));
    expect(combo.value).toBe('Priya Sharma (priya.sharma@example.com)');

    fireEvent.blur(combo);
    fireEvent.focus(combo);
    expect(combo.value).toBe('');
    expect(await screen.findAllByRole('option')).toHaveLength(2);
  });

  it('disabled: input is disabled and the list never opens', async () => {
    render(<Harness disabled required />);
    const combo = await screen.findByRole('combobox', { name: /assigned to/i });
    expect(combo).toBeDisabled();
    expect(combo).toHaveAttribute('aria-required', 'true');
    fireEvent.focus(combo);
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
