import { networkInterfaces } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { isLanAddress, listLanInterfaces, primaryLanAddress } from '../../src/settings/LanInterfaces.js';

vi.mock('node:os', () => ({ networkInterfaces: vi.fn() }));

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

  it('discovers private interfaces and falls back to a ULA when private IPv4 is unavailable', () => {
    const ipv4 = { family: 'IPv4', netmask: '255.255.255.0', internal: false, cidr: null, mac: '' } as const;
    const ipv6 = { family: 'IPv6', netmask: 'ffff:ffff:ffff:ffff::', internal: false, cidr: null, mac: '', scopeid: 0 } as const;
    const wan = [{ ...ipv4, address: '8.8.8.8' }, { ...ipv6, address: 'fe80::1' }];
    const ula = { ...ipv6, address: 'fd12::1' };
    const lan = [ula, { ...ipv4, address: '192.168.1.10' }];
    vi.mocked(networkInterfaces).mockReturnValueOnce({ wan, lan }).mockReturnValueOnce({ wan, lan })
      .mockReturnValueOnce({ wan, lan: [ula] }).mockReturnValueOnce({ wan });

    expect(listLanInterfaces().map(({ address }) => address)).toEqual(['fd12::1', '192.168.1.10']);
    expect(primaryLanAddress()).toBe('192.168.1.10');
    expect(primaryLanAddress()).toBe('fd12::1');
    expect(primaryLanAddress()).toBeNull();
  });
});
