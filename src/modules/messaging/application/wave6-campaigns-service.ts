import type { Pool } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';

export interface MarketingCampaignRecord {
  readonly id: string;
  readonly name: string;
  readonly channel: 'email' | 'sms' | 'whatsapp' | 'push';
  readonly segment: string;
  readonly subjectA: string;
  readonly subjectB: string | null;
  readonly status: 'draft' | 'scheduled' | 'sent' | 'archived';
  readonly sentCount: number;
  readonly openCount: number;
  readonly clickCount: number;
  readonly conversionCount: number;
  readonly attributedRevenueMinor: number;
  readonly createdAt: string;
}

export async function listMarketingCampaigns(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly MarketingCampaignRecord[]> {
  assertAuthorized(actor, { action: 'messaging.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        name: string;
        channel: 'email' | 'sms' | 'whatsapp' | 'push';
        segment: string;
        subject_a: string;
        subject_b: string | null;
        status: 'draft' | 'scheduled' | 'sent' | 'archived';
        sent_count: number;
        open_count: number;
        click_count: number;
        conversion_count: number;
        attributed_revenue_minor: string;
        created_at: Date;
      }>(
        `SELECT id, name, channel, segment, subject_a, subject_b, status,
              sent_count, open_count, click_count, conversion_count,
              attributed_revenue_minor, created_at
       FROM messaging.marketing_campaigns
       WHERE tenant_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
        [actor.tenantId],
      );
      return rows.map((r) => ({
        id: r.id,
        name: r.name,
        channel: r.channel,
        segment: r.segment,
        subjectA: r.subject_a,
        subjectB: r.subject_b,
        status: r.status,
        sentCount: r.sent_count,
        openCount: r.open_count,
        clickCount: r.click_count,
        conversionCount: r.conversion_count,
        attributedRevenueMinor: Number(r.attributed_revenue_minor),
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function createMarketingCampaign(
  pool: Pool,
  actor: VerifiedActorContext,
  input: {
    readonly name: string;
    readonly channel: 'email' | 'sms' | 'whatsapp' | 'push';
    readonly segment?: string | undefined;
    readonly subjectA: string;
    readonly subjectB?: string | null | undefined;
  },
): Promise<MarketingCampaignRecord> {
  assertAuthorized(actor, { action: 'messaging.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        name: string;
        channel: 'email' | 'sms' | 'whatsapp' | 'push';
        segment: string;
        subject_a: string;
        subject_b: string | null;
        status: 'draft' | 'scheduled' | 'sent' | 'archived';
        sent_count: number;
        open_count: number;
        click_count: number;
        conversion_count: number;
        attributed_revenue_minor: string;
        created_at: Date;
      }>(
        `INSERT INTO messaging.marketing_campaigns
         (tenant_id, name, channel, segment, subject_a, subject_b, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, channel, segment, subject_a, subject_b, status,
                 sent_count, open_count, click_count, conversion_count,
                 attributed_revenue_minor, created_at`,
        [
          actor.tenantId,
          input.name.trim(),
          input.channel,
          (input.segment ?? 'all').trim(),
          input.subjectA.trim(),
          input.subjectB ? input.subjectB.trim() : null,
          actor.userId,
        ],
      );
      const r = rows[0]!;
      return {
        id: r.id,
        name: r.name,
        channel: r.channel,
        segment: r.segment,
        subjectA: r.subject_a,
        subjectB: r.subject_b,
        status: r.status,
        sentCount: r.sent_count,
        openCount: r.open_count,
        clickCount: r.click_count,
        conversionCount: r.conversion_count,
        attributedRevenueMinor: Number(r.attributed_revenue_minor),
        createdAt: r.created_at.toISOString(),
      };
    },
  );
}
