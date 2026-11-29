# Telemetry capabilities

Truth table for what the host has actually verified. `observed` = read directly from the source,
`derived` = computed from observed values, `estimated` = inferred with a stated method,
`not available` = the source does not expose it or the adapter deliberately does not emit it.
Unverified cells stay `unverified`; adapter flags stay false until a fixture or installed-source test exists.

Evidence for the OpenCode column: read-only inspection of an installed OpenCode SQLite schema at source version
`2.3.2` plus the fixture-driven adapter tests in `apps/host/test/adapters/opencode.test.ts` (WAL, late commit,
parent/child sessions, absent/corrupt database). No real prompt/response content was copied into the repository.

| Capability | Claude Code | Codex CLI / app-server | OpenCode (schema 2.3.2) | DeepSeek Harness | Custom |
| --- | --- | --- | --- | --- | --- |
| Sessions | unverified | unverified | observed (`session_v2.id`, `parent_id`, `directory`, `time_*`) | unverified | unverified |
| Message contents | unverified | unverified | not emitted (present in `session_message.data`; opt-in capture only) | unverified | unverified |
| Message metadata | unverified | unverified | observed (`session_message.type`, `time_*`, model) | unverified | unverified |
| Token totals | unverified | unverified | observed per message (`tokens.input/output/reasoning/cache.*`); session cumulative columns | unverified | unverified |
| Stream deltas | unverified | unverified | not available (only committed rows are read) | unverified | unverified |
| Context capacity | unverified | unverified | not available | unverified | unverified |
| Quota | unverified | unverified | not available | unverified | unverified |
| Costs | unverified | unverified | not exposed (per-message/session `cost` exists but no cost event) | unverified | unverified |
| Tool calls | unverified | unverified | observed (embedded `tool` parts and legacy `part` table) | unverified | unverified |
| Subagents | unverified | unverified | observed (`session_v2.parent_id`) | unverified | unverified |
| Task relationships | unverified | unverified | derived (parent/child only; no fabricated task graph) | unverified | unverified |
| File changes | unverified | unverified | derived (session summary/snapshot columns; Git observer owns live changes) | unverified | unverified |
| Worktrees | unverified | unverified | observed (`session.directory`, `project.worktree`, `worktree` table) | unverified | unverified |
| Review events | unverified | unverified | not available | unverified | unverified |
| Status | unverified | unverified | derived from row updates; no explicit lifecycle state | unverified | unverified |
| Process metrics | unverified | unverified | not available (host sampler is opt-in and host-scoped) | unverified | unverified |

## Host observers

| Observer | Capability | Quality | Evidence |
| --- | --- | --- | --- |
| Git watcher | branch, dirty, changed file count | observed from `git status --porcelain=v2 --branch` | `apps/host/test/observers/git-watcher.test.ts` |
| Git watcher | insertions/deletions | derived from `git diff --numstat` (untracked files add count but no lines) | same |
| Git watcher | agent attribution | not available unless a worktree-to-agent mapping is supplied | payload attribution is `unavailable` |
| Resource sampler | CPU %, RAM bytes | observed via `node:os` every 5 s when enabled | `apps/host/test/observers/resource-sampler.test.ts` |
| Resource sampler | GPU %, VRAM | observed only when `nvidia-smi` answers; otherwise capability false | same |
| Discovery | source present / last modified | observed from the fixed known-path list only | `apps/host/test/observers/discovery.test.ts` |

## Notes

- OpenCode rows can commit after their `time_updated` value. The adapter re-scans a two-minute overlap,
  deduplicates by row id plus `time_updated`, and counts each message's usage once.
- Both the current v2 tables (`session_v2`, `session_message`) and the legacy tables (`session`, `message`,
  `part`) are supported through fixed SELECT statements. Unknown schemas degrade the adapter rather than guess.
- Codex standalone CLI and Codex app-server remain separate compatibility efforts. DeepSeek Harness native
  sessions stay distinct from a DeepSeek model observed through OpenCode.
- Synthetic demo data provides no evidence about any real integration.
