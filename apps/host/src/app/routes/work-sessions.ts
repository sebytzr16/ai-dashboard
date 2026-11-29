import type {
  CurrentWorkSessionResponse, EndWorkSessionRequest, StartWorkSessionRequest, StartWorkSessionResponse,
} from '@aidash/contracts';
import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import type { WorkSessionManager } from '../../privacy/WorkSessionManager.js';

interface StartBody {
  captureContent?: unknown;
  retainAnonymousAggregates?: unknown;
}

interface EndBody {
  workSessionId?: unknown;
  confirm?: unknown;
}

export interface WorkSessionRouteOptions {
  aggregateHistoryEnabled?: boolean;
  localOnly: onRequestHookHandler;
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === 'boolean';
}

export function registerWorkSessionRoutes(
  app: FastifyInstance,
  sessions: WorkSessionManager,
  startDemo: (options: StartWorkSessionRequest) => Promise<void>,
  publishBoundary: (closed?: { id: string; at: string }) => void,
  options: WorkSessionRouteOptions,
): void {
  if (!options?.localOnly) throw new Error('WorkSession routes require a local authorization hook');
  app.get('/api/v1/work-sessions/current', (): CurrentWorkSessionResponse => ({ workSession: sessions.current() }));

  app.post<{ Body: StartBody }>('/api/v1/work-sessions/start', { onRequest: options.localOnly }, async (request, reply) => {
    if (sessions.current()) return reply.code(409).send({ code: 'session_exists', message: 'A WorkSession already exists' });
    const body = request.body ?? {};
    if (!isOptionalBoolean(body.captureContent) || !isOptionalBoolean(body.retainAnonymousAggregates)) {
      return reply.code(400).send({ code: 'invalid_body', message: 'Start options must be booleans' });
    }
    if (body.retainAnonymousAggregates === true && !options.aggregateHistoryEnabled) {
      return reply.code(501).send({ code: 'unsupported', message: 'Anonymous aggregate retention is disabled' });
    }
    const start: StartWorkSessionRequest = {
      captureContent: body.captureContent === true,
      retainAnonymousAggregates: body.retainAnonymousAggregates === true,
    };
    try {
      await startDemo(start);
    } catch {
      return reply.code(500).send({ code: 'start_failed', message: 'Could not start the WorkSession' });
    }
    const started = sessions.current();
    if (!started) return reply.code(500).send({ code: 'start_failed', message: 'WorkSession was not created' });
    publishBoundary();
    return reply.code(201).send({ workSession: started } satisfies StartWorkSessionResponse);
  });

  app.post<{ Body: EndBody }>('/api/v1/work-sessions/end', async (request, reply) => {
    const current = sessions.current();
    if (!current) return reply.code(404).send({ code: 'no_session', message: 'No WorkSession is active' });
    const body = request.body;
    // The destructive confirmation is bound to the exact session shown in the dialog.
    if (body?.confirm !== 'DELETE' || typeof body.workSessionId !== 'string' || body.workSessionId !== current.id) {
      return reply.code(400).send({ code: 'invalid_confirmation', message: 'WorkSession confirmation is invalid' });
    }
    const confirmation: EndWorkSessionRequest = { workSessionId: current.id, confirm: 'DELETE' };
    try {
      const result = await sessions.end(confirmation);
      publishBoundary({ id: result.workSessionId, at: result.closedAt });
      return result;
    } catch {
      return reply.code(500).send({ code: 'cleanup_failed', message: 'WorkSession cleanup failed. Retry deletion.' });
    }
  });
}
