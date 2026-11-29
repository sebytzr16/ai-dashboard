import { Bot } from 'lucide-react';
import { Tag } from '../../components/ui';
import { maskAgentName } from '../../store/privacy';
import {
  CATEGORY_LABEL, CATEGORY_TONE, eventDetail, eventDotTone, eventMeta, eventTime, eventTitle, isAlertRow,
} from './helpers';
import type { DotTone } from './helpers';
import type { TimelineRow } from './filters';

export interface EventRowProps {
  row: TimelineRow;
  selected: boolean;
  privacyMode: boolean;
  onSelect: (eventId: string) => void;
}

const STATUS_LABEL: Readonly<Record<DotTone, string>> = {
  mint: 'Completed',
  coral: 'Failed',
  amber: 'Alert',
  cyan: 'Activity',
};

/**
 * One compact timeline row: a single line with time, kind, title and detail.
 * The agent name and status caption sit right-aligned on the same line.
 * The rail dot always pairs a color with the status text label.
 */
export function EventRow({ row, selected, privacyMode, onSelect }: EventRowProps) {
  const { event, category } = row;
  const agentName = row.agentId
    ? maskAgentName(row.agentName ?? 'Agent', row.agentIndex ?? 0, privacyMode)
    : 'System';
  const title = eventTitle(event, agentName);
  const detail = eventDetail(event, privacyMode);
  const dot = eventDotTone(event);
  const alert = isAlertRow(event);
  const statusLabel = STATUS_LABEL[dot];

  return (
    <li className="tl-row-item">
      <button
        type="button"
        className="tl-row"
        data-dot={dot}
        data-alert={alert ? 'true' : undefined}
        data-selected={selected ? 'true' : undefined}
        aria-expanded={selected}
        onClick={() => onSelect(event.eventId)}
      >
        <span className="tl-rail" aria-hidden="true">
          <span className="tl-dot" data-dot={dot} />
        </span>
        <span className="tl-main">
          <span className="tl-time">{eventTime(event)}</span>
          <Tag tone={CATEGORY_TONE[category]}>{CATEGORY_LABEL[category]}</Tag>
          <span className="tl-text">
            <span className="tl-title">{title}</span>
            {detail ? (
              <>
                <span className="tl-sep" aria-hidden="true">{' · '}</span>
                <span className="tl-row-detail">{detail}</span>
              </>
            ) : null}
          </span>
          <span className="tl-aside">
            <span className="tl-agent" title={agentName}>
              <Bot size={12} aria-hidden="true" />
              <span className="truncate">{agentName}</span>
            </span>
            <span className="tl-state" data-dot={dot} title={statusLabel}>{statusLabel}</span>
          </span>
        </span>
      </button>
      {selected ? (
        <div className="tl-inline-meta">
          <dl className="tl-meta-grid">
            {eventMeta(event, privacyMode).map((item) => (
              <div key={item.label} className="tl-meta-item">
                <dt>{item.label}</dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}
    </li>
  );
}
