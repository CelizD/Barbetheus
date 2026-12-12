import Link from 'next/link';
import { notFound } from 'next/navigation';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpCustomers } from '@/ui/admin/MvpCustomers';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Clientes — BARBETHEUS' };

export default function CustomersPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp') notFound();
  return (
    <>
      <nav aria-label="Navegación">
        <Link href="/admin">Administración</Link> · <Link href="/reception">Recepción</Link>
      </nav>
      <MvpCustomers />
    </>
  );
}
