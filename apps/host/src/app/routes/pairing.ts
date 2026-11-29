import type { FastifyInstance, FastifyReply } from 'fastify';
import type { PairBeginRequest, PairCompleteRequest } from '@aidash/contracts';
import { AuthService } from '../../auth/AuthService.js';
import type { PairedDeviceSummary } from '../../auth/AuthService.js';
import { AuthError } from '../../auth/errors.js';
import { normalizeRemoteAddress, isLoopbackAddress } from '../../auth/request.js';

export interface PairingRouteOptions {
  /** Shared with W1 so tokens issued here are accepted by the global gate. */
  auth?: AuthService;
}

export interface PairDevicesResponse {
  devices: PairedDeviceSummary[];
}

const BEGIN_KEYS = ['label'] as const;
const COMPLETE_KEYS = ['code', 'secret', 'deviceName'] as const;
const REVOKE_KEYS = ['deviceId'] as const;

class BadRequest extends AuthError {
  constructor(message: string) {
    super('invalid_request', 400, message);
  }
}

function bodyObject(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new BadRequest('Request body must be a JSON object');
  }
  return value as Record<string, unknown>;
}

function rejectUnknownKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) {
      throw new BadRequest(`Unknown field "${key.length > 64 ? `${key.slice(0, 64)}...` : key}"`);
    }
  }
}

function deny(reply: FastifyReply, status: 401 | 403 | 429): FastifyReply {
  if (status === 429) return reply.code(429).send({ code: 'rate_limited', message: 'Too many failed attempts' });
  if (status === 401) return reply.code(401).send({ code: 'unauthorized', message: 'Authentication required' });
  return reply.code(403).send({ code: 'forbidden', message: 'Request not authorized' });
}

function fail(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof AuthError) {
    return reply.code(error.statusCode).send({ code: error.code, message: error.message });
  }
  throw error;
}

export function registerPairingRoutes(app: FastifyInstance, options: PairingRouteOptions = {}): void {
  let auth = options.auth;
  const getAuth = (): AuthService => {
    auth ??= new AuthService();
    return auth;
  };

  app.post('/api/v1/pair/begin', { bodyLimit: 2_048 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    // Beginning an invitation reveals the host's LAN address and creates a
    // credential; only the machine's own loopback session may do it.
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      return reply.code(403).send({ code: 'loopback_only', message: 'Pairing may only be started from the host' });
    }
    const admission = getAuth().admit(request);
    if (!admission.ok) return deny(reply, admission.status);
    if (admission.context.transport !== 'loopback') {
      return reply.code(403).send({ code: 'loopback_only', message: 'Pairing may only be started from the host' });
    }
    try {
      const body = bodyObject(request.body);
      rejectUnknownKeys(body, BEGIN_KEYS);
      if (body.label !== undefined && typeof body.label !== 'string') throw new BadRequest('label must be a string');
      const beginRequest: PairBeginRequest = body.label === undefined ? {} : { label: body.label };
      const result = await getAuth().begin(beginRequest, normalizeRemoteAddress(request.socket.remoteAddress));
      return reply.send(result);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/v1/pair/complete', { bodyLimit: 2_048 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const pairing = getAuth();
    // Not paired yet: validate Host/Origin only (CSRF and rebinding defense),
    // then rate-limit by source address inside the service.
    if (!pairing.checkRequestOrigin(request)) {
      return reply.code(403).send({ code: 'forbidden', message: 'Request not authorized' });
    }
    const address = normalizeRemoteAddress(request.socket.remoteAddress);
    let completeRequest: PairCompleteRequest | undefined;
    try {
      const body = bodyObject(request.body);
      rejectUnknownKeys(body, COMPLETE_KEYS);
      const code = body.code ?? body.secret;
      if (body.code !== undefined && body.secret !== undefined && body.code !== body.secret) {
        throw new BadRequest('code and secret disagree');
      }
      if (typeof code !== 'string') throw new BadRequest('code is required');
      if (typeof body.deviceName !== 'string') throw new BadRequest('deviceName is required');
      completeRequest = { code, deviceName: body.deviceName };
    } catch (error) {
      // Malformed pairing attempts still count toward the per-address limit.
      if (error instanceof AuthError) {
        if (!pairing.consumePairingAttempt(address)) {
          return reply.code(429).send({ code: 'rate_limited', message: 'Too many pairing attempts; try again later' });
        }
      }
      return fail(reply, error);
    }
    if (completeRequest === undefined) {
      return reply.code(400).send({ code: 'invalid_request', message: 'Pairing request is invalid' });
    }
    try {
      const result = await pairing.complete(completeRequest, address);
      return reply.send(result);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.post('/api/v1/pair/revoke', { bodyLimit: 2_048 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const pairing = getAuth();
    const admission = pairing.admit(request);
    if (!admission.ok) return deny(reply, admission.status);
    try {
      const body = bodyObject(request.body);
      rejectUnknownKeys(body, REVOKE_KEYS);
      if (typeof body.deviceId !== 'string') throw new BadRequest('deviceId is required');
      // A paired tablet may revoke itself; only the loopback operator may revoke another device.
      if (admission.context.role === 'device' && admission.context.deviceId !== body.deviceId) {
        return reply.code(403).send({ code: 'forbidden', message: 'A device may only revoke itself' });
      }
      const result = await pairing.revoke({ deviceId: body.deviceId });
      return reply.send(result);
    } catch (error) {
      return fail(reply, error);
    }
  });

  app.get('/api/v1/pair/devices', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      return reply.code(403).send({ code: 'loopback_only', message: 'Device list is only available on the host' });
    }
    const pairing = getAuth();
    const admission = pairing.admit(request);
    if (!admission.ok) return deny(reply, admission.status);
    if (admission.context.transport !== 'loopback') {
      return reply.code(403).send({ code: 'loopback_only', message: 'Device list is only available on the host' });
    }
    const response: PairDevicesResponse = { devices: pairing.listDevices() };
    return reply.send(response);
  });
}
