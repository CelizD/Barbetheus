import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { getMessages } from '@/shared/i18n/messages';
import { PwaRegistrar } from '@/ui/pwa/PwaRegistrar';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import './globals.css';

export const metadata: Metadata = {
  title: 'BARBETHEUS — Barber Management System',
  description: 'Plataforma SaaS modular para gestión integral de barberías.',
  manifest: '/manifest.webmanifest',
  icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
  appleWebApp: { capable: true, title: 'BARBETHEUS', statusBarStyle: 'default' },
};

export const viewport: Viewport = { themeColor: '#7D6234' };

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
        <PwaRegistrar
          mvp={resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp'}
        />
        {children}
      </body>
    </html>
  );
}
