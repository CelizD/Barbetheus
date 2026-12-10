import type { Metadata } from 'next';
import { BarberStation } from '@/ui/barber/BarberStation';

export const metadata: Metadata = {
  title: 'BARBETHEUS · Estación de Barbero',
  description: 'Vista dedicada para barberos: tus clientes del día, notas de corte y comisión.',
};

export default function BarberPage() {
  return <BarberStation initialLocale="es" />;
}
