# Upstream reuse matrix

Candidate mappings from specification section 31. Inspect each source at a pinned commit and record its license, copyright owner, chosen reuse approach, and local modifications before porting. The foundation imports no upstream code.

## W8a evidence note (2026-11-28)

- Upstream repositories were **not fetched** in this worktree. Rows marked "reference-only; upstream not fetched" describe independent implementations based on the specification and on read-only probes of local source formats; no upstream code was copied.
- Local Claude Code probe: `~/.claude/projects/<slug>/*.jsonl` (installed version 2.1.330). Only key names/types were inspected to build synthetic fixtures.
- Local Codex probe: `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (CLI 0.170.0). Compressed `.zst` rollouts were counted and skipped, never decompressed.
- No transcript content, credentials or account identifiers were copied into this repository. Fixtures under `apps/host/test/adapters/fixtures/` are synthetic.

| Our module | Most relevant upstream reference | Status |
| --- | --- | --- |
| `server/adapters/shared/incremental-jsonl` | Agent Deck src/parser/tailer.ts; AgentTelemetry parser.py | reference-only; upstream not fetched (2026-11-28). Independent implementation from spec §9A/§34 and a read-only local format probe; no code copied. |
| `server/adapters/shared/sqlite-readonly` | Agent Deck src/opencode/db.ts; AgentHUD src/data/providers/opencode.ts | not yet inspected |
| `server/adapters/opencode` | OpenUsage internal/providers/opencode/telemetry_sqlite_incremental.go | not yet inspected |
| `server/adapters/claude` | Agent Deck src/parser/tailer.ts, src/watch/watcher.ts; OpenUsage hook templates | reference-only; upstream not fetched (2026-11-28). Key names/types verified read-only against installed Claude Code 2.1 transcripts (no content copied); no upstream code copied. |
| `server/adapters/codex` | Agent Deck src/codex/parse.ts + never-open.ts; AgentHUD src/data/providers/codex.ts | reference-only; upstream not fetched (2026-11-28). Key names/types verified read-only against installed Codex CLI 0.170 rollouts; `.zst` rollouts skipped with a capability note; no upstream code copied. |
| `server/adapters/deepseek-harness` | TokenTelemetry backend/test_dsh_scan.py + integrations/dsh-lifecycle-plugin/ | not yet inspected |
| `server/discovery` | AgentTelemetry parser.py, local_servers.py; OpenUsage internal/providers/* local paths | reference-only; upstream not fetched (2026-11-28). Bounded allowlist/denylist discovery implemented inside the passive adapters. |
| `server/event-normalization` | Orbit ui/lib/daemon-feed.ts; AgentHUD src/data/followStream.ts | not yet inspected |
| `server/hook-installer` | OpenUsage internal/integrations/installer.go + docs tool integrations | not yet inspected |
| `server/poll-scheduler` | OpenUsage internal/daemon/poll_scheduler.go | reference-only; upstream not fetched (2026-11-28). Independent adaptive scheduler (1 s active / 15 s idle / bounded exponential error cooldown). |
| `server/privacy/redaction` | TokenTelemetry backend/redact.py; Agent Deck src/codex/never-open.ts | reference-only; upstream not fetched (2026-11-28). Positive allowlist roots plus credential/key/token denylist and symlink rejection; no code copied. |
| `server/usage-normalization` | TokenTelemetry backend/test_trace_usage_ownership.py; Agent Deck src/stats/context.ts | not yet inspected |
| `server/storage/summary` | TokenTelemetry backend/history_store.py; AgentTelemetry tests/test_retention.py | not yet inspected |
| `server/history/timeline` | AgentTelemetry session_timeline.py; AgentHUD followStream.ts | not yet inspected |
| `server/git/` | Orbit tauri/src/services/git_service.rs plus ordinary local git plumbing | not yet inspected |
| `server/health/` | Agent Deck src/stats/stalls.ts | not yet inspected |
| `server/plugins/` | CliDeck PLUGIN-SDK.md and src/plugin-contract.js; OpenUsage integration definitions | not yet inspected |
| `ui/overview/` | Original generated visual reference screenshots; NOT upstream app code | not yet inspected |
| `ui/agent-details/` | Original generated visual reference screenshots; Orbit UI conceptual interaction | not yet inspected |
| `ui/timeline/` | Original generated visual reference screenshots; AgentTelemetry timeline concept | not yet inspected |
| `ui/settings/` | Original generated visual reference screenshots; OpenUsage reversible setup UX | not yet inspected |
