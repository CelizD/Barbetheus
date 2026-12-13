import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { listLegacyPublicBookingBranches, resolvePublicBookingActor } from '@/modules/booking';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpPublicBooking } from '@/ui/portal/MvpPublicBooking';
import { getPublicPortalCatalog } from '@/modules/core';
import { LegacyPublicBooking } from '@/ui/portal/LegacyPublicBooking';
import { PublicCatalogOnly } from '@/ui/portal/PublicCatalogOnly';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  return {
    title: `Reservar · ${slug} · BARBETHEUS`,
    description: 'Portal público de reservaciones en línea.',
    robots: { index: true, follow: true },
  };
}

export default async function PublicBookingPage({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}) {
  const { slug } = await params;

  try {
    const pool = getAppPostgresPool();
    const mvp = resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp';
    if (mvp) await resolvePublicBookingActor(pool, slug);
    const catalog = await getPublicPortalCatalog(pool, slug);
    if (mvp) {
      const branch = catalog.branches[0];
      if (!branch || catalog.branches.length !== 1) notFound();
      return (
        <MvpPublicBooking
          slug={slug}
          name={catalog.branding.displayName}
          policy={catalog.branding.bookingPolicyText}
          timeZone={branch.timeZone}
          services={catalog.services.filter((s) => s.branchIds.includes(branch.id))}
        />
      );
    }

    const eligibleIds = await listLegacyPublicBookingBranches(pool, slug);
    if (eligibleIds.length)
      return <LegacyPublicBooking catalog={catalog} eligibleIds={eligibleIds} />;
    return <PublicCatalogOnly catalog={catalog} />;
  } catch {
    notFound();
  }
}
