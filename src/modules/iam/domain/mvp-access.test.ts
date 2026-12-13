import { describe, expect, it } from 'vitest';
import { parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { assertMvpRequestRole } from './mvp-access';
import type { VerifiedActorContext } from './rbac';

const actor: VerifiedActorContext = {
  userId: parseUserId('11111111-1111-4111-8111-111111111111'),
  tenantId: parseTenantId('22222222-2222-4222-8222-222222222222'),
  role: 'barber',
  sessionId: 'test',
  permissions: new Set(),
};
describe('MVP role boundary', () => {
  it('permits only the personal agenda and commissions for barbers', () => {
    expect(() => assertMvpRequestRole(actor, '/api/v1/appointments', 'GET')).not.toThrow();
    expect(() => assertMvpRequestRole(actor, '/api/v1/mvp/commissions', 'GET')).not.toThrow();
    expect(() => assertMvpRequestRole(actor, '/api/v1/mvp/commissions', 'PUT')).toThrow(
      'FORBIDDEN',
    );
    for (const route of [
      'staff',
      'customers',
      'mvp/customers/search',
      'mvp/customers/test/notes',
      'reports',
      'mvp/cash',
      'appointments/any/cancel',
    ]) {
      expect(() => assertMvpRequestRole(actor, '/api/v1/' + route, 'GET')).toThrow('FORBIDDEN');
    }
    expect(() => assertMvpRequestRole(actor, '/api/v1/appointments', 'POST')).toThrow('FORBIDDEN');
  });
  it('allows reception operations but not administration, denies legacy and custom roles', () => {
    const reception = { ...actor, role: 'receptionist' as const };
    expect(() =>
      assertMvpRequestRole(reception, '/api/v1/mvp/customers/search', 'POST'),
    ).not.toThrow();
    expect(() =>
      assertMvpRequestRole(reception, '/api/v1/mvp/cash/checkout', 'POST'),
    ).not.toThrow();
    expect(() => assertMvpRequestRole(reception, '/api/v1/mvp/cash/close', 'POST')).toThrow(
      'FORBIDDEN',
    );
    expect(() => assertMvpRequestRole(reception, '/api/v1/mvp/commissions', 'GET')).toThrow(
      'FORBIDDEN',
    );
    expect(() => assertMvpRequestRole(reception, '/api/v1/staff', 'PATCH')).toThrow('FORBIDDEN');
    expect(() =>
      assertMvpRequestRole({ ...actor, role: 'manager' }, '/api/v1/appointments', 'GET'),
    ).toThrow('FORBIDDEN');
    expect(() =>
      assertMvpRequestRole(
        { ...reception, customRoleCode: 'custom_manager' },
        '/api/v1/mvp/customers/search',
        'POST',
      ),
    ).toThrow('FORBIDDEN');
  });
  it('does not permit an owner to create another location or assign arbitrary roles', () => {
    const owner = { ...actor, role: 'owner' as const };
    expect(() => assertMvpRequestRole(owner, '/api/v1/staff', 'POST')).not.toThrow();
    expect(() => assertMvpRequestRole(owner, '/api/v1/branches', 'POST')).toThrow('FORBIDDEN');
    expect(() => assertMvpRequestRole(owner, '/api/v1/memberships', 'POST')).toThrow('FORBIDDEN');
  });
  it('separates platform support, owner and reception role access', () => {
    const support = { ...actor, role: 'volantius_support' as const };
    expect(() => assertMvpRequestRole(support, '/api/v1/iam/me', 'GET')).not.toThrow();
    expect(() => assertMvpRequestRole(support, '/api/v1/superadmin/tenants', 'GET')).not.toThrow();
    expect(() => assertMvpRequestRole(support, '/api/v1/mvp/cash', 'GET')).toThrow('FORBIDDEN');
    const owner = { ...actor, role: 'owner' as const };
    expect(() => assertMvpRequestRole(owner, '/api/v1/superadmin/tenants', 'GET')).toThrow(
      'FORBIDDEN',
    );
    const reception = { ...actor, role: 'receptionist' as const };
    expect(() => assertMvpRequestRole(reception, '/api/v1/iam/me', 'GET')).not.toThrow();
    expect(() => assertMvpRequestRole(reception, '/api/v1/appointments', 'GET')).not.toThrow();
  });
  it('restricts growth to verified owner role', () => {
    const owner = { ...actor, role: 'owner' as const };
    expect(() => assertMvpRequestRole(owner, '/api/v1/owner/growth', 'GET')).not.toThrow();
    expect(() => assertMvpRequestRole(owner, '/api/v1/owner/growth', 'POST')).not.toThrow();
    for (const role of ['barber', 'receptionist', 'volantius_support'] as const)
      expect(() =>
        assertMvpRequestRole({ ...actor, role }, '/api/v1/owner/growth', 'POST'),
      ).toThrow('FORBIDDEN');
  });
  it('restricts business reports to owners and eliminates the legacy route', () => {
    const owner = { ...actor, role: 'owner' as const };
    expect(() => assertMvpRequestRole(owner, '/api/v1/mvp/reports', 'GET')).not.toThrow();
    expect(() => assertMvpRequestRole(owner, '/api/v1/reports', 'GET')).toThrow('FORBIDDEN');
    expect(() => assertMvpRequestRole(owner, '/api/v1/mvp/reports', 'POST')).toThrow('FORBIDDEN');
    for (const role of ['barber', 'receptionist', 'volantius_support'] as const) {
      expect(() => assertMvpRequestRole({ ...actor, role }, '/api/v1/mvp/reports', 'GET')).toThrow(
        'FORBIDDEN',
      );
    }
  });
});
