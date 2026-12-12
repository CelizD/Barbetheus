import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import type { Metadata } from 'next';
import { MvpAgenda } from '@/ui/admin/MvpAgenda';
import { AdminConsole } from '@/ui/admin/AdminConsole';

export const metadata: Metadata = {
  title: 'Consola Operativa — BARBETHEUS',
  description:
    'Panel administrativo de BARBETHEUS para Agenda, POS y Caja, Comisiones, Inventario, Reportes Contables y Asistente Consultivo.',
};

export const dynamic = 'force-dynamic';

export default function AdminPage() {
  const mvpMode = resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp';
  if (mvpMode) return <MvpAgenda expectedRole="owner" />;
  return <AdminConsole initialLocale="es" />;
}
