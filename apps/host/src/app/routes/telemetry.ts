import { isHostSequence, PANEL_TARGET_KINDS } from '@aidash/contracts';
import type { DashboardSnapshot, MetricRollup, MetricSample, MetricsResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import type { EventStore } from '../../events/EventStore.js';

const DEFAULT_SAMPLE_LIMIT = 120;
const MAX_SAMPLE_LIMIT = 512;

function parseScope(scope: string): { kind: string; id: string } | null {
  const separator = scope.indexOf(':');
  if (separator <= 0 || separator === scope.length - 1) return null;
  const kind = scope.slice(0, separator);
  const id = scope.slice(separator + 1);
  if (kind !== 'workSession' && !(PANEL_TARGET_KINDS as readonly string[]).includes(kind)) return null;
  if (id.length === 0 || id.length > 256) return null;
  return { kind, id };
}

export function registerTelemetryRoutes(app: FastifyInstance, store: EventStore, snapshot: () => DashboardSnapshot): void {
  app.get<{ Querystring: { cursor?: string; workSessionId?: string; limit?: string } }>('/api/v1/events', (request, reply) => {
    const { cursor, workSessionId, limit } = request.query;
    const lastHostSequence = cursor === undefined ? null : Number(cursor);
    const pageSize = limit === undefined ? 100 : Number(limit);
    if ((cursor !== undefined && (!/^\d+$/.test(cursor) || !isHostSequence(lastHostSequence))) ||
        (cursor !== undefined && !workSessionId) ||
        (workSessionId !== undefined && (workSessionId.length === 0 || workSessionId.length > 256)) ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 256) {
      return reply.code(400).send({ code: 'invalid_cursor', message: 'Invalid event cursor or limit' });
    }
    const current = snapshot().workSession;
    if (current?.status === 'closing') {
      return reply.code(409).send({ code: 'session_closing', message: 'WorkSession cleanup in progress' });
    }
    return store.since({ workSessionId: workSessionId ?? current?.id ?? null, lastHostSequence }, pageSize);
  });

  app.get<{ Querystring: { scope?: string; since?: string; limit?: string } }>('/api/v1/metrics', (request, reply) => {
    const { scope, since, limit } = request.query;
    const parsedScope = scope === undefined ? null : parseScope(scope);
    if (scope !== undefined && !parsedScope) {
      return reply.code(400).send({ code: 'invalid_scope', message: 'Invalid metric scope' });
    }
    let sinceMs: number | null = null;
    if (since !== undefined) {
      sinceMs = Date.parse(since);
      if (!Number.isFinite(sinceMs)) {
        return reply.code(400).send({ code: 'invalid_since', message: 'Invalid metric timestamp' });
      }
    }
    const pageSize = limit === undefined ? DEFAULT_SAMPLE_LIMIT : Number(limit);
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_SAMPLE_LIMIT) {
      return reply.code(400).send({ code: 'invalid_limit', message: 'Invalid metric limit' });
    }

    const { rollups, samples } = snapshot();
    const filteredRollups: MetricRollup[] = parsedScope
      ? rollups.filter((rollup) => rollup.scope.kind === parsedScope.kind && rollup.scope.id === parsedScope.id)
      : [...rollups];
    let filteredSamples: MetricSample[] = parsedScope
      ? samples.filter((sample) => sample.scope.kind === parsedScope.kind && sample.scope.id === parsedScope.id)
      : [...samples];
    if (sinceMs !== null) {
      filteredSamples = filteredSamples.filter((sample) => {
        const end = Date.parse(sample.periodEnd);
        return Number.isFinite(end) && end >= sinceMs;
      });
    }
    return {
      rollups: filteredRollups,
      samples: filteredSamples.slice(-pageSize),
    } satisfies MetricsResponse;
  });
}
