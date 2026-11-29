import { isHostSequence } from '@aidash/contracts';
import type { DashboardSnapshot, MetricsResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import type { EventStore } from '../../events/EventStore.js';

export function registerTelemetryRoutes(app: FastifyInstance, store: EventStore, snapshot: () => DashboardSnapshot): void {
  app.get<{ Querystring: { cursor?: string; workSessionId?: string; limit?: string } }>('/api/v1/events', (request, reply) => {
    const { cursor, workSessionId, limit } = request.query;
    const lastHostSequence = cursor === undefined ? null : Number(cursor);
    const pageSize = limit === undefined ? 100 : Number(limit);
    if ((cursor !== undefined && (!/^\d+$/.test(cursor) || !isHostSequence(lastHostSequence))) ||
        (cursor !== undefined && !workSessionId) ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 256) {
      return reply.code(400).send({ code: 'invalid_cursor', message: 'Invalid event cursor or limit' });
    }
    const current = snapshot().workSession;
    if (current?.status === 'closing') {
      return reply.code(409).send({ code: 'session_closing', message: 'WorkSession cleanup in progress' });
    }
    return store.since({ workSessionId: workSessionId ?? current?.id ?? null, lastHostSequence }, pageSize);
  });

  app.get('/api/v1/metrics', (): MetricsResponse => {
    const { rollups, samples } = snapshot();
    return { rollups, samples };
  });
}
