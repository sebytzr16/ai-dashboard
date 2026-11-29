import { useMemo, useState } from 'react';
import { Radio } from 'lucide-react';
import type { AgentInstance } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { connectionPill } from '../../store/selectors';
import { Panel, Tag } from '../../components/ui';
import {
  CATEGORY_LABEL, CATEGORY_TONE, timelineRows,
} from './helpers';
import type { TimelineCategory } from './helpers';

const EMPTY_AGENTS: readonly AgentInstance[] = [];
/** The strip is a glance, not the timeline screen: the Overview caps the rows. */
export const TIMELINE_STRIP_MAX_ROWS = 6;

const FILTERS: readonly { value: TimelineCategory | 'all'; label: string }[] = [
  { value: 'all', label: 'All events' },
  { value: 'agent', label: 'Agents' },
  { value: 'task', label: 'Tasks' },
  { value: 'tool', label: 'Tools' },
  { value: 'message', label: 'Messages' },
  { value: 'review', label: 'Reviews' },
  { value: 'alert', label: 'Alerts' },
  { value: 'failed', label: 'Failed' },
  { value: 'git', label: 'Git' },
];

export interface TimelineStripProps {
  /** Landscape keeps six rows; portrait panels stack the strip with four. */
  maxRows?: number;
}

export function TimelineStrip({ maxRows = TIMELINE_STRIP_MAX_ROWS }: TimelineStripProps = {}) {
  const events = useDashboard((state) => state.events);
  const agents = useDashboard((state) => state.snapshot?.agents ?? EMPTY_AGENTS);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const connection = useDashboard((state) => state.connection);
  const snapshotMode = useDashboard((state) => state.snapshot?.mode ?? null);
  const [filter, setFilter] = useState<TimelineCategory | 'all'>('all');
  const pill = connectionPill(connection, snapshotMode);

  const rows = useMemo(
    () => timelineRows(events, agents, filter, privacyMode, maxRows),
    [events, agents, filter, privacyMode, maxRows],
  );

  return (
    <Panel
      className="timeline-strip overview-timeline"
      title="Unified Timeline"
      subtitle="Real-time events across all agents"
      ariaLabel="Unified timeline"
      badge={(
        <Tag tone={pill.status === 'demo' ? 'iris' : pill.status === 'connected' ? 'mint' : 'amber'}>
          <Radio size={12} aria-hidden="true" />
          {pill.label}
        </Tag>
      )}
      actions={(
        <>
          <label className="sr-only" htmlFor="timeline-filter">Filter timeline</label>
          <select
            id="timeline-filter"
            className="shell-control timeline-filter xs"
            value={filter}
            onChange={(event) => setFilter(event.target.value as TimelineCategory | 'all')}
          >
            {FILTERS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </>
      )}
    >
      {rows.length === 0 ? (
        <p className="muted small">No matching events in this session yet.</p>
      ) : (
        <div className="timeline-list">
          {rows.map(({ event, category, time, text }) => (
            <div className="timeline-row" key={event.eventId}>
              <span className="timeline-time">{time}</span>
              <Tag tone={CATEGORY_TONE[category]}>{CATEGORY_LABEL[category]}</Tag>
              <span className="timeline-text">{text}</span>
            </div>
          ))}
        </div>
      )}
      <p className="sr-only">
        {`Showing ${rows.length} of ${events.length} recent events. Metadata only: prompts and responses stay out of the timeline.`}
      </p>
    </Panel>
  );
}
