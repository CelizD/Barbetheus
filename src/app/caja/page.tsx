import { notFound } from 'next/navigation';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpCash } from '@/ui/admin/MvpCash';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Caja — BARBETHEUS' };
export default async function CashPage({
  searchParams,
}: {
  searchParams: Promise<{ appointmentId?: string }>;
}) {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp') notFound();
  const params = await searchParams;
  return (
    <MvpCash
      initialAppointmentId={typeof params.appointmentId === 'string' ? params.appointmentId : ''}
    />
  );
}
