import { describe, expect, it } from 'vitest';
import {
  defaultSettings, sanitizePersistedSettings, validateSettingsPatch,
} from '../../src/settings/schema.js';

describe('agent role settings', () => {
  it('defaults the known integrations on their catalog ids and leaves every other integration to none', () => {
    const settings = defaultSettings();
    expect(settings.agentRoles).toEqual({
      claude: 'orchestrator',
      codex: 'worker',
      opencode: 'worker',
    });
    expect(settings.agentRoles['custom-tool']).toBeUndefined();
  });

  it('loads an older settings file without the field with the defaults', () => {
    const settings = sanitizePersistedSettings({ port: 4317, privacyMode: true });
    expect(settings.port).toBe(4317);
    expect(settings.privacyMode).toBe(true);
    expect(settings.agentRoles).toEqual(defaultSettings().agentRoles);
  });

  it('accepts every known role and arbitrary bounded integration ids', () => {
    const patch = validateSettingsPatch({
      agentRoles: { claude: 'reviewer', codex: 'none', 'custom-tool': 'worker' },
    });
    expect(patch.agentRoles).toEqual({
      claude: 'reviewer',
      codex: 'none',
      'custom-tool': 'worker',
    });
  });

  it('normalizes an adapter id to the catalog id it reports as', () => {
    expect(validateSettingsPatch({ agentRoles: { 'claude-code': 'reviewer' } }).agentRoles).toEqual({
      claude: 'reviewer',
    });
    expect(sanitizePersistedSettings({ agentRoles: { 'claude-code': 'orchestrator' } }).agentRoles).toEqual({
      claude: 'orchestrator',
      codex: 'worker',
      opencode: 'worker',
    });
  });

  it('merges a persisted partial or empty role map over the built-in defaults', () => {
    expect(sanitizePersistedSettings({ agentRoles: {} }).agentRoles).toEqual(defaultSettings().agentRoles);
    expect(sanitizePersistedSettings({ agentRoles: { codex: 'reviewer' } }).agentRoles).toEqual({
      claude: 'orchestrator',
      codex: 'reviewer',
      opencode: 'worker',
    });
    expect(sanitizePersistedSettings({ agentRoles: { claude: 'none' } }).agentRoles).toEqual({
      claude: 'none',
      codex: 'worker',
      opencode: 'worker',
    });
  });

  it('rejects two spellings of the same integration in one patch', () => {
    expect(() => validateSettingsPatch({
      agentRoles: { claude: 'worker', 'claude-code': 'reviewer' },
    })).toThrow(/agentRoles/);
  });

  it('rejects an unknown role, an empty or long key and too many entries', () => {
    expect(() => validateSettingsPatch({ agentRoles: { claude: 'manager' } })).toThrow(/agentRoles/);
    expect(() => validateSettingsPatch({ agentRoles: { '': 'worker' } })).toThrow(/agentRoles/);
    expect(() => validateSettingsPatch({ agentRoles: { ['k'.repeat(65)]: 'worker' } })).toThrow(/agentRoles/);
    const many = Object.fromEntries(
      Array.from({ length: 65 }, (_, index) => [`tool-${index}`, 'worker']),
    );
    expect(() => validateSettingsPatch({ agentRoles: many })).toThrow(/agentRoles/);
    expect(() => validateSettingsPatch({ agentRoles: 'none' })).toThrow(/agentRoles/);
  });

  it('falls back to the default roles when a persisted field is corrupt', () => {
    const settings = sanitizePersistedSettings({ agentRoles: { claude: 'manager' } });
    expect(settings.agentRoles).toEqual(defaultSettings().agentRoles);
  });
});
