import type { Metadata } from 'next';
import { MarketplaceDirectory } from '@/ui/portal/MarketplaceDirectory';

export const metadata: Metadata = {
  title: 'Marketplace de Barberías | BARBETHEUS',
  description:
    'Encuentra barberías verificadas en BARBETHEUS y reserva tu cita en línea en menos de 2 minutos.',
};

export default function MarketplacePage() {
  return <MarketplaceDirectory />;
}
