import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ThemeSwitcher } from './ThemeSwitcher';
import { THEME_STORAGE_KEY, applyTheme, parseTheme } from './theme';

describe('theme', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  afterEach(cleanup);

  it('parses only known themes', () => {
    expect(parseTheme('dark')).toBe('dark');
    expect(parseTheme('high-contrast')).toBe('high-contrast');
    expect(parseTheme('neon')).toBe('light');
    expect(parseTheme(null)).toBe('light');
  });

  it('applies and clears the data-theme attribute', () => {
    applyTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    applyTheme('light');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
  });

  it('restores the stored theme and persists a new choice', () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'high-contrast');
    render(<ThemeSwitcher locale="en" />);
    expect(document.documentElement.getAttribute('data-theme')).toBe('high-contrast');
    expect(screen.getByRole('button', { name: 'Contrast' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dark' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
  });
});
