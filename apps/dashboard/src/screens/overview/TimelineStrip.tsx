import { useMemo, useState } from 'react';
import { Radio } from 'lucide-react';
import type { AgentInstance } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { Panel, Tag } from '../../components/ui';
import {
  CATEGORY_LABEL, CATEGORY_TONE, eventCategory, eventSummary, eventTime, isFeedEvent,
} from './helpers';
import type { TimelineCategory } from './helpers';

const EMPTY_AGENTS: readonly AgentInstance[] = [];
const MAX_ROWS = 6;

const FILTERS: readonly { value: TimelineCategory | 'all'; label: string }[] = [
  { value: 'all', label: 'All events' },
  { value: 'agent', label: 'Agents' },
  { value: 'task', label: 'Tasks' },
  { value: 'tool', label: 'Tools' },
  { value: 'review', label: 'Reviews' },
  { value: 'alert', label: 'Alerts' },
  { value: 'git', label: 'Git' },
];

export function TimelineStrip() {
  const events = useDashboard((state) => state.events);
  const agents = useDashboard((state) => state.snapshot?.agents ?? EMPTY_AGENTS);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const connection = useDashboard((state) => state.connection);
  const [filter, setFilter] = useState<TimelineCategory | 'all'>('all');

  const rows = useMemo(() => {
    const index = new Map<string, { agent: AgentInstance; index: number }>();
    agents.forEach((agent, position) => index.set(agent.id, { agent, index: position }));
    return events
      .filter(isFeedEvent)
      .filter((event) => filter === 'all' || eventCategory(event.type) === filter)
      .slice(-MAX_ROWS)
      .reverse()
      .map((event) => ({
        event,
        category: eventCategory(event.type),
        time: eventTime(event),
        text: eventSummary(event, index, privacyMode),
      }));
  }, [events, agents, filter, privacyMode]);

  return (
    <Panel
      className="timeline-strip"
      title="Unified Timeline"
      subtitle="Real-time events across all agents"
      ariaLabel="Unified timeline"
      badge={(
        <Tag tone={connection === 'connected' ? 'mint' : 'amber'}>
          <Radio size={12} aria-hidden="true" />
          {connection === 'connected' ? 'Live' : connection === 'reconnecting' ? 'Reconnecting' : 'Offline'}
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
