import { useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import type { AgentInstance, NormalizedEvent } from '@aidash/contracts';
import { useDashboard } from '../../store';
import { maskAgentName } from '../../store/privacy';
import { EmptyState, Panel, Tag } from '../../components/ui';
import { formatClock24h } from '../../lib/format';
import {
  CATEGORY_LABEL, CATEGORY_TONE, eventCategory, eventDetail, eventTitle, isFeedEvent, navigateWithQuery,
} from '../timeline/helpers';

const EMPTY_AGENTS: readonly AgentInstance[] = [];

function agentEvents(
  events: readonly NormalizedEvent[],
  agentIds: readonly string[],
  limit: number,
): NormalizedEvent[] {
  const allowed = new Set(agentIds);
  return events
    .filter((event) => isFeedEvent(event) && event.agentId !== undefined && allowed.has(event.agentId))
    .sort((left, right) => right.hostSequence - left.hostSequence)
    .slice(0, limit);
}

function EventLines({ agentId, events, agents, privacyMode }: {
  agentId: string;
  events: readonly NormalizedEvent[];
  agents: readonly AgentInstance[];
  privacyMode: boolean;
}) {
  return (
    <ol className="dr-event-list">
      {events.map((event) => {
        const index = agents.findIndex((candidate) => candidate.id === event.agentId);
        const name = agentId === 'group' ? 'Group' : maskAgentName(
          agents.find((candidate) => candidate.id === event.agentId)?.name ?? 'Agent',
          Math.max(index, 0),
          privacyMode,
        );
        const category = eventCategory(event.type);
        const detail = eventDetail(event, privacyMode);
        return (
          <li key={event.eventId} className="dr-event-row">
            <span className="dr-event-time tabular">{formatClock24h(event.sourceTimestamp ?? event.observedTimestamp)}</span>
            <Tag tone={CATEGORY_TONE[category]}>{CATEGORY_LABEL[category]}</Tag>
            <span className="dr-event-text">
              <span className="dr-event-title">{eventTitle(event, name)}</span>
              {detail ? <span className="dr-event-detail">{detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function RecentEvents({ agentId, limit = 6 }: { agentId: string; limit?: number }) {
  const events = useDashboard((state) => state.events);
  const agents = useDashboard((state) => state.snapshot?.agents ?? EMPTY_AGENTS);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const rows = useMemo(() => agentEvents(events, [agentId], limit), [events, agentId, limit]);

  return (
    <Panel
      title="Recent Events"
      className="dr-card"
      actions={(
        <a
          className="btn btn-quiet xs"
          href={`/timeline?agent=${encodeURIComponent(agentId)}`}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigateWithQuery(`/timeline?agent=${encodeURIComponent(agentId)}`);
          }}
        >
          <ExternalLink size={13} aria-hidden="true" /> View all
        </a>
      )}
    >
      {rows.length === 0 ? (
        <EmptyState title="No events yet" description="Recent metadata events for this agent appear here." />
      ) : (
        <EventLines agentId={agentId} events={rows} agents={agents} privacyMode={privacyMode} />
      )}
    </Panel>
  );
}

export function EventsTab({ agentId, memberIds }: { agentId: string; memberIds?: readonly string[] }) {
  const events = useDashboard((state) => state.events);
  const agents = useDashboard((state) => state.snapshot?.agents ?? EMPTY_AGENTS);
  const privacyMode = useDashboard((state) => state.privacyMode);
  const ids = memberIds && memberIds.length > 0 ? memberIds : [agentId];
  const rows = useMemo(() => agentEvents(events, ids, 120), [events, ids]);

  return (
    <Panel
      title="Events"
      subtitle={`${rows.length} recent metadata events`}
      className="dr-card"
      actions={(
        <a
          className="btn btn-quiet xs"
          href={memberIds ? '/timeline' : `/timeline?agent=${encodeURIComponent(agentId)}`}
          onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigateWithQuery(memberIds ? '/timeline' : `/timeline?agent=${encodeURIComponent(agentId)}`);
          }}
        >
          <ExternalLink size={13} aria-hidden="true" /> Open timeline
        </a>
      )}
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No events yet"
          description="This agent has not reported any metadata events in the current WorkSession."
        />
      ) : (
        <EventLines agentId={memberIds ? 'group' : agentId} events={rows} agents={agents} privacyMode={privacyMode} />
      )}
    </Panel>
  );
}
