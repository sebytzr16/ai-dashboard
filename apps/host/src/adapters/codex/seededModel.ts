import { basename } from 'node:path';
import type { PathGuard } from '../shared/pathGuard.js';
import { parseCodexLine, sessionIdFromFilename } from './parse.js';

/**
 * Model recovery for a rollout file that is seeded at EOF.
 *
 * T13 keeps every line before the connect boundary out of the event stream, so
 * an already-running session never learns its model from a pre-boundary
 * session_meta/turn_context line. This helper reads a bounded window before the
 * seed offset and returns only metadata (newest non-empty model, source session
 * id); it never yields events, usage, tool calls or content bodies, and the
 * boundary rule itself is unchanged.
 */

const TAIL_WINDOW_BYTES = 256 * 1024;
const HEAD_WINDOW_BYTES = 64 * 1024;

export interface SeededModelInfo {
  /** Runtime session id reported by a pre-boundary session_meta line, when present. */
  sourceSessionId: string | null;
  /** Newest non-empty model from session_meta/turn_context before the seed offset. */
  model: string | null;
}

interface ScanState {
  sourceSessionId: string | null;
  model: string | null;
}

async function readWindow(guard: PathGuard, filePath: string, start: number, length: number): Promise<string> {
  if (length <= 0) return '';
  const handle = await guard.openReadOnly(filePath);
  try {
    const buffer = Buffer.allocUnsafe(length);
    const result = await handle.read(buffer, 0, length, start);
    return buffer.subarray(0, result.bytesRead).toString('utf8');
  } finally {
    await handle.close();
  }
}

/** Parses complete lines only; pre-boundary content must never leave this function. */
function scanLines(text: string, skipFirstLine: boolean, state: ScanState): void {
  const lines = text.split('\n');
  const start = skipFirstLine ? 1 : 0;
  for (let index = start; index < lines.length; index++) {
    const raw = lines[index]?.replace(/\r$/, '').trim();
    if (!raw) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      continue;
    }
    const line = parseCodexLine(value);
    if (!line || (line.type !== 'session_meta' && line.type !== 'turn_context')) continue;
    if (line.sessionId) state.sourceSessionId = line.sessionId;
    if (line.model) state.model = line.model;
  }
}

/**
 * Reads the last 256 KiB before `endOffset` for a model; when that window holds
 * no model, falls back to the first 64 KiB (session_meta sits near the top).
 * Whole files are read through the caller's PathGuard, and at most two bounded
 * reads happen per call.
 */
export async function recoverSeededModel(
  guard: PathGuard,
  filePath: string,
  endOffset: number,
): Promise<SeededModelInfo> {
  const state: ScanState = { sourceSessionId: null, model: null };
  if (!Number.isFinite(endOffset) || endOffset <= 0) return state;
  const end = Math.floor(endOffset);

  const tailStart = Math.max(0, end - TAIL_WINDOW_BYTES);
  const tail = await readWindow(guard, filePath, tailStart, end - tailStart);
  scanLines(tail, tailStart > 0, state);

  if (state.model === null && tailStart > 0) {
    const headLength = Math.min(HEAD_WINDOW_BYTES, end);
    const head = await readWindow(guard, filePath, 0, headLength);
    scanLines(head, false, state);
  }
  return state;
}

/** Source session id for a rollout file, matching the adapter's fallback rule. */
export function sourceSessionIdFor(filePath: string, recovered: SeededModelInfo): string {
  return recovered.sourceSessionId ?? sessionIdFromFilename(basename(filePath));
}
