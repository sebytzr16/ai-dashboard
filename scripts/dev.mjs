#!/usr/bin/env node
/**
 * Cross-platform dev launcher. `node scripts/dev.mjs demo` starts the stack
 * against the synthetic source; without an argument it starts live mode.
 * AIDASH_SCENARIO is passed through for demo scenarios.
 */
import { spawn } from 'node:child_process';

const mode = process.argv[2] === 'demo' ? 'demo' : 'live';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const child = spawn(npm, ['run', 'dev:stack'], {
  stdio: 'inherit',
  env: { ...process.env, AIDASH_MODE: mode, AIDASH_DEV: '1' },
  shell: process.platform === 'win32',
});
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
