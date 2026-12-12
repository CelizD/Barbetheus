import { notFound } from 'next/navigation';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpReports } from '@/ui/admin/MvpReports';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Reportes — BARBETHEUS' };

export default function ReportsPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp') notFound();
  return <MvpReports />;
}
