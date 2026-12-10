import { OnboardingWizard } from '@/ui/auth/OnboardingWizard';

export const dynamic = 'force-dynamic';

export default function OnboardingPage() {
  return <OnboardingWizard initialLocale="es" />;
}
