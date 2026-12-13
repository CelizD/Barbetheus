import Link from 'next/link';
import { resolveCustomerPortal } from '@/modules/booking/application/customer-portal';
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
  searchParams,
}: {
  readonly params: Promise<{ readonly slug: string }>;
  readonly searchParams?: Promise<{ deposit?: string }>;
}) {
  const { slug } = await params;
  const depositReturn = (await searchParams)?.deposit;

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
          branding={catalog.branding}
          policy={catalog.branding.bookingPolicyText}
          timeZone={branch.timeZone}
          services={catalog.services.filter((s) => s.branchIds.includes(branch.id))}
        />
      );
    }

    const eligibleIds = await listLegacyPublicBookingBranches(pool, slug);
    const portalAvailable = await resolveCustomerPortal(pool, slug)
      .then(() => true)
      .catch(() => false);
    return (
      <>
        {(depositReturn === 'returned' || depositReturn === 'cancelled') && (
          <section className="bt-shell bt-card" role="status">
            {depositReturn === 'returned'
              ? 'Regresaste de Stripe. Esto no confirma el pago ni la cita. Consulta Mis citas o comunícate con recepción.'
              : 'Saliste del proceso de pago. Consulta con recepción antes de volver a reservar; el horario puede seguir retenido hasta verificar su vencimiento.'}
          </section>
        )}
        {portalAvailable && (
          <nav className="bt-shell">
            <Link className="bt-btn" href={'/book/' + encodeURIComponent(slug) + '/client'}>
              Mis citas
            </Link>
          </nav>
        )}
        {eligibleIds.length ? (
          <LegacyPublicBooking catalog={catalog} eligibleIds={eligibleIds} />
        ) : (
          <PublicCatalogOnly catalog={catalog} />
        )}
      </>
    );
  } catch {
    notFound();
  }
}
