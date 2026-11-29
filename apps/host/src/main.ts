import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { DEFAULT_PORT, resolveLanAddress, resolveMode } from './app/config.js';
import { listenHost } from './app/listen.js';
import { SettingsService } from './settings/SettingsService.js';

try {
  const mode = resolveMode();
  const settings = new SettingsService();
  const current = settings.read();
  const port = current.port ?? DEFAULT_PORT;
  const lanAddress = resolveLanAddress(current);
  const app = await buildApp({
    staticRoot: fileURLToPath(new URL('../../dashboard/dist/', import.meta.url)),
    mode,
    settings,
    port,
    bindAddress: lanAddress,
  });
  try {
    const listener = await listenHost(app, port, lanAddress);
    const close = () => void listener.close().catch(() => { process.exitCode = 1; });
    console.info(`AI Dashboard (${mode}) listening at ${listener.address}`);
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  } catch (error) {
    await app.close();
    throw error;
  }
} catch (error) {
  console.error('AI Dashboard host failed to start:', error instanceof Error ? error.message : 'Unknown error');
  process.exitCode = 1;
}
