import type { NormalizedEvent } from '@aidash/contracts';

export function toolWarningOutcome(event: NormalizedEvent): 'denied' | 'interrupted' | 'cancelled' | null {
  if (event.type !== 'tool.failed') return null;
  const { outcome } = event.payload;
  return outcome === 'denied' || outcome === 'interrupted' || outcome === 'cancelled' ? outcome : null;
}
