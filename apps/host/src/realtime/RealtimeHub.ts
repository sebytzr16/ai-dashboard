import { isClientMessage, SCHEMA_VERSION } from '@aidash/contracts';
import type { DashboardSnapshot, Id, ServerMessage, StreamCursor, Timestamp } from '@aidash/contracts';
import type { WebSocket } from 'ws';
import type { EventStore } from '../events/EventStore.js';

interface Peer {
  cursor: StreamCursor | null;
  lastAck: number | null;
  deadline: number;
}

export class RealtimeHub {
  private readonly peers = new Map<WebSocket, Peer>();
  private readonly flushTimer: NodeJS.Timeout;
  private readonly heartbeatTimer: NodeJS.Timeout;

  constructor(
    private readonly store: EventStore,
    private readonly snapshot: () => DashboardSnapshot,
    private readonly isClosing: () => boolean,
    private readonly heartbeatMs = 20_000,
    batchMs = 350,
  ) {
    this.flushTimer = setInterval(() => this.flush(), batchMs).unref();
    this.heartbeatTimer = setInterval(() => this.heartbeat(), heartbeatMs).unref();
  }

  /** Only admitted sockets are attached. Client hello must arrive before any server data. */
  attach(socket: WebSocket): void {
    if (this.peers.size >= 16) {
      socket.close(1013, 'Too many clients');
      return;
    }
    const peer: Peer = { cursor: null, lastAck: null, deadline: Date.now() + 5000 };
    this.peers.set(socket, peer);
    socket.once('close', () => this.peers.delete(socket));
    socket.once('error', () => socket.terminate());
    socket.on('message', (raw, binary) => {
      try {
        const message: unknown = binary ? null : JSON.parse(raw.toString());
        if (!isClientMessage(message)) throw new Error('Invalid stream message');
        if (peer.cursor) {
          if (message.type !== 'ack') throw new Error('Invalid acknowledgment');
          if (message.workSessionId !== peer.cursor.workSessionId) return;
          if (message.hostSequence > (peer.cursor.lastHostSequence ?? 0)) throw new Error('Invalid acknowledgment');
          peer.lastAck = Math.max(peer.lastAck ?? 0, message.hostSequence);
          return;
        }
        if (message.type !== 'hello') throw new Error('Expected hello');
        const current = this.snapshot();
        this.send(socket, {
          type: 'hello', schemaVersion: SCHEMA_VERSION, heartbeatMs: this.heartbeatMs,
          workSessionId: current.workSession?.id ?? null, throughHostSequence: current.throughHostSequence,
        });
        if (!this.isClosing() && (message.lastHostSequence !== null || message.workSessionId !== null)) {
          this.replay(socket, message);
        }
        this.sendSnapshot(socket, peer, current);
      } catch {
        this.send(socket, { type: 'error', code: 'invalid_message', message: 'Invalid stream message' });
        socket.close(1008);
      }
    });
  }

  /** Invalidate existing cursors on a boundary change and send the replacement state atomically. */
  reset(reason: 'session_closed' | 'session_started' | 'host_reset', closed?: { id: Id; at: Timestamp }): void {
    const snapshot = this.snapshot();
    for (const [socket, peer] of this.peers) {
      if (!peer.cursor) continue;
      if (closed) this.send(socket, { type: 'session.closed', workSessionId: closed.id, closedAt: closed.at });
      this.send(socket, { type: 'reset', reason, workSessionId: snapshot.workSession?.id ?? null });
      this.sendSnapshot(socket, peer, snapshot);
    }
  }

  close(): void {
    clearInterval(this.flushTimer);
    clearInterval(this.heartbeatTimer);
    for (const socket of this.peers.keys()) socket.terminate();
    this.peers.clear();
  }

  private replay(socket: WebSocket, cursor: StreamCursor): number | null {
    const result = this.store.since(cursor);
    if (result.kind === 'gap') {
      const { kind: _kind, ...gap } = result;
      this.send(socket, { type: 'gap', ...gap });
      return null;
    }
    const { events, workSessionId, throughHostSequence } = result;
    if (events.length) this.send(socket, { type: 'event.batch', events, workSessionId, throughHostSequence });
    return throughHostSequence;
  }

  private flush(): void {
    const closing = this.isClosing();
    for (const [socket, peer] of this.peers) {
      if (!peer.cursor) {
        if (Date.now() >= peer.deadline) socket.close(1008, 'Hello required');
        continue;
      }
      if (closing) continue;
      const next = this.replay(socket, peer.cursor);
      if (next === null) this.sendSnapshot(socket, peer, this.snapshot());
      else peer.cursor.lastHostSequence = next;
    }
  }

  private heartbeat(): void {
    for (const [socket, peer] of this.peers) {
      if (peer.cursor) this.send(socket, { type: 'heartbeat', sentAt: new Date().toISOString() });
    }
  }

  private sendSnapshot(socket: WebSocket, peer: Peer, snapshot: DashboardSnapshot): void {
    this.send(socket, { type: 'snapshot', snapshot });
    peer.cursor = { workSessionId: snapshot.workSession?.id ?? null, lastHostSequence: snapshot.throughHostSequence };
    peer.lastAck = null;
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState !== 1) return;
    if (socket.bufferedAmount > 1_048_576) socket.terminate();
    else socket.send(JSON.stringify(message));
  }
}
