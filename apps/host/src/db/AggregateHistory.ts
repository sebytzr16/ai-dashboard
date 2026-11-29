import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Measured, MetricRollup } from '@aidash/contracts';

interface Statement {
  run(...params: unknown[]): unknown;
}

interface Database {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

export interface AggregateHistoryOptions {
  /** Off unless the user explicitly opted into retained anonymous totals. */
  enabled?: boolean;
  path?: string;
}

/** Rollup fields that are numeric and safe to retain as anonymous totals. */
const RETAINED_FIELDS: readonly { field: keyof MetricRollup; unit: string }[] = [
  { field: 'inputTokens', unit: 'tokens' },
  { field: 'outputTokens', unit: 'tokens' },
  { field: 'totalTokens', unit: 'tokens' },
  { field: 'cacheReadTokens', unit: 'tokens' },
  { field: 'cacheWriteTokens', unit: 'tokens' },
  { field: 'reasoningTokens', unit: 'tokens' },
  { field: 'tokensPerSecond', unit: 'tokens/s' },
  { field: 'firstTokenLatencyMs', unit: 'ms' },
  { field: 'responseDurationMs', unit: 'ms' },
  { field: 'contextUsedTokens', unit: 'tokens' },
  { field: 'contextMaxTokens', unit: 'tokens' },
  { field: 'quotaUsedPercent', unit: 'percent' },
  { field: 'requests', unit: 'count' },
  { field: 'errors', unit: 'count' },
  { field: 'retries', unit: 'count' },
  { field: 'activeAgents', unit: 'count' },
];

/** Open node:sqlite lazily after consent. Only anonymized aggregate rows may enter this module. */
export class AggregateHistory {
  private db: Database | null = null;
  private opening: Promise<Database | null> | null = null;

  constructor(private readonly options: AggregateHistoryOptions = {}) {}

  get enabled(): boolean {
    return this.options.enabled === true;
  }

  async retain(workSessionId: string, rollups: readonly MetricRollup[]): Promise<void> {
    const db = await this.open();
    if (!db) return;
    const insert = db.prepare(
      'INSERT OR REPLACE INTO anonymous_totals ' +
      '(work_session_id, metric, value, quality, unit, period_end) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      // Only WorkSession totals are anonymous enough to persist; agent/project identities are not stored.
      for (const rollup of rollups.slice(0, 512)) {
        if (rollup.scope.kind !== 'workSession') continue;
        for (const { field, unit } of RETAINED_FIELDS) {
          const measured = rollup[field] as unknown as Measured<number>;
          if (typeof measured.value !== 'number') continue;
          insert.run(workSessionId, field, measured.value, measured.quality, unit, measured.asOf ?? now);
        }
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async purge(workSessionId: string): Promise<void> {
    const db = await this.open();
    if (!db) return;
    db.prepare('DELETE FROM anonymous_totals WHERE work_session_id = ?').run(workSessionId);
  }

  async close(): Promise<void> {
    this.db?.close();
    this.db = null;
    this.opening = null;
  }

  private async open(): Promise<Database | null> {
    if (!this.enabled) return null;
    if (this.db) return this.db;
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const sqlite = await import('node:sqlite') as unknown as {
        DatabaseSync: new (path: string) => Database;
      };
      const path = this.options.path ?? join(homedir(), '.ai-dashboard', 'aggregate-history.sqlite');
      await mkdir(dirname(path), { recursive: true });
      const created = new sqlite.DatabaseSync(path);
      created.exec('PRAGMA journal_mode = WAL');
      created.exec(
        'CREATE TABLE IF NOT EXISTS anonymous_totals (' +
        'work_session_id TEXT NOT NULL, metric TEXT NOT NULL, value REAL NOT NULL, ' +
        'quality TEXT NOT NULL, unit TEXT NOT NULL, period_end TEXT NOT NULL, ' +
        'PRIMARY KEY (work_session_id, metric, period_end)) STRICT',
      );
      this.db = created;
      return created;
    })();
    try {
      return await this.opening;
    } finally {
      this.opening = null;
    }
  }
}
