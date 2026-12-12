import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '@/shared/http/errors';

export interface GeneratedApiKey {
  readonly plaintextKey: string;
  readonly keyPrefix: string;
  readonly keyHash: string;
}

/**
 * Generates a scoped tenant API key (`bt_live_<hex>`) and its SHA-256 hash.
 * Only `keyPrefix` and `keyHash` are ever persisted in PostgreSQL.
 */
export function generateScopedApiKey(): GeneratedApiKey {
  const raw = randomBytes(24).toString('hex');
  const plaintextKey = `bt_live_${raw}`;
  const keyPrefix = plaintextKey.slice(0, 16);
  const keyHash = hashSecretToken(plaintextKey);
  return { plaintextKey, keyPrefix, keyHash };
}

/**
 * Generates a cryptographically random one-time token for password reset or magic links.
 */
export function generateActionToken(): { readonly token: string; readonly tokenHash: string } {
  const token = randomBytes(24).toString('base64url');
  return { token, tokenHash: hashSecretToken(token) };
}

export function hashSecretToken(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

function isReservedIpv4(octets: readonly number[]): boolean {
  const [a, b, c] = octets as [number, number, number, number];
  return (
    a === 0 || // "this network" incl. 0.0.0.0
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 169 && b === 254) || // link-local / cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast + reserved + broadcast
  );
}

function parseIpv4(host: string): number[] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (!match) return null;
  const octets = match.slice(1).map(Number);
  return octets.every((n) => n <= 255) ? octets : null;
}

function expandIpv6(host: string): number[] | null {
  // `host` has no brackets. Supports `::` compression and a trailing dotted IPv4 part.
  let text = host;
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16);
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const toGroups = (part: string) => (part === '' ? [] : part.split(':'));
  const head = toGroups(halves[0]!);
  const rest = halves.length === 2 ? toGroups(halves[1]!) : [];
  const missing = 8 - head.length - rest.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (groups.length !== 8) return null;
  const numbers = groups.map((g) => (/^[0-9a-f]{1,4}$/iu.test(g) ? parseInt(g, 16) : NaN));
  return numbers.some(Number.isNaN) ? null : numbers;
}

function isReservedIpv6(groups: readonly number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const allZeroPrefix = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;
  if (allZeroPrefix && g5 === 0 && g6 === 0 && (g7 === 0 || g7 === 1)) return true; // :: and ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): judge the embedded IPv4.
  if (allZeroPrefix && (g5 === 0xffff || g5 === 0)) {
    return isReservedIpv4([g6 >> 8, g6 & 255, g7 >> 8, g7 & 255]);
  }
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x64 && g1 === 0xff9b) return isReservedIpv4([g6 >> 8, g6 & 255, g7 >> 8, g7 & 255]); // NAT64
  if (g0 === 0x2002) return isReservedIpv4([g1 >> 8, g1 & 255, g2 >> 8, g2 & 255]); // 6to4
  return false;
}

/**
 * True when the host is loopback, private, link-local, metadata, multicast or otherwise internal.
 * Covers dotted IPv4, IPv6 (incl. IPv4-mapped / NAT64 / 6to4), single-label and internal DNS names.
 * NOTE: this is a syntactic guard. DNS can still resolve a public name to an internal address, so
 * any code that actually sends a request MUST re-check the resolved IP before connecting.
 */
export function isPrivateOrReservedHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/\.$/u, '');
  if (host.startsWith('[') && host.endsWith(']')) {
    const groups = expandIpv6(host.slice(1, -1));
    return groups === null ? true : isReservedIpv6(groups);
  }
  const v4 = parseIpv4(host);
  if (v4) return isReservedIpv4(v4);
  if (!host.includes('.')) return true; // localhost, intranet, bare names
  return /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain)$/u.test(host);
}

/**
 * Validates outbound webhook URLs against SSRF (HTTPS only, blocks loopback & RFC1918 hosts).
 */
export function validateWebhookEndpointUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'targetUrl', issue: 'Invalid webhook URL.' }],
    });
  }

  if (parsed.protocol !== 'https:') {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'targetUrl', issue: 'Webhook URL must use HTTPS.' }],
    });
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrReservedHost(host)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'targetUrl', issue: 'Private or loopback webhook hosts are not allowed.' },
      ],
    });
  }

  return parsed.toString();
}
