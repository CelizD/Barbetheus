import { AppError } from '@/shared/http/errors';
import { isMvpRouteAvailable } from '@/shared/feature-flags/product-profile';
import type { VerifiedActorContext } from './rbac';

/** The commercial role boundary is based exclusively on the verified server actor. */
export function assertMvpRequestRole(actor: VerifiedActorContext, path: string, method: string) {
  if (actor.apiKeyId || actor.customRoleCode || !isMvpRouteAvailable(path, method)) {
    throw new AppError('FORBIDDEN');
  }
  const personal = /^\/api\/v1\/iam\/(me|logout|sessions|mfa|reauth|webauthn)$/.test(path);
  if (actor.role === 'volantius_support') {
    if (personal || /^\/api\/v1\/superadmin\//.test(path)) return;
    throw new AppError('FORBIDDEN');
  }
  if (!['owner', 'barber', 'receptionist'].includes(actor.role)) throw new AppError('FORBIDDEN');
  if (personal) return;
  if (actor.role === 'owner') {
    if (path.startsWith('/api/v1/superadmin/')) throw new AppError('FORBIDDEN');
    if (path.startsWith('/api/v1/memberships') && method !== 'GET') {
      throw new AppError('FORBIDDEN');
    }
    return;
  }
  if (/^\/api\/v1\/customers\/retention(?:\/|$)/.test(path)) throw new AppError('FORBIDDEN');
  if (actor.role === 'barber') {
    if (
      (path === '/api/v1/appointments' ||
        path === '/api/v1/mvp/agenda' ||
        path === '/api/v1/mvp/commissions') &&
      method === 'GET'
    )
      return;
    throw new AppError('FORBIDDEN');
  }
  if (path === '/api/v1/mvp/agenda' && method === 'GET') return;
  if (path === '/api/v1/mvp/cash/close' || path === '/api/v1/mvp/commissions')
    throw new AppError('FORBIDDEN');
  if (/^\/api\/v1\/mvp\/cash(?:\/|$)/.test(path)) return;
  if (/^\/api\/v1\/mvp\/customers(?:\/|$)/.test(path)) return;
  if (
    /^\/api\/v1\/(appointments|availability|customers|sales|cash-sessions|services)(?:\/|$)/.test(
      path,
    )
  ) {
    return;
  }
  throw new AppError('FORBIDDEN');
}
