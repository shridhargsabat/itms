import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { GoogleSsoButton } from './GoogleSsoButton';

afterEach(() => cleanup());

describe('GoogleSsoButton', () => {
  it('renders the OAuth start anchor with the Google G icon', () => {
    render(<GoogleSsoButton />);
    const link = screen.getByRole('link', { name: /continue with google/i });
    expect(link).toHaveAttribute('href', '/api/v1/auth/oauth/start');
    expect(link.querySelector('svg')).not.toBeNull();
  });

  it('appends the layout className and carries the white-button styling', () => {
    render(<GoogleSsoButton className="mt-2.5" />);
    const link = screen.getByRole('link', { name: /continue with google/i });
    expect(link).toHaveClass('google-sso-btn');
    expect(link).toHaveClass('mt-2.5');
    expect(link.style.minHeight).toBe('44px');
    expect(link.style.background).toBe('rgb(255, 255, 255)');
  });
});
