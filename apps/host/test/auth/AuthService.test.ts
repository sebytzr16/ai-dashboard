import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { AuthService } from '../../src/auth/AuthService.js';
import type { AuthServiceOptions } from '../../src/auth/AuthService.js';

const FAKE_LAN = '203.0.113.10';
const dirs: string[] = [];
const services: AuthService[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'aidash-auth-'));
  dirs.push(dir);
  return dir;
}

function makeAuth(overrides: Partial<AuthServiceOptions> = {}): AuthService {
  const auth = new AuthService([], {
    dataDir: tempDir(),
    port: 4317,
    lanAddress: () => '192.168.1.20',
    allowedHostnames: [FAKE_LAN],
    ...overrides,
  });
  services.push(auth);
  return auth;
}

function fakeRequest(options: {
  remoteAddress?: string;
  host?: string;
  origin?: string;
  authorization?: string;
  protocol?: 'http' | 'https';
  subprotocol?: string;
} = {}): FastifyRequest {
  const headers: Record<string, string> = {
    host: options.host ?? '127.0.0.1:4317',
  };
  if (options.origin !== undefined) headers.origin = options.origin;
  if (options.authorization !== undefined) headers.authorization = options.authorization;
  if (options.subprotocol !== undefined) headers['sec-websocket-protocol'] = options.subprotocol;
  return {
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1' },
    headers,
    protocol: options.protocol ?? 'http',
    method: 'GET',
    url: '/api/v1/settings',
  } as unknown as FastifyRequest;
}

function secretFrom(pairingUrl: string): string {
  return new URL(pairingUrl).hash.replace(/^#/, '');
}

async function pair(auth: AuthService, deviceName = 'Galaxy Tab'): Promise<{ deviceId: string; deviceToken: string; secret: string }> {
  const invitation = await auth.begin({}, '127.0.0.1');
  const secret = secretFrom(invitation.pairingUrl);
  const { deviceId, deviceToken } = await auth.complete({ code: secret, deviceName }, FAKE_LAN);
  return { deviceId, deviceToken, secret };
}

afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.flush().catch(() => undefined)));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('pairing invitations', () => {
  it('denies begin from a non-loopback address', async () => {
    const auth = makeAuth();
    await expect(auth.begin({}, '192.168.1.77')).rejects.toMatchObject({ code: 'loopback_only', statusCode: 403 });
    await expect(auth.begin({}, '::1')).resolves.toBeDefined();
  });

  it('puts the secret in the URL fragment and returns a six-digit confirmation code', async () => {
    const auth = makeAuth({ port: 4999 });
    const invitation = await auth.begin({ label: 'Tablet' }, '127.0.0.1');
    const url = new URL(invitation.pairingUrl);
    expect(url.protocol).toBe('http:');
    expect(url.hostname).toBe('192.168.1.20');
    expect(url.port).toBe('4999');
    expect(url.pathname).toBe('/pair');
    expect(url.search).toBe('');
    expect(url.hash.length).toBeGreaterThan(20);
    expect(invitation.code).toMatch(/^\d{6}$/);
    expect(new Date(invitation.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it('rejects an expired invitation', async () => {
    const auth = makeAuth({ invitationTtlMs: 0 });
    const invitation = await auth.begin({}, '127.0.0.1');
    const secret = secretFrom(invitation.pairingUrl);
    await expect(auth.complete({ code: secret, deviceName: 'Tab' }, FAKE_LAN))
      .rejects.toMatchObject({ code: 'invitation_expired' });
  });

  it('allows an invitation exactly once', async () => {
    const auth = makeAuth();
    const invitation = await auth.begin({}, '127.0.0.1');
    const secret = secretFrom(invitation.pairingUrl);
    await expect(auth.complete({ code: secret, deviceName: 'Tab' }, FAKE_LAN)).resolves.toMatchObject({
      deviceId: expect.stringMatching(/^dev_/), deviceToken: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    await expect(auth.complete({ code: secret, deviceName: 'Tab' }, FAKE_LAN))
      .rejects.toMatchObject({ code: 'invitation_used', statusCode: 409 });
  });

  it('rejects a wrong secret', async () => {
    const auth = makeAuth();
    await auth.begin({}, '127.0.0.1');
    await expect(auth.complete({ code: 'x'.repeat(22), deviceName: 'Tab' }, FAKE_LAN))
      .rejects.toMatchObject({ code: 'invalid_invitation', statusCode: 400 });
  });

  it('rate limits pairing completes per address', async () => {
    const auth = makeAuth();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(auth.complete({ code: 'n'.repeat(22), deviceName: 'Tab' }, '198.51.100.9'))
        .rejects.toMatchObject({ code: 'invalid_invitation' });
    }
    await expect(auth.complete({ code: 'n'.repeat(22), deviceName: 'Tab' }, '198.51.100.9'))
      .rejects.toMatchObject({ code: 'rate_limited', statusCode: 429 });
  });
});

describe('device tokens', () => {
  it('stores only the SHA-256 digest of the token and device metadata', async () => {
    const auth = makeAuth();
    const { deviceToken, deviceId } = await pair(auth);
    const raw = readFileSync(auth.filePath, 'utf8');
    expect(raw).not.toContain(deviceToken);
    expect(raw).not.toContain('confirmationCode');
    const file = JSON.parse(raw) as { devices: Array<Record<string, unknown>> };
    expect(file.devices).toHaveLength(1);
    expect(file.devices[0]).toMatchObject({
      deviceId,
      name: 'Galaxy Tab',
      tokenDigest: createHash('sha256').update(deviceToken).digest('hex'),
      createdAt: expect.any(String),
      lastSeen: expect.any(String),
    });
    expect(file.devices[0]?.tokenDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(auth.listDevices())).not.toContain('tokenDigest');
  });

  it('accepts a valid token and rejects it after revocation', async () => {
    const auth = makeAuth();
    const { deviceId, deviceToken } = await pair(auth);
    expect(auth.verifyToken(deviceToken)).toMatchObject({ role: 'device', deviceId });
    await auth.revoke(deviceId);
    expect(auth.verifyToken(deviceToken)).toBeNull();
    await expect(auth.rotate(deviceId)).rejects.toMatchObject({ code: 'unknown_device', statusCode: 404 });
  });

  it('revokes all devices and rotates a token', async () => {
    const auth = makeAuth();
    const { deviceId, deviceToken } = await pair(auth);
    const rotated = await auth.rotate(deviceId);
    expect(auth.verifyToken(deviceToken)).toBeNull();
    expect(auth.verifyToken(rotated.deviceToken)).toMatchObject({ deviceId });
    await auth.revokeAll();
    expect(auth.verifyToken(rotated.deviceToken)).toBeNull();
    expect(auth.listDevices()).toHaveLength(0);
  });

  it('reloads devices from disk with the same token', async () => {
    const dataDir = tempDir();
    const auth = new AuthService([], { dataDir, allowedHostnames: [FAKE_LAN] });
    services.push(auth);
    const { deviceToken } = await pair(auth);
    const reloaded = new AuthService([], { dataDir, allowedHostnames: [FAKE_LAN] });
    services.push(reloaded);
    expect(reloaded.verifyToken(deviceToken)).not.toBeNull();
  });
});

describe('HTTP admission', () => {
  it('admits loopback without a token and rejects a LAN client without one', () => {
    const auth = makeAuth();
    expect(auth.authorize(fakeRequest())).toMatchObject({ role: 'local', transport: 'loopback' });
    expect(auth.admit(fakeRequest({ remoteAddress: FAKE_LAN, host: `${FAKE_LAN}:4317` })))
      .toEqual({ ok: false, status: 401 });
  });

  it('honours allowLoopbackWithoutToken', () => {
    const auth = makeAuth({ allowLoopbackWithoutToken: () => false });
    expect(auth.admit(fakeRequest())).toEqual({ ok: false, status: 401 });
  });

  it('rejects an Origin that does not match the Host', async () => {
    const auth = makeAuth();
    const { deviceToken } = await pair(auth);
    expect(auth.admit(fakeRequest({
      remoteAddress: FAKE_LAN, host: `${FAKE_LAN}:4317`,
      authorization: `Bearer ${deviceToken}`, origin: 'https://evil.example',
    }))).toEqual({ ok: false, status: 403 });
    expect(auth.admit(fakeRequest({
      remoteAddress: FAKE_LAN, host: `${FAKE_LAN}:4317`,
      authorization: `Bearer ${deviceToken}`, origin: `http://${FAKE_LAN}:4317`,
    }))).toMatchObject({ ok: true, context: { role: 'device', transport: 'lan-http' } });
  });

  it('accepts the configured dev origin only from loopback', () => {
    const auth = makeAuth();
    expect(auth.authorize(fakeRequest({ origin: 'http://localhost:5173' }))).not.toBeNull();
    expect(auth.authorize(fakeRequest({
      remoteAddress: FAKE_LAN, host: `${FAKE_LAN}:4317`, origin: 'http://localhost:5173',
    }))).toBeNull();
  });

  it('rejects a loopback Host header from a LAN address (DNS rebinding)', () => {
    const auth = makeAuth();
    expect(auth.admit(fakeRequest({ remoteAddress: FAKE_LAN, host: '127.0.0.1:4317' })))
      .toEqual({ ok: false, status: 403 });
  });

  it('authenticates WebSocket upgrades from the subprotocol header only', async () => {
    const auth = makeAuth();
    const { deviceToken } = await pair(auth);
    const upgrade = fakeRequest({
      remoteAddress: FAKE_LAN, host: `${FAKE_LAN}:4317`,
      subprotocol: `aidash.v1, token.${deviceToken}`,
    });
    expect(auth.authorizeUpgrade(upgrade)).toMatchObject({ role: 'device', transport: 'lan-http' });
    expect(auth.authorizeUpgrade(fakeRequest({
      remoteAddress: FAKE_LAN, host: `${FAKE_LAN}:4317`, subprotocol: 'aidash.v1',
    }))).toBeNull();
    expect(auth.authorizeUpgrade(fakeRequest({
      remoteAddress: FAKE_LAN, host: `${FAKE_LAN}:4317`, subprotocol: 'aidash.v1, token.not-a-real-token',
    }))).toBeNull();
  });

  it('rate limits repeated failed bearer attempts', async () => {
    const auth = makeAuth();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect(auth.admit(fakeRequest({ authorization: 'Bearer invalid-token' }))).toEqual({ ok: false, status: 401 });
    }
    expect(auth.admit(fakeRequest({ authorization: 'Bearer invalid-token' }))).toEqual({ ok: false, status: 429 });
    expect(auth.admit(fakeRequest())).toEqual({ ok: false, status: 429 });
  });
});
