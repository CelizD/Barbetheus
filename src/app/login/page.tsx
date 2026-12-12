import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { LoginFlow } from '@/ui/auth/LoginFlow';

export const dynamic = 'force-dynamic';

export default function LoginPage() {
  return (
    <LoginFlow
      initialLocale="es"
      mvp={resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp'}
    />
  );
}
