import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { readMvpSettings, writeMvpSettings, upsertTenantSubscription } from '@/modules/core';
import { saveMvpService, listMvpCatalog } from '@/modules/catalog';
import {
  createMvpCustomer,
  updateMvpCustomer,
  readMvpCustomer,
  searchMvpCustomers,
  listMvpPreferredBarbers,
  addMvpCustomerNote,
  resolveBookingCustomer,
} from '@/modules/crm';
import { openMvpCash, closeMvpCash, checkoutMvpAppointment, readMvpCash } from '@/modules/sales';
import { setMvpCommissionRate, readMvpCommissions } from '@/modules/commission';
import { readMvpReport } from '@/modules/finance';
import {
  searchAvailability,
  publicAvailability,
  reserveGuest,
  readMvpAgenda,
  transitionAppointmentStatus,
} from '@/modules/booking';
import { FixedClock } from '@/shared/kernel/time';
import { parseBranchId } from '@/shared/kernel/ids';
import { POST as publicOnboarding } from '@/app/api/v1/onboarding/route';
import {
  managePlatformTenant,
  listPlatformTenants,
  listPlatformTenantAudit,
  provisionPrivateTenant,
  resolveRequestActor,
  type VerifiedActorContext,
} from '@/modules/iam';
import {
  GET as listAppointments,
  POST as createAppointment,
} from '@/app/api/v1/appointments/route';
import {
  authenticateStaffByEmailPassword,
  createBranchStaffAccount,
  setStaffActive,
} from '@/modules/iam/application/staff-auth-service';
import {
  beginTotpEnrollment,
  confirmTotpEnrollment,
} from '@/modules/iam/application/auth-security-service';
import { generateTotpCode } from '@/modules/iam/domain/totp';
import { GET as platformAudit } from '@/app/api/v1/superadmin/audit/route';
import { GET as platformTenants } from '@/app/api/v1/superadmin/tenants/route';
import { processRecoveryAction } from '@/modules/iam/application/wave4-security-service';
import { hashSecretToken } from '@/modules/iam/domain/security-tokens';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)('MVP-02 private onboarding and manual access', () => {
  let pool: Pool;
  const suffix = randomUUID().slice(0, 8);
  const actor: VerifiedActorContext = {
    userId: parseUserId(randomUUID()),
    tenantId: parseTenantId(randomUUID()),
    sessionId: randomUUID(),
    role: 'volantius_support',
    permissions: new Set(['audit.read', 'report.read']),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  };
  const meta = { requestId: createRequestId(), allowedUserIds: actor.userId };
  const staffIds: string[] = [];
  const created: { tenantId: string; ownerUserId: string }[] = [];

  beforeAll(() => {
    pool = createPostgresPool(DATABASE_URL!);
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    if (!pool) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await client.query(
        'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
      );
      await client.query(
        'ALTER TABLE sales.cash_movements DISABLE TRIGGER trg_sales_cash_movements_immutable',
      );
      await client.query(
        'ALTER TABLE finance.journal_lines DISABLE TRIGGER trg_finance_journal_lines_immutable',
      );
      await client.query(
        'ALTER TABLE finance.journal_entries DISABLE TRIGGER trg_finance_journal_entries_immutable',
      );
      for (const t of created) {
        for (const table of [
          'iam.auth_action_tokens',
          'iam.auth_sessions',
          'iam.staff_credentials',
          'messaging.messages',
          'messaging.templates',
          'audit.outbox_events',
          'audit.idempotency_keys',
          'commission.calculations',
          'commission.plan_versions',
          'commission.plans',
          'finance.journal_lines',
          'finance.journal_entries',
          'sales.cash_movements',
          'sales.payments',
          'sales.sale_lines',
          'sales.sales',
          'sales.cash_sessions',
          'booking.resource_allocations',
          'booking.appointment_items',
          'booking.appointments',
          'booking.public_rate_buckets',
          'crm.notes',
          'crm.customers',
          'catalog.barber_profiles',
          'catalog.resource_skills',
          'catalog.service_branches',
          'catalog.service_versions',
          'catalog.services',
          'core.business_hours',
          'core.closures',
          'core.resources',
          'iam.memberships',
          'iam.role_permissions',
          'iam.roles',
          'audit.events',
          'core.portal_branding',
          'core.branches',
          'core.saas_subscriptions',
        ]) {
          await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t.tenantId]);
        }
        await client.query('DELETE FROM iam.tenants WHERE id = $1', [t.tenantId]);
        await client.query('DELETE FROM iam.user_mfa_factors WHERE user_id = $1', [t.ownerUserId]);
        await client.query('DELETE FROM iam.users_profile WHERE id = $1', [t.ownerUserId]);
      }
      for (const id of staffIds)
        await client.query('DELETE FROM iam.users_profile WHERE id = $1', [id]);
      await client.query(
        'ALTER TABLE catalog.service_versions ENABLE TRIGGER trg_catalog_service_versions_immutable',
      );
      await client.query(
        'ALTER TABLE sales.cash_movements ENABLE TRIGGER trg_sales_cash_movements_immutable',
      );
      await client.query(
        'ALTER TABLE finance.journal_lines ENABLE TRIGGER trg_finance_journal_lines_immutable',
      );
      await client.query(
        'ALTER TABLE finance.journal_entries ENABLE TRIGGER trg_finance_journal_entries_immutable',
      );
      await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
      await pool.end();
    }
  });

  it('blocks the public route directly even without middleware', async () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    try {
      const response = await publicOnboarding(
        new Request('http://localhost/api/v1/onboarding', { method: 'POST', body: '{}' }),
      );
      expect(response.status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('provisions a branchless operator out of band and verifies real login, allowlist and audit isolation', async () => {
    const email = 'platform-' + suffix + '@example.test';
    const password = 'Synthetic-platform-password-2026!';
    const operator = JSON.parse(
      execFileSync(process.execPath, ['scripts/bootstrap-platform-operator.mjs', email], {
        input: password,
        encoding: 'utf8',
        env: { ...process.env, DIRECT_DATABASE_URL: DATABASE_URL! },
      }),
    ) as { userId: string; tenantId: string };
    created.push({ tenantId: operator.tenantId, ownerUserId: operator.userId });
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    vi.stubEnv('BARBETHEUS_PLATFORM_ADMIN_USER_IDS', '');
    try {
      await expect(authenticateStaffByEmailPassword(pool, { email, password })).rejects.toThrow(
        'UNAUTHORIZED',
      );
      vi.stubEnv('BARBETHEUS_PLATFORM_ADMIN_USER_IDS', operator.userId);
      const login = await authenticateStaffByEmailPassword(pool, { email, password });
      expect(login).toMatchObject({
        roleCode: 'volantius_support',
        redirectPath: '/superadmin',
        branchId: null,
        mfaVerified: false,
      });
      const request = new Request('http://localhost/api/v1/superadmin/tenants', {
        headers: {
          Authorization: 'Bearer ' + login.sessionToken,
          'X-Tenant-Id': operator.tenantId,
        },
      });
      const verified = await resolveRequestActor(pool, request);
      const opts = { manualOnly: true, offset: 0, allowedUserIds: operator.userId };
      await expect(listPlatformTenants(pool, verified, opts)).rejects.toThrow('MFA_REQUIRED');
      expect((await platformTenants(request)).status).toBe(403);
      const enrollment = await beginTotpEnrollment(pool, verified);
      await expect(
        confirmTotpEnrollment(pool, verified, generateTotpCode(enrollment.secret, Date.now())),
      ).resolves.toEqual({ verified: true });
      const allowed = await resolveRequestActor(pool, request);
      const shop = await provisionPrivateTenant(
        pool,
        allowed,
        {
          businessName: 'Operator test shop',
          slug: 'platform-shop-' + suffix,
          ownerName: 'Synthetic Owner',
          ownerEmail: 'platform-owner-' + suffix + '@example.test',
          branchName: 'Principal',
          branchCode: 'principal',
          timeZone: 'America/Tijuana',
          currency: 'MXN',
          validUntil: new Date(Date.now() + 86400000).toISOString(),
          maxStaff: 5,
        },
        { requestId: createRequestId(), allowedUserIds: operator.userId },
      );
      created.push(shop);
      const rows = await listPlatformTenants(pool, allowed, opts);
      expect(rows.some((row) => row.tenantId === shop.tenantId)).toBe(true);
      expect(rows.some((row) => row.tenantId === operator.tenantId)).toBe(false);
      const audit = await listPlatformTenantAudit(pool, allowed, shop.tenantId, operator.userId);
      expect(audit).toEqual([
        expect.objectContaining({
          actorUserId: operator.userId,
          action: 'iam.tenant.private_created',
        }),
      ]);
      expect(JSON.stringify(audit)).not.toContain(shop.invitation.token);
      const auditRequest = new Request(
        'http://localhost/api/v1/superadmin/audit?tenantId=' + shop.tenantId,
        { headers: request.headers },
      );
      expect((await platformAudit(auditRequest)).status).toBe(200);
      expect((await platformTenants(request)).status).toBe(200);
      vi.stubEnv('BARBETHEUS_PLATFORM_ADMIN_USER_IDS', '');
      expect((await platformAudit(auditRequest)).status).toBe(403);
      vi.stubEnv('BARBETHEUS_PLATFORM_ADMIN_USER_IDS', operator.userId);
      await expect(
        listPlatformTenantAudit(
          pool,
          { ...allowed, role: 'owner' },
          shop.tenantId,
          operator.userId,
        ),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        listPlatformTenantAudit(pool, allowed, shop.tenantId, undefined),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        listPlatformTenantAudit(pool, allowed, operator.tenantId, operator.userId),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        listPlatformTenantAudit(pool, allowed, randomUUID(), operator.userId),
      ).rejects.toThrow('NOT_FOUND');
      await expect(
        managePlatformTenant(
          pool,
          allowed,
          { action: 'set_access', status: 'suspended', tenantId: operator.tenantId },
          { requestId: createRequestId(), allowedUserIds: operator.userId },
        ),
      ).rejects.toThrow('FORBIDDEN');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('provisions two isolated shops, issues one-use invitations, and enforces validity', async () => {
    const input = (name: string) => ({
      businessName: `MVP ${name}`,
      slug: `mvp-${name.toLowerCase()}-${suffix}`,
      ownerName: `Owner ${name}`,
      ownerEmail: `${name.toLowerCase()}-${suffix}@example.test`,
      branchName: 'Principal',
      branchCode: 'principal',
      timeZone: 'America/Tijuana',
      currency: 'MXN' as const,
      validUntil: new Date(Date.now() + 86_400_000).toISOString(),
      maxStaff: 5,
    });
    await expect(
      provisionPrivateTenant(pool, { ...actor, role: 'owner' }, input('Denied'), meta),
    ).rejects.toThrow('FORBIDDEN');
    const a = await provisionPrivateTenant(pool, actor, input('Alpha'), meta);
    created.push(a);
    const b = await provisionPrivateTenant(pool, actor, input('Beta'), meta);
    created.push(b);
    const invisible = await withTenantTransaction(
      pool,
      { tenantId: parseTenantId(a.tenantId), userId: parseUserId(a.ownerUserId) },
      (client) => client.query('SELECT id FROM core.branches WHERE tenant_id=$1', [b.tenantId]),
    );
    expect(invisible.rowCount).toBe(0);
    const ownerActor: VerifiedActorContext = {
      ...actor,
      role: 'owner',
      tenantId: parseTenantId(a.tenantId),
      userId: parseUserId(a.ownerUserId),
      permissions: new Set(['tenant.manage']),
    };
    await expect(
      upsertTenantSubscription(
        pool,
        ownerActor,
        { planCode: 'starter', status: 'canceled', retentionDays: 90 },
        { requestId: meta.requestId },
      ),
    ).rejects.toThrow('FORBIDDEN');
    const res = await pool.query<{
      sessions: string;
      services: string;
      branches: string;
      public_enabled: boolean;
      token_hash: string;
    }>(
      `SELECT (SELECT count(*) FROM iam.auth_sessions WHERE tenant_id=$1) AS sessions,
        (SELECT count(*) FROM catalog.services WHERE tenant_id=$1) AS services,
        (SELECT count(*) FROM core.branches WHERE tenant_id=$1) AS branches,
        (SELECT public_enabled FROM core.portal_branding WHERE tenant_id=$1) AS public_enabled,
        (SELECT token_hash FROM iam.auth_action_tokens WHERE tenant_id=$1) AS token_hash`,
      [a.tenantId],
    );
    expect(res.rows[0]).toEqual({
      sessions: '0',
      services: '0',
      branches: '1',
      public_enabled: false,
      token_hash: hashSecretToken(a.invitation.token),
    });
    const replacement = await managePlatformTenant(
      pool,
      actor,
      { action: 'invite', tenantId: a.tenantId },
      meta,
    );
    expect(replacement.invitation?.token).not.toBe(a.invitation.token);
    const newPassword = 'Secure-test-password-2026!';
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: a.invitation.email,
        token: a.invitation.token,
        newPassword,
      }),
    ).rejects.toThrow('UNAUTHORIZED');
    const token = replacement.invitation!.token;
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: b.invitation.email,
        token,
        newPassword,
      }),
    ).rejects.toThrow('UNAUTHORIZED');
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: a.invitation.email,
        token,
        newPassword,
      }),
    ).resolves.toMatchObject({ kind: 'password_updated' });
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: a.invitation.email,
        token,
        newPassword,
      }),
    ).rejects.toThrow('UNAUTHORIZED');
    const session = await authenticateStaffByEmailPassword(pool, {
      email: a.invitation.email,
      password: newPassword,
    });
    expect(session.tenantId).toBe(a.tenantId);
    expect(session.mfaVerified).toBe(false);
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    try {
      const branch = (
        await pool.query<{ id: string }>('SELECT id FROM core.branches WHERE tenant_id=$1', [
          a.tenantId,
        ])
      ).rows[0]!;
      const bBranch = (
        await pool.query<{ id: string }>('SELECT id FROM core.branches WHERE tenant_id=$1', [
          b.tenantId,
        ])
      ).rows[0]!;
      await expect(
        pool.query(
          "INSERT INTO core.branches(tenant_id,code,name,time_zone,currency) VALUES($1,'second','Second','UTC','MXN')",
          [a.tenantId],
        ),
      ).rejects.toMatchObject({ code: 'P0402' });
      const manager: VerifiedActorContext = { ...ownerActor, permissions: new Set(['iam.manage']) };
      const staffInput = (name: string, roleCode: 'barber' | 'receptionist' | 'manager') => ({
        branchId: branch.id,
        displayName: name,
        email: `${name.toLowerCase()}-${suffix}@example.test`,
        password: newPassword,
        roleCode,
        chairLabel: 'Silla 1',
        specialization: 'Corte clásico',
      });
      await expect(
        createBranchStaffAccount(pool, manager, staffInput('Manager', 'manager')),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        createBranchStaffAccount(pool, manager, {
          ...staffInput('Other', 'barber'),
          branchId: bBranch.id,
        }),
      ).rejects.toThrow('NOT_FOUND');
      const first = await createBranchStaffAccount(
        pool,
        manager,
        staffInput('BarberOne', 'barber'),
      );
      staffIds.push(first.userId);
      const second = await createBranchStaffAccount(
        pool,
        manager,
        staffInput('BarberTwo', 'barber'),
      );
      staffIds.push(second.userId);
      const reception = await createBranchStaffAccount(
        pool,
        manager,
        staffInput('Reception', 'receptionist'),
      );
      staffIds.push(reception.userId);
      const service = randomUUID();
      const version = randomUUID();
      await pool.query(
        "INSERT INTO catalog.services(id,tenant_id,code,name,status) VALUES($1,$2,'cut','Corte','published')",
        [service, a.tenantId],
      );
      await pool.query(
        "INSERT INTO catalog.service_versions(id,tenant_id,service_id,version_number,duration_minutes,price_minor,currency) VALUES($1,$2,$3,1,30,10000,'MXN')",
        [version, a.tenantId, service],
      );
      const ids: string[] = [];
      for (const member of [first, second]) {
        const resource = (
          await pool.query<{ resource_id: string }>(
            'SELECT resource_id FROM iam.staff_credentials WHERE user_id=$1',
            [member.userId],
          )
        ).rows[0]!.resource_id;
        expect(resource).toBeTruthy();
        const id = randomUUID();
        ids.push(id);
        await pool.query(
          "INSERT INTO booking.appointments(id,tenant_id,branch_id,customer_name,status,start_at,end_at) VALUES($1,$2,$3,$4,'confirmed',now()+interval '1 day',now()+interval '1 day 30 minutes')",
          [id, a.tenantId, branch.id, member.displayName],
        );
        await pool.query(
          "INSERT INTO booking.appointment_items(tenant_id,appointment_id,service_id,service_version_id,resource_id,service_name,duration_minutes,price_minor,currency) VALUES($1,$2,$3,$4,$5,'Corte',30,10000,'MXN')",
          [a.tenantId, id, service, version, resource],
        );
      }
      const settingsOwner: VerifiedActorContext = {
        ...manager,
        permissions: new Set(['branch.manage', 'catalog.manage', 'booking.read']),
        branchId: parseBranchId(branch.id),
      };
      const resource = (
        await pool.query<{ resource_id: string }>(
          'SELECT resource_id FROM iam.staff_credentials WHERE user_id=$1',
          [first.userId],
        )
      ).rows[0]!.resource_id;
      const hour = { dayOfWeek: 1, startTime: '09:00', endTime: '17:00' };
      await writeMvpSettings(
        pool,
        settingsOwner,
        { action: 'hours', resourceId: null, hours: [hour] },
        meta.requestId,
      );
      await writeMvpSettings(
        pool,
        settingsOwner,
        {
          action: 'hours',
          resourceId: resource,
          hours: [{ ...hour, startTime: '10:00', endTime: '18:00' }],
        },
        meta.requestId,
      );
      await expect(
        writeMvpSettings(
          pool,
          { ...settingsOwner, role: 'receptionist' },
          { action: 'hours', resourceId: null, hours: [] },
          meta.requestId,
        ),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        writeMvpSettings(
          pool,
          {
            ...settingsOwner,
            tenantId: parseTenantId(b.tenantId),
            branchId: parseBranchId(bBranch.id),
          },
          { action: 'hours', resourceId: resource, hours: [hour] },
          meta.requestId,
        ),
      ).rejects.toThrow('NOT_FOUND');
      const payload = {
        id: service,
        name: 'Corte actualizado',
        description: '',
        category: 'haircut' as const,
        active: true,
        durationMinutes: 45,
        priceMinor: 20000,
        resourceIds: [resource],
      };
      await saveMvpService(pool, settingsOwner, payload, meta.requestId);
      await saveMvpService(pool, settingsOwner, payload, meta.requestId);
      expect(
        (
          await pool.query(
            'SELECT id FROM catalog.service_versions WHERE tenant_id=$1 AND service_id=$2',
            [a.tenantId, service],
          )
        ).rowCount,
      ).toBe(2);
      expect(
        (
          await pool.query<{ price_minor: string }>(
            'SELECT price_minor::text FROM catalog.service_versions WHERE id=$1',
            [version],
          )
        ).rows[0]?.price_minor,
      ).toBe('10000');
      expect((await listMvpCatalog(pool, settingsOwner)).services).toHaveLength(1);
      expect((await readMvpSettings(pool, settingsOwner)).hours).toHaveLength(2);
      const query = {
        branchId: branch.id,
        serviceId: service,
        date: '2030-01-07',
        resourceId: resource,
        slotIncrementMinutes: 15,
      };
      const clock = new FixedClock('2030-01-06T00:00:00Z');
      const slots = await searchAvailability(pool, settingsOwner, query, clock);
      expect(slots[0]?.startAt).toBe('2030-01-07T18:00:00.000Z');
      expect(slots.at(-1)?.endAt).toBe('2030-01-08T01:00:00.000Z');
      const closureId = randomUUID();
      await writeMvpSettings(
        pool,
        settingsOwner,
        { action: 'closure', id: closureId, resourceId: null, date: query.date, reason: 'Festivo' },
        meta.requestId,
      );
      expect(await searchAvailability(pool, settingsOwner, query, clock)).toEqual([]);
      await writeMvpSettings(
        pool,
        settingsOwner,
        { action: 'remove_closure', id: closureId },
        meta.requestId,
      );
      expect(await searchAvailability(pool, settingsOwner, query, clock)).not.toHaveLength(0);
      const login = (email: string) =>
        authenticateStaffByEmailPassword(pool, { email, password: newPassword });
      const firstSession = await login(first.email);
      const secondSession = await login(second.email);
      const receptionSession = await login(reception.email);
      const req = (sessionToken: string, tenantId = a.tenantId, method = 'GET') =>
        new Request('http://localhost/api/v1/appointments', {
          method,
          headers: { authorization: `Bearer ${sessionToken}`, 'x-tenant-id': tenantId },
        });
      const visible = async (sessionToken: string) => {
        const res = await listAppointments(req(sessionToken));
        expect(res.status).toBe(200);
        return (await res.json()).data.appointments
          .map((record: { id: string }) => record.id)
          .sort();
      };
      expect(await visible(firstSession.sessionToken)).toEqual([ids[0]]);
      expect(await visible(secondSession.sessionToken)).toEqual([ids[1]]);
      expect(await visible(receptionSession.sessionToken)).toEqual([...ids].sort());
      expect((await listAppointments(req(firstSession.sessionToken, b.tenantId))).status).toBe(401);
      expect(
        (await createAppointment(req(firstSession.sessionToken, a.tenantId, 'POST'))).status,
      ).toBe(403);
      const rows = await withTenantTransaction(
        pool,
        { tenantId: parseTenantId(a.tenantId), userId: parseUserId(first.userId) },
        (client) => client.query('SELECT id FROM booking.appointments'),
      );
      expect(rows.rows.map((row) => row.id)).toEqual([ids[0]]);
      await expect(
        setStaffActive(
          pool,
          { ...manager, tenantId: parseTenantId(b.tenantId) },
          { userId: first.userId, active: false },
          meta.requestId,
        ),
      ).rejects.toThrow('NOT_FOUND');
      await setStaffActive(pool, manager, { userId: first.userId, active: false }, meta.requestId);
      await expect(login(first.email)).rejects.toThrow('UNAUTHORIZED');
      expect((await listAppointments(req(firstSession.sessionToken))).status).toBe(401);
      expect(await visible(secondSession.sessionToken)).toEqual([ids[1]]);
      await setStaffActive(pool, manager, { userId: first.userId, active: true }, meta.requestId);
      expect((await listAppointments(req(firstSession.sessionToken))).status).toBe(401);
      expect(await visible((await login(first.email)).sessionToken)).toEqual([ids[0]]);
      // Synthetic contact only: no provider dispatch, no external email.
      const slug = input('Alpha').slug;
      const date = new Date(Date.now() + 14 * 86400000);
      date.setUTCDate(date.getUTCDate() + ((1 - date.getUTCDay() + 7) % 7));
      const day = date.toISOString().slice(0, 10);
      await expect(
        publicAvailability(pool, slug, { serviceId: service, date: day }, null),
      ).rejects.toThrow('NOT_FOUND');
      await writeMvpSettings(
        pool,
        settingsOwner,
        { action: 'public_booking', enabled: true },
        meta.requestId,
      );
      const guestSlots = await publicAvailability(
        pool,
        slug,
        { serviceId: service, date: day },
        null,
      );
      expect(guestSlots.length).toBeGreaterThan(0);
      const guest = {
        slotToken: guestSlots[0]!.slotToken,
        customerName: 'Synthetic Guest',
        customerEmail: `guest-${suffix}@example.test`,
        customerPhone: '5550001234',
        notifyEmail: true,
      };
      await expect(
        reserveGuest(pool, input('Beta').slug, guest, randomUUID(), meta.requestId, null),
      ).rejects.toThrow('NOT_FOUND');
      const keys = Array.from({ length: 3 }, () => randomUUID());
      const raced = await Promise.allSettled(
        keys.map((key) => reserveGuest(pool, slug, guest, key, meta.requestId, null)),
      );
      const winners = raced.filter((result) => result.status === 'fulfilled');
      expect(winners).toHaveLength(1);
      const winner = winners[0]!;
      if (winner.status !== 'fulfilled') throw new Error('Expected winning reservation');
      const appointmentId = winner.value.body.id;
      const replay = await reserveGuest(
        pool,
        slug,
        guest,
        keys[raced.indexOf(winner)]!,
        meta.requestId,
        null,
      );
      expect(replay.replayed).toBe(true);
      expect(replay.body.id).toBe(appointmentId);
      const linked = await pool.query(
        'SELECT customer_id,version FROM booking.appointments WHERE tenant_id=$1 AND id=$2',
        [a.tenantId, appointmentId],
      );
      expect(linked.rows[0]?.customer_id).toBeTruthy();
      expect(
        (
          await pool.query('SELECT id FROM crm.customers WHERE tenant_id=$1 AND email=$2', [
            a.tenantId,
            guest.customerEmail,
          ])
        ).rowCount,
      ).toBe(1);
      expect(
        (
          await pool.query(
            "SELECT id FROM messaging.messages WHERE tenant_id=$1 AND appointment_id=$2 AND status='queued'",
            [a.tenantId, appointmentId],
          )
        ).rowCount,
      ).toBe(2);
      const agenda = await readMvpAgenda(pool, settingsOwner, { date: day, days: 7 });
      expect(agenda.appointments.map((row) => row.id)).toContain(appointmentId);
      const bookingOwner = {
        ...settingsOwner,
        permissions: new Set([...settingsOwner.permissions, 'booking.write']),
      };
      await transitionAppointmentStatus(pool, bookingOwner, appointmentId, 'cancelled', {
        requestId: meta.requestId,
        reason: 'Synthetic test',
        expectedVersion: linked.rows[0]?.version,
      });
      expect(
        (
          await pool.query(
            "SELECT id FROM messaging.messages WHERE tenant_id=$1 AND appointment_id=$2 AND status='queued'",
            [a.tenantId, appointmentId],
          )
        ).rowCount,
      ).toBe(1);

      // MVP-06: reuse the public guest record, isolate profiles and protect concurrent writes.
      const crmOwner = {
        ...settingsOwner,
        permissions: new Set(['customer.read', 'customer.write']),
      };
      const crmReception = {
        ...crmOwner,
        userId: parseUserId(reception.userId),
        role: 'receptionist' as const,
      };
      const crmBarber = { ...crmOwner, userId: parseUserId(first.userId), role: 'barber' as const };
      const otherOwner = {
        ...crmOwner,
        tenantId: parseTenantId(b.tenantId),
        userId: parseUserId(b.ownerUserId),
        branchId: parseBranchId(bBranch.id),
      };
      const crmMeta = () => ({ requestId: meta.requestId, idempotencyKey: randomUUID() });
      const guestId = String(linked.rows[0]?.customer_id);
      expect(
        (await readMvpCustomer(pool, crmOwner, guestId)).appointments.map((row) => row.id),
      ).toContain(appointmentId);
      const repeatGuest = await withTenantTransaction(
        pool,
        { tenantId: parseTenantId(a.tenantId), userId: parseUserId(a.ownerUserId) },
        (client) =>
          resolveBookingCustomer(client, a.tenantId, {
            name: 'Synthetic Guest',
            email: guest.customerEmail.toUpperCase(),
            phone: '555-000-1234',
          }),
      );
      expect(repeatGuest).toBe(guestId);
      const profile = {
        fullName: 'Synthetic Manual',
        email: `manual-${suffix}@example.test`,
        phone: '+52 555 001 2345',
        preferredResourceId: resource,
      };
      const createMeta = crmMeta();
      const sameRequest = await Promise.all([
        createMvpCustomer(pool, crmOwner, profile, createMeta),
        createMvpCustomer(pool, crmOwner, profile, createMeta),
      ]);
      expect(sameRequest[0].id).toBe(sameRequest[1].id);
      const customer = sameRequest[0];
      await expect(
        createMvpCustomer(
          pool,
          crmOwner,
          { ...profile, email: profile.email.toUpperCase(), phone: '525550012345' },
          crmMeta(),
        ),
      ).rejects.toThrow('CONFLICT');
      await expect(
        createMvpCustomer(pool, crmOwner, { ...profile, fullName: 'changed' }, createMeta),
      ).rejects.toThrow('IDEMPOTENCY_MISMATCH');
      expect(
        (await searchMvpCustomers(pool, crmReception, { query: '555-001-2345' })).items.map(
          (row) => row.id,
        ),
      ).toContain(customer.id);
      expect((await listMvpPreferredBarbers(pool, crmReception)).map((row) => row.id)).toContain(
        resource,
      );
      expect((await searchMvpCustomers(pool, otherOwner, { query: profile.email })).items).toEqual(
        [],
      );
      await expect(readMvpCustomer(pool, otherOwner, customer.id)).rejects.toThrow('NOT_FOUND');
      await expect(createMvpCustomer(pool, otherOwner, profile, crmMeta())).rejects.toThrow(
        'NOT_FOUND',
      );
      await expect(readMvpCustomer(pool, crmBarber, customer.id)).rejects.toThrow('FORBIDDEN');
      expect(
        (
          await withTenantTransaction(
            pool,
            { tenantId: parseTenantId(a.tenantId), userId: parseUserId(first.userId) },
            (client) => client.query('SELECT id FROM crm.customers'),
          )
        ).rowCount,
      ).toBe(0);
      const updated = await updateMvpCustomer(
        pool,
        crmReception,
        customer.id,
        { ...profile, fullName: 'Synthetic Updated', expectedVersion: customer.version },
        crmMeta(),
      );
      expect(updated.version).toBe(customer.version + 1);
      await expect(
        updateMvpCustomer(
          pool,
          crmOwner,
          customer.id,
          { ...profile, expectedVersion: customer.version },
          crmMeta(),
        ),
      ).rejects.toThrow('CONFLICT');
      await expect(
        updateMvpCustomer(
          pool,
          otherOwner,
          customer.id,
          { ...profile, expectedVersion: updated.version },
          crmMeta(),
        ),
      ).rejects.toThrow('NOT_FOUND');
      const note = {
        body: 'Synthetic preferred cut',
        purpose: 'service_preference' as const,
        visibility: 'staff' as const,
      };
      const noteMeta = crmMeta();
      const firstNote = await addMvpCustomerNote(pool, crmReception, customer.id, note, noteMeta);
      expect((await addMvpCustomerNote(pool, crmReception, customer.id, note, noteMeta)).id).toBe(
        firstNote.id,
      );
      await addMvpCustomerNote(
        pool,
        crmOwner,
        customer.id,
        { ...note, body: 'Synthetic private note', visibility: 'manager_only' },
        crmMeta(),
      );
      await expect(
        addMvpCustomerNote(
          pool,
          crmReception,
          customer.id,
          { ...note, visibility: 'manager_only' },
          crmMeta(),
        ),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        addMvpCustomerNote(pool, otherOwner, customer.id, note, crmMeta()),
      ).rejects.toThrow('NOT_FOUND');
      expect((await readMvpCustomer(pool, crmReception, customer.id)).notes).toHaveLength(1);
      expect((await readMvpCustomer(pool, crmOwner, customer.id)).notes).toHaveLength(2);
      const guestProfile = await readMvpCustomer(pool, crmOwner, guestId);
      await updateMvpCustomer(
        pool,
        crmOwner,
        guestId,
        {
          fullName: guestProfile.fullName,
          email: `new-guest-${suffix}@example.test`,
          phone: guestProfile.phone,
          preferredResourceId: null,
          expectedVersion: guestProfile.version,
        },
        crmMeta(),
      );
      expect(
        (
          await pool.query(
            "SELECT id FROM messaging.messages WHERE tenant_id=$1 AND appointment_id=$2 AND status='queued'",
            [a.tenantId, appointmentId],
          )
        ).rowCount,
      ).toBe(0);

      // MVP-07: exact money, one checkout per appointment, one cash session per day, personal estimates.
      const financeOwner = {
        ...settingsOwner,
        permissions: new Set([
          'sales.read',
          'sales.write',
          'cash.operate',
          'cash.close',
          'commission.manage',
          'commission.read',
        ]),
      };
      const financeReception = {
        ...financeOwner,
        userId: parseUserId(reception.userId),
        role: 'receptionist' as const,
        permissions: new Set(['sales.read', 'sales.write', 'cash.operate']),
      };
      const financeBarber = {
        ...financeOwner,
        userId: parseUserId(first.userId),
        role: 'barber' as const,
        permissions: new Set(['commission.read']),
      };
      const otherFinanceOwner = {
        ...financeOwner,
        userId: parseUserId(b.ownerUserId),
        tenantId: parseTenantId(b.tenantId),
        branchId: parseBranchId(bBranch.id),
      };
      const secondResource = (
        await pool.query<{ resource_id: string }>(
          'SELECT resource_id FROM iam.staff_credentials WHERE user_id=$1',
          [second.userId],
        )
      ).rows[0]!.resource_id;
      const financialMeta = () => ({ requestId: meta.requestId, idempotencyKey: randomUUID() });
      const openMeta = financialMeta();
      const opened = await Promise.all([
        openMvpCash(pool, financeReception, { openingFloatMinor: 5000 }, openMeta),
        openMvpCash(pool, financeReception, { openingFloatMinor: 5000 }, openMeta),
      ]);
      expect(opened[0].id).toBe(opened[1].id);
      const cashSession = opened[0];
      await expect(
        openMvpCash(pool, financeOwner, { openingFloatMinor: 5000 }, financialMeta()),
      ).rejects.toThrow('CONFLICT');
      await expect(
        openMvpCash(pool, financeBarber, { openingFloatMinor: 5000 }, financialMeta()),
      ).rejects.toThrow('FORBIDDEN');
      const rateMeta = financialMeta();
      const rate = await setMvpCommissionRate(
        pool,
        financeOwner,
        { resourceId: resource, rateBps: 3333, expectedVersion: 0 },
        rateMeta,
      );
      expect(
        (
          await setMvpCommissionRate(
            pool,
            financeOwner,
            { resourceId: resource, rateBps: 3333, expectedVersion: 0 },
            rateMeta,
          )
        ).version,
      ).toBe(rate.version);
      await expect(
        setMvpCommissionRate(
          pool,
          financeReception,
          { resourceId: resource, rateBps: 5000, expectedVersion: 1 },
          financialMeta(),
        ),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        setMvpCommissionRate(
          pool,
          otherFinanceOwner,
          { resourceId: resource, rateBps: 5000, expectedVersion: 0 },
          financialMeta(),
        ),
      ).rejects.toThrow('NOT_FOUND');
      const completed = async (provider: string) => {
        const id = randomUUID();
        await pool.query(
          "INSERT INTO booking.appointments(id,tenant_id,branch_id,customer_id,customer_name,status,start_at,end_at) VALUES($1,$2,$3,$4,'Synthetic completed','completed',now()-interval '2 hours',now()-interval '1 hour')",
          [id, a.tenantId, branch.id, guestId],
        );
        await pool.query(
          "INSERT INTO booking.appointment_items(tenant_id,appointment_id,service_id,service_version_id,resource_id,service_name,duration_minutes,price_minor,currency) VALUES($1,$2,$3,$4,$5,'Synthetic service',30,10001,'MXN')",
          [a.tenantId, id, service, version, provider],
        );
        return id;
      };
      const cashAppointment = await completed(resource);
      const cashPayload = {
        appointmentId: cashAppointment,
        expectedAppointmentVersion: 1,
        cashSessionId: cashSession.id,
        expectedTotalMinor: 10001,
        method: 'cash' as const,
        tipMinor: 500,
        emailReceipt: true,
      };
      await expect(
        checkoutMvpAppointment(
          pool,
          financeReception,
          { ...cashPayload, expectedTotalMinor: 1 },
          financialMeta(),
        ),
      ).rejects.toThrow('RULE_VIOLATION');
      const paymentMeta = financialMeta();
      const paid = await Promise.all([
        checkoutMvpAppointment(pool, financeReception, cashPayload, paymentMeta),
        checkoutMvpAppointment(pool, financeReception, cashPayload, paymentMeta),
      ]);
      expect(paid[0].saleId).toBe(paid[1].saleId);
      expect(paid[0].collectedMinor).toBe(10501);
      await expect(
        checkoutMvpAppointment(pool, financeOwner, cashPayload, financialMeta()),
      ).rejects.toThrow('CONFLICT');
      await expect(
        checkoutMvpAppointment(pool, otherFinanceOwner, cashPayload, financialMeta()),
      ).rejects.toThrow('NOT_FOUND');
      expect(
        (
          await pool.query(
            "SELECT id FROM messaging.messages WHERE tenant_id=$1 AND dedup_key=$2 AND status='queued'",
            [a.tenantId, 'mvp-receipt:' + paid[0].saleId],
          )
        ).rowCount,
      ).toBe(1);
      const commission = (
        await pool.query<{ commission_minor: string }>(
          'SELECT commission_minor::text FROM commission.calculations WHERE tenant_id=$1 AND sale_id=$2',
          [a.tenantId, paid[0].saleId],
        )
      ).rows[0]?.commission_minor;
      expect(commission).toBe('3333');
      const revised = await setMvpCommissionRate(
        pool,
        financeOwner,
        { resourceId: resource, rateBps: 5000, expectedVersion: 1 },
        financialMeta(),
      );
      expect(revised.version).toBe(2);
      const cardAppointment = await completed(resource);
      await checkoutMvpAppointment(
        pool,
        financeReception,
        {
          ...cashPayload,
          appointmentId: cardAppointment,
          method: 'card',
          tipMinor: 100,
          emailReceipt: false,
        },
        financialMeta(),
      );
      const transferAppointment = await completed(secondResource);
      await expect(
        checkoutMvpAppointment(
          pool,
          financeReception,
          {
            ...cashPayload,
            appointmentId: transferAppointment,
            method: 'transfer',
            tipMinor: 0,
            emailReceipt: false,
          },
          financialMeta(),
        ),
      ).rejects.toThrow('RULE_VIOLATION');
      expect(
        (
          await pool.query('SELECT id FROM sales.sales WHERE tenant_id=$1 AND appointment_id=$2', [
            a.tenantId,
            transferAppointment,
          ])
        ).rowCount,
      ).toBe(0);
      await setMvpCommissionRate(
        pool,
        financeOwner,
        { resourceId: secondResource, rateBps: 2500, expectedVersion: 0 },
        financialMeta(),
      );
      await checkoutMvpAppointment(
        pool,
        financeReception,
        {
          ...cashPayload,
          appointmentId: transferAppointment,
          method: 'transfer',
          tipMinor: 0,
          emailReceipt: false,
        },
        financialMeta(),
      );
      const cashMoves = await pool.query<{ total: string }>(
        'SELECT sum(amount_minor)::text AS total FROM sales.cash_movements WHERE tenant_id=$1 AND cash_session_id=$2',
        [a.tenantId, cashSession.id],
      );
      expect(cashMoves.rows[0]?.total).toBe('10501');
      const entries = await pool.query<{ balance: string }>(
        "SELECT sum(CASE WHEN l.side='debit' THEN l.amount_minor ELSE -l.amount_minor END)::text AS balance FROM finance.journal_lines l JOIN finance.journal_entries e ON e.tenant_id=l.tenant_id AND e.id=l.journal_entry_id WHERE l.tenant_id=$1 AND e.source_type='sale.paid' GROUP BY e.id",
        [a.tenantId],
      );
      expect(entries.rows.map((row) => row.balance)).toEqual(['0', '0', '0']);
      const my = await readMvpCommissions(pool, financeBarber, undefined);
      expect(my.totals).toHaveLength(1);
      expect(my.totals[0]?.resourceId).toBe(resource);
      expect(my.totals[0]?.commissionMinor).toBe('8334');
      expect(my.totals[0]?.tipMinor).toBe('600');
      expect((await readMvpCommissions(pool, financeOwner, undefined)).totals).toHaveLength(2);
      expect((await readMvpCommissions(pool, otherFinanceOwner, undefined)).totals).toEqual([]);
      const reportOwner = {
        ...financeOwner,
        permissions: new Set([...financeOwner.permissions, 'report.read']),
      };
      const otherReportOwner = {
        ...otherFinanceOwner,
        permissions: reportOwner.permissions,
      };
      const salesReport = await readMvpReport(pool, reportOwner, { period: 'month' });
      expect(salesReport.reconciled).toBe(true);
      expect(salesReport.financial).toHaveLength(1);
      expect(salesReport.financial[0]).toMatchObject({
        currency: 'MXN',
        salesCount: 3,
        serviceMinor: '30003',
        tipMinor: '600',
        collectedMinor: '30603',
        commissionMinor: '10834',
      });
      expect(salesReport.financial[0]?.methods).toHaveLength(3);
      expect(salesReport.financial[0]?.barbers).toHaveLength(2);
      expect(salesReport.financial[0]?.services[0]).toMatchObject({
        id: service,
        salesCount: 3,
        serviceMinor: '30003',
      });
      expect((await readMvpReport(pool, otherReportOwner, { period: 'month' })).financial).toEqual(
        [],
      );
      for (const denied of [
        { ...financeBarber, permissions: reportOwner.permissions },
        { ...financeReception, permissions: reportOwner.permissions },
        { ...reportOwner, permissions: new Set<string>() },
        { ...reportOwner, apiKeyId: randomUUID() },
      ]) {
        await expect(readMvpReport(pool, denied, { period: 'day' })).rejects.toThrow('FORBIDDEN');
      }
      await expect(
        readMvpReport(
          pool,
          { ...reportOwner, branchId: parseBranchId(bBranch.id) },
          { period: 'day' },
        ),
      ).rejects.toThrow('CONFLICT');

      // Real PostgreSQL: local midnight and 23-hour DST day, unique linked clients, tenant isolation.
      for (const start of [
        '2026-03-08T07:59:59Z',
        '2026-03-08T08:00:00Z',
        '2026-03-09T06:59:59Z',
        '2026-03-09T07:00:00Z',
      ]) {
        await pool.query(
          "INSERT INTO booking.appointments(tenant_id,branch_id,customer_id,customer_name,status,start_at,end_at) VALUES($1,$2,$3,'Report fixture','completed',$4::timestamptz,$4::timestamptz+interval '30 minutes')",
          [a.tenantId, branch.id, guestId, start],
        );
      }
      await pool.query(
        "INSERT INTO booking.appointments(tenant_id,branch_id,customer_name,status,start_at,end_at) VALUES($1,$2,'Other tenant fixture','completed','2026-03-08T18:00:00Z','2026-03-08T18:30:00Z')",
        [b.tenantId, bBranch.id],
      );
      const localDay = await readMvpReport(pool, reportOwner, {
        period: 'day',
        date: '2026-03-08',
      });
      expect(localDay.periodStartUtc).toBe('2026-03-08T08:00:00.000Z');
      expect(localDay.periodEndUtc).toBe('2026-03-09T07:00:00.000Z');
      expect(localDay.appointments).toMatchObject({
        total: 2,
        completed: 2,
        clientsAttended: 1,
        completedWithoutClient: 0,
      });
      const otherDay = await readMvpReport(pool, otherReportOwner, {
        period: 'day',
        date: '2026-03-08',
      });
      expect(otherDay.appointments).toMatchObject({
        total: 1,
        completed: 1,
        clientsAttended: 0,
        completedWithoutClient: 1,
      });
      const week = await readMvpReport(pool, reportOwner, {
        period: 'week',
        date: '2026-03-08',
      });
      expect(week.localStart).toBe('2026-03-02');
      expect(week.localEndExclusive).toBe('2026-03-09');
      expect(week.appointments.total).toBe(3);
      const month = await readMvpReport(pool, reportOwner, {
        period: 'month',
        date: '2026-03-08',
      });
      expect(month.localStart).toBe('2026-03-01');
      expect(month.localEndExclusive).toBe('2026-04-01');
      expect(month.appointments.total).toBe(4);

      // Tamper only with a synthetic payment, then restore it even if the assertion fails.
      await pool.query('UPDATE sales.payments SET tip_minor=tip_minor+1 WHERE sale_id=$1', [
        paid[0].saleId,
      ]);
      try {
        await expect(readMvpReport(pool, reportOwner, { period: 'month' })).rejects.toThrow(
          'RULE_VIOLATION',
        );
      } finally {
        await pool.query('UPDATE sales.payments SET tip_minor=tip_minor-1 WHERE sale_id=$1', [
          paid[0].saleId,
        ]);
      }
      await expect(readMvpCash(pool, financeBarber)).rejects.toThrow('FORBIDDEN');
      expect(
        (
          await withTenantTransaction(
            pool,
            { tenantId: parseTenantId(a.tenantId), userId: parseUserId(first.userId) },
            (client) => client.query('SELECT id FROM sales.sales'),
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await withTenantTransaction(
            pool,
            { tenantId: parseTenantId(a.tenantId), userId: parseUserId(first.userId) },
            (client) => client.query('SELECT id FROM commission.calculations'),
          )
        ).rowCount,
      ).toBe(2);
      await expect(
        closeMvpCash(
          pool,
          financeReception,
          {
            sessionId: cashSession.id,
            expectedVersion: cashSession.version,
            countedCashMinor: 15501,
          },
          financialMeta(),
        ),
      ).rejects.toThrow('FORBIDDEN');
      await expect(
        closeMvpCash(
          pool,
          financeOwner,
          {
            sessionId: cashSession.id,
            expectedVersion: cashSession.version,
            countedCashMinor: 15000,
          },
          financialMeta(),
        ),
      ).rejects.toThrow('VALIDATION_ERROR');
      const closeMeta = financialMeta();
      const closed = await closeMvpCash(
        pool,
        financeOwner,
        {
          sessionId: cashSession.id,
          expectedVersion: cashSession.version,
          countedCashMinor: 15500,
          reason: 'Synthetic one cent difference',
        },
        closeMeta,
      );
      expect(closed.expectedCashMinor).toBe('15501');
      expect(closed.differenceMinor).toBe('-1');
      expect(
        (
          await closeMvpCash(
            pool,
            financeOwner,
            {
              sessionId: cashSession.id,
              expectedVersion: cashSession.version,
              countedCashMinor: 15500,
              reason: 'Synthetic one cent difference',
            },
            closeMeta,
          )
        ).id,
      ).toBe(closed.id);
      await expect(
        openMvpCash(pool, financeOwner, { openingFloatMinor: 0 }, financialMeta()),
      ).rejects.toThrow('CONFLICT');
      const laterAppointment = await completed(resource);
      await expect(
        checkoutMvpAppointment(
          pool,
          financeReception,
          { ...cashPayload, appointmentId: laterAppointment, emailReceipt: false },
          financialMeta(),
        ),
      ).rejects.toThrow('CONFLICT');
      expect((await readMvpCash(pool, financeOwner, cashAppointment)).selected?.paid).toBe(true);
      await writeMvpSettings(
        pool,
        settingsOwner,
        { action: 'public_booking', enabled: false },
        meta.requestId,
      );
      await expect(
        publicAvailability(pool, slug, { serviceId: service, date: day }, null),
      ).rejects.toThrow('NOT_FOUND');
    } finally {
      vi.unstubAllEnvs();
    }
    await managePlatformTenant(
      pool,
      actor,
      { action: 'set_access', status: 'suspended', tenantId: a.tenantId },
      meta,
    );
    const revoked = await pool.query<{ revoked: boolean }>(
      'SELECT (revoked_at IS NOT NULL) AS revoked FROM iam.auth_sessions WHERE tenant_id=$1',
      [a.tenantId],
    );
    expect(revoked.rows[0]?.revoked).toBe(true);
    const distinct = await pool.query<{ status: string }>(
      'SELECT status FROM iam.tenants WHERE id=$1',
      [b.tenantId],
    );
    expect(distinct.rows[0]?.status).toBe('active');
    await managePlatformTenant(
      pool,
      actor,
      { action: 'activate', tenantId: a.tenantId, validUntil: input('Alpha').validUntil },
      meta,
    );
    await pool.query(
      "UPDATE core.saas_subscriptions SET manual_valid_until=now()-interval '1 minute' WHERE tenant_id=$1",
      [a.tenantId],
    );
    const expiry = await pool.query<{ status: string }>(
      'SELECT core.tenant_effective_subscription_status($1) AS status',
      [a.tenantId],
    );
    expect(expiry.rows[0]?.status).toBe('suspended');
    await expect(
      pool.query("SELECT core.assert_plan_allows($1, 'staff.create')", [a.tenantId]),
    ).rejects.toMatchObject({ code: 'P0402' });
  });
});
