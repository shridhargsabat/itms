import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import NeuNotFound from './NeuNotFound';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);

describe('NeuNotFound', () => {
  it('renders the glass-parity copy with a working dashboard link', () => {
    const { container } = render(
      <MemoryRouter>
        <NeuNotFound />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText(/doesn't exist or was moved/)).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'Back to dashboard' });
    expect(back).toHaveAttribute('href', '/');
    expect(back.className).toContain('neu-btn');
    expect(back.className).toContain('primary');

    expect(container.querySelector('.neu-center')).not.toBeNull();
    expect(container.querySelector('.neu-center-icon.accent')).not.toBeNull();
    expect(container.querySelector('.glass-card')).toBeNull();
  });
});
