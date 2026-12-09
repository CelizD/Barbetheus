import type { Metadata } from 'next';
import { AdminConsole } from '@/ui/admin/AdminConsole';

export const metadata: Metadata = {
  title: 'Consola Operativa — BARBETHEUS',
  description:
    'Panel administrativo de BARBETHEUS para Agenda, POS y Caja, Comisiones, Inventario, Reportes Contables y Asistente Consultivo.',
};

export default function AdminPage() {
  return <AdminConsole initialLocale="es" />;
}
