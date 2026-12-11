import { ClientPortal } from '@/ui/portal/ClientPortal';

export default async function ClientPortalPage({
  params,
}: {
  readonly params: Promise<{ readonly slug: string }>;
}) {
  const { slug } = await params;
  return <ClientPortal slug={slug} />;
}
