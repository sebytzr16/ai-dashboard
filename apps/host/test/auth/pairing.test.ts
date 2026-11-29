import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { AuthService, requireAuth } from '../../src/auth/AuthService.js';
import { registerPairingRoutes } from '../../src/app/routes/pairing.js';

const FAKE_LAN = '203.0.113.10';
const LOOPBACK_HOST = '127.0.0.1:4317';
const LAN_HOST = `${FAKE_LAN}:4317`;
const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

async function makeApp(): Promise<{ app: FastifyInstance; auth: AuthService; dataDir: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), 'aidash-pair-'));
  const auth = new AuthService([], {
    dataDir, port: 4317, lanAddress: () => '192.168.1.20', allowedHostnames: [FAKE_LAN],
  });
  const app = fastify({ logger: false });
  registerPairingRoutes(app, { auth });
  app.get('/probe', { preHandler: requireAuth(auth) }, async () => ({ ok: true }));
  await app.ready();
  cleanup.push(async () => {
    await app.close();
    await auth.flush();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { app, auth, dataDir };
}

function secretFrom(pairingUrl: string): string {
  return new URL(pairingUrl).hash.replace(/^#/, '');
}

describe('pairing routes', () => {
  it('denies begin from a non-loopback address', async () => {
    const { app } = await makeApp();
    const response = await app.inject({
      method: 'POST', url: '/api/v1/pair/begin', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}` },
      payload: {},
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'loopback_only' });
  });

  it('begins from loopback and completes from the tablet, then rejects revoked tokens', async () => {
    const { app } = await makeApp();
    const begin = await app.inject({
      method: 'POST', url: '/api/v1/pair/begin', remoteAddress: '127.0.0.1',
      headers: { host: LOOPBACK_HOST }, payload: {},
    });
    expect(begin.statusCode).toBe(200);
    expect(begin.headers['cache-control']).toBe('no-store');
    const invitation = begin.json() as { code: string; pairingUrl: string; expiresAt: string };
    expect(invitation.code).toMatch(/^\d{6}$/);
    const secret = secretFrom(invitation.pairingUrl);

    const complete = await app.inject({
      method: 'POST', url: '/api/v1/pair/complete', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}` },
      payload: { code: secret, deviceName: 'Galaxy Tab S5e' },
    });
    expect(complete.statusCode).toBe(200);
    const paired = complete.json() as { deviceId: string; deviceToken: string };
    expect(paired.deviceToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const devices = await app.inject({
      method: 'GET', url: '/api/v1/pair/devices', remoteAddress: '127.0.0.1',
      headers: { host: LOOPBACK_HOST },
    });
    expect(devices.statusCode).toBe(200);
    expect(devices.json()).toMatchObject({
      devices: [{ deviceId: paired.deviceId, name: 'Galaxy Tab S5e' }],
    });
    expect(devices.body).not.toContain('tokenDigest');
    expect(devices.body).not.toContain(paired.deviceToken);

    const authorized = await app.inject({
      method: 'GET', url: '/probe', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}`, authorization: `Bearer ${paired.deviceToken}` },
    });
    expect(authorized.statusCode).toBe(200);

    const revoked = await app.inject({
      method: 'POST', url: '/api/v1/pair/revoke', remoteAddress: '127.0.0.1',
      headers: { host: LOOPBACK_HOST }, payload: { deviceId: paired.deviceId },
    });
    expect(revoked.statusCode).toBe(200);

    const denied = await app.inject({
      method: 'GET', url: '/probe', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}`, authorization: `Bearer ${paired.deviceToken}` },
    });
    expect(denied.statusCode).toBe(401);
  });

  it('rejects a wrong secret', async () => {
    const { app } = await makeApp();
    const begin = await app.inject({
      method: 'POST', url: '/api/v1/pair/begin', remoteAddress: '127.0.0.1',
      headers: { host: LOOPBACK_HOST }, payload: {},
    });
    const secret = secretFrom((begin.json() as { pairingUrl: string }).pairingUrl);
    const wrong = await app.inject({
      method: 'POST', url: '/api/v1/pair/complete', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}` },
      payload: { code: `${secret.slice(0, -1)}${secret.endsWith('A') ? 'B' : 'A'}`, deviceName: 'Tab' },
    });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json()).toMatchObject({ code: 'invalid_invitation' });
  });

  it('allows the tablet to revoke only itself', async () => {
    const { app, auth } = await makeApp();
    const begin = await app.inject({
      method: 'POST', url: '/api/v1/pair/begin', remoteAddress: '127.0.0.1',
      headers: { host: LOOPBACK_HOST }, payload: {},
    });
    const secret = secretFrom((begin.json() as { pairingUrl: string }).pairingUrl);
    const complete = await app.inject({
      method: 'POST', url: '/api/v1/pair/complete', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}` },
      payload: { secret, deviceName: 'Tab' },
    });
    const paired = complete.json() as { deviceId: string; deviceToken: string };
    expect(auth.listDevices()).toHaveLength(1);

    const other = await app.inject({
      method: 'POST', url: '/api/v1/pair/revoke', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}`, authorization: `Bearer ${paired.deviceToken}` },
      payload: { deviceId: 'dev_someone_else' },
    });
    expect(other.statusCode).toBe(403);

    const self = await app.inject({
      method: 'POST', url: '/api/v1/pair/revoke', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}`, authorization: `Bearer ${paired.deviceToken}` },
      payload: { deviceId: paired.deviceId },
    });
    expect(self.statusCode).toBe(200);
    expect(auth.listDevices()).toHaveLength(0);
  });

  it('returns 429 after five pairing attempts in a minute', async () => {
    const { app } = await makeApp();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await app.inject({
        method: 'POST', url: '/api/v1/pair/complete', remoteAddress: FAKE_LAN,
        headers: { host: LAN_HOST, origin: `http://${LAN_HOST}` },
        payload: { code: 'x'.repeat(22), deviceName: 'Tab' },
      });
      expect(response.statusCode).toBe(400);
    }
    const limited = await app.inject({
      method: 'POST', url: '/api/v1/pair/complete', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}` },
      payload: { code: 'x'.repeat(22), deviceName: 'Tab' },
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.json()).toMatchObject({ code: 'rate_limited' });
  });

  it('rejects unknown fields and non-loopback device listing', async () => {
    const { app } = await makeApp();
    const unknown = await app.inject({
      method: 'POST', url: '/api/v1/pair/begin', remoteAddress: '127.0.0.1',
      headers: { host: LOOPBACK_HOST }, payload: { unexpected: true },
    });
    expect(unknown.statusCode).toBe(400);

    const devices = await app.inject({
      method: 'GET', url: '/api/v1/pair/devices', remoteAddress: FAKE_LAN,
      headers: { host: LAN_HOST, origin: `http://${LAN_HOST}` },
    });
    expect(devices.statusCode).toBe(403);
    expect(devices.json()).toMatchObject({ code: 'loopback_only' });
  });
});
