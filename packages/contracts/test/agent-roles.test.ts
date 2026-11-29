import { describe, expect, it } from 'vitest';
import { DEFAULT_AGENT_ROLES, catalogIntegrationId } from '../src/index.js';

describe('agent role defaults', () => {
  it('keys the defaults on catalog ids and normalizes the claude adapter id', () => {
    expect(DEFAULT_AGENT_ROLES).toEqual({
      claude: 'orchestrator',
      codex: 'worker',
      opencode: 'worker',
    });
    expect(catalogIntegrationId('claude-code')).toBe('claude');
    expect(catalogIntegrationId('claude')).toBe('claude');
    expect(catalogIntegrationId('custom-tool')).toBe('custom-tool');
  });
});
