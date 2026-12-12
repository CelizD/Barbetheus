import Link from 'next/link';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpAgenda } from '@/ui/admin/MvpAgenda';
import type { Metadata } from 'next';
import { BarberStation } from '@/ui/barber/BarberStation';

export const metadata: Metadata = {
  title: 'BARBETHEUS · Estación de Barbero',
  description: 'Vista dedicada para barberos: tus clientes del día, notas de corte y comisión.',
};

export const dynamic = 'force-dynamic';

export default function BarberPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp')
    return (
      <>
        <nav aria-label="Barbero">
          <Link href="/comisiones">Mis comisiones</Link>
        </nav>
        <MvpAgenda expectedRole="barber" />
      </>
    );
  return <BarberStation initialLocale="es" />;
}
