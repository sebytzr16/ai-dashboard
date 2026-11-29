import type { CurrentWorkSessionResponse, EndWorkSessionRequest, StartWorkSessionRequest } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import type { WorkSessionManager } from '../../privacy/WorkSessionManager.js';

export function registerWorkSessionRoutes(
  app: FastifyInstance,
  sessions: WorkSessionManager,
  startDemo: () => Promise<void>,
  publishBoundary: (closed?: { id: string; at: string }) => void,
): void {
  app.get('/api/v1/work-sessions/current', (): CurrentWorkSessionResponse => ({ workSession: sessions.current() }));
  app.post<{ Body: StartWorkSessionRequest }>('/api/v1/work-sessions/start', async (request, reply) => {
    if (sessions.current()) return reply.code(409).send({ code: 'session_exists', message: 'A WorkSession already exists' });
    if (request.body?.captureContent || request.body?.retainAnonymousAggregates) {
      return reply.code(501).send({ code: 'unsupported', message: 'Capture and retention are disabled' });
    }
    await startDemo();
    publishBoundary();
    return reply.code(201).send({ workSession: sessions.current() });
  });
  app.post<{ Body: EndWorkSessionRequest }>('/api/v1/work-sessions/end', async (request, reply) => {
    const confirmation = request.body;
    if (confirmation?.confirm !== 'delete-and-reset' || confirmation.workSessionId !== sessions.current()?.id) {
      return reply.code(400).send({ code: 'invalid_confirmation', message: 'Confirm deletion for the current WorkSession' });
    }
    try {
      const result = await sessions.end(confirmation);
      publishBoundary({ id: result.workSessionId, at: result.closedAt });
      return result;
    } catch {
      return reply.code(500).send({ code: 'cleanup_failed', message: 'WorkSession cleanup failed. Retry deletion.' });
    }
  });
}
