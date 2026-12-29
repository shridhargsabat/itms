// skins/LegacyLogin.test.tsx
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { setThemeModeLocal } from '@/lib/theme';
import { LIQUID_GLASS_FILTER_ID } from '@/components/LiquidGlass';
import LegacyLogin from './LegacyLogin';
import { setMotionMode } from '@/motion/testing';

afterEach(() => {
  cleanup();
  localStorage.clear();
  setMotionMode('off');
});

const wrap = (ui: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient()}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>);
describe('legacy login freeze + Apple Liquid Glass upgrade', () => {
  it('renders the exact legacy structure', () => {
    const { container } = wrap(<LegacyLogin />);
    expect(screen.getByRole('heading', { name: 'ITMS' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('you@company.com')).toBeInTheDocument();
    expect(container.querySelector('.glass-card')).not.toBeNull();
    expect(container.querySelector('.animate-pulse-ring')).not.toBeNull();
    // Task 18 (UI-18): internal auth details (argon2, build hash) stay off the public card.
    expect(container.textContent).not.toMatch(/argon2/i);
  });

  it('activates rdev/liquid-glass-react SVG filter bank and specular surface when in Liquid Glass theme', () => {
    setThemeModeLocal('light');
    const { container } = wrap(<LegacyLogin />);
    expect(container.querySelector(`filter#${LIQUID_GLASS_FILTER_ID}`)).not.toBeNull();
    const card = container.querySelector('.glass-card');
    expect(card).toHaveAttribute('data-liquid-glass', 'active');
  });

  it('reduced mode: card reveal static, no delayed fade-up class, fields typable', () => {
    setMotionMode('reduced');
    const { container } = wrap(<LegacyLogin />);
    expect(container.querySelector('.animate-fade-up')).toBeNull();
    const reveal = container.querySelector('[data-mo-reveal]');
    expect(reveal).toHaveAttribute('data-mo-state', 'static');
    const email = screen.getByPlaceholderText('you@company.com') as HTMLInputElement;
    fireEvent.change(email, { target: { value: 'a@x.com' } });
    expect(email.value).toBe('a@x.com');
  });
});
