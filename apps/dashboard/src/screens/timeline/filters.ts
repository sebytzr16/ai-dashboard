import type { AgentInstance, NormalizedEvent, Severity } from '@aidash/contracts';
import {
  agentLookup, displayAgentName, eventCategory, eventTimeMs, eventTitle, isFeedEvent,
} from './helpers';
import type { EventCategory } from './helpers';

export type RangeKey = 'live' | '15m' | '1h' | '4h' | '24h';

export const RANGES: readonly { key: RangeKey; label: string; minutes: number | null }[] = [
  { key: 'live', label: 'Live', minutes: null },
  { key: '15m', label: '15m', minutes: 15 },
  { key: '1h', label: '1h', minutes: 60 },
  { key: '4h', label: '4h', minutes: 240 },
  { key: '24h', label: '24h', minutes: 1440 },
];

export const ALL = 'all';

export interface TimelineFilters {
  agentId: string;
  category: EventCategory | typeof ALL;
  tool: string;
  projectId: string;
  severity: Severity | typeof ALL;
  search: string;
}

export function defaultFilters(agentId: string = ALL): TimelineFilters {
  return { agentId, category: ALL, tool: ALL, projectId: ALL, severity: ALL, search: '' };
}

export interface TimelineRow {
  event: NormalizedEvent;
  category: EventCategory;
  agentId: string | null;
  agentName: string | null;
  agentIndex: number | null;
  projectId: string | null;
}

function projectFor(event: NormalizedEvent, agent: AgentInstance | undefined): string | null {
  return event.projectId ?? agent?.projectId ?? null;
}

/** Feed events filtered by range, agent, category, tool, project, severity and title search. */
export function buildTimelineRows(
  events: readonly NormalizedEvent[],
  agents: readonly AgentInstance[],
  filters: TimelineFilters,
  rangeMinutes: number | null,
  nowMs: number,
): TimelineRow[] {
  const lookup = agentLookup(agents);
  const cutoff = rangeMinutes === null ? null : nowMs - rangeMinutes * 60_000;
  const query = filters.search.trim().toLowerCase();
  const rows: TimelineRow[] = [];
  for (const event of events) {
    if (!isFeedEvent(event)) continue;
    const agentEntry = event.agentId ? lookup.get(event.agentId) : undefined;
    const agent = agentEntry?.agent;
    if (filters.agentId !== ALL && event.agentId !== filters.agentId) continue;
    if (filters.category !== ALL && eventCategory(event.type) !== filters.category) continue;
    if (filters.severity !== ALL && event.severity !== filters.severity) continue;
    const projectId = projectFor(event, agent);
    if (filters.projectId !== ALL && projectId !== filters.projectId) continue;
    if (filters.tool !== ALL) {
      if (event.type !== 'tool.started' && event.type !== 'tool.completed' && event.type !== 'tool.failed') continue;
      if (event.payload.tool !== filters.tool) continue;
    }
    if (cutoff !== null && eventTimeMs(event) < cutoff) continue;
    const agentName = event.agentId
      ? displayAgentName(agentEntry, false)
      : null;
    if (query.length > 0) {
      const title = eventTitle(event, agentName ?? 'System').toLowerCase();
      if (!title.includes(query)) continue;
    }
    rows.push({
      event,
      category: eventCategory(event.type),
      agentId: event.agentId ?? null,
      agentName,
      agentIndex: agentEntry ? agentEntry.index : null,
      projectId,
    });
  }
  // Display order follows the timestamp the row shows. Host sequence only
  // breaks ties, because a backfilled event can arrive after newer ones.
  return rows.sort((left, right) => eventTimeMs(right.event) - eventTimeMs(left.event) ||
    right.event.hostSequence - left.event.hostSequence);
}

export interface PauseSplit {
  visible: TimelineRow[];
  pending: TimelineRow[];
}

/** Freezing at a host sequence hides newer rows and counts them for the resume pill. */
export function splitByPause(rows: readonly TimelineRow[], pausedSequence: number | null): PauseSplit {
  if (pausedSequence === null) return { visible: [...rows], pending: [] };
  const visible: TimelineRow[] = [];
  const pending: TimelineRow[] = [];
  for (const row of rows) {
    if (row.event.hostSequence > pausedSequence) pending.push(row);
    else visible.push(row);
  }
  return { visible, pending };
}

/** Distinct tool names observed in the feed, for the "All Tools" filter. */
export function collectTools(events: readonly NormalizedEvent[]): string[] {
  const tools = new Set<string>();
  for (const event of events) {
    if (event.type === 'tool.started' || event.type === 'tool.completed' || event.type === 'tool.failed') {
      tools.add(event.payload.tool);
    }
  }
  return [...tools].sort((left, right) => left.localeCompare(right));
}

export interface MinuteSeries {
  /** Counts for the observed span only: never a zero-filled copy of the whole range. */
  values: number[];
  peak: number;
  startMs: number | null;
  endMs: number | null;
}

/**
 * Per-minute counts for the observed span of the visible range. With a bounded
 * 256-event buffer, zero-filling every minute of 1h/4h/24h would report minutes
 * that were never observed as zero activity. Minutes inside the observed span
 * are still zero when the feed recorded nothing there.
 */
export function eventsPerMinute(
  rows: readonly TimelineRow[],
  rangeMinutes: number | null,
  nowMs: number,
): MinuteSeries {
  const minutes = rangeMinutes ?? 15;
  const start = nowMs - minutes * 60_000;
  let firstMinute = Number.POSITIVE_INFINITY;
  let lastMinute = Number.NEGATIVE_INFINITY;
  const observed: number[] = [];
  for (const row of rows) {
    const at = eventTimeMs(row.event);
    if (!Number.isFinite(at) || at < start) continue;
    const minute = Math.min(minutes - 1, Math.max(0, Math.floor((at - start) / 60_000)));
    observed.push(minute);
    firstMinute = Math.min(firstMinute, minute);
    lastMinute = Math.max(lastMinute, minute);
  }
  if (observed.length === 0) {
    return { values: [], peak: 0, startMs: null, endMs: null };
  }
  const values = new Array<number>(lastMinute - firstMinute + 1).fill(0);
  for (const minute of observed) {
    const index = minute - firstMinute;
    values[index] = (values[index] ?? 0) + 1;
  }
  const peak = values.reduce((highest, count) => Math.max(highest, count), 0);
  return {
    values,
    peak,
    startMs: start + firstMinute * 60_000,
    endMs: start + (lastMinute + 1) * 60_000,
  };
}
