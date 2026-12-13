import { PublicFeatureUnavailable } from '@/ui/portal/PublicCatalogOnly';

export default async function KioskPage({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}) {
  const { slug } = await params;
  return <PublicFeatureUnavailable slug={slug} title="Recepción de clientes" />;
}
