import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { DEFAULT_BIND_ADDRESS, DEFAULT_PORT, resolveMode } from './app/config.js';
import { SettingsService } from './settings/SettingsService.js';

try {
  const mode = resolveMode();
  const settings = new SettingsService();
  const app = await buildApp({
    staticRoot: fileURLToPath(new URL('../../dashboard/dist/', import.meta.url)),
    mode,
    settings,
  });
  const close = () => void app.close().catch(() => { process.exitCode = 1; });
  try {
    const current = settings.read();
    const port = current.port ?? DEFAULT_PORT;
    const hosts = [DEFAULT_BIND_ADDRESS];
    // LAN binding is opt-in and targets one approved interface; never a wildcard.
    if (current.lanEnabled && current.lanInterface) hosts.push(current.lanInterface);
    let primary: string | null = null;
    for (const host of hosts) {
      const address = await app.listen({ host, port });
      primary ??= address;
    }
    console.info(`AI Dashboard (${mode}) listening at ${primary ?? `${DEFAULT_BIND_ADDRESS}:${port}`}`);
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
