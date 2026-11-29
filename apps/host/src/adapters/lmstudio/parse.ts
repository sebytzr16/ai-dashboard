import { isRecord, stringOrNull, tokenOrNull } from '../shared/eventSupport.js';

/**
 * Parser for LM Studio conversation files (`<id>.conversation.json`).
 *
 * Key shapes were verified read-only against this machine's installed format on
 * 2026-11-29 (key names/types only); no conversation content was copied into the
 * repository. Observed shape:
 *   { name, pinned, createdAt, preset, tokenCount, userLastMessagedAt,
 *     assistantLastMessagedAt, systemPrompt, messages:[ { currentlySelected,
 *     versions:[ { type, role, content, steps?: [ { type, content, genInfo?: {
 *     identifier, indexedModelIdentifier, stats?: { tokensPerSecond,
 *     timeToFirstTokenSec, promptTokensCount, predictedTokensCount,
 *     totalTokensCount, stopReason } } } ] } ] } ],
 *     lastUsedModel:{ identifier, indexedModelIdentifier } }
 *
 * User messages carry text in the version `content` field; assistant messages
 * carry it in `contentBlock` steps. Only the currently selected version of each
 * message is parsed. Unknown shapes are skipped, never guessed. Text is capped
 * here and only ever leaves this module through the adapter's content buffer.
 */

/** Only files with this suffix are considered conversation documents. */
export const LM_STUDIO_CONVERSATION_SUFFIX = '.conversation.json';

const MAX_MESSAGES = 512;
const MAX_VERSIONS = 64;
const MAX_STEPS = 256;
const MAX_CONTENT_CHARS = 16_384;
const MAX_EPOCH_MS = 8.64e15;

export interface LmStudioGenerationStats {
  promptTokensCount: number | null;
  predictedTokensCount: number | null;
  totalTokensCount: number | null;
  /** Source-reported generation speed; the contracts have no payload field for it yet. */
  tokensPerSecond: number | null;
  /** Source-reported first-token latency; the contracts have no payload field for it yet. */
  timeToFirstTokenSec: number | null;
  stopReason: string | null;
  modelIdentifier: string | null;
}

export interface LmStudioStep {
  type: string | null;
  /** Message text for `contentBlock` steps only; null for status/debug/citation steps. */
  content: string | null;
  stats: LmStudioGenerationStats | null;
}

export interface LmStudioMessage {
  /** Position in the conversation; part of the usage identity. */
  index: number;
  /** Position of the currently selected version; part of the usage identity. */
  versionIndex: number;
  /** Raw number of versions the source entry carried, selected or not. */
  versionCount: number;
  role: string | null;
  type: string | null;
  content: string | null;
  steps: readonly LmStudioStep[];
}

export interface LmStudioConversation {
  /** Chat title; content, never placed in an event. */
  name: string | null;
  createdAtMs: number | null;
  userLastMessagedAtMs: number | null;
  assistantLastMessagedAtMs: number | null;
  tokenCount: number | null;
  /** `lastUsedModel.identifier`, the model that produced the latest turn. */
  modelIdentifier: string | null;
  /** Number of raw entries in the source `messages` array, including skipped shapes. */
  messageCount: number;
  messages: readonly LmStudioMessage[];
}

/** Epoch milliseconds inside the range a JS Date can represent, otherwise null. */
export function epochMsOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value <= 0 || value > MAX_EPOCH_MS) return null;
  return Math.trunc(value);
}

function boundedFloatOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function boundedText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null;
  return value.length > MAX_CONTENT_CHARS ? value.slice(0, MAX_CONTENT_CHARS) : value;
}

function parseStats(genInfo: unknown): LmStudioGenerationStats | null {
  if (!isRecord(genInfo)) return null;
  const stats = isRecord(genInfo['stats']) ? genInfo['stats'] : null;
  if (!stats) return null;
  return {
    promptTokensCount: tokenOrNull(stats['promptTokensCount']),
    predictedTokensCount: tokenOrNull(stats['predictedTokensCount']),
    totalTokensCount: tokenOrNull(stats['totalTokensCount']),
    tokensPerSecond: boundedFloatOrNull(stats['tokensPerSecond']),
    timeToFirstTokenSec: boundedFloatOrNull(stats['timeToFirstTokenSec']),
    stopReason: stringOrNull(stats['stopReason']),
    modelIdentifier: stringOrNull(genInfo['identifier']) ?? stringOrNull(genInfo['indexedModelIdentifier']),
  };
}

function parseSteps(value: unknown): LmStudioStep[] {
  if (!Array.isArray(value)) return [];
  const steps: LmStudioStep[] = [];
  for (const item of value) {
    if (steps.length >= MAX_STEPS) break;
    if (!isRecord(item)) continue;
    const type = stringOrNull(item['type']);
    if (!type) continue;
    steps.push({
      type,
      content: type === 'contentBlock' ? boundedText(item['content']) : null,
      stats: parseStats(item['genInfo']),
    });
  }
  return steps;
}

/** Same indexes as parseSteps, without parsing text or materializing steps. */
function statsMask(value: unknown): bigint {
  if (!Array.isArray(value)) return 0n;
  let count = 0;
  let mask = 0n;
  for (const item of value) {
    if (count >= MAX_STEPS) break;
    if (!isRecord(item)) continue;
    if (!stringOrNull(item['type'])) continue;
    const genInfo = item['genInfo'];
    if (isRecord(genInfo) && isRecord(genInfo['stats'])) mask |= stepBit(count);
    count += 1;
  }
  return mask;
}

export function stepBit(index: number): bigint {
  return 1n << BigInt(index);
}

/** Read non-selected versions only when recording the boundary shape. */
export function baselineStatsMasks(value: unknown, index: number): readonly (bigint | undefined)[] {
  if (!isRecord(value) || !Array.isArray(value['messages'])) return [];
  const message: unknown = value['messages'][index];
  if (!isRecord(message) || !Array.isArray(message['versions'])) return [];
  const masks: bigint[] = [];
  const limit = Math.min(message['versions'].length, MAX_VERSIONS);
  for (let versionIndex = 0; versionIndex < limit; versionIndex++) {
    const version: unknown = message['versions'][versionIndex];
    if (!isRecord(version) || version['role'] !== 'assistant') continue;
    const mask = statsMask(version['steps']);
    if (mask !== 0n) masks[versionIndex] = mask;
  }
  return masks;
}

function parseMessage(value: unknown, index: number): LmStudioMessage | null {
  if (!isRecord(value)) return null;
  const versions = value['versions'];
  if (!Array.isArray(versions) || versions.length === 0) return null;
  const selected = tokenOrNull(value['currentlySelected']);
  if (selected === null || selected >= Math.min(versions.length, MAX_VERSIONS)) return null;
  const version = versions[selected];
  if (!isRecord(version)) return null;
  const role = stringOrNull(version['role']);
  const type = stringOrNull(version['type']);
  if (!role && !type) return null;
  return {
    index,
    versionIndex: selected,
    versionCount: versions.length,
    role,
    type,
    content: boundedText(version['content']),
    steps: parseSteps(version['steps']),
  };
}

/** Returns null when the document is not a recognizable conversation. */
export function parseConversation(value: unknown): LmStudioConversation | null {
  if (!isRecord(value)) return null;
  const rawMessages = value['messages'];
  if (!Array.isArray(rawMessages)) return null;
  const messages: LmStudioMessage[] = [];
  for (const [index, raw] of rawMessages.entries()) {
    if (messages.length >= MAX_MESSAGES) break;
    const message = parseMessage(raw, index);
    if (message) messages.push(message);
  }
  const lastUsedModel = isRecord(value['lastUsedModel']) ? value['lastUsedModel'] : null;
  return {
    name: stringOrNull(value['name']),
    createdAtMs: epochMsOrNull(value['createdAt']),
    userLastMessagedAtMs: epochMsOrNull(value['userLastMessagedAt']),
    assistantLastMessagedAtMs: epochMsOrNull(value['assistantLastMessagedAt']),
    tokenCount: tokenOrNull(value['tokenCount']),
    modelIdentifier: lastUsedModel ? stringOrNull(lastUsedModel['identifier']) : null,
    messageCount: rawMessages.length,
    messages,
  };
}

/** Latest source timestamp the conversation exposes: creation or either side's last message. */
export function latestActivityMs(conversation: LmStudioConversation): number | null {
  const values = [
    conversation.createdAtMs,
    conversation.userLastMessagedAtMs,
    conversation.assistantLastMessagedAtMs,
  ].filter((value): value is number => value !== null);
  return values.length === 0 ? null : Math.max(...values);
}

/** Concatenated response text from the selected version of one assistant message. */
export function responseText(message: LmStudioMessage): string | null {
  const parts: string[] = [];
  let remaining = MAX_CONTENT_CHARS;
  for (const step of message.steps) {
    if (remaining <= 0) break;
    if (step.type !== 'contentBlock' || !step.content) continue;
    const part = step.content.slice(0, remaining);
    parts.push(part);
    remaining -= part.length + 1;
  }
  if (message.content && remaining > 0) parts.push(message.content.slice(0, remaining));
  return parts.length === 0 ? null : parts.join('\n');
}
