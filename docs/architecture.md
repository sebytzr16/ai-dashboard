# AI Dashboard architecture

AI Dashboard is a local, read-only telemetry gateway for one developer. Node.js 24 runs the Fastify host. A React/Vite dashboard uses Zustand and local CSS tokens. Node's SQLite API is reserved for opted-in anonymous aggregates. The product makes no requests to external services and issues no commands to monitored agents.

```mermaid
flowchart LR
  S[Permitted local sources or demo] --> A[Adapters and discovery]
  A --> N[Validate, normalize, redact]
  N --> E[Bounded EventBus]
  E --> R[WorkSession EventStore]
  E --> P[Projection, metrics, alerts]
  R --> W[RealtimeHub]
  P --> W
  P --> H[REST snapshot]
  W --> U[Dashboard store and screens]
  H --> U
  A -->|Explicit consent and secure access| C[Bounded ContentStore]
  C -->|Authorized in-session reads| I[Chat Inspector]
  P -->|Explicit opt-in| D[Anonymous SQLite aggregates]
```

## Host modules

| Module | Responsibility |
| --- | --- |
| `app`, `app.ts`, `main.ts` | Inject dependencies, register versioned routes, serve the built dashboard, own listener lifecycle |
| `adapters`, `discovery` | Observe approved sources with versioned capabilities, per-connection failure isolation, and bounded retries |
| `events` | Accept bounded normalized metadata, deduplicate stable IDs, assign observation time and process-wide sequence, retain a ring for the active WorkSession |
| `state`, `metrics` | Project domain entities and consistent snapshots, reconcile usage ownership, produce quality-labeled rollups and samples |
| `git`, `hardware` | Read approved worktree metadata with debounce; sample resources only with opt-in and proven attribution |
| `alerts`, `diagnostics` | Evaluate evidence-based rules, expose redacted transport and adapter health |
| `privacy`, `db` | Own monitoring boundaries, chat consent and memory caps, deletion, and optional anonymous aggregate retention |
| `auth`, `settings` | Admit HTTP and WS clients, pair/revoke devices, retain safe configuration |
| `realtime` | Stream consistent snapshots, bounded catch-up, incremental batches, and control messages |
| `mock` | Feed deterministic synthetic observations through the same adapter boundary |

Contracts in `packages/contracts` define adapter inputs, event DTOs, entities, REST and WebSocket envelopes. Raw vendor input stays behind adapter parsers. Adapters namespace event IDs and keep source cursors separate from host sequences. A source cursor establishes an ingestion boundary and advancement checkpoint. Host sequence orders replay. Activity displays trusted source time with host sequence as a tie-breaker and signals clock uncertainty. Track semantic IDs across source overlap, counter epochs across resets, metadata-only payload caps and parent/child coverage. Unknown usage, quota, cost and context stay unavailable. Calculate context ratio only from compatible used and capacity values and throughput only over actual measured time windows.

Keep per-source retries bounded and cancelable. Report overload and adapter failure as explicit health or gap signals. Coalesce safe updates under pressure and preserve lifecycle and failure observations. Batch transport every 250–500 ms (350 ms in the foundation), aggregate chart points at about 1 Hz, pause hidden charts, and debounce Git observations around a five-second cadence. No WebGL. Validate the spec's aspirational load targets on a desktop and a Galaxy Tab S5e-class browser before advertising them.

## WorkSession lifecycle and deletion

A WorkSession is a manual monitoring boundary distinct from every source runtime session. The foundation starts a demo WorkSession on launch. Collectors bind their callbacks, backfill and source watermarks to one WorkSession ID and reject content predating that boundary. Tablet sleep affects delivery only. A host restart loses ephemeral data and creates a fresh boundary.

1. The dashboard displays confirmation for the current ID. The host atomically transitions that exact active ID to closing before awaiting cleanup. Ingestion checks the ID at enqueue and again at delivery.
2. Pause or disconnect monitoring, revoke content read cursors and session grants, and fence source checkpoints against reimport. Invocations and callbacks from the old boundary are discarded.
3. Clear bounded content, events, projections, alert state, checkpoints and replay buffers. Stop releasing retained data while closing. Clear connected browser state through `session.closed`, `reset`, and an empty snapshot. A disconnected client clears the old boundary when it reconnects and receives a gap/snapshot.
4. Delete any session-scoped temporary files or logical DB rows. The foundation has no disk content. Anonymous aggregate rows survive only after explicit opt-in disclosed by the confirmation. Any future ephemeral disk content requires opt-in encryption with key destruction and transparent SSD/backup limits.
5. Verify hooks and cleanup before reporting success. A failed hook keeps the session closing and permits an idempotent retry. Return ready state while preserving connection settings, paired device identities, and layout. Underlying coding histories, source repositories, and worktrees stay under their original owners' control.

Sensitive prompts, responses and tool output belong only in bounded opt-in RAM buffers. Never include them in metadata events, logs, SQLite, URLs, notifications or service-worker caches. Conversation reads are scoped, bounded and `Cache-Control: no-store`. The host cannot erase content from an offline browser remotely.

## WebSocket protocol

Endpoint `/api/v1/stream`. The client sends `hello{workSessionId,lastHostSequence}`, with nulls for a new connection. The server responds with schema version, active WorkSession ID and high-water mark. For a resumable cursor it sends retained events strictly after the cursor in sequence order, then a current snapshot at a consistent horizon. The snapshot initializes the projection; the client merges replayed timeline events by event ID and acknowledges the highest applied contiguous horizon. For a fresh connection the snapshot contains a bounded timeline tail.

An expired cursor, changed session, ahead cursor, or unrecoverable burst yields an explicit `gap` followed by a current snapshot. The client clears stale state and shows that some events are unavailable. Snapshot, event and metric stream messages preserve the session boundary. Event and metric clients use the session and sequence for routing and deduplication. Alert and adapter health notifications must be idempotent with their normalized counterparts. Heartbeat is 20 seconds in the foundation, and slow clients have bounded outbound backpressure. On loss of transport the dashboard reconnects with capped jittered backoff and resumes from its in-memory cursor. REST catch-up uses numeric `cursor` and `workSessionId`; a page's cursor advances through its last included event.

## Authentication and pairing design

The host listens on `127.0.0.1:4317` by default. The operator can opt into a second listener on a specific LAN interface. Changes to the LAN toggle, interface or port take effect after the host restarts. The host checks Host and any supplied Origin, uses the direct socket address and authenticates private HTTP requests and WebSocket upgrades. The configurable loopback exemption allows direct local access without a token. Pairing attempts are rate-limited per address and globally, and the host bounds the number of outstanding invitations.

A local operator creates a short-lived, single-use QR invitation. The dashboard submits the URL fragment secret and the separate six-digit confirmation code in a no-store pairing exchange. Three wrong codes invalidate the invitation. The host returns a high-entropy device token in the completion response and stores only its SHA-256 digest. The browser stores the bearer token in `localStorage` under `aidash.token`. It sends `Authorization: Bearer <token>` for HTTP and offers `aidash.v1` and `token.<token>` as WebSocket subprotocols. The server selects `aidash.v1`. Admission uses no cookie. Revocation and rotation close the affected device streams. Ending a WorkSession revokes session-scoped access grants while retaining paired device identity.

Plain HTTP on LAN is metadata-only. Require authenticated TLS before sending any content beyond loopback. Warn that pairing alone leaves metadata and credentials visible to a network observer. Real LAN metadata still needs redaction of paths, notes and source-sensitive fields. Only the dashboard gateway binds on LAN. Ordinary browser mode is the baseline. A trusted HTTPS setup is required before promising service-worker/PWA installation on a tablet.
