import type { Metadata } from 'next';
import { LiveQueue } from '@/ui/portal/LiveQueue';

export const metadata: Metadata = {
  title: 'BARBETHEUS · Pantalla de turnos',
  description: 'Turnos de la sucursal activa.',
  robots: { index: false, follow: false },
};

export default async function LobbyTvPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly slug: string }>;
  readonly searchParams: Promise<{ readonly branchId?: string | string[] }>;
}) {
  const { slug } = await params;
  const { branchId } = await searchParams;
  return <LiveQueue slug={slug} {...(typeof branchId === 'string' ? { branchId } : {})} />;
}
