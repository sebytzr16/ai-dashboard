import type { DashboardSnapshot, Id } from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import type { ContentStore } from '../../privacy/ContentStore.js';
import type { WorkSessionManager } from '../../privacy/WorkSessionManager.js';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const PAGE_SIZE = 100;
const MAX_PAGES_PER_RUNTIME = 6;

/**
 * Local response contract for GET /api/v1/agents/:id/conversation.
 * The integrator moves this shape into packages/contracts.
 */
export interface ConversationRouteEntry {
  id: Id;
  role: 'prompt' | 'response';
  at: string;
  text: string | null;
  truncated: boolean;
  state: 'complete' | 'partial' | 'redacted' | 'unavailable';
}

export interface ConversationRouteResponse {
  agentId: Id;
  captureEnabled: boolean;
  entries: ConversationRouteEntry[];
}

export interface ConversationRouteDeps {
  /** Bounded in-memory content buffer owned by the host privacy layer. */
  content: ContentStore;
  /** Active WorkSession boundary; content reads are scoped to it. */
  sessions: WorkSessionManager;
  /** Current projection snapshot used to resolve the agent and its runtime sessions. */
  snapshot: () => DashboardSnapshot;
}

function readLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, parsed);
}

/**
 * Reads only the current WorkSession. ContentStore rejects writes/reads outside the
 * active boundary, and every page is re-checked before it is merged.
 */
function readEntries(
  content: ContentStore,
  workSessionId: Id,
  runtimeSessionIds: readonly Id[],
  limit: number,
): ConversationRouteEntry[] {
  const byId = new Map<Id, ConversationRouteEntry>();
  for (const runtimeSessionId of runtimeSessionIds.slice(0, 32)) {
    let cursor: string | null = null;
    for (let page = 0; page < MAX_PAGES_PER_RUNTIME; page += 1) {
      const result = content.page(workSessionId, runtimeSessionId, cursor, PAGE_SIZE);
      if (result.availability !== 'available') break;
      for (const message of result.messages) {
        if (message.text === null && message.state === 'unavailable') {
          byId.set(message.id, {
            id: message.id,
            role: message.kind,
            at: message.observedAt,
            text: null,
            truncated: false,
            state: message.state,
          });
          continue;
        }
        byId.set(message.id, {
          id: message.id,
          role: message.kind,
          at: message.observedAt,
          text: message.text,
          truncated: message.state === 'partial',
          state: message.state,
        });
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
  }
  return [...byId.values()]
    .sort((left, right) => left.at.localeCompare(right.at) || left.id.localeCompare(right.id))
    .slice(-limit);
}

export function registerConversationRoutes(app: FastifyInstance, deps: ConversationRouteDeps): void {
  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/api/v1/agents/:id/conversation',
    (request, reply): ConversationRouteResponse | { code: string; message: string } => {
      reply.header('Cache-Control', 'no-store');
      const agentId = request.params.id;
      const limit = readLimit(request.query.limit);

      const workSession = deps.sessions.current();
      const snapshot = deps.snapshot();
      const agent = snapshot.agents.find((candidate) => candidate.id === agentId);
      if (!workSession || !agent || agent.workSessionId !== workSession.id) {
        reply.code(404);
        return { code: 'not_found', message: 'Agent not found in the active WorkSession' };
      }

      const captureEnabled = workSession.status === 'active' &&
        workSession.captureContent &&
        deps.sessions.accepts(workSession.id);
      if (!captureEnabled) {
        return { agentId: agent.id, captureEnabled: false, entries: [] };
      }

      return {
        agentId: agent.id,
        captureEnabled: true,
        entries: readEntries(deps.content, workSession.id, agent.runtimeSessionIds, limit),
      };
    },
  );
}
