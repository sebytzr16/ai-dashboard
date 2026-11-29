import type { ConversationResponse } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';

export function registerConversationRoutes(app: FastifyInstance): void {
  app.get('/api/v1/conversations/:id', (_request, reply): ConversationResponse => {
    reply.header('Cache-Control', 'no-store');
    return { messages: [], nextCursor: null, availability: 'capture_disabled' };
  });
}
