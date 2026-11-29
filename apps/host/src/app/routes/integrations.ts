import type {
  AdapterHealthPayload, Connection, DashboardSnapshot, Id, IntegrationsResponse, Timestamp,
} from '@aidash/contracts';
import type { FastifyInstance } from 'fastify';
import { DiscoveryService } from '../../discovery/DiscoveryService.js';

export interface IntegrationDetectionView {
  integrationId: Id;
  found: boolean;
  lastSeen: Timestamp | null;
  reason?: string;
}

export interface IntegrationRouteDeps {
  /** Host-side discovery. Results are metadata only; absolute paths stay on the host. */
  detect?: (signal: AbortSignal) => Promise<readonly IntegrationDetectionView[]>;
  /** Enable/disable a detected integration without touching any tool configuration. */
  setEnabled?: (integrationId: Id, enabled: boolean, label?: string) => Connection | Promise<Connection>;
}

export interface IntegrationsView extends IntegrationsResponse {
  detected: readonly IntegrationDetectionView[];
  health: Readonly<Record<Id, AdapterHealthPayload>>;
  discovery: 'ok' | 'degraded' | 'unsupported';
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

export function registerIntegrationRoutes(
  app: FastifyInstance,
  snapshot: () => DashboardSnapshot,
  deps: IntegrationRouteDeps = {},
): void {
  const enabled = new Map<Id, Connection>();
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

  async function detectEntries(): Promise<{ entries: readonly IntegrationDetectionView[]; discovery: IntegrationsView['discovery'] }> {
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

  function healthFor(integrationId: Id, view: DashboardSnapshot): AdapterHealthPayload {
    for (let index = view.connections.length - 1; index >= 0; index -= 1) {
      const connection = view.connections[index];
      if (connection?.integrationId === integrationId) return connection.health;
    }
    const local = enabled.get(integrationId);
    if (local) return local.health;
    return { status: 'disconnected', lastEventAt: null, reason: 'Integration detected but not enabled' };
  }

  app.get('/api/v1/integrations', async (): Promise<IntegrationsView> => {
    const view = snapshot();
    const detection = await detectEntries();
    const health: Record<Id, AdapterHealthPayload> = {};
    for (const entry of detection.entries) health[entry.integrationId] = healthFor(entry.integrationId, view);
    return {
      integrations: view.integrations,
      connections: [...view.connections, ...enabled.values()].filter((connection, index, list) =>
        list.findIndex((candidate) => candidate.id === connection.id) === index),
      detected: detection.entries,
      health,
      discovery: detection.discovery,
    };
  });

  app.post('/api/v1/integrations/connect', async (request, reply) => {
    const parsed = parseConnectRequest(request.body);
    if (!parsed) return reply.code(400).send({ code: 'invalid_request', message: 'A detected integrationId and explicit approval are required' });

    const detection = await detectEntries();
    if (detection.discovery !== 'ok') {
      return reply.code(503).send({ code: 'discovery_unavailable', message: 'Integration discovery is unavailable' });
    }
    const entry = detection.entries.find((candidate) => candidate.integrationId === parsed.integrationId);
    if (!entry || !entry.found) {
      return reply.code(404).send({ code: 'integration_not_detected', message: 'Integration was not detected on this machine' });
    }

    const existing = enabled.get(parsed.integrationId);
    if (existing && !parsed.enabled) {
      const disabled: Connection = {
        ...existing,
        health: { status: 'disconnected', lastEventAt: existing.health.lastEventAt, reason: 'Integration disabled locally' },
      };
      enabled.delete(parsed.integrationId);
      return reply.code(200).send({ connection: disabled });
    }
    if (!parsed.enabled) {
      const disabled: Connection = {
        id: connectionIdFor(parsed.integrationId),
        integrationId: parsed.integrationId,
        label: parsed.label ?? entry.integrationId,
        health: { status: 'disconnected', lastEventAt: null, reason: 'Integration disabled locally' },
      };
      return reply.code(200).send({ connection: disabled });
    }

    if (existing) return reply.code(200).send({ connection: existing });
    try {
      const connection = await setEnabled(parsed.integrationId, true, parsed.label);
      const normalized: Connection = {
        id: connection.id,
        integrationId: connection.integrationId,
        label: connection.label,
        health: connection.health,
        ...(connection.projectId ? { projectId: connection.projectId } : {}),
      };
      enabled.set(parsed.integrationId, normalized);
      return reply.code(200).send({ connection: normalized });
    } catch {
      return reply.code(500).send({ code: 'connection_failed', message: 'Integration could not be enabled' });
    }
  });
}
