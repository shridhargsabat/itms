import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AnimatedList } from './AnimatedList';
import { setMotionMode } from './testing';

afterEach(() => {
  cleanup();
  setMotionMode('off');
});

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `k${i}`, label: `row ${i}` }));

describe('AnimatedList', () => {
  it('animates with layout animation in full mode (never a hidden initial)', () => {
    setMotionMode('full');
    render(
      <AnimatedList items={items(3)} getKey={(t) => t.id} renderItem={(t) => <li>{t.label}</li>} />,
    );
    expect(document.querySelector('[data-mo-list="animated"]')).not.toBeNull();
    expect(screen.getByText('row 0')).toBeTruthy();
    expect(screen.getByText('row 2')).toBeTruthy();
  });

  it('falls back to plain rendering over 40 items', () => {
    setMotionMode('full');
    render(
      <AnimatedList items={items(41)} getKey={(t) => t.id} renderItem={(t) => <li>{t.label}</li>} />,
    );
    expect(document.querySelector('[data-mo-list="plain"]')).not.toBeNull();
    expect(screen.getByText('row 40')).toBeTruthy();
  });

  it('renders plainly in reduced/off modes', () => {
    for (const mode of ['reduced', 'off'] as const) {
      setMotionMode(mode);
      const { unmount } = render(
        <AnimatedList items={items(2)} getKey={(t) => t.id} renderItem={(t) => <li>{t.label}</li>} />,
      );
      expect(document.querySelector('[data-mo-list="plain"]')).not.toBeNull();
      expect(screen.getByText('row 1')).toBeTruthy();
      unmount();
    }
  });
});
