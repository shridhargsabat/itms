import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BoldLogin from './BoldLogin';
import { setMotionMode } from '@/motion/testing';
afterEach(() => { cleanup(); setMotionMode('off'); });
vi.mock('@/api/client', async (importOriginal) => {
  const mod = await importOriginal<typeof import('@/api/client')>();
  return { ...mod, getOAuthStatus: () => Promise.resolve({ enabled: true, client_id_set: true, demo_enabled: true }) };
});
const wrap = () => render(
  <QueryClientProvider client={new QueryClient()}><MemoryRouter><BoldLogin /></MemoryRouter></QueryClientProvider>);
describe('bold skin R1 contract', () => {
  it('carries every auth path', async () => {
    wrap();
    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    // Exact: the show/hide toggle is aria-labeled "Show password" by design,
    // so a loose /password/i would match two elements.
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /sign in/i })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /demo/i })).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /google/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /forgot/i })).toBeInTheDocument();
  });

  it('reduced mode: no bespoke keyframes, form reveal static and typable', () => {
    setMotionMode('reduced');
    const { container } = wrap();
    expect(container.querySelector('style')).toBeNull();
    expect(container.querySelector('.bold-blob')).toBeNull();
    const reveal = container.querySelector('[data-mo-reveal]');
    expect(reveal).toHaveAttribute('data-mo-state', 'static');
    const email = screen.getByLabelText(/email/i) as HTMLInputElement;
    fireEvent.change(email, { target: { value: 'a@x.com' } });
    expect(email.value).toBe('a@x.com');
  });
});
