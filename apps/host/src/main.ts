import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { DEFAULT_BIND_ADDRESS, DEFAULT_PORT } from './app/config.js';

try {
  const app = await buildApp({
    staticRoot: fileURLToPath(new URL('../../dashboard/dist/', import.meta.url)),
  });
  try {
    const address = await app.listen({ host: DEFAULT_BIND_ADDRESS, port: DEFAULT_PORT });
    console.info(`AI Dashboard demo listening at ${address}`);
    const close = () => void app.close().catch(() => { process.exitCode = 1; });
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
