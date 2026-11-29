import type {
  AdapterHealthPayload, Connection, DashboardSnapshot, Id, IntegrationDetectionView, IntegrationsResponse,
} from '@aidash/contracts';
import type { FastifyInstance, onRequestHookHandler } from 'fastify';
import { requireLoopback } from '../../auth/request.js';
import { DiscoveryService } from '../../discovery/DiscoveryService.js';

export interface IntegrationRouteDeps {
  localOnly?: onRequestHookHandler;
  /** Host-side discovery. Results are metadata only; absolute paths stay on the host. */
  detect?: (signal: AbortSignal) => Promise<readonly IntegrationDetectionView[]>;
  /** Enable/disable a detected integration without touching any tool configuration. */
  setEnabled?: (integrationId: Id, enabled: boolean, label?: string) => Connection | Promise<Connection>;
}

interface ParsedConnectRequest {
  integrationId: Id;
  enabled: boolean;
  label?: string;
}

const DETECTION_TTL_MS = 5_000;
const MAX_ID = 128;
const MAX_LABEL = 128;
const MAX_REFERENCE = 512;
const ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseConnectRequest(body: unknown): ParsedConnectRequest | null {
  if (!isRecord(body)) return null;
  const integrationId = body.integrationId;
  if (typeof integrationId !== 'string') return null;
  const trimmedId = integrationId.trim();
  if (trimmedId.length === 0 || trimmedId.length > MAX_ID || !ID_PATTERN.test(trimmedId)) return null;

  if (body.approved !== true) return null;
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') return null;
  const enabled = body.enabled === undefined ? true : body.enabled;

  let label: string | undefined;
  if (body.label !== undefined) {
    if (typeof body.label !== 'string') return null;
    const trimmedLabel = body.label.trim();
    if (trimmedLabel.length === 0 || trimmedLabel.length > MAX_LABEL || /[\u0000-\u001f]/.test(trimmedLabel)) return null;
    label = trimmedLabel;
  }

  if (body.setupReference !== undefined) {
    if (typeof body.setupReference !== 'string' || body.setupReference.length > MAX_REFERENCE) return null;
  }
  return { integrationId: trimmedId, enabled, ...(label ? { label } : {}) };
}

function connectionIdFor(integrationId: Id): Id {
  return `integration:${integrationId}`;
}

/** Authoritative per-integration enablement, applied to snapshot connections as well as route-made ones. */
interface IntegrationEnablement {
  enabled: boolean;
  connection: Connection | null;
}

export function registerIntegrationRoutes(
  app: FastifyInstance,
  snapshot: () => DashboardSnapshot,
  deps: IntegrationRouteDeps = {},
): void {
  const enablement = new Map<Id, IntegrationEnablement>();
  const discovery = new DiscoveryService();
  let cachedDetection: { at: number; entries: readonly IntegrationDetectionView[] } | null = null;

  const detect: (signal: AbortSignal) => Promise<readonly IntegrationDetectionView[]> = deps.detect ?? (async (signal: AbortSignal) => {
    const entries = await discovery.detectDetailed(signal);
    return entries.map((entry) => ({
      integrationId: entry.integrationId,
      found: entry.found,
      lastSeen: entry.lastSeen,
      ...(entry.reason ? { reason: entry.reason } : {}),
    }));
  });

  const setEnabled: (integrationId: Id, enabled: boolean, label?: string) => Connection | Promise<Connection> =
    deps.setEnabled ?? ((integrationId: Id, _enabled: boolean, label?: string): Connection => ({
      id: connectionIdFor(integrationId),
      integrationId,
      label: label ?? integrationId,
      health: { status: 'degraded', lastEventAt: null, reason: 'Adapter startup requires host wiring' },
    }));

  async function detectEntries(): Promise<{ entries: readonly IntegrationDetectionView[]; discovery: IntegrationsResponse['discovery'] }> {
    if (cachedDetection && Date.now() - cachedDetection.at < DETECTION_TTL_MS) {
      return { entries: cachedDetection.entries, discovery: 'ok' };
    }
    try {
      const entries = await detect(new AbortController().signal);
      cachedDetection = { at: Date.now(), entries };
      return { entries, discovery: 'ok' };
    } catch {
      return { entries: [], discovery: 'degraded' };
    }
  }

  function isDisabled(integrationId: Id): boolean {
    return enablement.get(integrationId)?.enabled === false;
  }

  function snapshotConnection(integrationId: Id, view: DashboardSnapshot): Connection | null {
    for (let index = view.connections.length - 1; index >= 0; index -= 1) {
      const connection = view.connections[index];
      if (connection?.integrationId === integrationId) return connection;
    }
    return null;
  }

  function knownConnection(integrationId: Id, view: DashboardSnapshot): Connection | null {
    return snapshotConnection(integrationId, view) ?? enablement.get(integrationId)?.connection ?? null;
  }

  function disabledConnection(integrationId: Id, existing: Connection | null, label?: string): Connection {
    return {
      id: existing?.id ?? connectionIdFor(integrationId),
      integrationId,
      label: label ?? existing?.label ?? integrationId,
      health: {
        status: 'disconnected',
        lastEventAt: existing?.health.lastEventAt ?? null,
        reason: 'Integration disabled locally',
      },
    };
  }

  function healthFor(integrationId: Id, view: DashboardSnapshot): AdapterHealthPayload {
    const state = enablement.get(integrationId);
    if (state?.enabled === false) {
      return {
        status: 'disconnected',
        lastEventAt: state.connection?.health.lastEventAt ?? snapshotConnection(integrationId, view)?.health.lastEventAt ?? null,
        reason: 'Integration disabled locally',
      };
    }
    const connected = snapshotConnection(integrationId, view);
    if (connected) return connected.health;
    if (state?.connection) return state.connection.health;
    return { status: 'disconnected', lastEventAt: null, reason: 'Integration detected but not enabled' };
  }

  function visibleConnections(view: DashboardSnapshot): Connection[] {
    const connections = new Map<Id, Connection>();
    for (const connection of view.connections) {
      if (!isDisabled(connection.integrationId)) connections.set(connection.id, connection);
    }
    for (const [integrationId, state] of enablement) {
      if (!state.enabled || !state.connection) continue;
      if (isDisabled(integrationId)) continue;
      if (!connections.has(state.connection.id)) connections.set(state.connection.id, state.connection);
    }
    return [...connections.values()];
  }

  app.get('/api/v1/integrations', async (): Promise<IntegrationsResponse> => {
    const view = snapshot();
    const detection = await detectEntries();
    const health: Record<Id, AdapterHealthPayload> = {};
    for (const entry of detection.entries) health[entry.integrationId] = healthFor(entry.integrationId, view);
    return {
      integrations: view.integrations,
      connections: visibleConnections(view),
      detected: detection.entries,
      health,
      discovery: detection.discovery,
    };
  });

  app.post('/api/v1/integrations/connect', { onRequest: deps.localOnly ?? requireLoopback }, async (request, reply) => {
    const parsed = parseConnectRequest(request.body);
    if (!parsed) return reply.code(400).send({ code: 'invalid_request', message: 'Integration request is invalid' });

    const detection = await detectEntries();
    if (detection.discovery !== 'ok') {
      return reply.code(503).send({ code: 'discovery_unavailable', message: 'Integration discovery is unavailable' });
    }
    const entry = detection.entries.find((candidate) => candidate.integrationId === parsed.integrationId);
    if (!entry || !entry.found) {
      return reply.code(404).send({ code: 'integration_not_detected', message: 'Integration was not detected on this machine' });
    }

    const existing = knownConnection(parsed.integrationId, snapshot());
    if (!parsed.enabled) {
      const disabled = disabledConnection(parsed.integrationId, existing, parsed.label);
      enablement.set(parsed.integrationId, { enabled: false, connection: null });
      return reply.code(200).send({ connection: disabled });
    }

    const state = enablement.get(parsed.integrationId);
    if (state?.enabled === true && state.connection) {
      return reply.code(200).send({ connection: state.connection });
    }
    try {
      const connection = await setEnabled(parsed.integrationId, true, parsed.label);
      const normalized: Connection = {
        id: connection.id,
        integrationId: connection.integrationId,
        label: connection.label,
        health: connection.health,
        ...(connection.projectId ? { projectId: connection.projectId } : {}),
      };
      enablement.set(parsed.integrationId, { enabled: true, connection: normalized });
      return reply.code(200).send({ connection: normalized });
    } catch {
      return reply.code(500).send({ code: 'connection_failed', message: 'Integration could not be enabled' });
    }
  });
}
