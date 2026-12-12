'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function PwaRegistrar({ mvp = false }: { readonly mvp?: boolean }) {
  const path = usePathname();
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    if (window.isSecureContext && 'serviceWorker' in navigator) {
      void navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .catch(() => {
          // Installation may be unavailable in this browser.
        });
    }
    const onPrompt = (event: Event) => {
      if (!mvp) return;
      event.preventDefault();
      setPrompt(event as InstallPrompt);
    };
    const onInstalled = () => {
      setInstalled(true);
      setPrompt(null);
      setHelp(false);
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (mvp && event.persisted) window.location.reload();
    };
    setInstalled(
      window.matchMedia('(display-mode: standalone)').matches ||
        Boolean((navigator as Navigator & { standalone?: boolean }).standalone),
    );
    const onExpired = () => {
      if (mvp) window.location.replace('/login');
    };
    window.addEventListener('barbetheus:session-expired', onExpired);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('barbetheus:session-expired', onExpired);
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [mvp]);

  async function install() {
    if (!prompt) {
      setHelp((value) => !value);
      return;
    }
    setPrompt(null);
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice.outcome === 'accepted') setHelp(false);
    } catch {
      setHelp(true);
    }
  }

  if (!mvp || installed || !['/login', '/admin', '/barber', '/reception'].includes(path))
    return null;
  return (
    <aside className="bt-pwa-install" aria-label="Instalación de BARBETHEUS">
      <button type="button" className="bt-btn" onClick={() => void install()} aria-expanded={help}>
        Instalar aplicación
      </button>
      {help && (
        <p role="status">
          En Chrome o Edge, utiliza la opción Instalar del menú del navegador si está disponible. En
          Safari de iPhone, abre Compartir y selecciona Agregar a inicio. Se requiere HTTPS e
          internet.
        </p>
      )}
    </aside>
  );
}
