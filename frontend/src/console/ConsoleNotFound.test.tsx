import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import ConsoleNotFound from './ConsoleNotFound';

// RTL auto-cleanup needs globals (off in this repo), so clean up explicitly.
afterEach(cleanup);

describe('ConsoleNotFound', () => {
  it('renders the glass-parity copy with a working dashboard link', () => {
    const { container } = render(
      <MemoryRouter>
        <ConsoleNotFound />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText(/doesn't exist or was moved/)).toBeInTheDocument();
    const back = screen.getByRole('link', { name: 'Back to dashboard' });
    expect(back).toHaveAttribute('href', '/');
    expect(back.className).toContain('con-btn');
    expect(back.className).toContain('primary');

    expect(container.querySelector('.con-center')).not.toBeNull();
    expect(container.querySelector('.con-center-icon.accent')).not.toBeNull();
    expect(container.querySelector('.glass-card')).toBeNull();
  });
});
