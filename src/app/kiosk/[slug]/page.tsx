import { LobbyKiosk } from '@/ui/kiosk/LobbyKiosk';

export default async function KioskPage({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}) {
  const { slug } = await params;
  return <LobbyKiosk slug={slug} />;
}
