import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { getMessages } from '@/shared/i18n/messages';
import { PwaRegistrar } from '@/ui/pwa/PwaRegistrar';
import './globals.css';

export const metadata: Metadata = {
  title: 'BARBETHEUS — Barber Management System',
  description: 'Plataforma SaaS modular para gestión integral de barberías.',
  manifest: '/manifest.webmanifest',
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  const t = getMessages('es');

  return (
    <html lang="es">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* eslint-disable-next-line @next/next/no-page-custom-font */}
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600;700&display=swap"
        />
      </head>
      <body>
        <a href="#main-content" className="bt-skip-link">
          {t.app.skipToContent}
        </a>
        <PwaRegistrar />
        {children}
      </body>
    </html>
  );
}
