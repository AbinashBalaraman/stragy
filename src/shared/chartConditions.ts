import { z } from 'zod';

/** One reviewed predicate, optional on the enclosing request. Never default a
 * missing direction, study period, or RSI threshold. No image/OCR fields. */
const period = z.number().int().min(2).max(252);
const direction = z.enum(['above', 'below']);
export const ChartConditionSchema = z.discriminatedUnion('indicator', [
  z.strictObject({ indicator: z.literal('SMA'), period, direction }),
  z.strictObject({ indicator: z.literal('EMA'), period, direction }),
  z.strictObject({ indicator: z.literal('RSI'), period, direction, threshold: z.number().finite().min(0).max(100) }),
]);
export type ChartCondition = z.infer<typeof ChartConditionSchema>;

export function conditionLabel(condition: ChartCondition): string {
  const study = condition.indicator + '(' + condition.period + ')';
  return condition.indicator === 'RSI'
    ? study + ' ' + condition.direction + ' ' + condition.threshold
    : 'Close ' + condition.direction + ' ' + study;
}

export type ChartConditionResult =
  | { status: 'match' | 'miss'; value: number; close: number; historyBars: number }
  | { status: 'invalid-condition' | 'invalid-history' | 'insufficient-history' };

// Every number is interpreted as its round-trippable decimal price. A tiny
// binary subtraction error can flip a strict comparison (e.g. RSI 60 exactly
// from 100.01, 100.04, 100.02). Use integer ticks and compare fractions.
// No tolerance band: even the adjacent representable threshold is distinct.
function decimal(value: number) {
  const [mantissa, exponent] = String(value).split('e');
  const [whole, fractional = ''] = mantissa.split('.');
  return { digits: BigInt(whole + fractional), places: fractional.length - Number(exponent ?? 0) };
}

function commonTicks(values: readonly number[]) {
  const parts = values.map(decimal);
  const places = parts.reduce((max, x) => Math.max(max, x.places), 0);
  return {
    prices: parts.map(x => x.digits * 10n ** BigInt(places - x.places)),
    scale: 10n ** BigInt(places),
  };
}

// Convert only the evidence shown to the user. Smoothed fractions can have
// thousands of digits on a long history, so don't cast each side to Number.
function displayValue(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  const places = Math.max(0, 20 + String(denominator).length - String(numerator).length);
  const scaled = numerator * 10n ** BigInt(places) / denominator;
  return Number(String(scaled) + 'e-' + places);
}

function average(prices: bigint[], n: number, exponential: boolean) {
  const width = BigInt(n);
  // SMA takes the trailing n closes; EMA starts from the first n closes.
  const start = exponential ? 0 : prices.length - n;
  let sum = 0n;
  for (let i = start; i < start + n; i++) sum += prices[i];
  let divisor = width;
  // EMA[t] = ((n - 1) * EMA[t-1] + 2 * close[t]) / (n + 1).
  for (let i = start + n; i < prices.length; i++) {
    sum = sum * (width - 1n) + 2n * prices[i] * divisor;
    divisor *= width + 1n;
  }
  return { numerator: sum, denominator: divisor };
}

function rsi(prices: bigint[], n: number) {
  const width = BigInt(n);
  let gain = 0n, loss = 0n, divisor = 1n;
  // Seed with n changes, then Wilder's (previous * (n-1) + change) / n.
  // Both averages have the same denominator, which cancels in their ratio.
  for (let i = 1; i < prices.length; i++) {
    if (i > n) {
      divisor *= width;
      gain *= width - 1n;
      loss *= width - 1n;
    }
    const change = (prices[i] - prices[i - 1]) * divisor;
    if (change > 0n) gain += change;
    else loss -= change;
  }
  return gain + loss === 0n ? { numerator: 50n, denominator: 1n }
    : { numerator: 100n * gain, denominator: gain + loss };
}

/** The caller supplies ALL valid, complete, same-interval generated closes
 * through the cutoff, oldest first. Not the resampled trace or just its tail.
 * The last close participates in the indicator. Compare before display rounding. */
export function evaluateChartCondition(condition: unknown, closes: readonly number[]): ChartConditionResult {
  const parsed = ChartConditionSchema.safeParse(condition);
  if (!parsed.success) return { status: 'invalid-condition' };
  const rule = parsed.data;
  // Match the app's 5,000-bar history bound before any unbounded arithmetic.
  if (!Array.isArray(closes) || closes.length > 5000) return { status: 'invalid-history' };
  for (const price of closes) {
    if (!Number.isFinite(price) || price <= 0) return { status: 'invalid-history' };
  }
  const n = rule.period;
  if (closes.length < n + (rule.indicator === 'RSI' ? 1 : 0)) return { status: 'insufficient-history' };
  const close = closes[closes.length - 1];
  const { prices, scale } = commonTicks(rule.indicator === 'SMA' ? closes.slice(-n) : closes);
  let value: number, delta: bigint;
  if (rule.indicator === 'RSI') {
    const { numerator, denominator } = rsi(prices, n);
    const threshold = commonTicks([rule.threshold]);
    delta = numerator * threshold.scale - threshold.prices[0] * denominator;
    value = displayValue(numerator, denominator);
  } else {
    const { numerator, denominator } = average(prices, n, rule.indicator === 'EMA');
    delta = prices[prices.length - 1] * denominator - numerator;
    value = displayValue(numerator, denominator * scale);
  }
  if (!Number.isFinite(value)) return { status: 'invalid-history' };
  const pass = rule.direction === 'above' ? delta > 0n : delta < 0n;
  return { status: pass ? 'match' : 'miss', value, close, historyBars: closes.length };
}
