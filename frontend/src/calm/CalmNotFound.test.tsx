import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import CalmNotFound from './CalmNotFound';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);

describe('CalmNotFound', () => {
  it('renders the glass-parity copy with a working dashboard link', () => {
    const { container } = render(
      <MemoryRouter>
        <CalmNotFound />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText(/doesn't exist or was moved/)).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'Back to dashboard' });
    expect(back).toHaveAttribute('href', '/');
    expect(back.className).toContain('calm-btn');
    expect(back.className).toContain('primary');

    expect(container.querySelector('.calm-center')).not.toBeNull();
    expect(container.querySelector('.calm-center-icon.accent')).not.toBeNull();
    expect(container.querySelector('.glass-card')).toBeNull();
  });
});
