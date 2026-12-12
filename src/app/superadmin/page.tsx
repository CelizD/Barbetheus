import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { MvpPlatformConsole } from '@/ui/superadmin/MvpPlatformConsole';
import { SuperAdminConsole } from '@/ui/superadmin/SuperAdminConsole';

export const dynamic = 'force-dynamic';

export default function SuperAdminPage() {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp')
    return <MvpPlatformConsole />;
  return <SuperAdminConsole initialLocale="es" />;
}
