import type { FastifyInstance } from 'fastify';

export function registerPairingRoutes(app: FastifyInstance): void {
  for (const action of ['begin', 'complete', 'revoke']) {
    app.post(`/api/v1/pair/${action}`, (_request, reply) =>
      reply.code(501).send({ code: 'unsupported', message: 'Device pairing is not available yet' }));
  }
}
