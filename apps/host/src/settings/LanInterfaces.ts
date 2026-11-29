import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import { isLoopbackAddress } from '../auth/request.js';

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
      if (entry.family !== 'IPv4' || entry.internal || !isLanAddress(entry.address)) continue;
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

export function isLanAddress(address: string): boolean {
  return isIPv4(address) && address !== '0.0.0.0' && !isLoopbackAddress(address);
}
