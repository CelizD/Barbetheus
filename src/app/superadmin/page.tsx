import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { SuperAdminConsole } from '@/ui/superadmin/SuperAdminConsole';

export const dynamic = 'force-dynamic';

export default function SuperAdminPage() {
  return (
    <SuperAdminConsole
      initialLocale="es"
      mvpMode={resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp'}
    />
  );
}
