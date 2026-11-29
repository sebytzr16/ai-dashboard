import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { EventStore } from '../../src/events/EventStore.js';
import { RealtimeHub } from '../../src/realtime/RealtimeHub.js';

class TestSocket extends EventEmitter {
  readonly close = vi.fn();
  readonly terminate = vi.fn();
}

let hub: RealtimeHub;
afterEach(() => hub?.close());

function createHub(): RealtimeHub {
  return new RealtimeHub(new EventStore(), vi.fn(), () => false);
}

function attachDevice(deviceId: string): TestSocket {
  const socket = new TestSocket();
  hub.attach(socket as unknown as WebSocket, { role: 'device', transport: 'lan-http', deviceId });
  return socket;
}

it('caps each device at two streams and releases the quota when one closes', () => {
  hub = createHub();
  const first = attachDevice('tablet');
  expect(first.close).not.toHaveBeenCalled();
  expect(attachDevice('tablet').close).not.toHaveBeenCalled();
  expect(attachDevice('tablet').close).toHaveBeenCalledWith(1013, 'Too many clients');
  expect(attachDevice('phone').close).not.toHaveBeenCalled();
  first.emit('close');
  expect(attachDevice('tablet').close).not.toHaveBeenCalled();
});

it('reserves capacity for the local dashboard when paired devices fill their share', () => {
  hub = createHub();
  for (let device = 0; device < 15; device += 1) {
    expect(attachDevice(`device-${device}`).close).not.toHaveBeenCalled();
  }
  expect(attachDevice('extra-device').close).toHaveBeenCalledWith(1013, 'Too many clients');
  const local = new TestSocket();
  hub.attach(local as unknown as WebSocket, { role: 'local', transport: 'loopback' });
  expect(local.close).not.toHaveBeenCalled();
});
