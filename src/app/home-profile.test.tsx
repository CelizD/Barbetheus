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
  it('links each actual catalog plan directly to the selected onboarding option', () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'legacy');
    render(<HomePage />);
    for (const plan of ['Starter', 'Growth', 'Enterprise']) {
      expect(screen.getByRole('link', { name: 'Comenzar con ' + plan })).toHaveAttribute(
        'href',
        '/onboarding?plan=' + plan.toLowerCase(),
      );
    }
    expect(screen.getByText('$499 MXN')).toBeInTheDocument();
    expect(screen.getByText('$1,499 MXN')).toBeInTheDocument();
    expect(screen.getByText('$4,999 MXN')).toBeInTheDocument();
  });
});
