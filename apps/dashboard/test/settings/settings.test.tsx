import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PairedDeviceSummary } from '@aidash/contracts';
import { ApiRequestError } from '../../src/net/api';
import { IntegrationsCard } from '../../src/screens/settings/cards/IntegrationsCard';
import { WifiCard } from '../../src/screens/settings/cards/WifiCard';
import {
  applySettingsChange, buildIntegrationRows, capabilitySummary, confirmRevoke,
  nextWizardStep, previousWizardStep, requiresCaptureConfirmation, shouldAutoOpenSetup,
  thresholdPatch, wizardProgress,
} from '../../src/screens/settings/logic';
import {
  claudeTool, degradedFixture, detectedFixture, enabledFixture, settingsFixture,
} from './fixtures';

const noop = (): void => undefined;

describe('integration rows', () => {
  it('distinguishes detected, connected, degraded and missing tools with text labels', () => {
    const detected = buildIntegrationRows(detectedFixture, []);
    expect(detected[0]?.state).toBe('detected');
    expect(detected[0]?.label).toBe('Detected, not enabled');
    expect(detected[0]?.enabled).toBe(false);

    const connected = buildIntegrationRows(enabledFixture, []);
    expect(connected[0]?.state).toBe('connected');
    expect(connected[0]?.label).toBe('Connected');
    expect(connected[0]?.canToggle).toBe(true);

    const degraded = buildIntegrationRows(degradedFixture, []);
    expect(degraded[0]?.state).toBe('degraded');
    expect(degraded[0]?.reason).toBe('Permission denied reading hook output');

    const missing = buildIntegrationRows({ ...detectedFixture, detected: [] }, [claudeTool]);
    expect(missing[0]?.state).toBe('missing');
    expect(missing[0]?.canToggle).toBe(false);
  });

  it('falls back to the snapshot tools while discovery is unavailable', () => {
    const rows = buildIntegrationRows(null, [claudeTool]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.state).toBe('unknown');
    expect(rows[0]?.label).toBe('Detection unavailable');
  });

  it('summarises capabilities honestly', () => {
    expect(capabilitySummary(claudeTool.capabilities)).toBe('tokens: exact · context: unavailable · content: unavailable');
    expect(capabilitySummary({ ...claudeTool.capabilities, contextCapacity: true, messageContents: true }))
      .toContain('context: available');
    expect(capabilitySummary(null)).toBe('capabilities unknown');
  });
});

describe('integrations card', () => {
  it('offers Rescan and never an Add Coding Tool action that edits tool configs', () => {
    const html = renderToStaticMarkup(
      <IntegrationsCard data={detectedFixture} fallback={[]} loading={false} error={null} onRefresh={noop} />,
    );
    expect(html).toContain('Rescan');
    expect(html).not.toContain('Add Coding Tool');
    expect(html).toContain('Claude Code');
    expect(html).toContain('Detected, not enabled');
  });

  it('shows the host error text when discovery fails', () => {
    const html = renderToStaticMarkup(
      <IntegrationsCard
        data={null}
        fallback={[]}
        loading={false}
        error="Integration discovery is unavailable."
        onRefresh={noop}
      />,
    );
    expect(html).toContain('Integration discovery is unavailable.');
  });
});

describe('pairing is host-only', () => {
  it('hides the QR action on a non-loopback device', () => {
    const html = renderToStaticMarkup(
      <WifiCard settings={settingsFixture} hostname="192.168.1.42" onSaved={noop} />,
    );
    expect(html).toContain('Open Settings on the host PC to pair');
    expect(html).not.toContain('Pair a tablet');
  });

  it('shows the pairing action on the host itself', () => {
    for (const hostname of ['127.0.0.1', 'localhost', '::1']) {
      const html = renderToStaticMarkup(
        <WifiCard settings={settingsFixture} hostname={hostname} onSaved={noop} />,
      );
      expect(html).toContain('Pair a tablet');
    }
  });

  it('includes the plain-HTTP metadata warning', () => {
    const html = renderToStaticMarkup(
      <WifiCard settings={settingsFixture} hostname="127.0.0.1" onSaved={noop} />,
    );
    expect(html).toContain('No internet required');
    expect(html).toContain('not encrypted on plain HTTP');
  });
});

describe('revoke requires confirmation', () => {
  const device: PairedDeviceSummary = {
    deviceId: 'device-1',
    name: 'Galaxy Tab S5e',
    createdAt: '2026-11-28T08:00:00.000Z',
    lastSeen: null,
  };

  it('does not call the revoke API until the dialog confirm is accepted', async () => {
    const revoke = vi.fn(async (_deviceId: string): Promise<void> => undefined);
    await expect(confirmRevoke(null, revoke)).resolves.toBe(false);
    expect(revoke).not.toHaveBeenCalled();
    await expect(confirmRevoke(device, revoke)).resolves.toBe(true);
    expect(revoke).toHaveBeenCalledWith('device-1');
  });
});

describe('conversation capture confirmation', () => {
  it('requires confirmation only when turning capture on', () => {
    expect(requiresCaptureConfirmation(false, true)).toBe(true);
    expect(requiresCaptureConfirmation(false, false)).toBe(false);
    expect(requiresCaptureConfirmation(true, true)).toBe(false);
    expect(requiresCaptureConfirmation(true, false)).toBe(false);
  });
});

describe('settings save', () => {
  it('keeps the old document and shows the host error when PATCH fails', async () => {
    const save = async (): Promise<typeof settingsFixture> => {
      throw new ApiRequestError(400, {
        code: 'invalid_settings',
        message: 'thresholds.contextWarnPct must be a number between 1 and 100',
      });
    };
    const result = await applySettingsChange(
      settingsFixture,
      thresholdPatch(settingsFixture, { contextWarnPct: 130 }),
      save,
    );
    expect(result.settings).toBe(settingsFixture);
    expect(result.settings.thresholds.contextWarnPct).toBe(85);
    expect(result.error).toBe('thresholds.contextWarnPct must be a number between 1 and 100');
  });

  it('explains that loopback-only settings must change on the host PC', async () => {
    const save = async (): Promise<typeof settingsFixture> => {
      throw new ApiRequestError(403, { code: 'loopback_only', message: 'Pairing may only be started from the host' });
    };
    const result = await applySettingsChange(settingsFixture, { lanEnabled: true }, save);
    expect(result.settings).toBe(settingsFixture);
    expect(result.error).toBe('Change this on the host PC');
  });

  it('adopts the document returned by the host', async () => {
    const updated = { ...settingsFixture, privacyMode: true };
    const result = await applySettingsChange(settingsFixture, { privacyMode: true }, async () => updated);
    expect(result.settings).toBe(updated);
    expect(result.error).toBeNull();
  });
});

describe('wizard navigation', () => {
  it('walks the four steps without leaving the range', () => {
    expect(nextWizardStep('detect')).toBe('monitor');
    expect(nextWizardStep('monitor')).toBe('pair');
    expect(nextWizardStep('pair')).toBe('done');
    expect(nextWizardStep('done')).toBe('done');
    expect(previousWizardStep('done')).toBe('pair');
    expect(previousWizardStep('detect')).toBe('detect');
    expect(wizardProgress('detect')).toBe('Step 1 of 4');
    expect(wizardProgress('pair')).toBe('Step 3 of 4');
  });
});

describe('first-run setup visibility', () => {
  it('opens on request, or on first run with no integrations and no agents', () => {
    expect(shouldAutoOpenSetup({
      setupRequested: true, setupDone: true, ready: true, enabledIntegrations: 2, agentCount: 4,
    })).toBe(true);
    expect(shouldAutoOpenSetup({
      setupRequested: false, setupDone: false, ready: true, enabledIntegrations: 0, agentCount: 0,
    })).toBe(true);
    expect(shouldAutoOpenSetup({
      setupRequested: false, setupDone: true, ready: true, enabledIntegrations: 0, agentCount: 0,
    })).toBe(false);
    expect(shouldAutoOpenSetup({
      setupRequested: false, setupDone: false, ready: true, enabledIntegrations: 1, agentCount: 0,
    })).toBe(false);
    expect(shouldAutoOpenSetup({
      setupRequested: false, setupDone: false, ready: false, enabledIntegrations: 0, agentCount: 0,
    })).toBe(false);
  });
});
