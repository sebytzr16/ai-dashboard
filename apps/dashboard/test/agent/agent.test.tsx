import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AgentContext } from '../../src/screens/agent/AgentsSidebar';
import { ChatTab } from '../../src/screens/agent/ChatTab';
import {
  INITIAL_CONVERSATION, conversationReducer, parseConversationResponse,
} from '../../src/screens/agent/conversation';
import type { ConversationEntry, ConversationView } from '../../src/screens/agent/conversation';
import { contextPercentSeries, milestoneProgress, parseTab, toolLogRows } from '../../src/screens/agent/helpers';
import type { NormalizedEvent } from '@aidash/contracts';

function entry(id: string, text: string): ConversationEntry {
  return { id, role: 'response', at: '2026-11-28T11:00:00.000Z', text, truncated: false, state: 'complete' };
}

describe('Chat Inspector state', () => {
  function loaded(): ConversationView {
    let state = conversationReducer(INITIAL_CONVERSATION, { type: 'begin', sessionId: 'ws1', token: 1 });
    state = conversationReducer(state, {
      type: 'loaded',
      sessionId: 'ws1',
      token: 1,
      payload: { agentId: 'a1', captureEnabled: true, entries: [entry('m1', 'secret prompt text')] },
    });
    return state;
  }

  it('clears fetched content when the WorkSession changes', () => {
    const state = loaded();
    expect(state.entries).toHaveLength(1);

    const next = conversationReducer(state, { type: 'begin', sessionId: 'ws2', token: 2 });
    expect(next.entries).toHaveLength(0);
    expect(next.sessionId).toBe('ws2');
  });

  it('ignores a late response that belongs to the previous session', () => {
    const state = loaded();
    const next = conversationReducer(state, { type: 'begin', sessionId: 'ws2', token: 2 });
    const stale = conversationReducer(next, {
      type: 'loaded',
      sessionId: 'ws1',
      token: 1,
      payload: { agentId: 'a1', captureEnabled: true, entries: [entry('m1', 'stale text')] },
    });
    expect(stale.entries).toHaveLength(0);
    expect(stale.status).toBe('loading');
  });

  it('drops content when capture turns off or the request fails', () => {
    const state = loaded();
    const disabled = conversationReducer(state, { type: 'disabled', sessionId: 'ws1', token: 2 });
    expect(disabled.entries).toHaveLength(0);
    expect(disabled.captureEnabled).toBe(false);

    const failed = conversationReducer(state, { type: 'failed', sessionId: 'ws1', token: 1, message: 'boom' });
    expect(failed.entries).toHaveLength(0);
    expect(failed.status).toBe('error');
    expect(failed.error).toBe('boom');
  });

  it('parses responses defensively and rejects a different agent', () => {
    const payload = parseConversationResponse({
      agentId: 'a1',
      captureEnabled: true,
      entries: [{ id: 'm1', role: 'prompt', at: '2026-11-28T10:00:00.000Z', text: 'hi', truncated: false, state: 'complete' }],
    }, 'a1');
    expect(payload.entries[0]?.role).toBe('prompt');
    expect(() => parseConversationResponse({ agentId: 'other', captureEnabled: true, entries: [] }, 'a1')).toThrow();
  });
});

describe('Agent drilldown', () => {
  it('shows an em dash for unknown context in the agent list', () => {
    const unknown = renderToStaticMarkup(<AgentContext percent={null} quality={null} />);
    expect(unknown).toContain('—');
    expect(unknown).not.toContain('aria-valuenow');

    const known = renderToStaticMarkup(<AgentContext percent={42} quality="derived" />);
    expect(known).toContain('42%');
    expect(known).toContain('role="meter"');
    expect(known).toContain('derived');
  });

  it('shows the capture-off empty state in the Chat Inspector', () => {
    const html = renderToStaticMarkup(<ChatTab agentId="a1" />);
    expect(html).toContain('Conversation capture is off');
    expect(html).toContain('Read-only');
  });

  it('parses tabs and derives milestone progress only from explicit subtasks', () => {
    expect(parseTab('chat')).toBe('chat');
    expect(parseTab('nope')).toBe('overview');
    expect(parseTab(null)).toBe('overview');

    const task = {
      id: 't1', workSessionId: 'ws:1', title: 'Ship', status: 'active' as const,
      milestones: [{ label: 'a', completedAt: '2026-11-28T10:00:00.000Z' }, { label: 'b' }],
    };
    expect(milestoneProgress(task)).toEqual({ completed: 1, total: 2, percent: 50 });
    expect(milestoneProgress({ ...task, milestones: [] })).toBeNull();
  });

  it('builds context percentages only where used and capacity align', () => {
    const series = {
      'contextUsedTokens|agent:a1': [{ t: 1000, v: 50 }, { t: 2000, v: 80 }, { t: 3000, v: 10 }],
      'contextMaxTokens|agent:a1': [{ t: 1000, v: 100 }, { t: 2000, v: 0 }, { t: 3000, v: 200 }],
    };
    expect(contextPercentSeries(series, 'a1')).toEqual([{ t: 1000, v: 50 }, { t: 3000, v: 5 }]);
  });
});

describe('agent log rows', () => {
  it('renders tool metadata as bounded log lines with failure levels', () => {
    const events = [
      { eventId: 'e1', hostSequence: 1, agentId: 'a1', type: 'tool.started', severity: 'info', payload: { tool: 'Read' } },
      { eventId: 'e2', hostSequence: 2, agentId: 'a1', type: 'tool.failed', severity: 'critical', payload: { tool: 'Bash' } },
      { eventId: 'e3', hostSequence: 3, agentId: 'a2', type: 'tool.started', severity: 'info', payload: { tool: 'Edit' } },
    ] as unknown as NormalizedEvent[];
    const rows = toolLogRows(events, 'a1', 10);
    expect(rows.map((row) => row.level)).toEqual(['ERROR', 'DEBUG']);
    expect(rows[0]?.text).toBe('Bash');
    expect(rows).toHaveLength(2);
  });
});
