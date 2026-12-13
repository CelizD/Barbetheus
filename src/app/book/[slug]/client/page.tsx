import { PublicFeatureUnavailable } from '@/ui/portal/PublicCatalogOnly';
import { VerifiedCustomerPortal } from '@/ui/portal/VerifiedCustomerPortal';
import { getPublicPortalCatalog } from '@/modules/core';
import { resolveCustomerPortal } from '@/modules/booking/application/customer-portal';
import { getAppPostgresPool } from '@/adapters/postgres/client';
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Mis citas · BARBETHEUS',
  robots: { index: false, follow: false },
};
export default async function ClientPortalPage({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}) {
  const { slug } = await params;
  try {
    const pool = getAppPostgresPool();
    await resolveCustomerPortal(pool, slug);
    const catalog = await getPublicPortalCatalog(pool, slug);
    return <VerifiedCustomerPortal key={slug} slug={slug} name={catalog.branding.displayName} />;
  } catch {
    return <PublicFeatureUnavailable slug={slug} title="Portal del cliente" />;
  }
}
