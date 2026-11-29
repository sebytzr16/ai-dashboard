# Dashboard store

Zustand store shared by every screen. W4 owns the store; W5–W7 read it through the
selectors below so one agent update re-renders only the panels that changed.

```ts
import { useDashboard } from '../../store';
import { selectAgentSeries, findRollup, contextFromRollup } from '../../store/selectors';
```

## State

| Field | Meaning |
| --- | --- |
| `snapshot` | Current `DashboardSnapshot`. Events are folded into it client-side, so entity references stay stable unless that entity changed. |
| `events` | Bounded (256) recent `NormalizedEvent` list, deduplicated by `eventId` and ordered by `hostSequence`. |
| `samples` | Bounded (600) raw `MetricSample` list for generic consumers. |
| `series` | Time-series index keyed by `seriesKey(kind, id, metric)`. Untouched series keep their array identity. |
| `configuredPanels` | Panels from settings, or `null` to use `snapshot.panels`. |
| `cursor` | `StreamCursor` (`workSessionId`, `lastHostSequence`) used for `hello` and `ack`. |
| `connection` | `connecting \| connected \| reconnecting \| disconnected`. |
| `hasGap` | Set when the stream reports a gap; drive the "Some events are unavailable" banner from it. |
| `projectId` | Active project filter or `null` for all projects. |
| `privacyMode` | Display-only masking flag; use the `privacy.ts` helpers. |

## Actions

- `applySnapshot(snapshot)` — replaces state for the snapshot boundary, rebuilds metric series, keeps the cursor high-water mark.
- `applyEventBatch(events, cursor)` / `applyBatch(...)` — deduplicates by `hostSequence`, projects agent/task/alert/worktree changes into the snapshot, merges the event feed.
- `applyMetrics(samples, workSessionId)` — appends series points, bounded to 600 points per series.
- `applyAlert(alert)` — idempotent upsert for the dedicated stream message.
- `applySettingsPanels(panels)` — layout from the settings API.
- `reset(hasGap?)` — clears snapshot, events, samples, series, cursor, project filter and any transient content. Keeps the privacy preference, connection state and layout.
- `setConnection`, `selectProject`, `setPrivacyMode`.
- `setGap(value)` — drive the "Some events are unavailable" banner; a snapshot after a gap keeps it set until the user dismisses it or the stream resets.

## Selectors (`store/selectors.ts`)

| Selector | Use |
| --- | --- |
| `selectAgents(state)` | Project-filtered agents. |
| `selectAgent(state, id)` | One agent entity. |
| `selectGroups(state)` / `selectGroup(state, id)` / `selectGroupMembers(state, id)` | Group views. |
| `selectAgentSeries(state, id)` | Agent `tokensPerSecond` points for sparklines/charts. |
| `selectGroupSeries(state, id)` | Group `tokensPerSecond` points. |
| `selectWorkSessionSeries(state, metric?)` | WorkSession-level points. |
| `findRollup(snapshot, kind, id)` | Rollup for `agent`, `group`, `workSession`, … |
| `workSessionRollup(state)` | Rollup for the active WorkSession. |
| `contextFromRollup(rollup)` | `{ used, max, percent, quality }` or `null` when unknown. |
| `resolvePanels(snapshot, configured)` / `selectPanels(state)` | Slot-ordered `{ panelId, target }`; auto-assigns largest group first, then busiest agents when nothing is configured. |
| `selectActiveAgentCount(state)` | Agents in `active`, `awaiting_tool` or `awaiting_other_agent`. |

Metric names used for series: `METRIC_NAMES` in `store/metrics.ts` (`tokensPerSecond`,
`totalTokens`, `contextUsedTokens`, `contextMaxTokens`, `cost`, …). Unknown metric names
still land in `series` and `samples`; charts ignore them.

## Performance rules

- Subscribe to the narrowest value: an entity object from `snapshot.agents`, a rollup
  object, a `series` entry or a primitive. Never subscribe to the whole snapshot in a
  per-agent component.
- Use `useShallow` from `zustand/react/shallow` only for selector results that build a
  fresh object; entity and series references are already stable.
- Series points skip `null` measurements, so charts render gaps instead of zeros.

## Privacy

`privacy.ts` exports `maskAgentName`, `maskProjectName`, `maskWorktreeLabel` and
`maskPath`. Masking is applied at render time only; never mutate the snapshot.
