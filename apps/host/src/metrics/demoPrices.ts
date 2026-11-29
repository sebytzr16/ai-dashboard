/**
 * Synthetic demo price table.
 *
 * These are illustrative USD list prices per million tokens for the demo
 * models the synthetic adapter reports. They are NOT billed amounts, they are
 * not read from any provider, and the host never sends a request to obtain
 * them. The metric derived from this table is labelled `estimated` and always
 * carries `DEMO_PRICE_NOTE` so the dashboard can show the `est.` marker.
 */
export interface DemoTokenPrice {
  /** USD per million input (prompt, cache read and cache write) tokens. */
  inputPerMillion: number;
  /** USD per million output (completion and reasoning) tokens. */
  outputPerMillion: number;
}

export const DEMO_PRICE_CURRENCY = 'USD';

export const DEMO_PRICE_NOTE =
  'Estimated from the synthetic demo price table (USD per million tokens); not a billed amount.';

export const DEMO_PRICE_TABLE: Readonly<Record<string, DemoTokenPrice>> = {
  'claude-opus-5-5': { inputPerMillion: 15, outputPerMillion: 75 },
  'gpt-6.2-sol': { inputPerMillion: 2.5, outputPerMillion: 15 },
  'deepseek-v4.1-flash': { inputPerMillion: 0.28, outputPerMillion: 0.42 },
};

/** Returns null for unknown models so cost stays unavailable instead of guessed. */
export function demoPriceFor(model: string | null | undefined): DemoTokenPrice | null {
  if (!model) return null;
  return DEMO_PRICE_TABLE[model] ?? null;
}
