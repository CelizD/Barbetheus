import type { Pool } from 'pg';
import { AppError } from '@/shared/http/errors';

/**
 * Fixed-window rate limiting backed by PostgreSQL (`iam.rate_limit_hit`), so limits hold across
 * serverless instances without adding Redis (AGENTS.md §5, ADR-012). Keys are hashed in the DB.
 */
export interface RateLimitRule {
  readonly scope: string;
  readonly subject: string;
  readonly windowSeconds: number;
  readonly limit: number;
}

export async function enforceRateLimit(pool: Pool, rule: RateLimitRule): Promise<void> {
  const res = await pool.query<{ retry: number }>(
    `SELECT iam.rate_limit_hit($1, $2, $3) AS retry`,
    [`${rule.scope}:${rule.subject}`, rule.windowSeconds, rule.limit],
  );
  const retry = res.rows[0]?.retry ?? 0;
  if (retry > 0) {
    throw new AppError('RATE_LIMITED', {
      retryAfterSeconds: retry,
      details: [{ issue: 'Too many requests. Please try again later.' }],
    });
  }
}

/**
 * Best-effort client address from a trusted reverse proxy. `X-Forwarded-For` is client-appendable,
 * so the LAST entry (added by our own proxy) is used and per-account limits back this one up.
 */
export function clientIpFromHeaders(headers: Headers): string | null {
  const forwarded = headers.get('x-forwarded-for');
  const last = forwarded?.split(',').at(-1)?.trim();
  return last && last.length <= 64 ? last : null;
}

export const LOGIN_LIMITS = {
  perIp: { windowSeconds: 900, limit: 30 },
  perEmail: { windowSeconds: 900, limit: 10 },
} as const;

export const ONBOARDING_LIMITS = {
  perIp: { windowSeconds: 3600, limit: 5 },
  global: { windowSeconds: 3600, limit: 300 },
} as const;

export const PASSWORD_RESET_LIMITS = {
  requestPerIp: { windowSeconds: 3600, limit: 10 },
  requestPerEmail: { windowSeconds: 3600, limit: 3 },
  confirmPerIp: { windowSeconds: 900, limit: 20 },
} as const;
