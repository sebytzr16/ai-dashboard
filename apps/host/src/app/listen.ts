import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_BIND_ADDRESS } from './config.js';

export function createHostListeners(app: FastifyInstance, lanAddress: string | null) {
  // Fastify owns the loopback listener. The optional LAN listener dispatches to
  // the same HTTP and upgrade handlers, preserving the direct socket address.
  const lan = lanAddress === null ? null : createServer(
    (request, reply) => app.server.emit('request', request, reply),
  );
  lan?.on('upgrade', (request, socket, head) => app.server.emit('upgrade', request, socket, head));

  const sockets = new Set<Socket>();
  let closing = false;
  let lanListening: Promise<unknown> | undefined;
  function track(socket: Socket): void {
    if (closing) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  }
  app.server.on('connection', track);
  lan?.on('connection', track);

  return {
    async listen(port: number): Promise<string> {
      const address = await app.listen({ host: DEFAULT_BIND_ADDRESS, port });
      if (closing) throw new Error('The host is closing');
      if (lan && lanAddress !== null) {
        lanListening = once(lan, 'listening');
        lan.listen({ host: lanAddress, port: Number(new URL(address).port) });
        await lanListening;
      }
      return address;
    },
    async close() {
      closing = true;
      // An HTTP upgrade can leave a raw TCP socket outside both the HTTP
      // connection pool and the WebSocket server's list of admitted clients.
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await lanListening?.catch(() => undefined);
      if (lan?.listening) {
        await new Promise<void>((resolve, reject) => {
          lan.close((error) => error ? reject(error) : resolve());
        });
      }
    },
  };
}
