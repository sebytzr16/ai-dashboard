import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { OnboardingWizard } from '../../src/screens/settings/onboarding';
import { settingsFixture } from './fixtures';

const noop = (): void => undefined;

function renderWizard(mode: 'demo' | 'live' | null, step: 'detect' | 'monitor' | 'pair' | 'done'): string {
  return renderToStaticMarkup(
    <OnboardingWizard
      hostname="127.0.0.1"
      snapshotMode={mode}
      settings={settingsFixture}
      onSaved={noop}
      onFinish={noop}
      initialStep={step}
    />,
  );
}

describe('first-run wizard', () => {
  it('starts on the detection step and offers a read-only rescan', () => {
    const html = renderWizard('demo', 'detect');
    expect(html).toContain('Set up AI Dashboard');
    expect(html).toContain('Step 1 of 4');
    expect(html).toContain('Detect tools');
    expect(html).toContain('Rescan');
    expect(html).not.toContain('Add Coding Tool');
  });

  it('shows the pairing step with a skip option', () => {
    const html = renderWizard('demo', 'pair');
    expect(html).toContain('Step 3 of 4');
    expect(html).toContain('Skip pairing');
    expect(html).toContain('Pair a tablet');
  });

  it('reports demo data honestly on the final step', () => {
    const demo = renderWizard('demo', 'done');
    expect(demo).toContain('Step 4 of 4');
    expect(demo).toContain('Demo data');
    expect(demo).toContain('Finish setup');

    const live = renderWizard('live', 'done');
    expect(live).toContain('Live data');

    const unknown = renderWizard(null, 'done');
    expect(unknown).toContain('Mode unknown');
  });
});
