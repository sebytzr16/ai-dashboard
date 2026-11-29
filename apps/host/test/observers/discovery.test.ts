import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DiscoveryService } from '../../src/discovery/DiscoveryService.js';
import { TOOL_CATALOG } from '../../src/discovery/catalog.js';

function fixtureHome(): string {
  return mkdtempSync(join(tmpdir(), 'aidash-discovery-'));
}

describe('DiscoveryService', () => {
  it('reports only known paths and never crawls the home directory', async () => {
    const home = fixtureHome();
    mkdirSync(join(home, '.claude', 'projects'), { recursive: true });
    mkdirSync(join(home, '.dsh', 'sessions'), { recursive: true });
    mkdirSync(join(home, '.local', 'share', 'opencode'), { recursive: true });
    writeFileSync(join(home, '.local', 'share', 'opencode', 'opencode.db'), 'fixture');
    writeFileSync(join(home, 'unrelated.txt'), 'must not be probed');

    const probed: string[] = [];
    const service = new DiscoveryService({ home, appData: null, env: {} }, (path) => {
      probed.push(path);
      const known = new Set([
        join(home, '.claude', 'projects'),
        join(home, '.dsh', 'sessions'),
        join(home, '.local', 'share', 'opencode', 'opencode.db'),
      ]);
      return known.has(path)
        ? { exists: true, lastModifiedAt: new Date(1_700_000_000_000).toISOString() }
        : { exists: false, lastModifiedAt: null };
    });

    const controller = new AbortController();
    const result = await service.detect(controller.signal);
    expect(result.claude?.detected).toBe(true);
    expect(result.codex?.detected).toBe(false);
    expect(result.dsh?.detected).toBe(true);
    expect(result.opencode?.detected).toBe(true);
    expect(result.opencode?.reason).toBeUndefined();

    const detailed = await service.detectDetailed(controller.signal);
    const opencode = detailed.find((entry) => entry.integrationId === 'opencode');
    expect(opencode).toMatchObject({ found: true, kind: 'database' });
    expect(opencode?.lastSeen).not.toBeNull();

    expect(probed.length).toBeGreaterThan(0);
    for (const path of probed) {
      expect(path.startsWith(`${home}${sep}`)).toBe(true);
      expect(path).not.toBe(home);
      expect(path.includes('unrelated.txt')).toBe(false);
    }
  });

  it('reports not found without throwing when nothing is installed', async () => {
    const home = fixtureHome();
    const probed: string[] = [];
    const service = new DiscoveryService({ home, appData: null, env: {} }, (path) => {
      probed.push(path);
      return { exists: false, lastModifiedAt: null };
    });
    const result = await service.detect(new AbortController().signal);
    expect(result).toMatchObject({
      claude: { detected: false },
      codex: { detected: false },
      opencode: { detected: false },
      dsh: { detected: false },
    });
    expect(probed.every((path) => path.startsWith(`${home}${sep}`))).toBe(true);
  });

  it('probes OPENCODE_DB instead of the default database when the host overrides the path', async () => {
    const home = fixtureHome();
    const database = join(home, 'custom.db');
    const probed: string[] = [];
    const service = new DiscoveryService({ home, appData: null, env: { OPENCODE_DB: database } }, (path) => {
      probed.push(path);
      return { exists: path === database, lastModifiedAt: null };
    });
    expect(await service.detect(new AbortController().signal)).toMatchObject({ opencode: { detected: true } });
    expect(probed).toContain(database);
    expect(probed).not.toContain(join(home, '.local', 'share', 'opencode', 'opencode.db'));
  });

  it('finds a detect-only tool and probes only catalog paths, stopping at the first hit', async () => {
    const home = fixtureHome();
    const appData = null;
    const localAppData = null;
    const env = {};
    const platform = 'linux' as const;
    const cursorDirectory = join(home, '.cursor');
    const probed: string[] = [];
    const service = new DiscoveryService({ home, appData, localAppData, env, platform }, (path) => {
      probed.push(path);
      return path === cursorDirectory
        ? { exists: true, lastModifiedAt: new Date(1_700_000_000_000).toISOString() }
        : { exists: false, lastModifiedAt: null };
    });

    const result = await service.detect(new AbortController().signal);
    expect(result.cursor?.detected).toBe(true);
    expect(result.cursor?.reason).toBeUndefined();

    const detailed = await service.detectDetailed(new AbortController().signal);
    expect(detailed.find((entry) => entry.integrationId === 'cursor')).toMatchObject({
      found: true, kind: 'directory', lastSeen: '2023-11-14T22:13:20.000Z',
    });

    const allowed = new Set(
      TOOL_CATALOG.flatMap((entry) => entry.locations({ home, appData, localAppData, env, platform })
        .map((location) => location.path)),
    );
    expect(probed.length).toBeGreaterThan(0);
    for (const path of probed) expect(allowed.has(path)).toBe(true);
    // The first cursor hit stops probing its remaining locations.
    expect(probed).toContain(cursorDirectory);
    expect(probed).not.toContain(join(home, '.config', 'Cursor'));
  });
});
