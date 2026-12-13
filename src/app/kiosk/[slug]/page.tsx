import { PublicFeatureUnavailable } from '@/ui/portal/PublicCatalogOnly';
import { LegacyPublicBooking } from '@/ui/portal/LegacyPublicBooking';
import { getPublicPortalCatalog } from '@/modules/core';
import { listLegacyPublicBookingBranches } from '@/modules/booking';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function KioskPage({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}) {
  const { slug } = await params;
  try {
    const pool = getAppPostgresPool();
    const catalog = await getPublicPortalCatalog(pool, slug);
    const eligibleIds = await listLegacyPublicBookingBranches(pool, slug);
    if (eligibleIds.length)
      return <LegacyPublicBooking catalog={catalog} eligibleIds={eligibleIds} kiosk />;
    return <PublicFeatureUnavailable slug={slug} title="Recepción de clientes" />;
  } catch {
    notFound();
  }
}
