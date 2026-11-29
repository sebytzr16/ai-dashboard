import { isRecord, isoTimestampOrNull, stringOrNull, tokenOrNull } from '../shared/eventSupport.js';

/**
 * Parser for Claude Code project transcripts (JSONL under ~/.claude/projects).
 *
 * Field mapping was verified read-only on this machine on 2026-11-28 against
 * key names/types only; no transcript content was copied into the repository.
 * Observed shape: type, sessionId, cwd, timestamp, uuid, parentUuid,
 * isSidechain, version, message{id, role, model, content[], usage{...}}.
 * Supported versions remain narrow; unknown shapes are skipped, never guessed.
 */

export const SUPPORTED_CLAUDE_VERSIONS = ['2'] as const;

const MAX_BLOCKS = 64;
const MAX_BLOCK_TEXT = 16_384;

export interface ClaudeContentBlock {
  type: string;
  id: string | null;
  name: string | null;
  toolUseId: string | null;
  isError: boolean;
  text: string | null;
}

export interface ClaudeUsageSummary {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
}

export interface ClaudeLine {
  type: string;
  sessionId: string | null;
  cwd: string | null;
  timestamp: string | null;
  uuid: string | null;
  parentUuid: string | null;
  isSidechain: boolean;
  version: string | null;
  /** Present only in some versions; used for explicit subagent identity when available. */
  agentId: string | null;
  model: string | null;
  messageId: string | null;
  requestId: string | null;
  role: string | null;
  stopReason: string | null;
  usage: ClaudeUsageSummary | null;
  blocks: readonly ClaudeContentBlock[];
}

function parseUsage(value: unknown): ClaudeUsageSummary | null {
  if (!isRecord(value)) return null;
  const details = isRecord(value['output_tokens_details']) ? value['output_tokens_details'] : null;
  const usage: ClaudeUsageSummary = {
    inputTokens: tokenOrNull(value['input_tokens']),
    outputTokens: tokenOrNull(value['output_tokens']),
    cacheReadTokens: tokenOrNull(value['cache_read_input_tokens']),
    cacheWriteTokens: tokenOrNull(value['cache_creation_input_tokens']),
    reasoningTokens: details ? tokenOrNull(details['thinking_tokens']) : null,
  };
  if (
    usage.inputTokens === null && usage.outputTokens === null && usage.cacheReadTokens === null
    && usage.cacheWriteTokens === null && usage.reasoningTokens === null
  ) return null;
  return usage;
}

function parseBlocks(value: unknown): ClaudeContentBlock[] {
  if (typeof value === 'string') {
    return [{ type: 'text', id: null, name: null, toolUseId: null, isError: false, text: value.slice(0, MAX_BLOCK_TEXT) }];
  }
  if (!Array.isArray(value)) return [];
  const blocks: ClaudeContentBlock[] = [];
  for (const item of value) {
    if (blocks.length >= MAX_BLOCKS) break;
    if (!isRecord(item)) continue;
    const type = stringOrNull(item['type']);
    if (!type) continue;
    const text = typeof item['text'] === 'string' ? item['text'].slice(0, MAX_BLOCK_TEXT) : null;
    blocks.push({
      type,
      id: stringOrNull(item['id']),
      name: stringOrNull(item['name']),
      toolUseId: stringOrNull(item['tool_use_id']),
      isError: item['is_error'] === true,
      text,
    });
  }
  return blocks;
}

/** Returns null for lines whose shape is not a Claude Code transcript entry. */
export function parseClaudeLine(value: unknown): ClaudeLine | null {
  if (!isRecord(value)) return null;
  const type = stringOrNull(value['type']);
  if (!type) return null;

  const message = isRecord(value['message']) ? value['message'] : null;
  const usage = message ? parseUsage(message['usage']) : null;
  const blocks = message ? parseBlocks(message['content']) : [];

  return {
    type,
    sessionId: stringOrNull(value['sessionId']),
    cwd: stringOrNull(value['cwd']),
    timestamp: isoTimestampOrNull(value['timestamp']),
    uuid: stringOrNull(value['uuid']),
    parentUuid: stringOrNull(value['parentUuid']),
    isSidechain: value['isSidechain'] === true,
    version: stringOrNull(value['version']),
    agentId: stringOrNull(value['agentId']) ?? stringOrNull(value['subagentId']),
    model: message ? stringOrNull(message['model']) : null,
    messageId: message ? stringOrNull(message['id']) : null,
    requestId: stringOrNull(value['requestId']),
    role: message ? stringOrNull(message['role']) : null,
    stopReason: message ? stringOrNull(message['stop_reason']) : null,
    usage,
    blocks,
  };
}

export function textFromBlocks(blocks: readonly ClaudeContentBlock[], type: 'text'): string | null {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type !== type || block.text === null) continue;
    parts.push(block.text);
  }
  return parts.length === 0 ? null : parts.join('\n');
}

export function sessionIdFromPath(filePath: string): { sessionId: string; subagent: boolean; parentSessionId: string | null; agentKey: string } {
  const segments = filePath.split(/[\\/]+/).filter((segment) => segment.length > 0);
  const fileName = (segments.at(-1) ?? 'session.jsonl').replace(/\.jsonl$/i, '');
  const parent = segments.at(-2) ?? '';
  if (parent === 'subagents' && segments.length >= 3) {
    const sessionDir = segments.at(-3) ?? fileName;
    return { sessionId: sessionDir, subagent: true, parentSessionId: sessionDir, agentKey: fileName };
  }
  return { sessionId: fileName, subagent: false, parentSessionId: null, agentKey: fileName };
}
