import type { Metadata } from 'next';
import { LobbyTvBoard } from '@/ui/tv/LobbyTvBoard';

export const metadata: Metadata = {
  title: 'BARBETHEUS · Pantalla de Turnos (Sala de Espera)',
  description: 'Turnero en vivo para pantalla de TV en barbería: en silla, siguientes turnos y QR.',
};

export default async function LobbyTvPage({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}) {
  const { slug } = await params;
  return <LobbyTvBoard slug={slug} />;
}
