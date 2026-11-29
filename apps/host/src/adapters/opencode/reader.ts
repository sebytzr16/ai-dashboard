import { DatabaseSync } from 'node:sqlite';

export type OpenCodeSchema = 'v2' | 'legacy';

export interface OpenCodeSessionRow {
  id: string;
  projectId: string | null;
  parentId: string | null;
  directory: string | null;
  title: string | null;
  version: string | null;
  agent: string | null;
  /** Raw JSON string when the installed schema keeps the selected model on the session. */
  model: string | null;
  timeCreated: number;
  timeUpdated: number;
  timeBusy: number | null;
  timeIdle: number | null;
  timeSuspended: number | null;
  idleOutcome: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  cost: number | null;
}

export interface OpenCodeMessageRow {
  id: string;
  sessionId: string;
  /** `session_message.type` in schema v2; the legacy table stores the role in `data`. */
  type: string | null;
  timeCreated: number;
  timeUpdated: number;
  data: Record<string, unknown> | null;
}

export interface OpenCodePartRow {
  id: string;
  messageId: string;
  sessionId: string;
  timeCreated: number;
  timeUpdated: number;
  data: Record<string, unknown> | null;
}

export interface OpenCodeProjectRow {
  id: string;
  worktree: string | null;
  name: string | null;
}

const MAX_JSON_CHARS = 4_000_000;
const MAX_PROJECTS = 500;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function integer(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'bigint') return Number(value);
  return null;
}

function parseData(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_JSON_CHARS) return null;
  try {
    return record(JSON.parse(value));
  } catch {
    return null;
  }
}

function toSessionRow(row: Record<string, unknown>): OpenCodeSessionRow {
  return {
    id: text(row.id) ?? '',
    projectId: text(row.projectId),
    parentId: text(row.parentId),
    directory: text(row.directory),
    title: text(row.title),
    version: text(row.version),
    agent: text(row.agent),
    model: text(row.model),
    timeCreated: integer(row.timeCreated) ?? 0,
    timeUpdated: integer(row.timeUpdated) ?? 0,
    timeBusy: integer(row.timeBusy),
    timeIdle: integer(row.timeIdle),
    timeSuspended: integer(row.timeSuspended),
    idleOutcome: text(row.idleOutcome),
    inputTokens: integer(row.inputTokens),
    outputTokens: integer(row.outputTokens),
    reasoningTokens: integer(row.reasoningTokens),
    cacheReadTokens: integer(row.cacheReadTokens),
    cacheWriteTokens: integer(row.cacheWriteTokens),
    cost: typeof row.cost === 'number' && Number.isFinite(row.cost) ? row.cost : null,
  };
}

function toMessageRow(row: Record<string, unknown>): OpenCodeMessageRow {
  return {
    id: text(row.id) ?? '',
    sessionId: text(row.sessionId) ?? '',
    type: text(row.type),
    timeCreated: integer(row.timeCreated) ?? 0,
    timeUpdated: integer(row.timeUpdated) ?? 0,
    data: parseData(row.data),
  };
}

function toPartRow(row: Record<string, unknown>): OpenCodePartRow {
  return {
    id: text(row.id) ?? '',
    messageId: text(row.messageId) ?? '',
    sessionId: text(row.sessionId) ?? '',
    timeCreated: integer(row.timeCreated) ?? 0,
    timeUpdated: integer(row.timeUpdated) ?? 0,
    data: parseData(row.data),
  };
}

const SESSION_COLUMNS: Readonly<Record<string, string>> = {
  agent: 'agent',
  model: 'model',
  inputTokens: 'tokens_input',
  outputTokens: 'tokens_output',
  reasoningTokens: 'tokens_reasoning',
  cacheReadTokens: 'tokens_cache_read',
  cacheWriteTokens: 'tokens_cache_write',
  cost: 'cost',
  timeBusy: 'time_busy',
  timeIdle: 'time_idle',
  timeSuspended: 'time_suspended',
  idleOutcome: 'idle_outcome',
};

function tableColumns(db: DatabaseSync, table: 'session_v2' | 'session'): Set<string> {
  const columns = new Set<string>();
  for (const row of db.prepare(`PRAGMA table_info(${table})`).all() as Record<string, unknown>[]) {
    if (typeof row.name === 'string') columns.add(row.name);
  }
  return columns;
}

function sessionSelect(columns: Set<string>): string {
  const expressions = [
    'id', 'project_id AS projectId', 'parent_id AS parentId', 'directory', 'title', 'version',
    'time_created AS timeCreated', 'time_updated AS timeUpdated',
  ];
  for (const [alias, column] of Object.entries(SESSION_COLUMNS)) {
    expressions.push(columns.has(column) ? `${column} AS ${alias}` : `NULL AS ${alias}`);
  }
  return expressions.join(', ');
}

/**
 * Strictly read-only OpenCode SQLite reader. Only fixed SELECT statements defined here are
 * executed; callers can pass bound values but never SQL. The handle never leaves this module.
 */
export class OpenCodeReader {
  private closed = false;

  private constructor(
    private readonly db: DatabaseSync,
    readonly schema: OpenCodeSchema,
    readonly sourceVersion: string | null,
    private readonly sessionColumns: string,
  ) {}

  static open(path: string): OpenCodeReader {
    // readOnly prevents accidental writes; WAL databases opened this way never create journals.
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const tables = new Set<string>();
      for (const row of db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('session_v2', 'session_message', 'session', 'message', 'part')",
      ).all() as Record<string, unknown>[]) {
        const name = text(row.name);
        if (name) tables.add(name);
      }
      const schema: OpenCodeSchema | null =
        tables.has('session_v2') && tables.has('session_message') ? 'v2'
          : tables.has('session') && tables.has('message') ? 'legacy'
            : null;
      if (!schema) {
        db.close();
        throw new Error('OpenCode schema is not recognized');
      }
      const versionRow = (schema === 'v2'
        ? db.prepare('SELECT MAX(version) AS version FROM session_v2').get()
        : db.prepare('SELECT MAX(version) AS version FROM session').get()) as Record<string, unknown> | undefined;
      const columns = tableColumns(db, schema === 'v2' ? 'session_v2' : 'session');
      return new OpenCodeReader(db, schema, text(versionRow?.version), sessionSelect(columns));
    } catch (error) {
      try { db.close(); } catch { /* already closed or unopenable */ }
      throw error instanceof Error ? error : new Error('OpenCode database could not be read');
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  listSessions(updatedSinceMs: number, limit: number): OpenCodeSessionRow[] {
    this.assertOpen();
    const bounded = boundLimit(limit);
    const sql = this.schema === 'v2'
      ? `SELECT ${this.sessionColumns} FROM session_v2 WHERE time_updated >= ? ORDER BY time_updated ASC, id ASC LIMIT ?`
      : `SELECT ${this.sessionColumns} FROM session WHERE time_updated >= ? ORDER BY time_updated ASC, id ASC LIMIT ?`;
    return (this.db.prepare(sql).all(updatedSinceMs, bounded) as Record<string, unknown>[]).map(toSessionRow);
  }

  sessionById(id: string): OpenCodeSessionRow | null {
    this.assertOpen();
    const sql = this.schema === 'v2'
      ? `SELECT ${this.sessionColumns} FROM session_v2 WHERE id = ? LIMIT 1`
      : `SELECT ${this.sessionColumns} FROM session WHERE id = ? LIMIT 1`;
    const row = this.db.prepare(sql).get(id) as Record<string, unknown> | undefined;
    return row ? toSessionRow(row) : null;
  }

  listSessionUpdates(since: number, afterId: string, limit: number): OpenCodeSessionRow[] {
    this.assertOpen();
    const table = this.schema === 'v2' ? 'session_v2' : 'session';
    const sql = `SELECT ${this.sessionColumns} FROM ${table}
      WHERE (time_updated, id) > (?, ?) ORDER BY time_updated ASC, id ASC LIMIT ?`;
    return (this.db.prepare(sql).all(since, afterId, boundLimit(limit)) as Record<string, unknown>[]).map(toSessionRow);
  }

  listRecentSessionUpdates(since: number, limit: number): OpenCodeSessionRow[] {
    this.assertOpen();
    const table = this.schema === 'v2' ? 'session_v2' : 'session';
    const sql = `SELECT ${this.sessionColumns} FROM ${table}
      WHERE time_updated >= ? ORDER BY time_updated DESC, id DESC LIMIT ?`;
    return (this.db.prepare(sql).all(since, boundLimit(limit)) as Record<string, unknown>[]).map(toSessionRow);
  }

  listMessages(updatedSinceMs: number, limit: number, afterId = ''): OpenCodeMessageRow[] {
    this.assertOpen();
    const bounded = boundLimit(limit);
    const sql = this.schema === 'v2'
      ? `SELECT id, session_id AS sessionId, type, time_created AS timeCreated, time_updated AS timeUpdated, data
         FROM session_message WHERE (time_updated, id) > (?, ?) ORDER BY time_updated ASC, id ASC LIMIT ?`
      : `SELECT id, session_id AS sessionId, time_created AS timeCreated, time_updated AS timeUpdated, data
         FROM message WHERE (time_updated, id) > (?, ?) ORDER BY time_updated ASC, id ASC LIMIT ?`;
    return (this.db.prepare(sql).all(updatedSinceMs, afterId, bounded) as Record<string, unknown>[]).map(toMessageRow);
  }

  /** Legacy schemas keep tool/text parts in a separate table. */
  listParts(updatedSinceMs: number, limit: number, afterId = ''): OpenCodePartRow[] {
    this.assertOpen();
    if (this.schema !== 'legacy') return [];
    const sql = `SELECT id, message_id AS messageId, session_id AS sessionId,
      time_created AS timeCreated, time_updated AS timeUpdated, data
      FROM part WHERE (time_updated, id) > (?, ?) ORDER BY time_updated ASC, id ASC LIMIT ?`;
    return (this.db.prepare(sql).all(updatedSinceMs, afterId, boundLimit(limit)) as Record<string, unknown>[]).map(toPartRow);
  }

  /** Bounded conversation read for one session; the caller enforces capture consent. */
  messagesForSession(sessionId: string, limit: number): OpenCodeMessageRow[] {
    this.assertOpen();
    const sql = this.schema === 'v2'
      ? `SELECT id, session_id AS sessionId, type, time_created AS timeCreated, time_updated AS timeUpdated, data
         FROM session_message WHERE session_id = ? ORDER BY time_created ASC, id ASC LIMIT ?`
      : `SELECT id, session_id AS sessionId, time_created AS timeCreated, time_updated AS timeUpdated, data
         FROM message WHERE session_id = ? ORDER BY time_created ASC, id ASC LIMIT ?`;
    return (this.db.prepare(sql).all(sessionId, boundLimit(limit)) as Record<string, unknown>[]).map(toMessageRow);
  }

  partsForSession(sessionId: string, limit: number): OpenCodePartRow[] {
    this.assertOpen();
    if (this.schema !== 'legacy') return [];
    const sql = `SELECT id, message_id AS messageId, session_id AS sessionId,
      time_created AS timeCreated, time_updated AS timeUpdated, data
      FROM part WHERE session_id = ? ORDER BY time_created ASC, id ASC LIMIT ?`;
    return (this.db.prepare(sql).all(sessionId, boundLimit(limit)) as Record<string, unknown>[]).map(toPartRow);
  }

  listProjects(): OpenCodeProjectRow[] {
    this.assertOpen();
    try {
      const rows = this.db.prepare('SELECT id, worktree, name FROM project LIMIT ?').all(MAX_PROJECTS) as Record<string, unknown>[];
      return rows.map((row) => ({
        id: text(row.id) ?? '',
        worktree: text(row.worktree),
        name: text(row.name),
      }));
    } catch {
      // Some schema variants omit project metadata; session rows still stream without it.
      return [];
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error('OpenCode database reader is closed');
  }
}

function boundLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 100;
  return Math.min(500, Math.max(1, Math.trunc(limit)));
}
