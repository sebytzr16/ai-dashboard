# AI Dashboard

A local-first, read-only monitor for AI coding workflows, designed for a second screen or Android tablet.

**Status** · Phase 1. Demo mode runs a deterministic synthetic scenario end to end. Live mode observes installed Claude Code, Codex and OpenCode sources read-only, with device pairing and persisted settings.

## Screenshots

Live mode on a Galaxy Tab S5e in landscape, with Claude Code (orchestrator), Codex and two OpenCode runs working at the same time.

![Overview](docs/screenshots/overview.png)

| Agent detail | Workflow |
|---|---|
| ![Agent detail](docs/screenshots/agent.png) | ![Workflow](docs/screenshots/workflow.png) |
| **Performance** | **Timeline** |
| ![Performance](docs/screenshots/performance.png) | ![Timeline](docs/screenshots/timeline.png) |

![Settings](docs/screenshots/settings.png)

## Quick start

Use Node.js 24 and npm.

```sh
npm install
npm run demo   # synthetic demo data, host + dashboard
npm run dev    # live mode against installed coding tools
```

Open http://127.0.0.1:5173. The development proxy forwards HTTP and WebSocket API traffic to the host at 127.0.0.1:4317. Demo scenarios can be selected with `AIDASH_SCENARIO` (`solo`, `founder`, `swarm20`, `unsupported`).

## LAN pairing in V1

LAN access is opt-in and requires a selected interface. Restart the host after changing LAN access, the interface, or the port. The pairing URL uses the bound interface, and the tablet also needs the six-digit confirmation code displayed on the host.

Pairing completion accepts requests without an Origin header only when both the invitation and confirmation code are valid. When an Origin is present, its scheme, host, and port must match the request.

V1 uses plain HTTP on the LAN. Anyone who can observe that traffic can read bearer tokens and dashboard metadata. LAN traffic carries metadata by default. Content requires explicit user opt-in. TLS is planned for a later release.

On Windows, the device digest file lives in the host user's profile at `%APPDATA%\ai-dashboard\devices.json`. It inherits the user profile's access controls and is not world-readable under the default profile permissions. On POSIX systems, the device file is written with mode `0600`.

For a local production build, run `npm start`, which builds all workspaces and serves the compiled dashboard from the host at http://127.0.0.1:4317. Run `npm run typecheck` and `npm test` to check all workspaces.

See the [architecture](docs/architecture.md) and [worker boundaries](docs/worker-boundaries.md).
