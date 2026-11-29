import type { ConversationResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import { admittedTransport } from '../../auth/AuthService.js';
import { LOOPBACK_CONTENT_REASON } from '../../privacy/ContentStore.js';
import type { ContentStore } from '../../privacy/ContentStore.js';
import type { WorkSessionManager } from '../../privacy/WorkSessionManager.js';

export function registerConversationRoutes(
  app: FastifyInstance,
  content?: ContentStore,
  sessions?: WorkSessionManager,
  acceptsRuntimeSession?: (runtimeSessionId: string) => boolean,
): void {
  app.get<{ Params: { id: string }; Querystring: { cursor?: string; limit?: string } }>(
    '/api/v1/conversations/:id',
    (request, reply): ConversationResponse => {
      reply.header('Cache-Control', 'no-store');
      const { id } = request.params;
      const { cursor, limit } = request.query;
      if (id.length === 0 || id.length > 256) {
        reply.code(400);
        return { messages: [], nextCursor: null, availability: 'unsupported' };
      }
      if (cursor !== undefined && (cursor.length === 0 || cursor.length > 64)) {
        reply.code(400);
        return { messages: [], nextCursor: null, availability: 'unsupported' };
      }
      const pageSize = limit === undefined ? 50 : Number(limit);
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
        reply.code(400);
        return { messages: [], nextCursor: null, availability: 'unsupported' };
      }
      if (admittedTransport(request) !== 'loopback') {
        return { messages: [], nextCursor: null, availability: 'unsupported', reason: LOOPBACK_CONTENT_REASON };
      }
      const current = sessions?.current() ?? null;
      if (!content || !current) {
        return { messages: [], nextCursor: null, availability: 'unsupported' };
      }
      if (acceptsRuntimeSession && !acceptsRuntimeSession(id)) {
        return { messages: [], nextCursor: null, availability: 'unsupported' };
      }
      // Content reads are scoped to the active WorkSession; the store re-checks consent on read.
      return content.page(current.id, id, cursor ?? null, pageSize);
    },
  );
}
