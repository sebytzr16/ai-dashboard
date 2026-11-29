import { STREAM_PATH } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import type { AuthService } from '../../auth/AuthService.js';
import type { RealtimeHub } from '../../realtime/RealtimeHub.js';

export function registerStreamRoutes(app: FastifyInstance, hub: RealtimeHub, auth: AuthService): void {
  app.get(STREAM_PATH, { websocket: true }, (socket, request) => {
    // Credential state can change between the HTTP hook and socket attachment.
    const context = auth.authorizeUpgrade(request);
    if (!context) {
      socket.close(1008, 'Request not authorized');
      return;
    }
    hub.attach(socket, context.deviceId);
  });
}
