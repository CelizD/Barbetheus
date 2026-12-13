import type { Pool, PoolClient } from 'pg';
import type { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import {
  retentionPhone,
  retentionMessage,
  type RetentionAlert,
  type RetentionCustomer,
  type RetentionDashboard,
  type RetentionSettings,
  type RetentionStatus,
  type retentionSettingsSchema,
  type retentionQuerySchema,
  type retentionPreferenceSchema,
  type retentionActionSchema,
} from '../domain/retention';
import { findContactMatches, lockCustomerIdentity } from './customer-identity';

type Actor = VerifiedActorContext;
const scope = (actor: Actor) => ({ tenantId: actor.tenantId, userId: actor.userId });
function authorize(actor: Actor, write = false) {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner' || actor.customRoleCode) throw new AppError('FORBIDDEN');
  assertAuthorized(actor, {
    action: write ? 'customer.write' : 'customer.read',
    tenantId: actor.tenantId,
  });
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
}
async function schemaReady(c: PoolClient) {
  const { rows } = await c.query<{ present: boolean }>(
    "SELECT to_regclass('crm.retention_settings') IS NOT NULL AS present",
  );
  if (!rows[0]?.present)
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Retention migration is required.' }],
    });
}
const defaults: RetentionSettings = { enabled: false, intervalDays: 30, serviceIds: [] };
async function readSettings(c: PoolClient, tenantId: string): Promise<RetentionSettings> {
  const { rows } = await c.query<RetentionSettings>(
    `SELECT s.enabled,s.interval_days AS "intervalDays",
     ARRAY(SELECT service_id FROM crm.retention_services r WHERE r.tenant_id=s.tenant_id ORDER BY service_id) AS "serviceIds"
     FROM crm.retention_settings s WHERE s.tenant_id=$1`,
    [tenantId],
  );
  return rows[0] ?? defaults;
}
async function lockSettings(c: PoolClient, tenantId: string) {
  await c.query('SELECT tenant_id FROM crm.retention_settings WHERE tenant_id=$1 FOR UPDATE', [
    tenantId,
  ]);
}
async function audit(
  c: PoolClient,
  actor: Actor,
  requestId: RequestId,
  action: string,
  targetId: string,
  metadata: Record<string, unknown> = {},
) {
  await recordAuditEvent(c, {
    tenantId: actor.tenantId,
    actorUserId: actor.userId,
    action,
    targetType: 'customer_retention',
    targetId,
    outcome: 'success',
    requestId,
    metadata,
  });
}
const contactFields = `c.id,c.full_name AS "fullName",c.phone,c.retention_interval_days AS "intervalDays",c.mvp_version AS version,
  EXISTS(SELECT 1 FROM crm.consents co WHERE co.tenant_id=c.tenant_id AND co.customer_id=c.id
    AND co.channel='whatsapp' AND co.purpose='marketing' AND co.granted) AS "marketingConsent"`;
// The completion status is authoritative. Calendar days use the last visit's location timezone.
// Any future booked appointment (including a different branch/service) suppresses outreach.
const candidates = `
 WITH visits AS (
   SELECT ${contactFields},a.id AS "appointmentId",b.name AS "branchName",
     (a.start_at AT TIME ZONE b.time_zone)::date::text AS "lastVisitDate",
     ((now() AT TIME ZONE b.time_zone)::date-(a.start_at AT TIME ZONE b.time_zone)::date) AS "daysSince",
     coalesce(c.retention_interval_days,s.interval_days) AS "recommendedInterval",
     f.state AS followup_state, f.snoozed_until AS "snoozedUntil",
     CASE WHEN f.state='contacted' THEN f.updated_at ELSE NULL END AS "contactedAt"
   FROM crm.customers c
   JOIN crm.retention_settings s ON s.tenant_id=c.tenant_id AND s.enabled
   JOIN LATERAL (
     SELECT a.id,a.branch_id,a.start_at FROM booking.appointments a
     WHERE a.tenant_id=c.tenant_id AND a.customer_id=c.id AND a.status='completed' AND a.start_at<=now()
       AND EXISTS(SELECT 1 FROM booking.appointment_items i JOIN crm.retention_services r
           ON r.tenant_id=i.tenant_id AND r.service_id=i.service_id
         WHERE i.tenant_id=a.tenant_id AND i.appointment_id=a.id)
     ORDER BY a.start_at DESC,a.id DESC LIMIT 1
   ) a ON true
   JOIN core.branches b ON b.tenant_id=c.tenant_id AND b.id=a.branch_id
   LEFT JOIN crm.retention_followups f ON f.tenant_id=c.tenant_id AND f.customer_id=c.id AND f.appointment_id=a.id
   WHERE c.tenant_id=$1 AND c.status='active' AND c.deleted_at IS NULL
      AND ($2::uuid IS NULL OR c.id=$2)
      AND NOT EXISTS (SELECT 1 FROM booking.appointments future
        WHERE future.tenant_id=c.tenant_id AND future.customer_id=c.id
        AND (future.status IN ('checked_in','in_service') OR (future.status IN ('pending','confirmed') AND future.end_at>=now())))
 ), valid AS (
   SELECT *, ("marketingConsent" AND coalesce(trim(phone) ~ '^\\+?[0-9 ()-]+$'
     AND regexp_replace(trim(phone),'[^0-9]','','g') ~ '^(52[0-9]{10}|1[0-9]{10})$',false)) AS "contactAvailable"
   FROM visits
 ), alerts AS (
   SELECT *, CASE WHEN followup_state='contacted' THEN 'contacted'
     WHEN followup_state='snoozed' AND "snoozedUntil">now() THEN 'snoozed'
     WHEN "daysSince"<"recommendedInterval" THEN 'soon'
     WHEN "contactAvailable" THEN 'pending' ELSE 'blocked' END AS status
   FROM valid
   WHERE "daysSince">=greatest(0,"recommendedInterval"-3)
     OR followup_state='contacted' OR (followup_state='snoozed' AND "snoozedUntil">now())
 )`;

export async function getRetentionDashboard(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof retentionQuerySchema>,
): Promise<RetentionDashboard> {
  authorize(actor);
  return withTenantTransaction(pool, scope(actor), async (c) => {
    await schemaReady(c);
    const settings = await readSettings(c, actor.tenantId);
    const { rows: services } = await c.query<{ id: string; name: string; status: string }>(
      "SELECT id,name,status FROM catalog.services WHERE tenant_id=$1 AND (deleted_at IS NULL AND status='published' OR id=ANY($2::uuid[])) ORDER BY name,id",
      [actor.tenantId, settings.serviceIds],
    );
    const counts: Record<RetentionStatus, number> = {
      pending: 0,
      soon: 0,
      contacted: 0,
      snoozed: 0,
      blocked: 0,
    };
    const escaped = input.query.replace(/[\\%_]/g, (x) => '\\' + x);
    let alerts: RetentionAlert[] = [],
      customers: RetentionCustomer[] = [];
    if (settings.enabled) {
      const result = await c.query<{
        alerts: RetentionAlert[];
        counts: Partial<Record<RetentionStatus, number>> | null;
      }>(
        `${candidates}
         SELECT
          (SELECT coalesce(jsonb_agg(to_jsonb(p)-'followup_state' ORDER BY p.id),'[]'::jsonb)
           FROM (SELECT * FROM alerts WHERE $3='alerts' AND ($4='all' OR status=$4)
             AND ($5::uuid IS NULL OR id>$5) AND ($6='' OR "fullName" ILIKE '%'||$6||'%') ORDER BY id LIMIT 51) p) AS alerts,
          (SELECT jsonb_object_agg(status,n) FROM (SELECT status,count(*)::int AS n FROM alerts GROUP BY status) cc) AS counts`,
        [actor.tenantId, null, input.view, input.filter, input.after ?? null, escaped],
      );
      alerts = result.rows[0]?.alerts ?? [];
      Object.assign(counts, result.rows[0]?.counts ?? {});
    }
    if (input.view === 'customers') {
      const result = await c.query<RetentionCustomer>(
        `SELECT ${contactFields} FROM crm.customers c
         WHERE c.tenant_id=$1 AND c.status='active' AND c.deleted_at IS NULL
           AND ($2::uuid IS NULL OR c.id>$2) AND ($3='' OR c.full_name ILIKE '%'||$3||'%' OR c.phone ILIKE '%'||$3||'%')
         ORDER BY c.id LIMIT 51`,
        [actor.tenantId, input.after ?? null, escaped],
      );
      customers = result.rows;
    }
    const page = input.view === 'alerts' ? alerts : customers;
    const nextCursor = page.length > 50 ? (page[49]?.id ?? null) : null;
    return {
      settings,
      services,
      counts,
      alerts: alerts.slice(0, 50),
      customers: customers.slice(0, 50),
      nextCursor,
    };
  });
}

export async function setRetentionSettings(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof retentionSettingsSchema>,
  requestId: RequestId,
) {
  authorize(actor, true);
  return withTenantTransaction(pool, scope(actor), async (c) => {
    await schemaReady(c);
    await c.query(
      'INSERT INTO crm.retention_settings(tenant_id) VALUES($1) ON CONFLICT DO NOTHING',
      [actor.tenantId],
    );
    await lockSettings(c, actor.tenantId);
    const prior = await readSettings(c, actor.tenantId);
    const selected = [...input.serviceIds].sort();
    if (selected.length) {
      const { rows } = await c.query<{ id: string; status: string; deleted_at: Date | null }>(
        'SELECT id,status,deleted_at FROM catalog.services WHERE tenant_id=$1 AND id=ANY($2::uuid[])',
        [actor.tenantId, selected],
      );
      if (
        rows.length !== selected.length ||
        rows.some(
          (r) => (r.status !== 'published' || r.deleted_at) && !prior.serviceIds.includes(r.id),
        )
      )
        throw new AppError('RULE_VIOLATION');
    }
    if (
      prior.enabled === input.enabled &&
      prior.intervalDays === input.intervalDays &&
      prior.serviceIds.join() === selected.join()
    )
      return prior;
    await c.query(
      'UPDATE crm.retention_settings SET enabled=$2,interval_days=$3,updated_at=now() WHERE tenant_id=$1',
      [actor.tenantId, input.enabled, input.intervalDays],
    );
    await c.query('DELETE FROM crm.retention_services WHERE tenant_id=$1', [actor.tenantId]);
    await c.query(
      'INSERT INTO crm.retention_services(tenant_id,service_id) SELECT $1,unnest($2::uuid[])',
      [actor.tenantId, selected],
    );
    await audit(c, actor, requestId, 'crm.retention.settings', actor.tenantId, {
      enabled: input.enabled,
      intervalDays: input.intervalDays,
      serviceCount: selected.length,
    });
    return readSettings(c, actor.tenantId);
  });
}

export async function setRetentionPreference(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof retentionPreferenceSchema>,
  requestId: RequestId,
) {
  authorize(actor, true);
  return withTenantTransaction(pool, scope(actor), async (c) => {
    await schemaReady(c);
    await lockCustomerIdentity(c, actor.tenantId);
    const { rows } = await c.query<RetentionCustomer & { email: string | null }>(
      `SELECT ${contactFields},c.email FROM crm.customers c WHERE c.tenant_id=$1 AND c.id=$2 AND c.status='active' AND c.deleted_at IS NULL FOR UPDATE`,
      [actor.tenantId, input.customerId],
    );
    const current = rows[0];
    if (!current) throw new AppError('NOT_FOUND');
    const phone =
      input.phone === undefined
        ? current.phone
        : input.phone === null
          ? null
          : '+' + retentionPhone(input.phone);
    const changedPhone = phone !== current.phone;
    const changed =
      changedPhone ||
      current.intervalDays !== input.intervalDays ||
      current.marketingConsent !== input.marketingConsent;
    if (!changed) return { id: current.id };
    if (current.version !== input.expectedVersion) throw new AppError('CONFLICT');
    if (
      input.marketingConsent &&
      (!retentionPhone(phone) ||
        ((changedPhone || !current.marketingConsent) && !input.consentConfirmed))
    )
      throw new AppError('RULE_VIOLATION');
    if (
      changedPhone &&
      phone &&
      (await findContactMatches(c, actor.tenantId, { phone }, current.id)).length
    )
      throw new AppError('CONFLICT');
    if (
      changedPhone &&
      !phone &&
      !current.email &&
      resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp'
    )
      throw new AppError('RULE_VIOLATION');
    await c.query(
      'UPDATE crm.customers SET phone=$3,retention_interval_days=$4,mvp_version=mvp_version+1 WHERE tenant_id=$1 AND id=$2',
      [actor.tenantId, current.id, phone, input.intervalDays],
    );
    // Changes in contact revoke previous consent via 0045. A fresh marketing grant must be explicit.
    if (changedPhone || current.marketingConsent !== input.marketingConsent) {
      await c.query(
        `INSERT INTO crm.consents(tenant_id,customer_id,channel,purpose,granted,evidence_source,updated_by_user_id)
        VALUES($1,$2,'whatsapp','marketing',$3,'owner_confirmed_retention',$4)
        ON CONFLICT(tenant_id,customer_id,channel,purpose) DO UPDATE SET granted=EXCLUDED.granted,
        evidence_source=EXCLUDED.evidence_source,updated_by_user_id=EXCLUDED.updated_by_user_id,updated_at=now()`,
        [actor.tenantId, current.id, input.marketingConsent, actor.userId],
      );
    }
    await audit(c, actor, requestId, 'crm.retention.preference', current.id, {
      intervalDays: input.intervalDays,
      marketingConsent: input.marketingConsent,
      contactChanged: changedPhone,
    });
    return { id: current.id };
  });
}

export async function performRetentionAction(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof retentionActionSchema>,
  requestId: RequestId,
  locale: 'es' | 'en',
) {
  authorize(actor, true);
  return withTenantTransaction(pool, scope(actor), async (c) => {
    await schemaReady(c);
    await lockSettings(c, actor.tenantId);
    const locked = await c.query(
      "SELECT id FROM crm.customers WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL FOR UPDATE",
      [actor.tenantId, input.customerId],
    );
    if (!locked.rowCount) throw new AppError('NOT_FOUND');
    const { rows } = await c.query<RetentionAlert>(`${candidates} SELECT * FROM alerts`, [
      actor.tenantId,
      input.customerId,
    ]);
    const alert = rows[0];
    if (!alert || alert.appointmentId !== input.appointmentId) throw new AppError('CONFLICT');
    if (input.action === 'prepare') {
      if (!['pending', 'soon'].includes(alert.status) || !alert.contactAvailable)
        throw new AppError('RULE_VIOLATION');
      const phone = retentionPhone(alert.phone);
      if (!phone) throw new AppError('RULE_VIOLATION');
      const shop = (
        await c.query<{ name: string }>(
          'SELECT coalesce(p.display_name,t.name) AS name FROM iam.tenants t LEFT JOIN core.portal_branding p ON p.tenant_id=t.id WHERE t.id=$1',
          [actor.tenantId],
        )
      ).rows[0]?.name;
      if (!shop) throw new AppError('NOT_FOUND');
      return { phone, message: retentionMessage(alert.fullName, alert.daysSince, shop, locale) };
    }
    // Replay of confirmation does not create a second entry or audit event.
    if (input.action === 'contacted' && alert.status === 'contacted') return { state: 'contacted' };
    if (input.action === 'snooze' && alert.status === 'snoozed') return { state: 'snoozed' };
    if (alert.status === 'contacted' || alert.status === 'snoozed') throw new AppError('CONFLICT');
    if (input.action === 'contacted' && !alert.contactAvailable)
      throw new AppError('RULE_VIOLATION');
    const state = input.action === 'contacted' ? 'contacted' : 'snoozed';
    await c.query(
      `INSERT INTO crm.retention_followups(tenant_id,customer_id,appointment_id,state,snoozed_until,updated_by_user_id)
      VALUES($1,$2,$3,$4,CASE WHEN $4='snoozed' THEN now()+make_interval(days=>$5::int) ELSE NULL END,$6)
      ON CONFLICT(tenant_id,customer_id,appointment_id) DO UPDATE SET state=EXCLUDED.state,snoozed_until=EXCLUDED.snoozed_until,
      updated_by_user_id=EXCLUDED.updated_by_user_id,updated_at=now()`,
      [
        actor.tenantId,
        alert.id,
        alert.appointmentId,
        state,
        input.action === 'snooze' ? input.days : 0,
        actor.userId,
      ],
    );
    await audit(c, actor, requestId, 'crm.retention.' + state, alert.id, {
      appointmentId: alert.appointmentId,
    });
    return { state };
  });
}
