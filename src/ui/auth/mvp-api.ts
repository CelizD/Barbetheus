import { clearActiveSession, loadActiveSession } from './session-store';

export async function mvpApi<T>(path: string, init?: RequestInit): Promise<T> {
  const session = loadActiveSession();
  if (!session) throw new Error('Inicia sesión para continuar.');
  const headers = new Headers(init?.headers);
  headers.set('X-Tenant-Id', session.tenantId);
  if (session.bearerToken) headers.set('Authorization', `Bearer ${session.bearerToken}`);
  if (init?.body) headers.set('Content-Type', 'application/json');
  const response = await fetch(`/api/v1/${path}`, { ...init, headers, cache: 'no-store' });
  if (!response.ok) {
    if (response.status === 401) {
      clearActiveSession();
      window.dispatchEvent(new Event('barbetheus:session-expired'));
    }
    const body = await response.json().catch(() => null);
    throw new Error(body?.error?.message ?? `Operación no disponible (${response.status}).`);
  }
  const body = (await response.json()) as { data: T };
  return body.data;
}
