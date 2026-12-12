import Link from 'next/link';
import { notFound } from 'next/navigation';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpShopSettings } from '@/ui/admin/MvpShopSettings';

export const dynamic = 'force-dynamic';
export default function ConfigurationPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp') notFound();
  return (
    <>
      <nav aria-label="Administración">
        <Link href="/admin">Panel</Link> · <Link href="/admin/equipo">Equipo</Link>
      </nav>
      <MvpShopSettings />
    </>
  );
}
