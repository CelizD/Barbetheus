import { notFound } from 'next/navigation';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpCommissions } from '@/ui/admin/MvpCommissions';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Comisiones — BARBETHEUS' };
export default function CommissionsPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp') notFound();
  return <MvpCommissions />;
}
