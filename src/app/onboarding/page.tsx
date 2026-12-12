import { OnboardingWizard } from '@/ui/auth/OnboardingWizard';

export const dynamic = 'force-dynamic';

export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string }>;
}) {
  const { plan } = await searchParams;
  return (
    <OnboardingWizard
      initialLocale="es"
      {...(plan === 'starter' || plan === 'growth' || plan === 'enterprise'
        ? { initialPlan: plan }
        : {})}
    />
  );
}
