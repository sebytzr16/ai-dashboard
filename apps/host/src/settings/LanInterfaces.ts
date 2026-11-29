import { networkInterfaces } from 'node:os';
import { isIPv4, isIPv6 } from 'node:net';

/** A private interface address the host may bind to for LAN pairing. */
export interface LanInterface {
  name: string;
  address: string;
  family: 'IPv4' | 'IPv6';
  netmask: string;
  cidr: string | null;
  mac: string;
}

/** Private, non-internal interface addresses. */
export function listLanInterfaces(): LanInterface[] {
  const result: LanInterface[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || !isLanAddress(entry.address)) continue;
      result.push({
        name,
        address: entry.address,
        family: entry.family,
        netmask: entry.netmask,
        cidr: entry.cidr ?? null,
        mac: entry.mac,
      });
    }
  }
  return result;
}

/** Prefer a private IPv4 address, then an IPv6 ULA if available. */
export function primaryLanAddress(): string | null {
  const interfaces = listLanInterfaces();
  return interfaces.find(({ family }) => family === 'IPv4')?.address ?? interfaces[0]?.address ?? null;
}

export function isLanAddress(address: string): boolean {
  if (isIPv4(address)) {
    const [first, second = 0] = address.split('.').map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168);
  }
  return /^f[cd][\da-f]{2}:/i.test(address) && !address.includes('%') && isIPv6(address);
}
