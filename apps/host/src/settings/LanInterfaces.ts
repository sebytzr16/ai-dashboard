import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIPv4, isIPv6 } from 'node:net';
import { networkInterfaces, platform } from 'node:os';
import { join } from 'node:path';

const VIRTUAL_INTERFACE_PREFIX = /^(?:br-|virbr|zt|wg|tun|tap|ppp|vboxnet|vmnet|lxdbr|cni|feth|utun|local area connection\s*\*)/i;
const VIRTUAL_INTERFACE_DESCRIPTION = /\b(?:vethernet|wsl|hyper-v|docker|tailscale|zerotier|virtualbox|vmware|loopback|tap[- ]windows|wireguard|wintun|openvpn|wi-fi direct|nordlynx|netextender|globalprotect)/i;
const WI_FI_INTERFACE_NAME = /^(?:wi[- ]?fi\b|wlan|en0$)/i;
const ETHERNET_INTERFACE_NAME = /^(?:ethernet\b|eth|en)/i;
const TAILSCALE_ULA_PREFIX = /^fd7a:115c:a1e0:/i;
const ZERO_MAC = /^00(?::00){5}$/;
const ROUTE_COMMAND_OPTIONS = { encoding: 'utf8', timeout: 750, windowsHide: true } as const;
const LINUX_ROUTE_FLAGS = 0x203; // RTF_UP | RTF_GATEWAY | RTF_REJECT
const LINUX_USABLE_ROUTE = 0x003; // RTF_UP | RTF_GATEWAY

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
  const os = platform();
  const result: LanInterface[] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    const virtual = VIRTUAL_INTERFACE_PREFIX.test(name) || VIRTUAL_INTERFACE_DESCRIPTION.test(name) ||
      (os === 'linux' && existsSync(join('/sys/devices/virtual/net', name)));
    for (const entry of entries ?? []) {
      if (entry.internal || !isLanAddress(entry.address)) continue;
      result.push({
        name,
        address: entry.address,
        family: entry.family,
        netmask: entry.netmask,
        cidr: entry.cidr ?? null,
        mac: entry.mac,
        virtual: virtual || TAILSCALE_ULA_PREFIX.test(entry.address) ||
          (os === 'win32' && ZERO_MAC.test(entry.mac)),
      });
    }
  }
  return result;
}

/** Prefer a non-virtual private IPv4 address on the default route. */
export async function primaryLanAddress(interfaces: readonly LanInterface[] = listLanInterfaces()): Promise<string | null> {
  const candidates = interfaces.filter(({ family, virtual }) => family === 'IPv4' && !virtual);
  const [first] = candidates;
  if (!first) return null;
  const os = platform();
  const routes = await defaultIpv4Routes(os);
  const physical = os === 'linux'
    ? candidates.filter(({ name }) => existsSync(join('/sys/class/net', name, 'device')))
    : [];

  const byRoute = (eligible: readonly LanInterface[]) => {
    for (const route of routes) {
      const candidate = eligible.find(({ name, address, netmask }) => name === route.name ||
        (address === route.address && route.gateway !== undefined && sameIpv4Subnet(address, route.gateway, netmask)));
      if (candidate) return candidate.address;
    }
    return null;
  };
  // Local peers can still connect when a VPN has replaced the physical default routes.
  const fallbackCandidates = physical.length > 0 ? physical : candidates;
  const [fallback = first] = fallbackCandidates;
  return byRoute(physical) ?? byRoute(candidates) ??
    fallbackCandidates.find(({ name }) => WI_FI_INTERFACE_NAME.test(name))?.address ??
    fallbackCandidates.find(({ name }) => ETHERNET_INTERFACE_NAME.test(name))?.address ??
    fallback.address;
}

interface Ipv4Route {
  name?: string;
  address?: string;
  gateway?: string;
  metric: number;
}

function runRouteCommand(executable: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, ROUTE_COMMAND_OPTIONS, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

function sameIpv4Subnet(address: string, gateway: string, netmask: string): boolean {
  const asNumber = (ip: string) => ip.split('.').reduce((value, octet) => (value << 8) | Number(octet), 0);
  return (asNumber(address) & asNumber(netmask)) === (asNumber(gateway) & asNumber(netmask));
}

async function defaultIpv4Routes(os: ReturnType<typeof platform>): Promise<Ipv4Route[]> {
  const routes: Ipv4Route[] = [];
  try {
    switch (os) {
      case 'win32': {
        const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'route.exe');
        const output = await runRouteCommand(executable, ['print', '-4']);
        for (const line of output.split(/\r?\n/)) {
          const [, gateway, address, metricText] = line.match(/^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\S+)\s+(\S+)\s+(\d+)\s*$/) ?? [];
          if (!gateway || gateway === '0.0.0.0' || !address || !metricText || !isIPv4(gateway) || !isIPv4(address)) continue;
          routes.push({ address, gateway, metric: Number(metricText) });
        }
        break;
      }
      case 'linux': {
        const output = await readFile('/proc/net/route', 'utf8');
        for (const line of output.split('\n')) {
          const [name, destination, , flags, , , metricText, mask] = line.trim().split(/\s+/);
          const metric = Number(metricText);
          if (!name || destination !== '00000000' || mask !== '00000000' || !flags ||
              (Number.parseInt(flags, 16) & LINUX_ROUTE_FLAGS) !== LINUX_USABLE_ROUTE || !Number.isFinite(metric)) continue;
          routes.push({ name, metric });
        }
        break;
      }
      case 'darwin': {
        const output = await runRouteCommand('/sbin/route', ['-n', 'get', 'default']);
        const name = output.match(/^\s*interface:\s*(\S+)\s*$/m)?.[1];
        if (name) routes.push({ name, metric: 0 });
        break;
      }
    }
  } catch {
    return [];
  }
  return routes.sort((left, right) => left.metric - right.metric);
}

export function isLanAddress(address: string): boolean {
  if (isIPv4(address)) {
    const octets = address.split('.').map(Number);
    // Node 24's isIPv4 already rejects leading zeros. Keep canonical form explicit at the binding boundary.
    if (octets.join('.') !== address) return false;
    const [first, second = 0] = octets;
    return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168);
  }
  return /^f[cd][\da-f]{2}:/i.test(address) && !address.includes('%') && isIPv6(address);
}
