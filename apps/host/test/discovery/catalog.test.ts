import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DISCOVERY_INTEGRATION_NAMES,
  isDetectOnly,
} from '../../src/discovery/DiscoveryService.js';
import { TOOL_CATALOG } from '../../src/discovery/catalog.js';
import type { CatalogContext } from '../../src/discovery/catalog.js';

const HOME = join('fixtures', 'home');
const APPDATA = join('fixtures', 'appdata');
const LOCAL_APPDATA = join('fixtures', 'localappdata');

function context(overrides: Partial<CatalogContext> = {}): CatalogContext {
  return {
    home: overrides.home ?? HOME,
    appData: overrides.appData === undefined ? null : overrides.appData,
    localAppData: overrides.localAppData === undefined ? null : overrides.localAppData,
    env: overrides.env ?? {},
    platform: overrides.platform ?? 'linux',
  };
}

function entryFor(integrationId: string): (typeof TOOL_CATALOG)[number] {
  const entry = TOOL_CATALOG.find((candidate) => candidate.integrationId === integrationId);
  if (!entry) throw new Error(`Missing catalog entry: ${integrationId}`);
  return entry;
}

function pathsFor(integrationId: string, ctx: CatalogContext): string[] {
  return entryFor(integrationId).locations(ctx).map((location) => location.path);
}

describe('tool catalog', () => {
  it('keeps the existing adapter ids and display names', () => {
    expect(DISCOVERY_INTEGRATION_NAMES.claude).toBe('Claude Code');
    expect(DISCOVERY_INTEGRATION_NAMES.codex).toBe('Codex');
    expect(DISCOVERY_INTEGRATION_NAMES.opencode).toBe('OpenCode');
    expect(DISCOVERY_INTEGRATION_NAMES.dsh).toBe('DeepSeek Harness');
    for (const integrationId of ['claude', 'codex', 'opencode', 'dsh', 'gemini', 'qwen', 'copilot', 'lmstudio', 'cline', 'roo', 'kilo']) {
      expect(entryFor(integrationId).telemetry).toBe('adapter');
    }
    expect(entryFor('cursor').telemetry).toBe('detect-only');
    expect(isDetectOnly('cursor')).toBe(true);
    expect(isDetectOnly('claude')).toBe(false);
  });

  it('has unique ids, names and exact non-glob paths', () => {
    const ids = TOOL_CATALOG.map((entry) => entry.integrationId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of TOOL_CATALOG) {
      expect(entry.name.length).toBeGreaterThan(0);
      for (const location of entry.locations(context())) {
        expect(location.path).not.toContain('*');
        expect(location.path).not.toContain('?');
        expect(location.kind === 'directory' || location.kind === 'database').toBe(true);
      }
    }
  });

  it('resolves Windows paths from appData', () => {
    const ctx = context({ platform: 'win32', appData: APPDATA, localAppData: LOCAL_APPDATA });
    expect(pathsFor('claude', ctx)).toEqual([join(HOME, '.claude', 'projects')]);
    expect(pathsFor('cursor', ctx)).toEqual([
      join(HOME, '.cursor'),
      join(APPDATA, 'Cursor'),
    ]);
    expect(pathsFor('claude-desktop', ctx)).toEqual([join(APPDATA, 'Claude')]);
    expect(pathsFor('cline', ctx)).toContain(join(APPDATA, 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev'));
    expect(pathsFor('cline', ctx)).toContain(join(HOME, '.cline', 'data'));
    expect(pathsFor('amp', ctx)).toContain(join(APPDATA, 'amp'));
    expect(pathsFor('goose', ctx)).toContain(join(APPDATA, 'Block', 'goose'));
  });

  it('resolves OpenCode database candidates from home and appData', () => {
    const ctx = context({ platform: 'win32', appData: APPDATA });
    const opencode = entryFor('opencode').locations(ctx);
    expect(opencode).toEqual([
      { path: join(HOME, '.local', 'share', 'opencode', 'opencode.db'), kind: 'database' },
      { path: join(APPDATA, 'opencode', 'opencode.db'), kind: 'database' },
    ]);
  });

  it('resolves macOS Application Support locations', () => {
    const ctx = context({ platform: 'darwin' });
    const applicationSupport = join(HOME, 'Library', 'Application Support');
    expect(pathsFor('zed', ctx)).toEqual([
      join(applicationSupport, 'Zed'),
      join(HOME, '.local', 'share', 'zed'),
    ]);
    expect(pathsFor('kiro', ctx)).toEqual([
      join(HOME, '.kiro'),
      join(applicationSupport, 'Kiro'),
    ]);
    expect(pathsFor('claude-desktop', ctx)).toEqual([join(applicationSupport, 'Claude')]);
    // appData is a Windows-only concept; it must not invent macOS paths.
    expect(pathsFor('amp', ctx)).not.toContain(join(APPDATA, 'amp'));
  });

  it('resolves Linux XDG config locations and falls back to ~/.config', () => {
    const xdg = join(HOME, 'xdg-config');
    const ctx = context({ platform: 'linux', env: { XDG_CONFIG_HOME: xdg } });
    expect(pathsFor('trae', ctx)).toContain(join(xdg, 'Trae'));
    expect(pathsFor('copilot-chat', ctx)).toContain(join(xdg, 'Code', 'User', 'globalStorage', 'github.copilot-chat'));
    expect(pathsFor('continue', ctx)).toEqual([join(HOME, '.continue')]);

    const fallback = context({ platform: 'linux', env: {} });
    expect(pathsFor('trae', fallback)).toContain(join(HOME, '.config', 'Trae'));
  });
});
