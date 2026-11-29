import { isRecord, isoTimestampOrNull, stringOrNull, tokenOrNull } from '../shared/eventSupport.js';

/**
 * Parser for GitHub Copilot CLI session events
 * (`~/.copilot/session-state/<sessionUuid>/events.jsonl`).
 *
 * Envelope shape verified read-only on this machine on 2026-11-29 against key
 * names/types only; no session content was copied into the repository. Shape:
 * { type, data, id, timestamp, parentId }. Fields that are not present as
 * strings/numbers are skipped, never guessed.
 *
 * `session.error.data.message` and `abort.data.reason` are deliberately never
 * parsed: both can carry user text and must not reach any payload, log,
 * diagnostic or error.
 */

export const SUPPORTED_COPILOT_VERSIONS: readonly string[] = [];

const MAX_TEXT = 16_384;
const MAX_MODELS = 64;

export interface CopilotUsageSummary {
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

/** Per-model totals from session.shutdown.modelMetrics (session-cumulative). */
export interface CopilotModelUsage {
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

export interface CopilotToolEvent {
  name: string;
  success: boolean | null;
}

export interface CopilotLine {
  type: string;
  id: string | null;
  timestamp: string | null;
  parentId: string | null;
  sessionId: string | null;
  copilotVersion: string | null;
  selectedModel: string | null;
  cwd: string | null;
  turnId: string | null;
  /** Original session start only (session.start.startTime or sessionStartTime), never a resume time. */
  startedAt: string | null;
  /** session.resume.resumeTime; a resume says nothing about when the session began. */
  resumedAt: string | null;
  usage: CopilotUsageSummary | null;
  modelUsage: readonly CopilotModelUsage[];
  currentTokens: number | null;
  tool: CopilotToolEvent | null;
  content: string | null;
  /** Parsed for diagnostics only; the adapter never publishes this text. */
  errorType: string | null;
  statusCode: number | null;
}

function usageSummary(data: Record<string, unknown>): CopilotUsageSummary | null {
  const usage: CopilotUsageSummary = {
    model: stringOrNull(data['model']),
    inputTokens: tokenOrNull(data['inputTokens']),
    outputTokens: tokenOrNull(data['outputTokens']),
    cacheReadTokens: tokenOrNull(data['cacheReadTokens']),
    cacheWriteTokens: tokenOrNull(data['cacheWriteTokens']),
  };
  if (
    usage.inputTokens === null && usage.outputTokens === null
    && usage.cacheReadTokens === null && usage.cacheWriteTokens === null
  ) return null;
  return usage;
}

function modelUsage(value: unknown): CopilotModelUsage[] {
  if (!isRecord(value)) return [];
  const entries: CopilotModelUsage[] = [];
  for (const [model, raw] of Object.entries(value)) {
    if (entries.length >= MAX_MODELS) break;
    if (model.length === 0 || !isRecord(raw)) continue;
    const usage = isRecord(raw['usage']) ? raw['usage'] : null;
    if (!usage) continue;
    const summary: CopilotModelUsage = {
      model,
      inputTokens: tokenOrNull(usage['inputTokens']),
      outputTokens: tokenOrNull(usage['outputTokens']),
      cacheReadTokens: tokenOrNull(usage['cacheReadTokens']),
      cacheWriteTokens: tokenOrNull(usage['cacheWriteTokens']),
    };
    if (
      summary.inputTokens === null && summary.outputTokens === null
      && summary.cacheReadTokens === null && summary.cacheWriteTokens === null
    ) continue;
    entries.push(summary);
  }
  return entries;
}

function textFromContent(value: unknown): string | null {
  if (typeof value === 'string') {
    const text = value.slice(0, MAX_TEXT);
    return text.length === 0 ? null : text;
  }
  if (!Array.isArray(value)) return null;
  const parts: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') parts.push(item);
    else if (isRecord(item) && typeof item['text'] === 'string') parts.push(item['text']);
  }
  if (parts.length === 0) return null;
  const text = parts.join('\n').slice(0, MAX_TEXT);
  return text.length === 0 ? null : text;
}

/** Returns null for lines whose shape is not a Copilot CLI session event. */
export function parseCopilotLine(value: unknown): CopilotLine | null {
  if (!isRecord(value)) return null;
  const type = stringOrNull(value['type']);
  if (!type) return null;

  const data = isRecord(value['data']) ? value['data'] : null;
  const context = data && isRecord(data['context']) ? data['context'] : null;

  const line: CopilotLine = {
    type,
    id: stringOrNull(value['id']),
    timestamp: isoTimestampOrNull(value['timestamp']),
    parentId: stringOrNull(value['parentId']),
    sessionId: data ? stringOrNull(data['sessionId']) : null,
    copilotVersion: data ? stringOrNull(data['copilotVersion']) : null,
    selectedModel: data ? stringOrNull(data['selectedModel']) : null,
    cwd: context ? stringOrNull(context['cwd']) : null,
    turnId: data ? stringOrNull(data['turnId']) : null,
    startedAt: data
      ? isoTimestampOrNull(data['startTime']) ?? isoTimestampOrNull(data['sessionStartTime'])
      : null,
    resumedAt: data ? isoTimestampOrNull(data['resumeTime']) : null,
    usage: null,
    modelUsage: [],
    currentTokens: data ? tokenOrNull(data['currentTokens']) : null,
    tool: null,
    content: null,
    errorType: data ? stringOrNull(data['errorType']) : null,
    statusCode: data ? tokenOrNull(data['statusCode']) : null,
  };
  if (line.timestamp === null) line.timestamp = line.startedAt ?? line.resumedAt;
  if (!data) return line;

  switch (type) {
    case 'assistant.usage':
      line.usage = usageSummary(data);
      break;
    case 'assistant.message':
    case 'user.message':
    case 'system.message':
      line.content = textFromContent(data['content']);
      break;
    case 'tool.execution_start': {
      const name = stringOrNull(data['toolName']);
      if (name) line.tool = { name, success: null };
      break;
    }
    case 'tool.execution_complete': {
      const name = stringOrNull(data['toolName']);
      if (name) line.tool = { name, success: typeof data['success'] === 'boolean' ? data['success'] : null };
      break;
    }
    case 'session.shutdown':
      line.modelUsage = modelUsage(data['modelMetrics']);
      break;
    default:
      break;
  }

  return line;
}

/** Session UUID is the directory that contains events.jsonl. */
export function sessionIdFromPath(filePath: string): string {
  const segments = filePath.split(/[\\/]+/).filter((segment) => segment.length > 0);
  return segments.at(-2) ?? 'copilot-session';
}
