import { STREAM_PATH } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import type { RealtimeHub } from '../../realtime/RealtimeHub.js';

export function registerStreamRoutes(app: FastifyInstance, hub: RealtimeHub): void {
  app.get(STREAM_PATH, { websocket: true }, (socket) => hub.attach(socket));
}
