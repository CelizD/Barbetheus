import { expect } from 'vitest';
import { POST as mfaPost } from '@/app/api/v1/iam/mfa/route';
import { generateTotpCode } from '@/modules/iam/domain/totp';

/**
 * Enrolls a real TOTP authenticator for the owner behind `token` and confirms it, upgrading that
 * session to MFA-verified exactly as a real owner would (SEC-005). Returns the base32 secret so a
 * test can later sign in with a fresh code.
 */
export async function enrollOwnerMfa(token: string, tenantId: string): Promise<string> {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'X-Tenant-Id': tenantId,
  };
  const begin = await mfaPost(
    new Request('http://localhost/api/v1/iam/mfa', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'begin' }),
    }),
  );
  expect(begin.status).toBe(201);
  const { secret } = ((await begin.json()) as { data: { secret: string } }).data;

  const confirm = await mfaPost(
    new Request('http://localhost/api/v1/iam/mfa', {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'confirm', code: generateTotpCode(secret, Date.now()) }),
    }),
  );
  expect(confirm.status).toBe(200);
  return secret;
}
