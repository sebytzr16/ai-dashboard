import { isLocalHostname } from '../settings/LanInterfaces.js';

/** Header schemes: WebSocket clients cannot set Authorization in browsers. */
export const WS_SUBPROTOCOL = 'aidash.v1';
export const WS_TOKEN_PREFIX = 'token.';

export function normalizeRemoteAddress(raw: string | undefined | null): string {
  if (raw === undefined || raw === null) return 'unknown';
  let address = raw.trim().toLowerCase();
  const zone = address.indexOf('%');
  if (zone >= 0) address = address.slice(0, zone);
  if (address.startsWith('::ffff:')) address = address.slice(7);
  return address === '' ? 'unknown' : address;
}

/** Direct socket loopback only: 127.0.0.0/8, ::1 and IPv4-mapped loopback. */
export function isLoopbackAddress(raw: string | undefined | null): boolean {
  const address = normalizeRemoteAddress(raw);
  return address === '::1' || address === '127.0.0.1' || address.startsWith('127.');
}

export interface ParsedHost {
  hostname: string;
  /** Effective port: explicit header port, else 80/443 by request scheme. */
  port: number;
}

const HOST_PATTERN = /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(?::(\d{1,5}))?$/i;

export function parseHostHeader(host: string | undefined, https: boolean): ParsedHost | null {
  if (host === undefined) return null;
  const value = host.trim();
  if (value.length === 0 || value.length > 255) return null;
  const match = HOST_PATTERN.exec(value);
  if (match === null) return null;
  const hostname = (match[1] ?? '').replace(/^\[|\]$/g, '').toLowerCase();
  if (hostname === '') return null;
  const explicit = match[2];
  if (explicit !== undefined) {
    const port = Number(explicit);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { hostname, port };
  }
  return { hostname, port: https ? 443 : 80 };
}

/** Exact host:port equality between an Origin header and the request Host. */
export function originMatchesHost(origin: string, host: ParsedHost): boolean {
  if (origin === '' || origin.length > 255) return false;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username !== '' || parsed.password !== '') return false;
  const port = parsed.port === '' ? (parsed.protocol === 'https:' ? 443 : 80) : Number(parsed.port);
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return hostname === host.hostname && port === host.port;
}

export function isLocalHost(host: ParsedHost, allowlist: readonly string[], now?: number): boolean {
  if (allowlist.includes(host.hostname)) return true;
  if (host.hostname.startsWith('127.')) return true;
  return now === undefined ? isLocalHostname(host.hostname) : isLocalHostname(host.hostname, now);
}

export function isLoopbackHostname(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '::1' ||
    hostname === '127.0.0.1' || hostname.startsWith('127.');
}

export type BearerResult =
  | { present: false }
  | { present: true; token: string | null };

/** Parse `Authorization: Bearer <token>`; malformed headers count as invalid tokens. */
export function readBearerToken(header: string | string[] | undefined): BearerResult {
  if (header === undefined) return { present: false };
  const value = Array.isArray(header) ? header[0] : header;
  if (value === undefined) return { present: true, token: null };
  const match = /^Bearer[ \t]+([A-Za-z0-9_-]{1,512})$/i.exec(value.trim());
  return { present: true, token: match?.[1] ?? null };
}

/**
 * WebSocket admission uses the negotiated subprotocol header instead of a
 * URL/query token: `Sec-WebSocket-Protocol: aidash.v1, token.<token>`.
 * Browsers can set this header through the WebSocket constructor, so no bearer
 * credential ever appears in a URL, access log or Referer.
 */
export function readUpgradeToken(header: string | string[] | undefined): string | null {
  if (header === undefined) return null;
  const values = Array.isArray(header) ? header : [header];
  for (const value of values) {
    for (const raw of value.split(',')) {
      const part = raw.trim();
      if (!part.startsWith(WS_TOKEN_PREFIX)) continue;
      const token = part.slice(WS_TOKEN_PREFIX.length);
      if (/^[A-Za-z0-9_-]{1,512}$/.test(token)) return token;
      return null;
    }
  }
  return null;
}

export function offersWebSocketProtocol(header: string | string[] | undefined): boolean {
  if (header === undefined) return false;
  const values = Array.isArray(header) ? header : [header];
  return values.some((value) => value.split(',').some((part) => part.trim() === WS_SUBPROTOCOL));
}

/** Format a LAN address for a URL host component, bracketing IPv6 literals. */
export function formatUrlHost(address: string): string {
  return address.includes(':') ? `[${address}]` : address;
}
