import Link from 'next/link';
import { MvpAgenda } from '@/ui/admin/MvpAgenda';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import type { Metadata } from 'next';
import { ReceptionDesk } from '@/ui/reception/ReceptionDesk';

export const metadata: Metadata = {
  title: 'BARBETHEUS · Mostrador de Recepción',
  description: 'Vista dedicada para recepción: check-in, walk-ins, lista de espera y cobro rápido.',
};

export const dynamic = 'force-dynamic';
export default function ReceptionPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp')
    return (
      <>
        <nav aria-label="Recepción">
          <Link href="/clientes">Clientes</Link> · <Link href="/caja">Caja</Link>
        </nav>
        <MvpAgenda expectedRole="receptionist" />
      </>
    );
  return <ReceptionDesk initialLocale="es" />;
}
