'use client';

import { useEffect, useState } from 'react';
import { THEME_STORAGE_KEY, THEMES, applyTheme, parseTheme, type Theme } from './theme';

const LABELS: Record<Theme, { es: string; en: string }> = {
  light: { es: 'Claro', en: 'Light' },
  dark: { es: 'Oscuro', en: 'Dark' },
  'high-contrast': { es: 'Contraste', en: 'Contrast' },
};

/** Light / dark / high-contrast switch, persisted locally (parity with QSS themes). */
export function ThemeSwitcher({ locale = 'es' }: { readonly locale?: 'es' | 'en' }) {
  const [theme, setTheme] = useState<Theme>('light');

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    } catch {
      stored = null;
    }
    const initial = parseTheme(stored);
    setTheme(initial);
    applyTheme(initial);
  }, []);

  const choose = (next: Theme) => {
    setTheme(next);
    applyTheme(next);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* storage unavailable: the choice still applies for this visit */
    }
  };

  return (
    <div
      className="bt-theme-switch"
      role="group"
      aria-label={locale === 'es' ? 'Tema visual' : 'Visual theme'}
    >
      {THEMES.map((id) => (
        <button key={id} type="button" aria-pressed={theme === id} onClick={() => choose(id)}>
          {LABELS[id][locale]}
        </button>
      ))}
    </div>
  );
}
