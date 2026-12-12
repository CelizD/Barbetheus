import { lookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import type { LookupAddress } from 'node:dns';
import type { Pool, PoolClient } from 'pg';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import {
  decryptSecretAtRest,
  getSecretsEncryptionKey,
  isPrivateOrReservedHost,
} from '@/modules/iam';
import { getLogger } from '@/shared/observability';
import { parseTenantId, parseUserId, type TenantId } from '@/shared/kernel/ids';
import { computeNextRetryAt } from '../domain/templates-and-retry';
import { signWebhookPayload } from '../domain/webhook-signature';

const MAX_WEBHOOK_ATTEMPTS = 6;
const SYSTEM_USER = parseUserId('00000000-0000-0000-0000-000000000000');

export interface WebhookPostResult {
  readonly statusCode: number | null;
  readonly error: string | null;
}

export type WebhookPoster = (params: {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}) => Promise<WebhookPostResult>;

/**
 * DNS-pinned HTTPS POST: the address that is validated is the address that is connected to, so a
 * public name that later resolves to an internal IP (DNS rebinding) cannot reach the private
 * network. Redirects are never followed; the response body is discarded.
 */
export type DnsLookupAll = (
  hostname: string,
  options: { all: true },
  callback: (err: Error | null, addresses: LookupAddress[]) => void,
) => void;

export function createPinnedHttpsPost(
  dnsLookup: DnsLookupAll = lookup as DnsLookupAll,
): WebhookPoster {
  return ({ url, headers, body }) =>
    new Promise((resolve) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        resolve({ statusCode: null, error: 'invalid_url' });
        return;
      }
      if (parsed.protocol !== 'https:' || isPrivateOrReservedHost(parsed.hostname)) {
        resolve({ statusCode: null, error: 'blocked_host' });
        return;
      }
      const safeLookup = (
        hostname: string,
        options: unknown,
        callback: (err: Error | null, address?: string | LookupAddress[], family?: number) => void,
      ) => {
        dnsLookup(hostname, { all: true }, (err, addresses) => {
          if (err) return callback(err);
          const bad = addresses.find((a) =>
            isPrivateOrReservedHost(a.family === 6 ? `[${a.address}]` : a.address),
          );
          if (bad || addresses.length === 0) return callback(new Error('blocked_address'));
          const wantsAll =
            typeof options === 'object' && options !== null && (options as { all?: boolean }).all;
          if (wantsAll) return callback(null, addresses);
          return callback(null, addresses[0]!.address, addresses[0]!.family);
        });
      };
      const req = httpsRequest(
        {
          protocol: 'https:',
          hostname: parsed.hostname,
          port: parsed.port || 443,
          path: `${parsed.pathname}${parsed.search}`,
          method: 'POST',
          headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
          timeout: 8_000,
          lookup: safeLookup as never,
        },
        (res) => {
          res.resume();
          resolve({ statusCode: res.statusCode ?? null, error: null });
        },
      );
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', (err) => resolve({ statusCode: null, error: err.message.slice(0, 120) }));
      req.end(body);
    });
}

export const pinnedHttpsPost: WebhookPoster = createPinnedHttpsPost();

/** Creates one pending delivery per active tenant webhook subscribed to the event (idempotent). */
export async function fanOutWebhookDeliveries(
  client: PoolClient,
  event: {
    readonly tenantId: TenantId;
    readonly outboxEventId: string;
    readonly eventType: string;
    readonly payload: unknown;
  },
): Promise<number> {
  const res = await client.query(
    `INSERT INTO messaging.webhook_deliveries (tenant_id, webhook_id, outbox_event_id, event_type, payload)
     SELECT w.tenant_id, w.id, $2, $3, $4::jsonb
     FROM messaging.outbound_webhooks w
     WHERE w.tenant_id = $1 AND w.active = true AND $3 = ANY (w.events)
     ON CONFLICT (webhook_id, outbox_event_id) DO NOTHING`,
    [event.tenantId, event.outboxEventId, event.eventType, JSON.stringify(event.payload ?? {})],
  );
  return res.rowCount ?? 0;
}

export interface WebhookDispatchSummary {
  readonly claimed: number;
  readonly delivered: number;
  readonly retried: number;
  readonly failed: number;
}

/**
 * Claims due webhook deliveries (cross-tenant, leased) and POSTs each one signed with the tenant
 * webhook's secret (HMAC-SHA256 over `<ts>.<body>`, same scheme the platform verifies inbound).
 */
export async function deliverDueWebhooks(
  pool: Pool,
  options: {
    readonly requestId: string;
    readonly limit?: number;
    readonly leaseSeconds?: number;
    readonly post?: WebhookPoster;
  },
): Promise<WebhookDispatchSummary> {
  const post = options.post ?? pinnedHttpsPost;
  const claimed = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      webhook_id: string;
      event_type: string;
      payload: unknown;
      attempts: number;
      created_at: Date;
    }>('SELECT * FROM messaging.claim_due_webhook_deliveries($1, $2)', [
      options.limit ?? 50,
      options.leaseSeconds ?? 120,
    ]);
    return res.rows;
  });

  let delivered = 0;
  let retried = 0;
  let failed = 0;

  for (const d of claimed) {
    const ctx = { tenantId: parseTenantId(d.tenant_id), userId: SYSTEM_USER };
    try {
      const hook = await withTenantTransaction(pool, ctx, async (client) => {
        const r = await client.query<{
          target_url: string;
          active: boolean;
          signing_secret_encrypted: string | null;
        }>(
          `SELECT target_url, active, signing_secret_encrypted
           FROM messaging.outbound_webhooks WHERE tenant_id = $1 AND id = $2`,
          [d.tenant_id, d.webhook_id],
        );
        return r.rows[0] ?? null;
      });

      const attemptNumber = d.attempts + 1;
      let statusCode: number | null = null;
      let error: string | null = null;
      let permanent = false;

      if (!hook || !hook.active) {
        error = 'webhook_inactive';
        permanent = true;
      } else if (!hook.signing_secret_encrypted) {
        error = 'secret_unavailable_recreate_webhook';
        permanent = true;
      } else {
        const secret = decryptSecretAtRest(
          hook.signing_secret_encrypted,
          getSecretsEncryptionKey(),
        );
        const body = JSON.stringify({
          id: d.id,
          type: d.event_type,
          createdAt: d.created_at.toISOString(),
          data: d.payload,
        });
        const ts = Math.floor(Date.now() / 1000);
        const result = await post({
          url: hook.target_url,
          body,
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'BARBETHEUS-Webhooks/1',
            'X-Webhook-Id': d.id,
            'X-Webhook-Event': d.event_type,
            'X-Webhook-Timestamp': String(ts),
            'X-Webhook-Signature': signWebhookPayload(body, ts, secret),
          },
        });
        statusCode = result.statusCode;
        error = result.error;
        if (statusCode !== null && statusCode >= 200 && statusCode < 300) {
          error = null;
        } else if (result.error === 'blocked_host' || result.error === 'blocked_address') {
          permanent = true;
        } else if (statusCode !== null) {
          const retryable = statusCode === 408 || statusCode === 429 || statusCode >= 500;
          permanent = !retryable; // 3xx (no redirects) and other 4xx will never succeed
          error = `HTTP ${statusCode}`;
        }
      }

      const ok = error === null;
      const next = ok
        ? null
        : computeNextRetryAt({
            attempts: attemptNumber,
            maxAttempts: MAX_WEBHOOK_ATTEMPTS,
            isPermanentFailure: permanent,
            baseDelayMs: 60_000,
          });
      const status = ok ? 'delivered' : next ? 'pending' : 'failed';

      await withTenantTransaction(pool, ctx, async (client) => {
        await client.query(
          `UPDATE messaging.webhook_deliveries
           SET status = $3, attempts = $4, last_status_code = $5, last_error = $6,
               delivered_at = CASE WHEN $3 = 'delivered' THEN now() ELSE delivered_at END,
               next_attempt_at = COALESCE($7, next_attempt_at)
           WHERE tenant_id = $1 AND id = $2`,
          [d.tenant_id, d.id, status, attemptNumber, statusCode, error, next],
        );
      });
      if (ok) delivered += 1;
      else if (next) retried += 1;
      else failed += 1;
    } catch (err) {
      failed += 1;
      getLogger().error('messaging.webhook.delivery_exception', {
        requestId: options.requestId,
        context: { deliveryId: d.id, message: err instanceof Error ? err.message : 'unknown' },
      });
    }
  }

  return { claimed: claimed.length, delivered, retried, failed };
}
