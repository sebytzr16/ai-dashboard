import { useMemo } from 'react';
import { useDashboard } from '../../store';
import { EmptyState, Panel, Tag } from '../../components/ui';
import { formatClock } from '../../components/ui/format';
import { toolLogRows } from './helpers';
import type { LogLevel } from './helpers';

const LEVEL_TONE: Readonly<Record<LogLevel, 'cyan' | 'neutral' | 'amber' | 'coral'>> = {
  DEBUG: 'neutral',
  INFO: 'cyan',
  WARN: 'amber',
  ERROR: 'coral',
};

export function ToolLog({ agentId, limit = 8, title = 'Live Logs' }: { agentId: string; limit?: number; title?: string }) {
  const events = useDashboard((state) => state.events);
  const captureContent = useDashboard((state) => state.snapshot?.workSession?.captureContent ?? false);
  const rows = useMemo(() => toolLogRows(events, agentId, limit), [events, agentId, limit]);

  return (
    <Panel
      title={title}
      subtitle="Recent tool events as log lines"
      badge={<Tag tone="neutral">Metadata only</Tag>}
      className="dr-card"
    >
      {rows.length === 0 ? (
        <EmptyState
          title="No tool events yet"
          description="Tool activity appears here once the adapter reports a tool call for this agent."
        />
      ) : (
        <ol className="dr-log" aria-label="Tool log lines">
          {rows.map((row) => (
            <li key={row.eventId} className="dr-log-line">
              <span className="dr-log-time tabular">{formatClock(row.at)}</span>
              <Tag tone={LEVEL_TONE[row.level]}>{row.level}</Tag>
              <span className="dr-log-text">{row.text}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="xs faint dr-log-note">
        {captureContent
          ? 'Tool call metadata only. Captured content stays in the Chat Inspector.'
          : 'Content capture is off, so only tool metadata is shown.'}
      </p>
    </Panel>
  );
}

export function LogsTab({ agentId }: { agentId: string }) {
  return <ToolLog agentId={agentId} limit={50} title="Logs" />;
}
