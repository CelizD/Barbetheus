import { describe, expect, it } from 'vitest';
import { parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { assertPlatformOperator } from './platform-operator';
import type { VerifiedActorContext } from './rbac';

const userId = parseUserId('11111111-1111-4111-8111-111111111111');
const actor: VerifiedActorContext = {
  userId,
  tenantId: parseTenantId('22222222-2222-4222-8222-222222222222'),
  sessionId: 'platform-session',
  role: 'volantius_support',
  permissions: new Set(['audit.read', 'report.read']),
  mfaVerifiedAt: new Date(),
  reauthenticatedAt: new Date(),
};

describe('MVP-02 platform operator boundary', () => {
  it('requires a server-configured identity and actual support role', () => {
    expect(() => assertPlatformOperator(actor, userId, true)).not.toThrow();
    expect(() => assertPlatformOperator(actor, undefined, true)).toThrow('FORBIDDEN');
    expect(() => assertPlatformOperator({ ...actor, role: 'owner' }, userId, true)).toThrow(
      'FORBIDDEN',
    );
    expect(() => assertPlatformOperator({ ...actor, apiKeyId: 'key' }, userId, true)).toThrow(
      'FORBIDDEN',
    );
    expect(() =>
      assertPlatformOperator({ ...actor, customRoleCode: 'custom_support' }, userId, true),
    ).toThrow('FORBIDDEN');
  });

  it('requires MFA and recent password proof for writes', () => {
    expect(() => assertPlatformOperator({ ...actor, mfaVerifiedAt: null }, userId, true)).toThrow(
      'MFA_REQUIRED',
    );
    expect(() =>
      assertPlatformOperator({ ...actor, reauthenticatedAt: new Date(0) }, userId, true),
    ).toThrow('REAUTH_REQUIRED');
    expect(() =>
      assertPlatformOperator(
        { ...actor, reauthenticatedAt: new Date(Date.now() + 60_000) },
        userId,
        true,
      ),
    ).toThrow('REAUTH_REQUIRED');
    expect(() =>
      assertPlatformOperator({ ...actor, reauthenticatedAt: null }, userId, false),
    ).not.toThrow();
  });
});
