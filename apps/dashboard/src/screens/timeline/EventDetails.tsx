import { useMemo } from 'react';
import type { AgentInstance, NormalizedEvent, Task } from '@aidash/contracts';
import { EmptyState, Panel, QualityBadge, Tag, formatCompact, formatRelativeAge } from '../../components/ui';
import { formatClock24h } from '../../lib/format';
import { maskAgentName, maskTaskText } from '../../store/privacy';
import {
  CATEGORY_LABEL, CATEGORY_TONE, agentLookup, eventCategory, eventDetail, eventDotTone, eventMeta,
  eventTime, eventTitle,
} from './helpers';

export interface EventDetailsProps {
  event: NormalizedEvent | null;
  agents: readonly AgentInstance[];
  tasks: readonly Task[];
  events: readonly NormalizedEvent[];
  privacyMode: boolean;
}

interface ContextPair {
  before: number;
  after: number;
  max: number | null;
}

function contextPair(events: readonly NormalizedEvent[], event: NormalizedEvent): ContextPair | null {
  if (!event.agentId) return null;
  const samples: { sequence: number; used: number; max: number | null }[] = [];
  for (const candidate of events) {
    if (candidate.type !== 'metric.context' || candidate.agentId !== event.agentId) continue;
    const used = candidate.payload.usedTokens;
    if (used === null) continue;
    samples.push({ sequence: candidate.hostSequence, used, max: candidate.payload.maxTokens });
  }
  samples.sort((left, right) => left.sequence - right.sequence);
  const before = [...samples].reverse().find((sample) => sample.sequence < event.hostSequence);
  const after = samples.find((sample) => sample.sequence > event.hostSequence);
  if (!before || !after) return null;
  return { before: before.used, after: after.used, max: after.max };
}

export function EventDetails({ event, agents, tasks, events, privacyMode }: EventDetailsProps) {
  const lookup = useMemo(() => agentLookup(agents), [agents]);
  const pair = useMemo(() => (event ? contextPair(events, event) : null), [events, event]);

  if (!event) {
    return (
      <Panel title="Event Details" className="tl-details">
        <EmptyState
          title="Select an event"
          description="Tap any row to inspect its metadata. Conversation content stays in the Chat Inspector."
        />
      </Panel>
    );
  }

  const category = eventCategory(event.type);
  const agentEntry = event.agentId ? lookup.get(event.agentId) : undefined;
  const agentName = agentEntry
    ? maskAgentName(agentEntry.agent.name, agentEntry.index, privacyMode)
    : 'System';
  const relatedIds = [...new Set(
    [event.agentId, event.parentAgentId].filter((id): id is string => Boolean(id)),
  )].filter((id) => id !== event.agentId);
  const relatedAgents = relatedIds.flatMap((id) => {
    const entry = lookup.get(id);
    if (!entry) return [];
    return [{ id, name: maskAgentName(entry.agent.name, entry.index, privacyMode) }];
  });
  const task = event.taskId ? tasks.find((candidate) => candidate.id === event.taskId) : undefined;
  const age = formatRelativeAge(event.observedTimestamp);
  const detail = eventDetail(event, privacyMode);

  return (
    <Panel title="Event Details" className="tl-details">
      <div className="tl-details-body">
        <div className="tl-details-head">
          <Tag tone={CATEGORY_TONE[category]}>{CATEGORY_LABEL[category]}</Tag>
          <span className="status-dot" data-status={eventDotTone(event) === 'mint' ? 'active' : eventDotTone(event) === 'coral' ? 'failed' : eventDotTone(event) === 'amber' ? 'blocked' : 'connecting'} aria-hidden="true" />
          <span className="tl-details-title">{eventTitle(event, agentName)}</span>
        </div>

        <dl className="tl-details-facts">
          <div>
            <dt>Agent</dt>
            <dd>{agentName}</dd>
          </div>
          <div>
            <dt>Category</dt>
            <dd>{CATEGORY_LABEL[category]}</dd>
          </div>
          <div>
            <dt>Time</dt>
            <dd>
              {formatClock24h(event.sourceTimestamp ?? event.observedTimestamp)}
              {age ? <span className="faint"> · {age} ago</span> : null}
            </dd>
          </div>
          <div>
            <dt>Severity</dt>
            <dd>{event.severity}</dd>
          </div>
        </dl>

        {detail ? <p className="tl-details-desc">{detail}</p> : null}

        {relatedAgents.length > 0 ? (
          <div className="tl-details-block">
            <span className="tl-details-label">Related agents</span>
            <div className="row">
              {relatedAgents.map((related) => <Tag key={related.id} tone="iris">{related.name}</Tag>)}
            </div>
          </div>
        ) : null}

        {pair ? (
          <div className="tl-details-block">
            <span className="tl-details-label">Context usage</span>
            <div className="row tl-context-pair">
              <span className="tabular">{formatCompact(pair.before) ?? '—'}</span>
              <span aria-hidden="true">→</span>
              <span className="tabular">{formatCompact(pair.after) ?? '—'}</span>
              {pair.max !== null && pair.max > 0
                ? <span className="faint xs">of {formatCompact(pair.max)}</span>
                : null}
            </div>
            <QualityBadge quality="derived" />
          </div>
        ) : null}

        {task ? (
          <div className="tl-details-block">
            <span className="tl-details-label">Related task</span>
            <div className="row">
              <Tag tone="cyan">{maskTaskText(task.title, privacyMode)}</Tag>
              <span className="xs muted">Status: {task.status}</span>
            </div>
          </div>
        ) : null}

        <div className="tl-details-block">
          <span className="tl-details-label">Metadata</span>
          <dl className="tl-meta-grid">
            {eventMeta(event, privacyMode).map((item) => (
              <div key={item.label} className="tl-meta-item">
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        </div>

        <p className="xs faint">
          Metadata only. Prompts, responses and tool output are never part of the timeline.
        </p>
      </div>
    </Panel>
  );
}
