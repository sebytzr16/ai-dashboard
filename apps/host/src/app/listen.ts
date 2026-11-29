import { once } from 'node:events';
import { createServer } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { DEFAULT_BIND_ADDRESS } from './config.js';

export async function listenHost(app: FastifyInstance, port: number, lanAddress: string | null): Promise<{
  address: string;
  close: () => Promise<void>;
}> {
  // Fastify owns the loopback listener. The optional LAN listener dispatches to
  // the same HTTP and upgrade handlers, preserving the direct socket address.
  const lan = lanAddress === null ? null : createServer(
    (request, reply) => app.server.emit('request', request, reply),
  );
  lan?.on('upgrade', (request, socket, head) => app.server.emit('upgrade', request, socket, head));
  const address = await app.listen({ host: DEFAULT_BIND_ADDRESS, port });
  if (lan && lanAddress !== null) {
    const listening = once(lan, 'listening');
    lan.listen({ host: lanAddress, port: Number(new URL(address).port) });
    await listening;
  }
  return {
    address,
    async close() {
      const closeLan = lan?.listening ? new Promise<void>((resolve, reject) => {
        lan.close((error) => error ? reject(error) : resolve());
      }) : undefined;
      await Promise.all([closeLan, app.close()]);
    },
  };
}
