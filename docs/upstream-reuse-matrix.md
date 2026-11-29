# Upstream reuse matrix

Candidate mappings from specification section 31. Inspect each source at a pinned commit and record its license, copyright owner, chosen reuse approach, and local modifications before porting. The foundation imports no upstream code.

| Our module | Most relevant upstream reference | Status |
| --- | --- | --- |
| `server/adapters/shared/incremental-jsonl` | Agent Deck src/parser/tailer.ts; AgentTelemetry parser.py | not yet inspected |
| `server/adapters/shared/sqlite-readonly` | Agent Deck src/opencode/db.ts; AgentHUD src/data/providers/opencode.ts | not yet inspected |
| `server/adapters/opencode` | OpenUsage internal/providers/opencode/telemetry_sqlite_incremental.go | not yet inspected |
| `server/adapters/claude` | Agent Deck src/parser/tailer.ts, src/watch/watcher.ts; OpenUsage hook templates | not yet inspected |
| `server/adapters/codex` | Agent Deck src/codex/parse.ts + never-open.ts; AgentHUD src/data/providers/codex.ts | not yet inspected |
| `server/adapters/deepseek-harness` | TokenTelemetry backend/test_dsh_scan.py + integrations/dsh-lifecycle-plugin/ | not yet inspected |
| `server/discovery` | AgentTelemetry parser.py, local_servers.py; OpenUsage internal/providers/* local paths | not yet inspected |
| `server/event-normalization` | Orbit ui/lib/daemon-feed.ts; AgentHUD src/data/followStream.ts | not yet inspected |
| `server/hook-installer` | OpenUsage internal/integrations/installer.go + docs tool integrations | not yet inspected |
| `server/poll-scheduler` | OpenUsage internal/daemon/poll_scheduler.go | not yet inspected |
| `server/privacy/redaction` | TokenTelemetry backend/redact.py; Agent Deck src/codex/never-open.ts | not yet inspected |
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
