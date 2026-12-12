export interface ActiveStaffSession {
  readonly tenantId: string;
  /** Only set for a manually pasted token; cookie sessions never expose a token to JavaScript. */
  readonly bearerToken?: string;
  readonly branchId?: string;
  readonly branchName?: string;
  readonly businessName?: string;
  readonly slug?: string;
  readonly displayName?: string;
  readonly roleCode?: 'owner' | 'manager' | 'receptionist' | 'barber' | 'volantius_support';
}

const SESSION_KEY = 'barbetheus_active_session_v1';

/**
 * Stores the active tab's verified session in sessionStorage (cleared automatically
 * when the browser tab closes; never persisted to localStorage or URLs).
 */
export function saveActiveSession(session: ActiveStaffSession): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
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
    if (typeof parsed.tenantId === 'string' && parsed.tenantId.length > 0) {
      return {
        tenantId: parsed.tenantId,
        ...(typeof parsed.bearerToken === 'string' ? { bearerToken: parsed.bearerToken } : {}),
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
