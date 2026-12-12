import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { ROLE_PERMISSION_TEMPLATES, type VerifiedActorContext } from '@/modules/iam';
import {
  createMessageTemplate,
  dispatchOutboxBatch,
  enqueueMessage,
  invalidateAppointmentReminders,
  type DispatchOutcome,
  type OutboxDispatcherDeps,
} from '@/modules/messaging';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const DATABASE_URL = process.env.DATABASE_URL;
const meta = () => ({ requestId: createRequestId() });

describe.skipIf(!DATABASE_URL)(
  'Outbox dispatcher: real delivery with retries (BR-060..BR-063)',
  () => {
    let pool: Pool;
    const tenantId = parseTenantId(randomUUID());
    const userId = parseUserId(randomUUID());
    const actor: VerifiedActorContext = {
      sessionId: randomUUID(),
      userId,
      tenantId,
      role: 'owner',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
      mfaVerifiedAt: new Date(),
      reauthenticatedAt: new Date(),
    };
    const customerId = randomUUID();
    const ghostCustomerId = randomUUID();

    const sent: DispatchOutcome = {
      outcome: 'sent',
      providerMessageId: 'prov-1',
      errorDetail: null,
    };
    type EmailInput = { to: string; subject: string; textBody: string; idempotencyKey: string };
    const makeDeps = (email: Partial<DispatchOutcome> | 'unconfigured' = {}) => {
      const sendEmail = vi.fn<(input: EmailInput) => Promise<DispatchOutcome>>(async () => ({
        ...sent,
        ...(email === 'unconfigured' ? {} : email),
      }));
      const sendTemplateMessage = vi.fn(async () => sent);
      const deps: OutboxDispatcherDeps = {
        email: { configured: email !== 'unconfigured', sendEmail },
        whatsapp: { configured: true, sendTemplateMessage },
      };
      return { deps, sendEmail, sendTemplateMessage };
    };

    async function enqueue(over: Record<string, unknown> = {}) {
      return enqueueMessage(
        pool,
        actor,
        {
          templateCode: 'recordatorio',
          channel: 'email',
          locale: 'es',
          customerId,
          recipient: 'cliente@barbetheus.test',
          variables: { nombre: 'Ana' },
          maxAttempts: 3,
          ...over,
        } as Parameters<typeof enqueueMessage>[2],
        meta(),
      );
    }
    const messageRow = async (id: string) =>
      (
        await pool.query<{ status: string; attempts: number; outbox_event_id: string }>(
          `SELECT status, attempts, outbox_event_id FROM messaging.messages WHERE id = $1`,
          [id],
        )
      ).rows[0]!;
    const outboxStatus = async (id: string) =>
      (
        await pool.query<{ status: string; attempts: number }>(
          `SELECT status, attempts FROM audit.outbox_events WHERE id = $1`,
          [id],
        )
      ).rows[0]!;
    /** Drains the shared outbox so a test only sees its own events. */
    const drain = async () => dispatchOutboxBatch(pool, makeDeps().deps, new Date());

    beforeAll(async () => {
      process.env.DATABASE_URL = DATABASE_URL;
      resetEnvCacheForTesting();
      pool = createPostgresPool(DATABASE_URL!);
      await runMigrations(pool);
      await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Outbox Test')`, [
        tenantId,
        `outbox-${tenantId.slice(0, 8)}`,
      ]);
      await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Owner')`, [
        userId,
      ]);
      await pool.query(
        `INSERT INTO crm.customers (id, tenant_id, full_name, email, phone) VALUES ($1, $2, 'Ana Cliente', 'ana@cliente.test', '+5215512345678')`,
        [customerId, tenantId],
      );
      await pool.query(
        `INSERT INTO crm.customers (id, tenant_id, full_name) VALUES ($1, $2, 'Sin Contacto')`,
        [ghostCustomerId, tenantId],
      );
      await createMessageTemplate(
        pool,
        actor,
        {
          code: 'recordatorio',
          channel: 'email',
          purpose: 'transactional',
          locale: 'es',
          subject: 'Cita',
          bodyTemplate: 'Hola {{nombre}}',
        },
        meta(),
      );
      await createMessageTemplate(
        pool,
        actor,
        {
          code: 'promo',
          channel: 'email',
          purpose: 'marketing',
          locale: 'es',
          subject: 'Promo',
          bodyTemplate: 'Oferta {{nombre}}',
        },
        meta(),
      );
      await createMessageTemplate(
        pool,
        actor,
        {
          code: 'recordatorio',
          channel: 'whatsapp',
          purpose: 'transactional',
          locale: 'es',
          subject: '',
          bodyTemplate: 'Hola {{nombre}}',
        },
        meta(),
      );
      await drain();
    });

    afterAll(async () => {
      await closeAppPostgresPool();
      for (const t of ['messaging.deliveries', 'audit.events']) {
        await pool.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
      }
      try {
        for (const t of [
          'messaging.deliveries',
          'messaging.messages',
          'audit.outbox_events',
          'audit.events',
          'messaging.templates',
          'crm.consents',
          'crm.customers',
        ]) {
          await pool.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenantId]);
        }
      } finally {
        for (const t of ['messaging.deliveries', 'audit.events']) {
          await pool.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
        }
      }
      await pool.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.users_profile WHERE id = $1', [userId]);
      await pool.end();
    });

    it('sends email to the customer address (not the masked one), records the delivery and publishes', async () => {
      const msg = await enqueue();
      const { deps, sendEmail } = makeDeps();
      const summary = await dispatchOutboxBatch(pool, deps);
      expect(summary.sent).toBeGreaterThanOrEqual(1);
      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ to: 'ana@cliente.test', subject: 'Cita', textBody: 'Hola Ana' }),
      );
      const row = await messageRow(msg.id);
      expect(row).toMatchObject({ status: 'sent', attempts: 1 });
      expect((await outboxStatus(row.outbox_event_id)).status).toBe('published');
      const deliveries = await pool.query(
        `SELECT provider_name, outcome FROM messaging.deliveries WHERE message_id = $1`,
        [msg.id],
      );
      expect(deliveries.rows).toEqual([{ provider_name: 'resend', outcome: 'sent' }]);
    });

    it('retries with backoff on retryable errors and then succeeds without double sending', async () => {
      const msg = await enqueue();
      const failing = makeDeps({
        outcome: 'retryable_error',
        providerMessageId: null,
        errorDetail: 'Resend HTTP 503',
      });
      await dispatchOutboxBatch(pool, failing.deps);
      const afterFail = await messageRow(msg.id);
      expect(afterFail).toMatchObject({ status: 'queued', attempts: 1 });
      const pending = await outboxStatus(afterFail.outbox_event_id);
      expect(pending.status).toBe('pending');

      // Not due yet: nothing is re-sent before the backoff elapses.
      const early = makeDeps();
      await dispatchOutboxBatch(pool, early.deps);
      expect(early.sendEmail).not.toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: `msg-${msg.id}-2` }),
      );

      await pool.query(
        `UPDATE audit.outbox_events SET available_at = now() - interval '1 second' WHERE id = $1`,
        [afterFail.outbox_event_id],
      );
      const ok = makeDeps();
      await dispatchOutboxBatch(pool, ok.deps);
      expect(ok.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: `msg-${msg.id}-2` }),
      );
      expect(await messageRow(msg.id)).toMatchObject({ status: 'sent', attempts: 2 });
    });

    it('marks a permanent provider error as failed and stops', async () => {
      const msg = await enqueue();
      await dispatchOutboxBatch(
        pool,
        makeDeps({
          outcome: 'permanent_error',
          providerMessageId: null,
          errorDetail: 'Resend HTTP 422',
        }).deps,
      );
      const row = await messageRow(msg.id);
      expect(row.status).toBe('failed');
      expect((await outboxStatus(row.outbox_event_id)).status).toBe('failed');
    });

    it('keeps the event pending without burning attempts when the channel is not configured', async () => {
      const msg = await enqueue();
      const { deps, sendEmail } = makeDeps('unconfigured');
      await dispatchOutboxBatch(pool, deps);
      expect(sendEmail).not.toHaveBeenCalled();
      const row = await messageRow(msg.id);
      expect(row).toMatchObject({ status: 'queued', attempts: 0 });
      const ob = await outboxStatus(row.outbox_event_id);
      expect(ob.status).toBe('pending');
      const later = await pool.query<{ later: boolean }>(
        `SELECT available_at > now() AS later FROM audit.outbox_events WHERE id = $1`,
        [row.outbox_event_id],
      );
      expect(later.rows[0]?.later).toBe(true);
    });

    it('fails permanently when the customer has no contact data or the channel is unsupported', async () => {
      const noContact = await enqueue({ customerId: ghostCustomerId });
      const noCustomer = await enqueue({
        customerId: undefined,
        dedupKey: `nocust-${randomUUID()}`,
      });
      const { deps, sendEmail } = makeDeps();
      await dispatchOutboxBatch(pool, deps);
      expect((await messageRow(noContact.id)).status).toBe('failed');
      expect((await messageRow(noCustomer.id)).status).toBe('failed');
      expect(sendEmail).not.toHaveBeenCalledWith(
        expect.objectContaining({ to: expect.stringContaining('undefined') }),
      );
    });

    it('delivers WhatsApp through the template sender using the customer phone', async () => {
      const msg = await enqueue({ channel: 'whatsapp' });
      const { deps, sendTemplateMessage } = makeDeps();
      await dispatchOutboxBatch(pool, deps);
      expect(sendTemplateMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          toE164: '+5215512345678',
          templateName: 'recordatorio',
          languageCode: 'es',
        }),
      );
      expect((await messageRow(msg.id)).status).toBe('sent');
    });

    it('suppresses marketing when the customer opts out after enqueueing (BR-063)', async () => {
      await pool.query(
        `INSERT INTO crm.consents (tenant_id, customer_id, channel, purpose, granted, evidence_source)
       VALUES ($1, $2, 'email', 'marketing', true, 'test') ON CONFLICT (tenant_id, customer_id, channel, purpose) DO UPDATE SET granted = true`,
        [tenantId, customerId],
      );
      const msg = await enqueue({ templateCode: 'promo' });
      expect(msg.suppressed).toBe(false);
      await pool.query(
        `UPDATE crm.consents SET granted = false WHERE tenant_id = $1 AND customer_id = $2`,
        [tenantId, customerId],
      );
      const { deps, sendEmail } = makeDeps();
      await dispatchOutboxBatch(pool, deps);
      expect(sendEmail).not.toHaveBeenCalledWith(expect.objectContaining({ subject: 'Promo' }));
      expect(await messageRow(msg.id)).toMatchObject({ status: 'suppressed' });
    });

    it('does not send reminders invalidated before dispatch (BR-061)', async () => {
      const appointmentId = randomUUID();
      const msg = await enqueue({ appointmentId });
      await invalidateAppointmentReminders(pool, actor, appointmentId, meta());
      const { deps, sendEmail } = makeDeps();
      await dispatchOutboxBatch(pool, deps);
      expect(sendEmail).not.toHaveBeenCalledWith(
        expect.objectContaining({ idempotencyKey: `msg-${msg.id}-1` }),
      );
      const row = await messageRow(msg.id);
      expect(row.status).toBe('invalidated');
      expect((await outboxStatus(row.outbox_event_id)).status).toBe('published');
    });

    it('acknowledges domain events that have no consumer', async () => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO audit.outbox_events (id, tenant_id, event_type, payload, request_id) VALUES ($1, $2, 'sale.paid', '{}'::jsonb, 'req-1')`,
        [id, tenantId],
      );
      const summary = await dispatchOutboxBatch(pool, makeDeps().deps);
      expect(summary.noConsumer).toBeGreaterThanOrEqual(1);
      expect((await outboxStatus(id)).status).toBe('published');
    });

    it('never double-sends when two dispatchers run concurrently', async () => {
      const msg = await enqueue();
      const a = makeDeps();
      const b = makeDeps();
      await Promise.all([dispatchOutboxBatch(pool, a.deps), dispatchOutboxBatch(pool, b.deps)]);
      const calls = [...a.sendEmail.mock.calls, ...b.sendEmail.mock.calls].filter(
        ([input]) => input.idempotencyKey === `msg-${msg.id}-1`,
      );
      expect(calls).toHaveLength(1);
    });

    it('re-claims events whose worker died (expired lease)', async () => {
      const msg = await enqueue();
      const row = await messageRow(msg.id);
      await pool.query(
        `UPDATE audit.outbox_events SET status = 'processing', claimed_at = now() - interval '10 minutes' WHERE id = $1`,
        [row.outbox_event_id],
      );
      await dispatchOutboxBatch(pool, makeDeps().deps);
      expect((await messageRow(msg.id)).status).toBe('sent');
    });
  },
);
