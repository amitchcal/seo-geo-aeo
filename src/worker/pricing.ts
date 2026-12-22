// USD per million tokens, Claude API first-party rates (source: platform.claude.com pricing,
// checked 22 Dec 2026). Cache writes use the 5-minute TTL rate (1.25x input).
// Update here when prices change; every run stores its own cost, so history is unaffected.
export const PRICES: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
}

export const emptyUsage = (): TokenUsage => ({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 });

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    cache_read_tokens: a.cache_read_tokens + b.cache_read_tokens,
    cache_write_tokens: a.cache_write_tokens + b.cache_write_tokens,
  };
}

/** Cost in USD, rounded to 4 decimals. Unknown models are priced at the most expensive listed rate. */
export function costFor(model: string, u: TokenUsage): number {
  const p = PRICES[model] ?? PRICES["claude-opus-5-6"];
  const usd =
    (u.input_tokens * p.input + u.output_tokens * p.output + u.cache_read_tokens * p.cacheRead + u.cache_write_tokens * p.cacheWrite) / 1e6;
  return Math.round(usd * 1e4) / 1e4;
}
