import { describe, expect, it } from 'vitest';
import { buildContentSecurityPolicy, generateNonce } from './csp';

describe('buildContentSecurityPolicy (SEC-007)', () => {
  it('requires a nonce for scripts and never allows inline or eval scripts in production', () => {
    const csp = buildContentSecurityPolicy('abc123', { dev: false });
    const script = csp.split('; ').find((d) => d.startsWith('script-src')) ?? '';
    expect(script).toContain("'nonce-abc123'");
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toContain("'unsafe-eval'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
  });

  it('allows eval only in development and issues unique nonces', () => {
    expect(buildContentSecurityPolicy('n', { dev: true })).toContain("'unsafe-eval'");
    expect(generateNonce()).not.toBe(generateNonce());
  });
});
