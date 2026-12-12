import { AccountSecurity } from '@/ui/auth/AccountSecurity';

export const dynamic = 'force-dynamic';

export default function SecurityPage() {
  return <AccountSecurity initialLocale="es" />;
}
