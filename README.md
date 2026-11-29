# AI Dashboard

A local-first, read-only monitor for AI coding workflows, designed for a second screen or Android tablet.

**Status** · Phase 1. Demo mode runs a deterministic synthetic scenario end to end. Live mode observes installed Claude Code, Codex and OpenCode sources read-only, with device pairing and persisted settings.

## Quick start

Use Node.js 24 and npm.

```sh
npm install
npm run demo   # synthetic demo data, host + dashboard
npm run dev    # live mode against installed coding tools
```

Open http://127.0.0.1:5173. The development proxy forwards HTTP and WebSocket API traffic to the host at 127.0.0.1:4317. Demo scenarios can be selected with `AIDASH_SCENARIO` (`solo`, `founder`, `swarm20`, `unsupported`).

For a local production build, run `npm start`, which builds all workspaces and serves the compiled dashboard from the host at http://127.0.0.1:4317. Run `npm run typecheck` and `npm test` to check all workspaces.

See the [architecture](docs/architecture.md) and [worker boundaries](docs/worker-boundaries.md).
