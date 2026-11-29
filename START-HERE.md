# START HERE — AI Dashboard v1.0.0

## Run it

```powershell
npm start
```

This builds everything and serves the dashboard at http://127.0.0.1:4317 (live mode).

- **Demo data instead of your real tools:** `npm run demo`, then open http://127.0.0.1:5173.
- **Development with hot reload:** `npm run dev`, then open http://127.0.0.1:5173.
- **Checks:** `npm run typecheck` and `npm test` (host 387 tests, dashboard 321, all passing at v1.0.0).

## First use (live mode)

Live tools are **opt-in**: nothing is read until you turn a tool on.

1. Open Settings (gear icon) → Integrations.
2. Enable Claude Code, Codex and OpenCode, or any other detected tool.

Your choice is saved in `%APPDATA%\ai-dashboard\integrations.json` and survives restarts. Claude Code, Codex and OpenCode were already enabled on this PC during testing.

## Tablet

- **Over USB:** run `adb reverse tcp:4317 tcp:4317`, then open http://127.0.0.1:4317 in Chrome on the tablet.
- **Over Wi-Fi:** in Settings, turn on LAN access, pick the interface and restart the host. Then open the pairing URL on the tablet and enter the 6-digit code shown on the PC. LAN traffic is plain HTTP in v1 (see README).

## What changed overnight (commits since 149a6c1)

- **Honest live rates:** headline tokens/s is the mean over the last minute, not the newest 1-second bucket. Charts start at 0 and use compact axis labels. An empty chart shows the last minute.
- **Privacy:**
  - Every tool is off until you enable it, and disabling a tool stops all reads at once.
  - Cline, Roo and Kilo never touch the folders of a tool that is turned off, even mid-read.
  - Directory scans and dedup memory are bounded.
  - Every file read goes through the path guard.
- **Codex:** a session already running when you enable Codex now shows its real model, not "Unknown".
- **Agent detail:** the "Tool Integration" card shows the tool's name, version, connection, health and capabilities. Before, it showed "—" everywhere.
- **Settings:** "last seen" uses live activity. DeepSeek Harness is detect-only.
- **Version 1.0.0.**

Tested for real on the Galaxy Tab S5e (portrait) and the laptop (1456×700): Overview, Performance, Workflow and Timeline all showed live Claude Code, Codex and OpenCode activity from real work sessions. The Overview fits without scrolling on both.

## Known issues

- The OpenCode "Repeated tool failures" alert counts a `grep` with no matches (exit 1) as a failure.
- The Active agents count includes group rows. Two Codex sessions can look alike by name.
- Performance shows "No samples yet" for an agent idle in the last minute (by design: it is a 1-minute window).
- Overview "Avg tokens/s" is the average over the whole work session, so it is much lower than the per-agent "last 1 min" rate.
- Turning a tool off removes its connection from an open page only at the next full refresh.
- Five empty folders on the Desktop (`aidash-w5`, `aidash-w6`, `aidash-pair`, `aidash-sec`, `aidash-optin`) could not be removed because a process held them. They are empty; delete them after a reboot.
