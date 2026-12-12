import { describe, expect, it } from 'vitest';
import {
  generateActionToken,
  generateScopedApiKey,
  hashSecretToken,
  isPrivateOrReservedHost,
  validateWebhookEndpointUrl,
} from './security-tokens';

describe('Wave 4 Security Tokens, Scoped API Keys & SSRF Webhook Guard', () => {
  it('generates prefixed API keys and one-time action tokens with SHA-256 hashes', () => {
    const key = generateScopedApiKey();
    expect(key.plaintextKey.startsWith('bt_live_')).toBe(true);
    expect(key.keyPrefix).toHaveLength(16);
    expect(key.keyHash).toHaveLength(64);
    expect(hashSecretToken(key.plaintextKey)).toBe(key.keyHash);

    const action = generateActionToken();
    expect(action.token.length).toBeGreaterThan(20);
    expect(action.tokenHash).toBe(hashSecretToken(action.token));
  });

  it('allows public HTTPS webhook URLs and blocks HTTP / loopback / private IPs (SSRF)', () => {
    expect(validateWebhookEndpointUrl('https://hooks.zapier.com/hooks/catch/123/abc')).toBe(
      'https://hooks.zapier.com/hooks/catch/123/abc',
    );
    expect(() => validateWebhookEndpointUrl('not-a-url')).toThrow();
    expect(() => validateWebhookEndpointUrl('http://hooks.zapier.com/test')).toThrow();
    expect(() => validateWebhookEndpointUrl('https://localhost:3000/hook')).toThrow();
    expect(() => validateWebhookEndpointUrl('https://127.0.0.1/hook')).toThrow();
    expect(() => validateWebhookEndpointUrl('https://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => validateWebhookEndpointUrl('https://192.168.1.50/hook')).toThrow();
  });

  it('blocks reserved IPv4/IPv6 forms that the old denylist missed (SSRF)', () => {
    const blocked = [
      'https://0.0.0.0/hook',
      'https://100.64.0.1/hook',
      'https://[::1]/hook',
      'https://[::]/hook',
      'https://[::ffff:7f00:1]/hook',
      'https://[::ffff:127.0.0.1]/hook',
      'https://[fd00::1]/hook',
      'https://[fe80::1]/hook',
      'https://[2002:7f00:1::]/hook',
      'https://2130706433/hook',
      'https://0x7f.1/hook',
      'https://localhost./hook',
      'https://intranet/hook',
      'https://metadata.google.internal/hook',
      'https://printer.local/hook',
    ];
    for (const url of blocked) {
      expect(() => validateWebhookEndpointUrl(url), url).toThrow();
    }
    expect(isPrivateOrReservedHost('8.8.8.8')).toBe(false);
    expect(isPrivateOrReservedHost('[2606:4700:4700::1111]')).toBe(false);
    expect(isPrivateOrReservedHost('172.32.0.1')).toBe(false);
    expect(isPrivateOrReservedHost('hooks.example.com')).toBe(false);
  });
});
