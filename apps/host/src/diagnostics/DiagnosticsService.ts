import { SCHEMA_VERSION } from '@aidash/contracts';
import type { AdapterHealthPayload, HealthResponse, Id } from '@aidash/contracts';

const MAX_ADAPTERS = 64;
const MAX_REASON_CHARS = 200;

/** Strips likely local paths and credentials so diagnostics never carry source-sensitive text. */
function redactReason(reason: string | undefined): string | undefined {
  if (!reason) return undefined;
  return reason
    .replace(/[A-Za-z]:\\(?:[^\\\s]+\\)*[^\\\s]*/g, '[redacted path]')
    .replace(/\/(?:home|Users|var|tmp)\/[^\s'"]+/g, '[redacted path]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .slice(0, MAX_REASON_CHARS);
}

/** Records bounded, redacted diagnostics without raw exception messages or source paths. */
export class DiagnosticsService {
  private readonly adapters = new Map<Id, AdapterHealthPayload>();
  private degradedSince: string | null = null;

  constructor(private readonly version = '0.1.0') {}

  reportAdapter(adapterId: Id, health: AdapterHealthPayload): void {
    const reason = redactReason(health.reason);
    const bounded: AdapterHealthPayload = {
      status: health.status,
      lastEventAt: health.lastEventAt,
      ...(reason ? { reason } : {}),
      ...(health.retryAt ? { retryAt: health.retryAt } : {}),
    };
    this.adapters.delete(adapterId);
    this.adapters.set(adapterId, bounded);
    while (this.adapters.size > MAX_ADAPTERS) {
      const oldest = this.adapters.keys().next().value;
      if (oldest === undefined) break;
      this.adapters.delete(oldest);
    }
    if (bounded.status === 'degraded' || bounded.status === 'failed') {
      this.degradedSince ??= new Date().toISOString();
    } else {
      this.degradedSince = null;
    }
  }

  adapterHealth(adapterId: Id): AdapterHealthPayload | null {
    return this.adapters.get(adapterId) ?? null;
  }

  adapters(): ReadonlyMap<Id, AdapterHealthPayload> {
    return this.adapters;
  }

  health(): HealthResponse {
    const degraded = [...this.adapters.values()].some(
      (health) => health.status === 'degraded' || health.status === 'failed',
    );
    return { status: degraded ? 'degraded' : 'ok', version: this.version, schemaVersion: SCHEMA_VERSION };
  }

  count(): number {
    return this.adapters.size;
  }
}
