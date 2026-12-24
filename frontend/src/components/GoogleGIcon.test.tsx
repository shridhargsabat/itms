import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GoogleGIcon } from './GoogleGIcon';

describe('GoogleGIcon', () => {
  it('renders the official 4-colour G mark at the default size', () => {
    const { container } = render(<GoogleGIcon />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('width', '18');
    expect(svg).toHaveAttribute('height', '18');
    const fills = Array.from(container.querySelectorAll('path')).map((p) => p.getAttribute('fill'));
    expect(fills).toEqual(['#4285F4', '#34A853', '#FBBC05', '#EA4335']);
  });

  it('honours the size prop', () => {
    const { container } = render(<GoogleGIcon size={20} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', '20');
    expect(svg).toHaveAttribute('height', '20');
  });
});
