import type { Metadata } from 'next';
import { ReceptionDesk } from '@/ui/reception/ReceptionDesk';

export const metadata: Metadata = {
  title: 'BARBETHEUS · Mostrador de Recepción',
  description: 'Vista dedicada para recepción: check-in, walk-ins, lista de espera y cobro rápido.',
};

export default function ReceptionPage() {
  return <ReceptionDesk initialLocale="es" />;
}
