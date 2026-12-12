import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import HomePage from './page';

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe('Commercial MVP landing', () => {
  it('removes public registration and deferred features when opted in', () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    render(<HomePage />);
    expect(
      screen.getByRole('heading', { name: 'Tu barbería, organizada en un solo lugar.' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/inventario/i)).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/onboarding"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Iniciar sesión' })).toHaveAttribute('href', '/login');
  });
});
