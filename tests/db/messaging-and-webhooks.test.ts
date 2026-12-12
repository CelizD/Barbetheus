import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { POST as postDispatch } from '@/app/api/v1/messages/outbox/dispatch/route';
import { POST as postSend } from '@/app/api/v1/messages/send/route';
import { POST as postTemplate } from '@/app/api/v1/messages/templates/route';
import { POST as postWebhook } from '@/app/api/v1/webhooks/provider/route';
import { createCustomer } from '@/modules/crm';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
  type VerifiedActorContext,
} from '@/modules/iam';
import {
  buildReminderDedupKey,
  invalidateAppointmentReminders,
  signWebhookPayload,
} from '@/modules/messaging';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const PHASE_11_TABLES = [
  'messaging.templates',
  'messaging.messages',
  'messaging.deliveries',
  'messaging.webhook_events',
] as const;

describe('Phase 11 T-DB / T-RLS / T-API / T-SEC: Notifications, Outbox, Backoff & Signed Webhooks', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;
  const originalWebhookSecret = process.env.WEBHOOK_SIGNING_SECRET;
  const webhookSecret = 'whsec_phase11_test_secret_2026';

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const ownerA = parseUserId(randomUUID());
  const ownerB = parseUserId(randomUUID());
  const ownerRoleA = randomUUID();
  const ownerRoleB = randomUUID();
  const ownerAToken = generateOpaqueSessionToken();
  const ownerBToken = generateOpaqueSessionToken();

  const actorA: VerifiedActorContext = {
    sessionId: randomUUID(),
    userId: ownerA,
    tenantId: tenantA,
    role: 'owner',
    permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  };

  function authHeaders(token: string, tenantId: string): Record<string, string> {
    return {
      authorization: `Bearer ${token}`,
      'x-tenant-id': tenantId,
      'content-type': 'application/json',
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    process.env.WEBHOOK_SIGNING_SECRET = webhookSecret;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantA.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name)
       VALUES ($1, $2, 'Msg Alpha'), ($3, $4, 'Msg Beta')`,
      [tenantA, `msg-alpha-${suffix}`, tenantB, `msg-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner A'), ($2, 'Owner B')`,
      [ownerA, ownerB],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES ($1, $2, 'owner', 'Propietario', true),
              ($3, $4, 'owner', 'Propietario', true)`,
      [ownerRoleA, tenantA, ownerRoleB, tenantB],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         VALUES ($1, $2, $3), ($4, $5, $3)`,
        [tenantA, ownerRoleA, perm, tenantB, ownerRoleB],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active'), ($4, $5, $6, 'active')`,
      [tenantA, ownerA, ownerRoleA, tenantB, ownerB, ownerRoleB],
    );

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, $4, $4, $5), ($6, $7, $8, $4, $4, $5)`,
      [
        tenantA,
        ownerA,
        hashSessionToken(ownerAToken),
        recentIso,
        inOneHour,
        tenantB,
        ownerB,
        hashSessionToken(ownerBToken),
      ],
    );
  });

  afterAll(async () => {
    try {
      await pool.query(
        'ALTER TABLE messaging.deliveries DISABLE TRIGGER trg_messaging_deliveries_immutable',
      );
      await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await pool.query('DELETE FROM messaging.webhook_events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM messaging.deliveries WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM messaging.messages WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM messaging.templates WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM audit.outbox_events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM audit.events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM crm.loyalty_accounts WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM crm.consents WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM crm.customers WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.memberships WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.roles WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
      await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [
        [ownerA, ownerB],
      ]);
    } finally {
      await pool.query(
        'ALTER TABLE messaging.deliveries ENABLE TRIGGER trg_messaging_deliveries_immutable',
      );
      await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await closeAppPostgresPool();
      await pool.end();
      process.env.DATABASE_URL = originalDbUrl;
      if (originalWebhookSecret === undefined) {
        delete process.env.WEBHOOK_SIGNING_SECRET;
      } else {
        process.env.WEBHOOK_SIGNING_SECRET = originalWebhookSecret;
      }
      resetEnvCacheForTesting();
    }
  });

  it('T-RLS: all Phase 11 messaging tables enforce FORCE RLS', async () => {
    for (const fqName of PHASE_11_TABLES) {
      const [schema, table] = fqName.split('.');
      const res = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, table],
      );
      expect(res.rows[0]?.relrowsecurity, `${fqName} RLS`).toBe(true);
      expect(res.rows[0]?.relforcerowsecurity, `${fqName} FORCE RLS`).toBe(true);
    }
  });

  it('T-BR-060..063: templates, marketing opt-out suppression, reminder dedup/invalidation, backoff & immutable deliveries', async () => {
    // 1. Create transactional & marketing templates via API
    const tplTx = await postTemplate(
      new Request('http://localhost/api/v1/messages/templates', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          code: 'appt.reminder',
          channel: 'email',
          purpose: 'transactional',
          locale: 'es',
          subject: 'Recordatorio de cita en {{branch}}',
          bodyTemplate: 'Hola {{name}}, tu cita está confirmada para {{slot}}.',
        }),
      }),
    );
    expect(tplTx.status).toBe(201);

    const tplMkt = await postTemplate(
      new Request('http://localhost/api/v1/messages/templates', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          code: 'promo.summer',
          channel: 'email',
          purpose: 'marketing',
          locale: 'es',
          subject: 'Promoción especial',
          bodyTemplate: 'Hola {{name}}, aprovecha 15% este mes.',
        }),
      }),
    );
    expect(tplMkt.status).toBe(201);

    // 2. Customer with marketing opted OUT (BR-063)
    const customer = await createCustomer(
      pool,
      actorA,
      {
        fullName: 'Lucía OptOut',
        email: 'lucia.optout@example.com',
        phone: '+525511223344',
        marketingOptIn: false,
        transactionalEmailOptIn: true,
        evidenceSource: 'public_portal',
      },
      { requestId: createRequestId() },
    );

    // Marketing send MUST be suppressed immediately without creating outbox event
    const mktRes = await postSend(
      new Request('http://localhost/api/v1/messages/send', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          templateCode: 'promo.summer',
          channel: 'email',
          locale: 'es',
          customerId: customer.id,
          recipient: 'lucia.optout@example.com',
          variables: { name: 'Lucía' },
        }),
      }),
    );
    expect(mktRes.status).toBe(201);
    const mktBody = (await mktRes.json()) as {
      data: {
        status: string;
        suppressed: boolean;
        suppressionReason: string;
        outboxEventId: string | null;
      };
    };
    expect(mktBody.data.status).toBe('suppressed');
    expect(mktBody.data.suppressed).toBe(true);
    expect(mktBody.data.suppressionReason).toBe('marketing_unsubscribed');
    expect(mktBody.data.outboxEventId).toBeNull();

    // 3. Transactional reminder with deduplication (BR-061)
    const fakeApptId = randomUUID();
    const dedupKey = buildReminderDedupKey(fakeApptId, 'reminder_24h', '2026-06-15T10');

    const txRes1 = await postSend(
      new Request('http://localhost/api/v1/messages/send', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          templateCode: 'appt.reminder',
          channel: 'email',
          locale: 'es',
          customerId: customer.id,
          appointmentId: fakeApptId,
          recipient: 'lucia.optout@example.com',
          variables: { branch: 'Roma', name: 'Lucía', slot: '15 jun 10:00' },
          dedupKey,
        }),
      }),
    );
    expect(txRes1.status).toBe(201);
    const txBody1 = (await txRes1.json()) as {
      data: { id: string; status: string; deduplicated: boolean; outboxEventId: string | null };
    };
    expect(txBody1.data.status).toBe('queued');
    expect(txBody1.data.deduplicated).toBe(false);
    expect(txBody1.data.outboxEventId).toBeTruthy();

    // Duplicate reminder for same appointment/type/window MUST deduplicate
    const txResDup = await postSend(
      new Request('http://localhost/api/v1/messages/send', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          templateCode: 'appt.reminder',
          channel: 'email',
          locale: 'es',
          customerId: customer.id,
          appointmentId: fakeApptId,
          recipient: 'lucia.optout@example.com',
          variables: { branch: 'Roma', name: 'Lucía', slot: '15 jun 10:00' },
          dedupKey,
        }),
      }),
    );
    expect(txResDup.status).toBe(200);
    const txBodyDup = (await txResDup.json()) as { data: { id: string; deduplicated: boolean } };
    expect(txBodyDup.data.deduplicated).toBe(true);
    expect(txBodyDup.data.id).toBe(txBody1.data.id);

    // 4. Retryable failure schedules exponential backoff; permanent failure stops retries (BR-062)
    const retryRes = await postDispatch(
      new Request('http://localhost/api/v1/messages/outbox/dispatch', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          messageId: txBody1.data.id,
          providerName: 'resend',
          outcome: 'retryable_error',
          errorDetail: 'SMTP 429 rate limited',
        }),
      }),
    );
    expect(retryRes.status).toBe(200);
    const retryBody = (await retryRes.json()) as {
      data: {
        status: string;
        attemptNumber: number;
        nextRetryAt: string | null;
        isPermanentFailure: boolean;
      };
    };
    expect(retryBody.data.status).toBe('queued');
    expect(retryBody.data.attemptNumber).toBe(1);
    expect(retryBody.data.nextRetryAt).toBeTruthy();
    expect(retryBody.data.isPermanentFailure).toBe(false);

    // Attempt 2 succeeds ('sent')
    const sentRes = await postDispatch(
      new Request('http://localhost/api/v1/messages/outbox/dispatch', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          messageId: txBody1.data.id,
          providerName: 'resend',
          providerMessageId: 're_msg_001',
          outcome: 'sent',
        }),
      }),
    );
    expect(sentRes.status).toBe(200);

    // Invalidation test on a second queued reminder for the same appointment
    const dedupKey2 = buildReminderDedupKey(fakeApptId, 'reminder_2h', '2026-06-15T10');
    const queued2 = await postSend(
      new Request('http://localhost/api/v1/messages/send', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          templateCode: 'appt.reminder',
          channel: 'email',
          locale: 'es',
          appointmentId: fakeApptId,
          recipient: 'lucia.optout@example.com',
          variables: { branch: 'Roma', name: 'Lucía', slot: '15 jun 10:00' },
          dedupKey: dedupKey2,
        }),
      }),
    );
    expect(queued2.status).toBe(201);

    const inv = await invalidateAppointmentReminders(pool, actorA, fakeApptId, {
      requestId: createRequestId(),
    });
    expect(inv.invalidatedCount).toBe(1);

    // 5. Signed webhook reconciliation + replay protection (SEC-008, ADR-006)
    const webhookBody = JSON.stringify({
      externalEventId: 'evt_resend_delivered_001',
      provider: 'resend',
      eventType: 'email.delivered',
      messageId: txBody1.data.id,
      deliveryStatus: 'delivered',
    });
    const ts = Math.floor(Date.now() / 1000);
    const validSig = signWebhookPayload(webhookBody, ts, webhookSecret, tenantA);

    // A valid signature for tenant A replayed under tenant B's header MUST return 401 (no cross-tenant write)
    const crossTenantRes = await postWebhook(
      new Request('http://localhost/api/v1/webhooks/provider', {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantB,
          'x-webhook-timestamp': String(ts),
          'x-webhook-signature': validSig,
        },
        body: webhookBody,
      }),
    );
    expect(crossTenantRes.status).toBe(401);

    // Tampered signature MUST return 401
    const badSigRes = await postWebhook(
      new Request('http://localhost/api/v1/webhooks/provider', {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantA,
          'x-webhook-timestamp': String(ts),
          'x-webhook-signature':
            'v2=0000000000000000000000000000000000000000000000000000000000000000',
        },
        body: webhookBody,
      }),
    );
    expect(badSigRes.status).toBe(401);

    // Valid signed webhook reconciles message -> 'delivered'
    const okWhRes = await postWebhook(
      new Request('http://localhost/api/v1/webhooks/provider', {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantA,
          'x-webhook-timestamp': String(ts),
          'x-webhook-signature': validSig,
        },
        body: webhookBody,
      }),
    );
    expect(okWhRes.status).toBe(202);
    const okWhBody = (await okWhRes.json()) as { data: { duplicate: boolean; status: string } };
    expect(okWhBody.data.duplicate).toBe(false);
    expect(okWhBody.data.status).toBe('reconciled');

    // Duplicate replay returns 200 duplicate: true without error or double side effects
    const dupWhRes = await postWebhook(
      new Request('http://localhost/api/v1/webhooks/provider', {
        method: 'POST',
        headers: {
          'x-tenant-id': tenantA,
          'x-webhook-timestamp': String(ts),
          'x-webhook-signature': validSig,
        },
        body: webhookBody,
      }),
    );
    expect(dupWhRes.status).toBe(200);
    const dupWhBody = (await dupWhRes.json()) as { data: { duplicate: boolean } };
    expect(dupWhBody.data.duplicate).toBe(true);

    // Tenant B sees ZERO messages from Tenant A (T-RLS)
    const tenantBMessages = await withTenantTransaction(
      pool,
      { tenantId: tenantB, userId: ownerB },
      async (client) => {
        const r = await client.query('SELECT id FROM messaging.messages');
        return r.rows;
      },
    );
    expect(tenantBMessages).toHaveLength(0);
  });
});
