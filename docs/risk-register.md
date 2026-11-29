# Risk register

| Risk | Impact | Mitigation and acceptance evidence | Owner |
| --- | --- | --- | --- |
| Sensitive text leaks through payloads, URLs, or logging | High | Metadata allowlists and size caps; test malformed content and ensure logs, caches and durable rows omit it | W1, W8 |
| Late callbacks or a source rescan resurrect deleted data | High | Check session fence at enqueue and delivery, enforce source watermark, test close/retry/restart/replay | W1, W8 |
| V1 plain HTTP exposes LAN bearer tokens and metadata to network observers | High | LAN access is opt-in and metadata-only. Both conversation endpoints serve captured content only over admitted loopback connections and require explicit capture consent. Pairing, revocation, Origin and Host validation, and rate limits control access. TLS is planned for a later release. | W2 |
| XSS on the dashboard origin or a browser extension with page access can read the bearer token from `localStorage` | High | Known limitation. Device tokens have no TTL. The host operator can revoke or rotate an exposed token, which also closes its streams. | W2 |
| Usage is counted more than once | High | Reconcile semantic request IDs, counter epochs and descendant coverage; replay duplicate and overlap fixtures | W1, W8 |
| Source APIs or file formats change | High | Verify supported versions, keep fixture-based compatibility tests and surface capability downgrade | W8 |
| Retention gap or slow clients corrupt timeline continuity | Medium | Bounded queues and socket buffers, explicit gap and consistent snapshot; exercise reconnect beyond ring capacity | W1, W4 |
| Large chart redraws overwhelm an older Android device | Medium | Bound samples, pause hidden charts, throttle to 1 Hz and profile 20 agents on target hardware | W4, W5 |
| Quiet, disconnected, or overloaded agents appear failed | Medium | Evidence-based status, no guessed progress, provenance and stale age; validate unsupported scenario | W1, W3 |
| Optional integrations alter observed tools | High | Passive approved reads by default; explicit confirmation and reversible setup for any future hooks | W8 |
| Upstream reuse pulls in dependencies or misses attribution | Medium | Pin commit, inspect license and tests, record modifications, port only audited units | W8 |
| PWA installation fails on a plain LAN origin | Medium | Test normal browser mode as baseline and trusted HTTPS separately | W2, W7 |
