import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, assertInteractiveSession, resolveRequestActor } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { parseBranchId } from '@/shared/kernel/ids';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';
const schema = z.object({
  branchId: z.string().uuid(),
  section: z.enum(['pos', 'inventory', 'commissions', 'messaging']),
});
const permissions = {
  pos: 'sales.read',
  inventory: 'inventory.read',
  commissions: 'commission.read',
  messaging: 'messaging.manage',
} as const;

/** Bounded, branch-verified read models for the commercial owner workspace. All writes use the existing domain APIs. */
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'legacy')
      throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    assertInteractiveSession(actor);
    if (!['owner', 'admin', 'manager', 'receptionist'].includes(actor.role) || actor.customRoleCode)
      throw new AppError('FORBIDDEN');
    const q = new URL(request.url).searchParams;
    const parsed = schema.safeParse({ branchId: q.get('branchId'), section: q.get('section') });
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    const { section, branchId } = parsed.data;
    assertAuthorized(actor, {
      action: permissions[section],
      tenantId: actor.tenantId,
      branchId: parseBranchId(branchId),
    });
    const data = await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId },
      async (client) => {
        const args = [actor.tenantId, branchId];
        const branch = await client.query(
          "SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL",
          args,
        );
        if (!branch.rowCount) throw new AppError('NOT_FOUND');
        if (section === 'pos') {
          const sessions = await client.query(
            `SELECT id,drawer_code AS "drawerCode",status,currency,opening_float_minor::text AS "openingMinor",version,opened_at AS "openedAt",counted_cash_minor::text AS "countedMinor",difference_minor::text AS "differenceMinor" FROM sales.cash_sessions WHERE tenant_id=$1 AND branch_id=$2 ORDER BY (status='open') DESC,opened_at DESC LIMIT 50`,
            args,
          );
          const sales = await client.query(
            `SELECT id,status,currency,total_minor::text AS "totalMinor",paid_minor::text AS "paidMinor",occurred_at AS "occurredAt" FROM sales.sales WHERE tenant_id=$1 AND branch_id=$2 ORDER BY (status='open') DESC,occurred_at DESC LIMIT 100`,
            args,
          );
          const schema = await client.query<{ present: boolean }>(
            "SELECT to_regclass('booking.stripe_deposit_orders') IS NOT NULL AS present",
          );
          const deposits = schema.rows[0]?.present
            ? (
                await client.query(
                  `SELECT o.appointment_id AS "appointmentId",a.start_at AS "startAt",a.status AS "appointmentStatus",o.state,o.currency,o.amount_minor::text AS "creditMinor",o.service_total_minor::text AS "totalMinor",o.livemode AS "liveMode",(to_jsonb(o)->>'refund_request_id') IS NOT NULL AS "refundRequested",(to_jsonb(o)->>'provider_refund_id') IS NOT NULL AS "refundSubmitted"
            FROM booking.stripe_deposit_orders o JOIN booking.appointments a ON a.tenant_id=o.tenant_id AND a.id=o.appointment_id
            WHERE o.tenant_id=$1 AND o.branch_id=$2 AND o.state IN ('preparing','open','paid','review','refunded','expired','applied') ORDER BY (o.state IN ('review','preparing','open')) DESC,a.start_at DESC LIMIT 100`,
                  args,
                )
              ).rows
            : [];
          return { sessions: sessions.rows, sales: sales.rows, deposits };
        }
        if (section === 'inventory') {
          const locations = await client.query(
            `SELECT id,name,code FROM inventory.locations WHERE tenant_id=$1 AND branch_id=$2 AND status='active' ORDER BY name`,
            args,
          );
          return { locations: locations.rows };
        }
        if (section === 'commissions') {
          const calculations = await client.query(
            `SELECT c.id,r.name AS barber,c.commission_minor::text AS "amountMinor",c.currency,c.status,c.created_at AS "createdAt" FROM commission.calculations c JOIN sales.sales s ON s.tenant_id=c.tenant_id AND s.id=c.sale_id JOIN core.resources r ON r.tenant_id=c.tenant_id AND r.id=c.beneficiary_resource_id WHERE c.tenant_id=$1 AND s.branch_id=$2 ORDER BY c.created_at DESC LIMIT 100`,
            args,
          );
          const batches = await client.query(
            `SELECT id,period_start AS "periodStart",period_end AS "periodEnd",total_minor::text AS "totalMinor",currency,status FROM commission.batches WHERE tenant_id=$1 AND branch_id=$2 ORDER BY created_at DESC LIMIT 50`,
            args,
          );
          return { calculations: calculations.rows, batches: batches.rows };
        }
        const templates = await client.query(
          `SELECT id,code,channel,purpose,locale,subject,version_number AS version FROM messaging.templates WHERE tenant_id=$1 AND active ORDER BY code,channel,locale LIMIT 100`,
          [actor.tenantId],
        );
        const messages = await client.query(
          `SELECT id,channel,recipient_masked AS recipient,status,attempts,created_at AS "createdAt" FROM messaging.messages WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 100`,
          [actor.tenantId],
        );
        return { templates: templates.rows, messages: messages.rows };
      },
    );
    return jsonSuccess(data, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
