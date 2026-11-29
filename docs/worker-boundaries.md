# Worker boundaries

All paths are relative to the repo root. Directories grant ownership of their descendants unless a specific file is listed separately. W1 owns the shared host composition and event contracts, and W4 owns the shared dashboard composition. Other workers propose changes to the listed owner. Each worker owns its tests under the specified workspace test path.

| Worker | Deliverable and exclusive paths |
| --- | --- |
| W1 | Host queue, projection, snapshots, metrics, alerts, health, privacy and replay. `packages/contracts/`, `apps/host/src/app.ts`, `apps/host/src/main.ts`, `apps/host/src/app/config.ts`, `apps/host/src/events/`, `apps/host/src/state/`, `apps/host/src/metrics/`, `apps/host/src/realtime/`, `apps/host/src/privacy/`, `apps/host/src/db/`, `apps/host/src/alerts/`, `apps/host/src/diagnostics/`, `apps/host/src/app/routes/{health,snapshot,telemetry,work-sessions,conversations,stream}.ts`, `apps/host/test/app.test.ts`, `apps/host/test/core/`, `docs/architecture.md` |
| W2 | Host authentication, device pairing, and settings. `apps/host/src/auth/`, `apps/host/src/settings/`, `apps/host/src/app/routes/{pairing,settings}.ts`, `apps/host/test/auth/` |
| W3 | Synthetic Adapter and all four scenarios. `apps/host/src/mock/`, `apps/host/test/mock/` |
| W4 | Dashboard UI, chart primitives, Overview and shared runtime composition. `apps/dashboard/src/app/` (including `AppShell.tsx`), `apps/dashboard/src/main.tsx`, `apps/dashboard/src/styles/`, `apps/dashboard/src/net/`, `apps/dashboard/src/store/`, `apps/dashboard/src/components/{ui,charts}/`, `apps/dashboard/src/screens/overview/`, `apps/dashboard/test/store.test.ts`, `apps/dashboard/test/overview/` |
| W5 | Performance and Workflow. `apps/dashboard/src/screens/{performance,workflow}/`, `apps/dashboard/test/{performance,workflow}/` |
| W6 | Timeline, agent drilldown and Chat Inspector within the agent view. `apps/dashboard/src/screens/{timeline,agent}/`, `apps/dashboard/test/{timeline,agent}/` |
| W7 | Settings and onboarding views and their local API bindings. `apps/dashboard/src/screens/settings/`, `apps/dashboard/test/settings/` |
| W8 | Real adapter registry/collectors, source discovery, Git and hardware observation, integration routes, capability and reuse evidence. `apps/host/src/{adapters,discovery,git,hardware}/`, `apps/host/src/app/routes/integrations.ts`, `apps/host/test/{adapters,observers}/`, `docs/{telemetry-capabilities,upstream-reuse-matrix}.md` |

The integrator owns all other files, including root and workspace manifests, lockfile, TypeScript and Vite config, HTML, and the milestone, risk and ownership docs. Each worker owns files newly added under its paths. Root shared package changes and new dependencies go through the integrator.

Host producers emit `AdapterEvent` into the W1 queue; they never assign host sequences. W2 exposes admission and pairing to W1 for central registration. W8 supplies scoped connections and health observations. W6 consumes conversation capability and DTOs via REST and clears transient content when the shared store changes boundary. W4 publishes store selectors and prop-driven primitives for W5–W7. Use dashboard paths `/overview`, `/performance`, `/workflow`, `/timeline`, `/agents/:id`, and `/settings`. Resolve updates to shared signatures through their owner before merging.
