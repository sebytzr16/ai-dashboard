import { STREAM_PATH } from '@aidash/contracts';
import type { ClientMessage, ServerMessage } from '@aidash/contracts';
import { useDashboard } from '../store';

const BASE_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 15_000;

/** One connection per app instance. Resume from the last state applied to memory. */
export function startStream(): () => void {
  let socket: WebSocket | undefined;
  let retry: number | undefined;
  let watchdog: number | undefined;
  let attempts = 0;
  let stopped = false;

  function connect(): void {
    const address = new URL(STREAM_PATH, window.location.href);
    address.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const client = new WebSocket(address);
    socket = client;
    const send = (message: ClientMessage) => client.send(JSON.stringify(message));
    const armWatchdog = () => {
      window.clearTimeout(watchdog);
      watchdog = window.setTimeout(() => client.close(), 60_000);
    };
    armWatchdog();

    client.addEventListener('open', () => {
      send({ type: 'hello', ...useDashboard.getState().cursor });
    });

    client.addEventListener('message', (event: MessageEvent<string>) => {
      try {
        armWatchdog();
        const message = JSON.parse(event.data) as ServerMessage;
        const state = useDashboard.getState();
        switch (message.type) {
          case 'snapshot':
            state.applySnapshot(message.snapshot);
            state.setConnection('connected');
            attempts = 0;
            break;
          case 'event.batch':
            state.applyBatch(message.events, { workSessionId: message.workSessionId, lastHostSequence: message.throughHostSequence });
            break;
          case 'metric.batch':
            state.applyMetrics(message.samples, message.workSessionId);
            return;
          case 'gap':
            state.reset(true);
            return;
          case 'reset':
          case 'session.closed':
            state.reset();
            return;
          case 'adapter.health':
          case 'alert':
          case 'heartbeat':
          case 'hello':
            return;
          case 'error':
            client.close(1000);
            return;
        }
        const cursor = useDashboard.getState().cursor;
        if (cursor.lastHostSequence !== null) {
          send({ type: 'ack', workSessionId: cursor.workSessionId, hostSequence: cursor.lastHostSequence });
        }
      } catch {
        client.close(1000);
      }
    });

    client.addEventListener('close', () => {
      window.clearTimeout(watchdog);
      if (stopped) return;
      useDashboard.getState().setConnection('reconnecting');
      const ceiling = Math.min(MAX_RECONNECT_MS, BASE_RECONNECT_MS * 2 ** Math.min(attempts++, 8));
      retry = window.setTimeout(connect, ceiling * (.5 + Math.random() * .5));
    });
  }

  connect();
  return () => {
    stopped = true;
    window.clearTimeout(retry);
    window.clearTimeout(watchdog);
    socket?.close();
    useDashboard.getState().setConnection('disconnected');
  };
}
