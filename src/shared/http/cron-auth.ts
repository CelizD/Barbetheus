import { timingSafeEqual } from 'node:crypto';

/** Constant-time `Authorization: Bearer <CRON_SECRET>` check (secret must be ≥ 16 chars). */
export function isAuthorizedCronRequest(
  request: Request,
  expectedSecret: string | undefined,
): boolean {
  if (!expectedSecret || expectedSecret.length < 16) {
    return false;
  }
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  const providedBuf = Buffer.from(authHeader.slice('Bearer '.length), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}
