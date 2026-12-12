import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { getPublicPortalCatalog } from '@/modules/core';
import { PublicBookingFlow } from '@/ui/portal/PublicBookingFlow';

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
    const catalog = await getPublicPortalCatalog(pool, slug);

    return (
      <PublicBookingFlow
        slug={slug}
        displayName={catalog.branding.displayName}
        tagline={catalog.branding.tagline}
        bookingPolicyText={catalog.branding.bookingPolicyText}
        branches={catalog.branches}
        services={catalog.services}
        locale="es"
      />
    );
  } catch {
    notFound();
  }
}
