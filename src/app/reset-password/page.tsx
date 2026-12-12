import { PasswordResetFlow } from '@/ui/auth/PasswordResetFlow';

export const dynamic = 'force-dynamic';

export default function ResetPasswordPage() {
  return <PasswordResetFlow mode="confirm" />;
}
