import type { Metadata } from 'next';
import { headers } from 'next/headers';
import type { ReactNode } from 'react';
import { getMessages } from '@/shared/i18n/messages';
import { PwaRegistrar } from '@/ui/pwa/PwaRegistrar';
import '@fontsource-variable/inter';
import './globals.css';

export const metadata: Metadata = {
  title: 'BARBETHEUS — Barber Management System',
  description: 'Plataforma SaaS modular para gestión integral de barberías.',
  manifest: '/manifest.webmanifest',
};

export default async function RootLayout({ children }: { readonly children: ReactNode }) {
  // Reading request headers opts every page into dynamic rendering so Next can stamp the CSP nonce.
  await headers();
  const t = getMessages('es');

  return (
    <html lang="es">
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
