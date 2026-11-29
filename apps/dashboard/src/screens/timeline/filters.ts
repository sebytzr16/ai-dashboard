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
  return rows.sort((left, right) => right.event.hostSequence - left.event.hostSequence);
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

/** Events per minute for the visible range; the histogram receives this bounded count series. */
export function eventsPerMinute(
  rows: readonly TimelineRow[],
  rangeMinutes: number | null,
  nowMs: number,
): { values: number[]; peak: number } {
  const minutes = rangeMinutes ?? 15;
  const buckets = new Array<number>(minutes).fill(0);
  const start = nowMs - minutes * 60_000;
  for (const row of rows) {
    const at = eventTimeMs(row.event);
    if (at < start) continue;
    const index = Math.min(minutes - 1, Math.max(0, Math.floor((at - start) / 60_000)));
    buckets[index] = (buckets[index] ?? 0) + 1;
  }
  const peak = buckets.reduce((highest, count) => Math.max(highest, count), 0);
  return { values: buckets, peak };
}
