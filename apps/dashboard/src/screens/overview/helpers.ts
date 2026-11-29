import { EVENT_FEED_CLASS } from '@aidash/contracts';
import type { AgentInstance, EventType, NormalizedEvent } from '@aidash/contracts';
import { formatClock } from '../../components/ui/format';
import { maskAgentName } from '../../store/privacy';

export type TimelineCategory = 'agent' | 'task' | 'tool' | 'git' | 'review' | 'alert' | 'message' | 'health';

export const CATEGORY_LABEL: Readonly<Record<TimelineCategory, string>> = {
  agent: 'Agent',
  task: 'Task',
  tool: 'Tool',
  git: 'Git',
  review: 'Review',
  alert: 'Alert',
  message: 'Message',
  health: 'Health',
};

export const CATEGORY_TONE: Readonly<Record<TimelineCategory, 'iris' | 'cyan' | 'mint' | 'amber' | 'coral' | 'neutral'>> = {
  agent: 'iris',
  task: 'cyan',
  tool: 'mint',
  git: 'neutral',
  review: 'amber',
  alert: 'coral',
  message: 'iris',
  health: 'amber',
};

const CATEGORY_BY_TYPE: Readonly<Record<EventType, TimelineCategory>> = {
  'agent.started': 'agent',
  'agent.status': 'agent',
  'agent.idle': 'agent',
  'agent.stopped': 'agent',
  'task.assigned': 'task',
  'task.started': 'task',
  'task.updated': 'task',
  'task.blocked': 'task',
  'task.completed': 'task',
  'task.failed': 'task',
  'prompt.created': 'message',
  'response.started': 'message',
  'response.delta': 'message',
  'response.completed': 'message',
  'tool.started': 'tool',
  'tool.completed': 'tool',
  'tool.failed': 'tool',
  'git.changed': 'git',
  'review.requested': 'review',
  'review.passed': 'review',
  'review.rejected': 'review',
  'alert.raised': 'alert',
  'metric.usage': 'agent',
  'metric.context': 'agent',
  'process.resource': 'health',
  'adapter.health': 'health',
};

export function eventCategory(type: EventType): TimelineCategory {
  return CATEGORY_BY_TYPE[type];
}

export function isFeedEvent(event: NormalizedEvent): boolean {
  return EVENT_FEED_CLASS[event.type] === 'render';
}

export function eventTime(event: NormalizedEvent): string {
  return formatClock(event.sourceTimestamp ?? event.observedTimestamp);
}

/** Metadata-only summaries; prompts, responses and tool output never enter this list. */
export function eventSummary(
  event: NormalizedEvent,
  agents: ReadonlyMap<string, { agent: AgentInstance; index: number }>,
  privacyMode: boolean,
): string {
  const agent = event.agentId ? agents.get(event.agentId) : undefined;
  const agentName = agent ? maskAgentName(agent.agent.name, agent.index, privacyMode) : 'Agent';
  switch (event.type) {
    case 'agent.started': return `${agentName} started${event.payload.role ? ` as ${event.payload.role}` : ''}`;
    case 'agent.status': return `${agentName} is ${event.payload.status.replace(/_/g, ' ')}${event.payload.activity ? `: ${event.payload.activity}` : ''}`;
    case 'agent.idle': return `${agentName} is idle`;
    case 'agent.stopped': return `${agentName} stopped`;
    case 'task.assigned': return `Task assigned${event.payload.title ? `: ${event.payload.title}` : ''}`;
    case 'task.started': return `Task started${event.payload.title ? `: ${event.payload.title}` : ''}`;
    case 'task.updated': return `Task updated${event.payload.stage ? `: ${event.payload.stage}` : ''}`;
    case 'task.blocked': return `Task blocked${event.payload.reason ? `: ${event.payload.reason}` : ''}`;
    case 'task.completed': return `Task completed${event.payload.title ? `: ${event.payload.title}` : ''}`;
    case 'task.failed': return `Task failed${event.payload.title ? `: ${event.payload.title}` : ''}`;
    case 'tool.started': return `${agentName} started ${event.payload.tool}`;
    case 'tool.completed': return `${agentName} finished ${event.payload.tool}`;
    case 'tool.failed': return `${agentName}: ${event.payload.tool} failed`;
    case 'git.changed': return `Git change${event.payload.branch ? ` on ${event.payload.branch}` : ''}`;
    case 'review.requested': return `Review requested${event.payload.stage ? `: ${event.payload.stage}` : ''}`;
    case 'review.passed': return `Review passed${event.payload.summary ? `: ${event.payload.summary}` : ''}`;
    case 'review.rejected': return `Review rejected${event.payload.summary ? `: ${event.payload.summary}` : ''}`;
    case 'alert.raised': return event.payload.title;
    case 'prompt.created': return `${agentName}: prompt metadata only`;
    case 'response.started': return `${agentName}: response started`;
    case 'response.delta': return `${agentName}: response streaming`;
    case 'response.completed': return `${agentName}: response completed`;
    case 'metric.usage': return `${agentName}: usage sample`;
    case 'metric.context': return `${agentName}: context sample`;
    case 'process.resource': return 'Resource sample';
    case 'adapter.health': return `Adapter ${event.payload.status}`;
    default: return 'Event';
  }
}
