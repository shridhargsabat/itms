import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AnimatedList } from './AnimatedList';
import { setMotionMode } from './testing';

afterEach(() => {
  cleanup();
  setMotionMode('off');
});

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `k${i}`, label: `row ${i}` }));

// Fixture renders a bare <button> (like the OpusTickets board card) — the
// list-item wrapper is AnimatedList's job, never the consumer's. A fixture
// returning <li> itself would mask a missing wrapper in the plain path.
const renderButton = (t: { label: string }) => <button type="button">{t.label}</button>;

function expectListItems(kind: 'plain' | 'animated', count: number) {
  const list = document.querySelector(`[data-mo-list="${kind}"]`);
  expect(list).not.toBeNull();
  expect([...list!.children].every((el) => el.tagName === 'LI')).toBe(true);
  expect(list!.querySelectorAll(':scope > li')).toHaveLength(count);
  expect(screen.getAllByRole('listitem')).toHaveLength(count);
  expect(list!.querySelector('li li')).toBeNull();
  const first = screen.getByRole('button', { name: 'row 0' });
  expect(first.parentElement?.tagName).toBe('LI');
  expect(first.parentElement?.parentElement).toBe(list);
  return list!;
}

describe('AnimatedList', () => {
  it('animates with layout animation in full mode (never a hidden initial) and wraps items in li', () => {
    setMotionMode('full');
    render(<AnimatedList items={items(3)} getKey={(t) => t.id} renderItem={renderButton} />);
    const list = expectListItems('animated', 3);
    expect(list.tagName).toBe('UL');
    expect(screen.getByText('row 2')).toBeTruthy();
  });

  it('wraps items in li in the plain path over 40 items', () => {
    setMotionMode('full');
    render(<AnimatedList items={items(41)} getKey={(t) => t.id} renderItem={renderButton} />);
    expectListItems('plain', 41);
    expect(screen.getByText('row 40')).toBeTruthy();
  });

  it('wraps items in li in reduced/off modes', () => {
    for (const mode of ['reduced', 'off'] as const) {
      setMotionMode(mode);
      const { unmount } = render(
        <AnimatedList items={items(2)} getKey={(t) => t.id} renderItem={renderButton} />,
      );
      expectListItems('plain', 2);
      unmount();
    }
  });

  it('wraps ol items in li in the plain path', () => {
    setMotionMode('reduced');
    render(<AnimatedList as="ol" items={items(2)} getKey={(t) => t.id} renderItem={renderButton} />);
    const list = expectListItems('plain', 2);
    expect(list.tagName).toBe('OL');
  });

  it('keeps div containers wrapper-free in the plain path', () => {
    setMotionMode('reduced');
    render(<AnimatedList as="div" items={items(2)} getKey={(t) => t.id} renderItem={renderButton} />);
    const list = document.querySelector('[data-mo-list="plain"]');
    expect(list?.tagName).toBe('DIV');
    expect([...list!.children].every((el) => el.tagName === 'BUTTON')).toBe(true);
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
});
