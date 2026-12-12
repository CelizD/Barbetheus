export interface ActiveStaffSession {
  readonly tenantId: string;
  /** In-memory only (manual API connect). Never persisted: browser sessions use an HttpOnly cookie. */
  readonly bearerToken?: string;
  readonly branchId?: string;
  readonly branchName?: string;
  readonly businessName?: string;
  readonly slug?: string;
  readonly displayName?: string;
  readonly roleCode?: 'owner' | 'manager' | 'receptionist' | 'barber';
}

const SESSION_KEY = 'barbetheus_active_session_v1';

/**
 * Stores NON-SECRET session metadata (tenant, branch, role, labels) in sessionStorage.
 * The credential itself lives in an HttpOnly SameSite=Strict cookie that scripts cannot read;
 * a bearer token, if any, is stripped here and never persisted (SEC-001).
 */
export function saveActiveSession(session: ActiveStaffSession): void {
  if (typeof window === 'undefined') return;
  try {
    const { bearerToken: _discarded, ...metadata } = session;
    void _discarded;
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(metadata));
  } catch {
    // Ignore storage restrictions in private browsing
  }
}

export function loadActiveSession(): ActiveStaffSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveStaffSession>;
    if (typeof parsed.tenantId === 'string') {
      return {
        tenantId: parsed.tenantId,
        ...(parsed.branchId ? { branchId: parsed.branchId } : {}),
        ...(parsed.branchName ? { branchName: parsed.branchName } : {}),
        ...(parsed.businessName ? { businessName: parsed.businessName } : {}),
        ...(parsed.slug ? { slug: parsed.slug } : {}),
        ...(parsed.displayName ? { displayName: parsed.displayName } : {}),
        ...(parsed.roleCode ? { roleCode: parsed.roleCode } : {}),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearActiveSession(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

/**
 * Ends the session on the server (revokes it and clears the cookie), then forgets local metadata.
 * Local state is cleared even if the network call fails so the UI never looks signed in.
 */
export async function endSession(
  options: {
    readonly scope?: 'current' | 'all';
    readonly bearerToken?: string;
    readonly fetchImpl?: typeof fetch;
  } = {},
): Promise<boolean> {
  let revoked = false;
  try {
    const res = await (options.fetchImpl ?? fetch)('/api/v1/iam/logout', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.bearerToken ? { Authorization: `Bearer ${options.bearerToken}` } : {}),
      },
      body: JSON.stringify({ scope: options.scope ?? 'current' }),
    });
    revoked = res.ok;
  } catch {
    revoked = false;
  }
  clearActiveSession();
  return revoked;
}
