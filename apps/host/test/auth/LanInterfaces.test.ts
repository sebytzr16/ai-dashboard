import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { networkInterfaces, platform } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isLanAddress, listLanInterfaces, primaryLanAddress } from '../../src/settings/LanInterfaces.js';

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(), execFileSync: vi.fn(),
}));
vi.mock('node:fs', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs')>(), readFileSync: vi.fn(),
}));
vi.mock('node:os', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:os')>(), networkInterfaces: vi.fn(), platform: vi.fn(),
}));

const ipv4 = (address: string) => ({
  family: 'IPv4' as const, address, netmask: '255.255.255.0', internal: false, cidr: null, mac: '',
});
const ipv6 = (address: string) => ({
  family: 'IPv6' as const, address, netmask: 'ffff:ffff:ffff:ffff::', internal: false, cidr: null, mac: '', scopeid: 0,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(networkInterfaces).mockReturnValue({
    eth0: [ipv4('192.168.1.10')],
    eth1: [ipv4('10.0.0.10')],
  });
});

describe('private LAN addresses', () => {
  it('accepts only private IPv4 and IPv6 ULA literals', () => {
    for (const address of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1', 'fc00::1', 'FDFF::1']) {
      expect(isLanAddress(address), address).toBe(true);
    }
    for (const address of [
      '0.0.0.0', '8.8.8.8', '100.64.0.1', '127.0.0.2', '169.254.1.1', '172.15.255.254', '172.32.0.1',
      '192.169.1.1', '::1', '2001:4860::1', 'fbff::1', 'fe80::1', '::ffff:192.168.1.1', 'fd12::invalid',
    ]) {
      expect(isLanAddress(address), address).toBe(false);
    }
  });

  it('keeps ULAs and marked virtual adapters available for manual selection only', () => {
    const virtualNames = [
      'vEthernet (Default Switch)', 'WSL', 'Hyper-V', 'Docker Desktop', 'docker0', 'br-817c', 'virbr0',
      'tailscale0', 'ZeroTier One [123]', 'ztabc123', 'utun4', 'VirtualBox Host-Only Network',
      'VMware Network Adapter VMnet8', 'Loopback Pseudo-Interface 1',
    ];
    const virtual = Object.fromEntries(virtualNames.map((name, index) => [name, [ipv4(`172.16.0.${index + 1}`)]]));
    vi.mocked(networkInterfaces).mockReturnValue({
      ...virtual,
      wan: [ipv4('8.8.8.8'), ipv6('fe80::1')],
      eth0: [ipv6('fd12::1'), ipv6('FD7A:115C:A1E0::1')],
    });

    expect(listLanInterfaces().map(({ name, virtual }) => [name, virtual])).toEqual([
      ...virtualNames.map((name) => [name, true]), ['eth0', false], ['eth0', true],
    ]);
    expect(primaryLanAddress()).toBeNull();
    expect(execFileSync).not.toHaveBeenCalled();
    expect(readFileSync).not.toHaveBeenCalled();
  });

  it('prefers the Windows IPv4 default route with the lowest metric', () => {
    vi.mocked(platform).mockReturnValue('win32');
    vi.mocked(execFileSync).mockReturnValue([
      'Network Destination        Netmask          Gateway       Interface  Metric',
      '          0.0.0.0          0.0.0.0      192.168.1.1     192.168.1.10     80',
      '          0.0.0.0          0.0.0.0         10.0.0.1        10.0.0.10     20',
      '          0.0.0.0        128.0.0.0         On-link     192.168.1.10      5',
    ].join('\r\n'));

    expect(primaryLanAddress()).toBe('10.0.0.10');
    expect(execFileSync).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/route\.exe$/), ['print', '-4'],
      expect.objectContaining({ timeout: 750 }));
  });

  it('prefers the lowest-metric usable Linux default route', () => {
    vi.mocked(platform).mockReturnValue('linux');
    vi.mocked(readFileSync).mockReturnValue([
      'Iface Destination Gateway Flags RefCnt Use Metric Mask MTU Window IRTT',
      'eth0 00000000 0101A8C0 0002 0 0 1 00000000 0 0 0',
      'eth0 00000000 0101A8C0 0003 0 0 80 00000000 0 0 0',
      'eth1 00000000 0100000A 0003 0 0 20 00000000 0 0 0',
    ].join('\n'));

    expect(primaryLanAddress()).toBe('10.0.0.10');
    expect(readFileSync).toHaveBeenCalledWith('/proc/net/route', 'utf8');
  });

  it('prefers the macOS default route interface', () => {
    vi.mocked(platform).mockReturnValue('darwin');
    vi.mocked(execFileSync).mockReturnValue('   route to: default\n    gateway: 10.0.0.1\n  interface: eth1\n');

    expect(primaryLanAddress()).toBe('10.0.0.10');
    expect(execFileSync).toHaveBeenCalledExactlyOnceWith('/sbin/route', ['-n', 'get', 'default'],
      expect.objectContaining({ timeout: 750 }));
  });

  it('falls back to the first physical private IPv4 when the route is virtual or detection fails', () => {
    vi.mocked(networkInterfaces).mockReturnValue({ docker0: [ipv4('172.17.0.1')], ...networkInterfaces() });
    vi.mocked(platform).mockReturnValue('darwin');
    vi.mocked(execFileSync)
      .mockReturnValueOnce('    interface: docker0\n')
      .mockImplementationOnce(() => { throw new Error('route command timed out'); });

    expect(primaryLanAddress()).toBe('192.168.1.10');
    expect(primaryLanAddress()).toBe('192.168.1.10');
  });
});
