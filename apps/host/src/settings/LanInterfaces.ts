import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isIPv4, isIPv6 } from 'node:net';
import { networkInterfaces, platform } from 'node:os';
import { join } from 'node:path';

const VIRTUAL_INTERFACE_NAME = /^(?:br-|virbr|zt|utun)|\b(?:vethernet|wsl|hyper-v|docker|tailscale|zerotier|virtualbox|vmware|loopback)/i;
const TAILSCALE_ULA_PREFIX = /^fd7a:115c:a1e0:/i;
const ROUTE_COMMAND_OPTIONS = { encoding: 'utf8', timeout: 750, windowsHide: true } as const;

/** A private interface address the host may bind to for LAN pairing. */
export interface LanInterface {
  name: string;
  address: string;
  family: 'IPv4' | 'IPv6';
  netmask: string;
  cidr: string | null;
  mac: string;
  virtual: boolean;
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
        virtual: VIRTUAL_INTERFACE_NAME.test(name) || TAILSCALE_ULA_PREFIX.test(entry.address),
      });
    }
  }
  return result;
}

/** Prefer a non-virtual private IPv4 address on the default route. */
export function primaryLanAddress(): string | null {
  const candidates = listLanInterfaces().filter(({ family, virtual }) => family === 'IPv4' && !virtual);
  const [fallback] = candidates;
  if (!fallback) return null;
  const route = defaultIpv4Route();
  return candidates.find(({ name, address }) => name === route?.name || address === route?.address)?.address
    ?? fallback.address;
}

function defaultIpv4Route(): { name?: string; address?: string } | null {
  try {
    switch (platform()) {
      case 'win32': {
        const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'route.exe');
        const output = execFileSync(executable, ['print', '-4'], ROUTE_COMMAND_OPTIONS);
        let best: { address: string; metric: number } | null = null;
        for (const line of output.split(/\r?\n/)) {
          const [, address, metricText] = line.match(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+.+?\s+(\S+)\s+(\d+)\s*$/) ?? [];
          if (!address || !metricText || !isIPv4(address)) continue;
          const metric = Number(metricText);
          if (!best || metric < best.metric) best = { address, metric };
        }
        return best;
      }
      case 'linux': {
        const output = readFileSync('/proc/net/route', 'utf8');
        let best: { name: string; metric: number } | null = null;
        for (const line of output.split('\n')) {
          const [name, destination, , flags, , , metricText, mask] = line.trim().split(/\s+/);
          const metric = Number(metricText);
          if (!name || destination !== '00000000' || mask !== '00000000' || !flags ||
              (Number.parseInt(flags, 16) & 0x201) !== 1 || !Number.isFinite(metric)) continue;
          if (!best || metric < best.metric) best = { name, metric };
        }
        return best;
      }
      case 'darwin': {
        const output = execFileSync('/sbin/route', ['-n', 'get', 'default'], ROUTE_COMMAND_OPTIONS);
        const name = output.match(/^\s*interface:\s*(\S+)\s*$/m)?.[1];
        return name ? { name } : null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

export function isLanAddress(address: string): boolean {
  if (isIPv4(address)) {
    const [first, second = 0] = address.split('.').map(Number);
    return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168);
  }
  return /^f[cd][\da-f]{2}:/i.test(address) && !address.includes('%') && isIPv6(address);
}
