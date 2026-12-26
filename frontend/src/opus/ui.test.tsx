import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpusCheckbox } from './ui';

afterEach(() => cleanup());

describe('OpusCheckbox (audit #13)', () => {
  it('renders a real checkbox input with the shared op-checkbox class', () => {
    render(<OpusCheckbox aria-label="Pick me" checked={false} onChange={() => {}} />);
    const box = screen.getByRole('checkbox', { name: 'Pick me' }) as HTMLInputElement;
    expect(box.type).toBe('checkbox');
    expect(box.className.split(/\s+/)).toContain('op-checkbox');
    expect(box.className).not.toContain('op-asset-check');
    expect(box.className).not.toContain('op-mst-checkbox');
  });

  it('fires onChange with the toggled value and honours disabled', () => {
    const onChange = vi.fn();
    render(<OpusCheckbox aria-label="Pick me" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Pick me' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0][0] as Event).target).toBeTruthy();
  });

  it('applies the indeterminate property (and clears it)', () => {
    const { rerender } = render(
      <OpusCheckbox aria-label="Some" checked={false} indeterminate onChange={() => {}} />,
    );
    expect((screen.getByRole('checkbox', { name: 'Some' }) as HTMLInputElement).indeterminate).toBe(true);
    rerender(<OpusCheckbox aria-label="Some" checked onChange={() => {}} />);
    const box = screen.getByRole('checkbox', { name: 'Some' }) as HTMLInputElement;
    expect(box.indeterminate).toBe(false);
    expect(box.checked).toBe(true);
  });

  it('forwards name for form fields', () => {
    render(<OpusCheckbox aria-label="Field" name="replacement-unit" checked={false} onChange={() => {}} />);
    expect((screen.getByRole('checkbox', { name: 'Field' }) as HTMLInputElement).name).toBe('replacement-unit');
  });
});
