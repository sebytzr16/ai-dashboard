# AI Dashboard

A local-first, read-only monitor for AI coding workflows, designed for a second screen or Android tablet.

**Status** · Phase 1 demo mode. The loopback host seeds synthetic events and the dashboard connects to its stream. Screen content, continuous scenarios, pairing, and real integrations are planned.

## Quick start

Use Node.js 24 and npm.

```sh
npm install
npm run dev
```

Open http://127.0.0.1:5173. The development proxy forwards HTTP and WebSocket API traffic to the host at 127.0.0.1:4317. For a local production build, run `npm run build` and `npm start -w @aidash/host`, then open http://127.0.0.1:4317. Run `npm run typecheck` and `npm test` to check all workspaces.

See the [architecture](docs/architecture.md) and [worker boundaries](docs/worker-boundaries.md).
