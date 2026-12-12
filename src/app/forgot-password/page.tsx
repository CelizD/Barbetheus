import { PasswordResetFlow } from '@/ui/auth/PasswordResetFlow';

export const dynamic = 'force-dynamic';

export default function ForgotPasswordPage() {
  return <PasswordResetFlow mode="request" />;
}
