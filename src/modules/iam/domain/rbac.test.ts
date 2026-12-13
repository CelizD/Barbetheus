import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { truncateIpAddress } from '@/modules/audit';
import { parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { FixedClock } from '@/shared/kernel/time';
import {
  ROLE_PERMISSION_TEMPLATES,
  assertAuthorized,
  evaluateAuthorization,
  type VerifiedActorContext,
} from './rbac';
import {
  buildSessionCookieHeader,
  extractSessionToken,
  generateOpaqueSessionToken,
  hashSessionToken,
  isValidCsrfOrigin,
} from './session';

const tenantA = parseTenantId(randomUUID());
const tenantB = parseTenantId(randomUUID());
const branch1 = parseBranchId(randomUUID());
const branch2 = parseBranchId(randomUUID());
const user1 = parseUserId(randomUUID());

function makeActor(overrides: Partial<VerifiedActorContext> = {}): VerifiedActorContext {
  return {
    sessionId: randomUUID(),
    userId: user1,
    tenantId: tenantA,
    role: 'owner',
    permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
    mfaVerifiedAt: new Date('2026-12-08T18:00:00.000Z'),
    reauthenticatedAt: new Date('2026-12-08T18:05:00.000Z'),
    ...overrides,
  };
}

describe('IAM RBAC, MFA, reauth, and session security (SEC-002..SEC-005)', () => {
  const clock = new FixedClock('2026-12-08T18:10:00.000Z');

  it('denies cross-tenant requests and missing permissions by default', () => {
    const owner = makeActor();
    expect(
      evaluateAuthorization(owner, { action: 'booking.read', tenantId: tenantB }, clock),
    ).toEqual({
      allowed: false,
      reason: 'FORBIDDEN',
    });

    const barber = makeActor({
      role: 'barber',
      branchId: branch1,
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.barber),
      mfaVerifiedAt: null,
      reauthenticatedAt: null,
    });
    expect(
      evaluateAuthorization(barber, { action: 'iam.manage', tenantId: tenantA }, clock),
    ).toEqual({ allowed: false, reason: 'FORBIDDEN' });
    expect(() =>
      assertAuthorized(barber, { action: 'iam.manage', tenantId: tenantA }, clock),
    ).toThrow();
  });

  it('enforces branch scope for branch-scoped roles (manager, receptionist, barber)', () => {
    const receptionist = makeActor({
      role: 'receptionist',
      branchId: branch1,
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.receptionist),
      mfaVerifiedAt: null,
      reauthenticatedAt: null,
    });

    expect(
      evaluateAuthorization(
        receptionist,
        { action: 'booking.write', tenantId: tenantA, branchId: branch1 },
        clock,
      ),
    ).toEqual({ allowed: true });

    expect(
      evaluateAuthorization(
        receptionist,
        { action: 'booking.write', tenantId: tenantA, branchId: branch2 },
        clock,
      ),
    ).toEqual({ allowed: false, reason: 'FORBIDDEN' });
  });

  it('enforces mandatory MFA for owner, support, and high-impact actions (SEC-005)', () => {
    const ownerNoMfa = makeActor({ mfaVerifiedAt: null });
    expect(
      evaluateAuthorization(ownerNoMfa, { action: 'booking.read', tenantId: tenantA }, clock),
    ).toEqual({ allowed: false, reason: 'MFA_REQUIRED' });

    const supportNoMfa = makeActor({
      role: 'volantius_support',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.volantius_support),
      mfaVerifiedAt: null,
    });
    expect(
      evaluateAuthorization(supportNoMfa, { action: 'audit.read', tenantId: tenantA }, clock),
    ).toEqual({ allowed: false, reason: 'MFA_REQUIRED' });

    const managerNoMfa = makeActor({
      role: 'manager',
      branchId: branch1,
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.manager),
      mfaVerifiedAt: null,
    });
    expect(
      evaluateAuthorization(
        managerNoMfa,
        { action: 'sales.refund', tenantId: tenantA, branchId: branch1 },
        clock,
      ),
    ).toEqual({ allowed: false, reason: 'MFA_REQUIRED' });
  });

  it('enforces recent reauthentication window on sensitive operations (SEC-004)', () => {
    const staleOwner = makeActor({
      reauthenticatedAt: new Date('2026-12-08T17:30:00.000Z'), // 40 min ago > 15 min window
    });
    expect(
      evaluateAuthorization(staleOwner, { action: 'iam.manage', tenantId: tenantA }, clock),
    ).toEqual({ allowed: false, reason: 'REAUTH_REQUIRED' });

    const freshOwner = makeActor({
      reauthenticatedAt: new Date('2026-12-08T18:05:00.000Z'), // 5 min ago
    });
    expect(
      evaluateAuthorization(freshOwner, { action: 'iam.manage', tenantId: tenantA }, clock),
    ).toEqual({ allowed: true });
  });

  it('hashes opaque tokens, builds hardened cookies, validates CSRF origin, and truncates IPs', () => {
    const token = generateOpaqueSessionToken();
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(hashSessionToken(token)).toMatch(/^[0-9a-f]{64}$/);

    const bearerReq = new Request('https://app.barbetheus.com/api/v1/memberships', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(extractSessionToken(bearerReq)).toBe(token);
    expect(isValidCsrfOrigin(bearerReq, 'https://app.barbetheus.com')).toBe(true);

    const cookieReqValid = new Request('https://app.barbetheus.com/api/v1/memberships', {
      method: 'POST',
      headers: {
        cookie: `other=1; bt_session=${encodeURIComponent(token)}`,
        origin: 'https://app.barbetheus.com',
      },
    });
    expect(extractSessionToken(cookieReqValid)).toBe(token);
    expect(isValidCsrfOrigin(cookieReqValid, 'https://app.barbetheus.com')).toBe(true);

    const cookieReqCsrf = new Request('https://app.barbetheus.com/api/v1/memberships', {
      method: 'POST',
      headers: {
        cookie: `bt_session=${encodeURIComponent(token)}`,
        origin: 'https://evil.example.com',
      },
    });
    expect(isValidCsrfOrigin(cookieReqCsrf, 'https://app.barbetheus.com')).toBe(false);

    const cookieHeader = buildSessionCookieHeader(token, { maxAgeSeconds: 3600, secure: true });
    expect(cookieHeader).toContain('HttpOnly');
    expect(cookieHeader).toContain('SameSite=Lax');
    expect(cookieHeader).toContain('Secure');

    expect(truncateIpAddress('203.0.113.42, 10.0.0.1')).toBe('203.0.113.0/24');
    expect(truncateIpAddress('2001:db8:85a3:0:0:8a2e:370:7334')).toBe('2001:db8:85a3::/48');
    expect(truncateIpAddress(null)).toBeNull();
  });

  it('permits a same-origin Referer only when Origin is absent and rejects malformed Bearer bypasses', () => {
    const official = 'https://barbetheus.vercel.app';
    const token = generateOpaqueSessionToken();
    const mutation = (headers: Record<string, string>) =>
      new Request(`${official}/api/v1/iam/reauth`, {
        method: 'POST',
        headers: { cookie: `bt_session=${token}`, ...headers },
      });
    expect(isValidCsrfOrigin(mutation({ origin: official }), official)).toBe(true);
    expect(isValidCsrfOrigin(mutation({ referer: `${official}/security` }), official)).toBe(true);
    for (const headers of [
      {},
      { origin: 'null', referer: `${official}/security` },
      { origin: 'https://evil.example', referer: `${official}/security` },
      { origin: `${official}.evil.example` },
      { origin: `${official}/evil` },
      { referer: `${official}.evil.example/security` },
      { referer: 'http://barbetheus.vercel.app/security' },
      { referer: 'invalid' },
      { authorization: 'Bearer bad' },
      { host: 'barbetheus.vercel.app', 'x-forwarded-host': 'barbetheus.vercel.app' },
    ])
      expect(isValidCsrfOrigin(mutation(headers), official)).toBe(false);
    expect(extractSessionToken(mutation({ authorization: 'Bearer bad' }))).toBe(token);
    expect(isValidCsrfOrigin(mutation({ origin: 'null' }), 'data:text/plain,x')).toBe(false);
    expect(isValidCsrfOrigin(new Request(`${official}/api/v1/iam/me`), official)).toBe(true);
  });
});
