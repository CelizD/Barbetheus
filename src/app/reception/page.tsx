import { MvpAgenda } from '@/ui/admin/MvpAgenda';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import type { Metadata } from 'next';
import { LiveStaffAgenda } from '@/ui/admin/LiveStaffAgenda';

export const metadata: Metadata = {
  title: 'BARBETHEUS · Mostrador de Recepción',
  description: 'Vista dedicada para recepción: check-in, walk-ins, lista de espera y cobro rápido.',
};

export const dynamic = 'force-dynamic';
export default function ReceptionPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp')
    return <MvpAgenda expectedRole="receptionist" />;
  return <LiveStaffAgenda role="receptionist" />;
}
