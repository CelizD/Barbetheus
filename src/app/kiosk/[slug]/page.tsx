import { PublicFeatureUnavailable } from '@/ui/portal/PublicCatalogOnly';
import { LegacyPublicBooking } from '@/ui/portal/LegacyPublicBooking';
import { getPublicPortalCatalog } from '@/modules/core';
import { listLegacyPublicBookingBranches } from '@/modules/booking';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { CustomerCheckin } from '@/ui/portal/VerifiedCustomerPortal';
import { resolveCustomerPortal } from '@/modules/booking/application/customer-portal';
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
    const eligibleIds = await listLegacyPublicBookingBranches(pool, slug, false);
    try {
      await resolveCustomerPortal(pool, slug);
    } catch {
      return eligibleIds.length ? (
        <LegacyPublicBooking catalog={catalog} eligibleIds={eligibleIds} kiosk />
      ) : (
        <PublicFeatureUnavailable slug={slug} title="Recepción de clientes" />
      );
    }
    return (
      <div className="bt-stack">
        <CustomerCheckin catalog={catalog} />
        {eligibleIds.length > 0 && (
          <LegacyPublicBooking catalog={catalog} eligibleIds={eligibleIds} kiosk />
        )}
      </div>
    );
  } catch {
    notFound();
  }
}
