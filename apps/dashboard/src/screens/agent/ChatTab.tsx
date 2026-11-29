import { Copy, Eye, EyeOff, Lock, MessageSquare } from 'lucide-react';
import { useEffect, useReducer, useRef, useState } from 'react';
import { getJson } from '../../net/api';
import { useDashboard } from '../../store';
import { EmptyState, IconButton, Panel, Skeleton, Tag } from '../../components/ui';
import { formatClock24h } from '../../lib/format';
import {
  CONVERSATION_LIMITS, INITIAL_CONVERSATION, canCopyEntry, conversationReducer, parseConversationLimit,
  parseConversationResponse, visibleEntries,
} from './conversation';
import type { ConversationEntry, ConversationLimit } from './conversation';

const STATE_LABEL: Readonly<Record<ConversationEntry['state'], string>> = {
  complete: 'Complete',
  partial: 'Truncated',
  redacted: 'Redacted',
  unavailable: 'Unavailable',
};

function conversationPath(agentId: string, limit: number): string {
  return `/api/v1/agents/${encodeURIComponent(agentId)}/conversation?limit=${limit}`;
}

/** Read-only, current WorkSession only. Content never leaves this component's state. */
export function ChatTab({ agentId }: { agentId: string }) {
  const workSessionId = useDashboard((state) => state.snapshot?.workSession?.id ?? null);
  const captureContent = useDashboard((state) => state.snapshot?.workSession?.captureContent ?? false);
  const privacyMode = useDashboard((state) => state.privacyMode);

  const [limit, setLimit] = useState<ConversationLimit>(10);
  const [view, dispatch] = useReducer(conversationReducer, INITIAL_CONVERSATION);
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({});
  const [revealed, setRevealed] = useState<Readonly<Record<string, boolean>>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const tokenRef = useRef(0);

  // A boundary change drops every transient copy of content immediately.
  useEffect(() => {
    setExpanded({});
    setRevealed({});
    setCopiedId(null);
    setNotice(null);
  }, [workSessionId]);

  useEffect(() => {
    if (!workSessionId || !captureContent) {
      tokenRef.current += 1;
      dispatch({ type: 'disabled', sessionId: workSessionId, token: tokenRef.current });
      return;
    }
    const token = (tokenRef.current += 1);
    dispatch({ type: 'begin', sessionId: workSessionId, token });
    let cancelled = false;
    getJson<unknown>(conversationPath(agentId, limit))
      .then((payload) => {
        if (cancelled) return;
        const parsed = parseConversationResponse(payload, agentId);
        dispatch({ type: 'loaded', sessionId: workSessionId, token, payload: parsed });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        dispatch({
          type: 'failed',
          sessionId: workSessionId,
          token,
          message: error instanceof Error ? error.message : 'Conversation request failed',
        });
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, limit, workSessionId, captureContent, retryTick]);

  async function copyEntry(entry: ConversationEntry): Promise<void> {
    if (!entry.text) return;
    try {
      await navigator.clipboard.writeText(entry.text);
      setCopiedId(entry.id);
      setNotice(null);
    } catch {
      setNotice('Copy is unavailable in this browser. Select the text manually.');
    }
  }

  // The "Copied" flag is a short-lived acknowledgement, not sticky state.
  useEffect(() => {
    if (copiedId === null) return;
    const timer = setTimeout(() => setCopiedId(null), 2_000);
    return () => clearTimeout(timer);
  }, [copiedId]);

  // Only the active WorkSession's entries may be painted under this header.
  const entries = visibleEntries(view, workSessionId);
  const captureOff = !captureContent || (view.status === 'ready' && !view.captureEnabled);

  return (
    <Panel
      title="Chat Inspector"
      subtitle="Current WorkSession only"
      badge={<Tag tone="cyan"><Lock size={12} aria-hidden="true" /> Read-only</Tag>}
      className="dr-card chat-panel"
      actions={(
        <>
          <label className="sr-only" htmlFor="chat-limit">Messages to load</label>
          <select
            id="chat-limit"
            className="dr-select chat-limit"
            value={limit}
            onChange={(event) => setLimit(parseConversationLimit(event.target.value, limit))}
          >
            {CONVERSATION_LIMITS.map((value) => (
              <option key={value} value={value}>{`Last ${value} messages`}</option>
            ))}
          </select>
        </>
      )}
    >
      {view.status === 'loading' ? (
        <div className="stack" aria-busy="true">
          <Skeleton height="4rem" label="Loading conversation" />
          <Skeleton height="4rem" label="" />
          <Skeleton height="4rem" label="" />
        </div>
      ) : null}

      {view.status === 'error' ? (
        <EmptyState
          title="Conversation unavailable"
          description={view.error ?? 'The host could not return conversation content for this agent.'}
          icon={<MessageSquare size={18} />}
          action={(
            <button type="button" className="btn" onClick={() => setRetryTick((value) => value + 1)}>
              Try again
            </button>
          )}
        />
      ) : null}

      {(view.status === 'ready' || view.status === 'idle') && captureOff ? (
        <EmptyState
          title={view.reason ? 'Conversation unavailable' : 'Conversation capture is off'}
          description={view.reason ?? 'Content capture is disabled for this WorkSession, so prompts and responses are not stored. Enable it in Settings if you want a read-only inspector.'}
          icon={<Lock size={18} />}
          action={view.reason ? null : (
            <a
              className="btn"
              href="/settings"
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                window.history.pushState(null, '', '/settings');
                window.dispatchEvent(new PopStateEvent('popstate'));
              }}
            >
              Open settings
            </a>
          )}
        />
      ) : null}

      {view.status === 'ready' && view.captureEnabled && entries.length === 0 ? (
        <EmptyState
          title="No captured messages yet"
          description="This tool may not provide conversation content, or nothing was captured in the current WorkSession."
          icon={<MessageSquare size={18} />}
        />
      ) : null}

      {view.status === 'ready' && view.captureEnabled && entries.length > 0 ? (
        <>
          <p className="xs muted chat-hint">
            {`Showing the last ${entries.length} message${entries.length === 1 ? '' : 's'} captured for this agent.`}
          </p>
          <ol className="chat-list" aria-label="Conversation entries">
            {entries.map((entry) => {
              const text = entry.text;
              const isExpanded = expanded[entry.id] === true;
              const blurred = privacyMode && text !== null && revealed[entry.id] !== true;
              const long = text !== null && text.length > 200;
              return (
                <li key={entry.id} className="chat-entry" data-role={entry.role}>
                  <header className="chat-head">
                    <span className="chat-avatar" aria-hidden="true">
                      {entry.role === 'prompt' ? 'P' : 'R'}
                    </span>
                    <span className="chat-role">{entry.role === 'prompt' ? 'Prompt' : 'Response'}</span>
                    <span className="chat-time tabular">{formatClock24h(entry.at)}</span>
                    {entry.role === 'response' && entry.state !== 'complete' ? (
                      <Tag tone={entry.state === 'unavailable' ? 'neutral' : 'amber'}>{STATE_LABEL[entry.state]}</Tag>
                    ) : null}
                    <span className="grow" />
                    {privacyMode && text !== null ? (
                      <button
                        type="button"
                        className="btn btn-quiet xs chat-reveal"
                        aria-pressed={revealed[entry.id] === true}
                        onClick={() => setRevealed((current) => ({ ...current, [entry.id]: !current[entry.id] }))}
                      >
                        {revealed[entry.id] === true
                          ? <><EyeOff size={13} aria-hidden="true" /> Hide</>
                          : <><Eye size={13} aria-hidden="true" /> Reveal</>}
                      </button>
                    ) : null}
                    {long ? (
                      <button
                        type="button"
                        className="btn btn-quiet xs"
                        aria-expanded={isExpanded}
                        onClick={() => setExpanded((current) => ({ ...current, [entry.id]: !current[entry.id] }))}
                      >
                        {isExpanded ? 'Collapse' : 'Expand'}
                      </button>
                    ) : null}
                    {canCopyEntry(text, privacyMode, revealed[entry.id] === true) ? (
                      <IconButton
                        label={copiedId === entry.id ? 'Copied' : 'Copy text'}
                        size="sm"
                        onClick={() => void copyEntry(entry)}
                      >
                        <Copy size={14} aria-hidden="true" />
                      </IconButton>
                    ) : null}
                  </header>
                  {text === null ? (
                    <p className="chat-text chat-unavailable">Content not captured for this entry.</p>
                  ) : (
                    <p
                      className="chat-text"
                      data-expanded={isExpanded ? 'true' : 'false'}
                      data-blurred={blurred ? 'true' : undefined}
                      aria-label={blurred ? 'Conversation content hidden by privacy mode' : undefined}
                    >
                      {text}
                    </p>
                  )}
                  {copiedId === entry.id ? <p className="xs mint-text">Copied to clipboard.</p> : null}
                </li>
              );
            })}
          </ol>
          {notice ? <p className="xs notice-text" role="status">{notice}</p> : null}
          <p className="xs faint chat-note">
            Content is bounded in host memory, scoped to this WorkSession and cleared when the session ends.
          </p>
        </>
      ) : null}
    </Panel>
  );
}
