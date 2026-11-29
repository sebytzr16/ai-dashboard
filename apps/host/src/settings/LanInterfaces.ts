import { networkInterfaces } from 'node:os';

/** An approved IPv4 interface address the host may bind to for LAN pairing. */
export interface LanInterface {
  name: string;
  address: string;
  family: 'IPv4';
  netmask: string;
  cidr: string | null;
  mac: string;
}

/** IPv4, non-internal interface addresses only. Loopback is never a LAN choice. */
export function listLanInterfaces(): LanInterface[] {
  const result: LanInterface[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      result.push({
        name,
        address: entry.address,
        family: 'IPv4',
        netmask: entry.netmask,
        cidr: entry.cidr ?? null,
        mac: entry.mac,
      });
    }
  }
  return result;
}

/** First usable LAN address, or null when the host is offline/loopback only. */
export function primaryLanAddress(): string | null {
  return listLanInterfaces()[0]?.address ?? null;
}

const CACHE_MS = 30_000;
let cachedAt = 0;
const cachedNames = new Set<string>();

/**
 * Whether a Host header hostname belongs to this machine. Used to reject DNS
 * rebinding: a browser must address the host by loopback or a local interface.
 * The interface list is cached briefly to avoid a syscall per request.
 */
export function isLocalHostname(hostname: string, now: number = Date.now()): boolean {
  if (cachedNames.size === 0 || now - cachedAt > CACHE_MS) {
    cachedNames.clear();
    cachedNames.add('localhost');
    cachedNames.add('127.0.0.1');
    cachedNames.add('::1');
    for (const entries of Object.values(networkInterfaces())) {
      for (const entry of entries ?? []) {
        cachedNames.add(entry.address.toLowerCase());
      }
    }
    cachedAt = now;
  }
  return cachedNames.has(hostname.toLowerCase());
}
