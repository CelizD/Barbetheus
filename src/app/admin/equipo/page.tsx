import Link from 'next/link';
import { notFound } from 'next/navigation';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpStaffPanel } from '@/ui/admin/MvpStaffPanel';

export const dynamic = 'force-dynamic';

export default function TeamPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp') notFound();
  return (
    <>
      <Link href="/admin">Volver al panel</Link>
      <MvpStaffPanel />
    </>
  );
}
