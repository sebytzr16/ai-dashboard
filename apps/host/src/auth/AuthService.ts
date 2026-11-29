import type { FastifyRequest } from 'fastify';
import type { PairBeginRequest, PairBeginResponse, PairCompleteRequest, PairCompleteResponse, PairRevokeRequest, PairRevokeResponse } from '@aidash/contracts';

export interface AuthContext {
  role: 'local' | 'device';
  transport: 'loopback' | 'lan-http' | 'lan-tls';
  deviceId?: string;
}

/** Owns pairing credentials, device identities, and request admission for HTTP and WS. */
export class AuthService {
  constructor(private readonly allowedOrigins: readonly string[]) {}

  checkOrigin(origin: string | undefined): boolean {
    return origin !== undefined && this.allowedOrigins.includes(origin);
  }

  /** Foundation admission uses the direct socket and loopback Host, with an exact Origin check for browser writes and WS. */
  authorize(request: FastifyRequest): AuthContext | null {
    const ip = request.socket.remoteAddress;
    const local = ip === '127.0.0.1' || ip === '::ffff:127.0.0.1' || ip === '::1';
    if (!local || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(request.headers.host ?? '')) return null;
    const origin = request.headers.origin;
    const needsOrigin = request.headers.upgrade === 'websocket' || !['GET', 'HEAD'].includes(request.method);
    if ((needsOrigin || origin !== undefined) && !this.checkOrigin(origin)) return null;
    return { role: 'local', transport: 'loopback' };
  }

  /** Local operator only. Issue a cryptographically random, short-lived one-time invitation. */
  begin(_request: PairBeginRequest): Promise<PairBeginResponse> { throw new Error('not implemented'); }

  /** Rate-limit per IP and globally. Consume the invitation atomically before issuing the device token. */
  complete(_request: PairCompleteRequest, _remoteAddress: string): Promise<PairCompleteResponse> {
    throw new Error('not implemented');
  }

  /** Delete the digest and invalidate active sockets and session-scoped grants. */
  revoke(_request: PairRevokeRequest): Promise<PairRevokeResponse> { throw new Error('not implemented'); }

  /** Persist only SHA-256 digests and use timingSafeEqual on equal-length digest buffers. */
  verifyToken(_token: string): AuthContext | null { return null; }
}
