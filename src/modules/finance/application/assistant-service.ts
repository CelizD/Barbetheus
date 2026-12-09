import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { parseBranchId, type RequestId } from '@/shared/kernel/ids';
import {
  buildGroundedAdvisoryResponse,
  buildRefusalResponse,
  classifyAdvisoryTopic,
  detectProhibitedMutationIntent,
  type AdvisoryAssistantResponse,
} from '../domain/assistant';
import { getOccupancyReport, getSalesAndProfitabilityReport } from './reporting-service';

export const assistantQuerySchema = z.object({
  prompt: z.string().trim().min(3).max(500),
  from: z.string().min(10),
  to: z.string().min(10),
  timeZone: z.string().trim().min(2).max(64).default('America/Mexico_City'),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  branchId: z.string().uuid().optional(),
  locale: z.enum(['es', 'en']).default('es'),
});

export type AssistantQueryInput = z.infer<typeof assistantQuerySchema>;

export interface AssistantAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

/**
 * Strictly read-only advisory assistant consuming ONLY authorized reporting views (FR-018, BR-071).
 * Never executes charges, payments, refunds, deletions, booking mutations, or permission changes.
 */
export async function queryAdvisoryAssistant(
  pool: Pool,
  actor: VerifiedActorContext,
  input: AssistantQueryInput,
  meta: AssistantAuditMeta,
  now: Date = new Date(),
): Promise<AdvisoryAssistantResponse> {
  const branchId = input.branchId ? parseBranchId(input.branchId) : undefined;
  // Minimum-privilege authorization: report.read scoped to tenant + optional branch
  assertAuthorized(actor, {
    action: 'report.read',
    tenantId: actor.tenantId,
    ...(branchId ? { branchId } : {}),
  });

  if (detectProhibitedMutationIntent(input.prompt)) {
    await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId, ...(branchId ? { branchId } : {}) },
      async (client) => {
        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          ...(branchId ? { branchId } : {}),
          actorUserId: actor.userId,
          action: 'assistant.query.refused_mutation',
          targetType: 'assistant',
          targetId: 'advisory-v1',
          outcome: 'denied',
          requestId: meta.requestId,
          clientIp: meta.clientIp ?? null,
          metadata: { reasonCode: 'ADVISORY_ONLY_BR_071' },
        });
      },
    );
    return buildRefusalResponse(input.locale);
  }

  const topic = classifyAdvisoryTopic(input.prompt);
  const queryWindow = {
    from: input.from,
    to: input.to,
    timeZone: input.timeZone,
    currency: input.currency,
    ...(input.branchId ? { branchId: input.branchId } : {}),
  };

  const sales =
    topic === 'sales_and_profitability' || topic === 'combined'
      ? await getSalesAndProfitabilityReport(pool, actor, queryWindow, now)
      : undefined;

  const occupancy =
    topic === 'occupancy' || topic === 'combined'
      ? await getOccupancyReport(pool, actor, queryWindow, now)
      : undefined;

  await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId, ...(branchId ? { branchId } : {}) },
    async (client) => {
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        ...(branchId ? { branchId } : {}),
        actorUserId: actor.userId,
        action: 'assistant.query.answered',
        targetType: 'assistant',
        targetId: topic,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          topic,
          timeZone: input.timeZone,
          currency: input.currency,
          readOnly: true,
        },
      });
    },
  );

  return buildGroundedAdvisoryResponse({
    locale: input.locale,
    topic,
    ...(sales ? { sales: { meta: sales.meta, summary: sales.summary } } : {}),
    ...(occupancy
      ? {
          occupancy: {
            meta: occupancy.meta,
            metrics: {
              totalAppointments: occupancy.metrics.totalAppointments,
              bookedMinutes: occupancy.metrics.bookedMinutes,
              occupancyBps: occupancy.metrics.occupancyBps,
              formattedOccupancyPercent: occupancy.metrics.formattedOccupancyPercent,
            },
          },
        }
      : {}),
  });
}
