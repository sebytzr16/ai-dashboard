import { Bot } from 'lucide-react';
import { Tag } from '../../components/ui';
import { maskAgentName } from '../../store/privacy';
import {
  CATEGORY_LABEL, CATEGORY_TONE, eventDetail, eventDotTone, eventMeta, eventTime, eventTitle, isAlertRow,
} from './helpers';
import type { TimelineRow } from './filters';

export interface EventRowProps {
  row: TimelineRow;
  selected: boolean;
  privacyMode: boolean;
  onSelect: (eventId: string) => void;
}

/** One timeline row. The rail dot always pairs a color with the row's text label. */
export function EventRow({ row, selected, privacyMode, onSelect }: EventRowProps) {
  const { event, category } = row;
  const agentName = row.agentId
    ? maskAgentName(row.agentName ?? 'Agent', row.agentIndex ?? 0, privacyMode)
    : 'System';
  const title = eventTitle(event, agentName);
  const detail = eventDetail(event);
  const dot = eventDotTone(event);
  const alert = isAlertRow(event);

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
          <span className="tl-meta-line">
            <span className="tl-time">{eventTime(event)}</span>
            <span className="tl-agent">
              <Bot size={13} aria-hidden="true" />
              <span className="truncate">{agentName}</span>
            </span>
            <Tag tone={CATEGORY_TONE[category]}>{CATEGORY_LABEL[category]}</Tag>
            <span className="tl-dot-label">{dot === 'mint' ? 'Completed' : dot === 'coral' ? 'Failed' : dot === 'amber' ? 'Alert' : 'Activity'}</span>
          </span>
          <span className="tl-title">{title}</span>
          {detail ? <span className="tl-detail">{detail}</span> : null}
        </span>
      </button>
      {selected ? (
        <div className="tl-inline-meta">
          <dl className="tl-meta-grid">
            {eventMeta(event).map((item) => (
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
