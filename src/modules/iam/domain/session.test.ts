import { describe, expect, it } from 'vitest';
import { extractSessionToken } from './session';

describe('extractSessionToken', () => {
  it('reads bearer and cookie tokens', () => {
    const token = 'a'.repeat(32);
    expect(
      extractSessionToken(
        new Request('http://x/', { headers: { authorization: `Bearer ${token}` } }),
      ),
    ).toBe(token);
    expect(
      extractSessionToken(new Request('http://x/', { headers: { cookie: `bt_session=${token}` } })),
    ).toBe(token);
  });

  it('treats a malformed percent-encoded cookie as unauthenticated instead of throwing', () => {
    const request = new Request('http://x/', {
      headers: { cookie: `bt_session=${'%E0%A4%A'.repeat(4)}` },
    });
    expect(() => extractSessionToken(request)).not.toThrow();
    expect(extractSessionToken(request)).toBeNull();
  });
});
