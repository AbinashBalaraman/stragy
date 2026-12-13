/** Illustrative, generated prices only. Not an exchange calendar, adjustment
 * standard, data feed or total-return model. Each input is for ONE stable ID;
 * display tickers and membership changes never stitch different issuers. */
import { createHash } from 'node:crypto';
import { z } from 'zod';

const DAY = 86_400_000;
const SCALE = 1_000_000;
const MAX_TICKS = 1_000_000_000_000_000n;
const METHOD = 'generated-dated-prices-v1';
const day = z.iso.date().refine(d => d >= '1900-01-01');
const basis = z.enum(['raw', 'split', 'split-and-cash']);
export type PriceBasis = z.infer<typeof basis>;
const price = z.number().positive().finite().max(1_000_000_000)
  .refine(n => Math.round(n * SCALE) / SCALE === n);
const bar = z.strictObject({ date: day, knownAt: day, close: price.nullable() });
const eventId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);
const event = { eventId, knownAt: day, exDate: day };
const shares = z.number().int().min(1).max(10000);
const action = z.discriminatedUnion('kind', [
  z.strictObject({ ...event, kind: z.literal('split'), oldShares: shares, newShares: shares }),
  z.strictObject({ ...event, kind: z.literal('cash'), cash: price }),
]);
const envelope = z.strictObject({
  mode: z.literal('demo'), source: z.literal('DETERMINISTIC_DEMO_V1'), interval: z.literal('1D'),
  symbolId: z.number().int().positive(), asOf: day, asKnownOn: day, basis,
  bars: z.array(z.unknown()).max(4096), actions: z.array(z.unknown()).max(128),
});
type Bar = z.infer<typeof bar>;
type Action = z.infer<typeof action>;
export type DatedPriceInput = Omit<z.infer<typeof envelope>, 'bars' | 'actions'> & {
  bars: Bar[]; actions: Action[];
};
export type DatedActionEvidence = Readonly<Action & {
  factor: number; numerator: string; denominator: string;
  priorDate?: string; priorClose?: number; priorKnownAt?: string;
}>;

const digest = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const ticks = (v: number) => BigInt(Math.round(v * SCALE));
const weekday = (date: string) => new Date(date + 'T00:00:00Z').getUTCDay() % 6 !== 0;

function sessions(asOf: string) {
  if (!day.safeParse(asOf).success || !weekday(asOf)) throw new Error('NON_SESSION_TARGET');
  const dates: string[] = [];
  for (let t = Date.parse(asOf + 'T00:00:00Z'); dates.length < 320; t -= DAY) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 !== 0) dates.push(d.toISOString().slice(0, 10));
  }
  return dates.reverse();
}

function identity(raw: unknown) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_RECORD');
  const item = raw as Record<string, unknown>;
  if (!day.safeParse(item.knownAt).success) throw new Error('INVALID_PUBLICATION');
  return item as Record<string, unknown> & { knownAt: string };
}

function selectBars(input: z.infer<typeof envelope>, dates: string[]) {
  const visible = new Map<string, Bar>(), seen = new Set<string>();
  for (const raw of input.bars) {
    const item = identity(raw);
    if (item.knownAt > input.asKnownOn) continue;
    const d = day.safeParse(item.date);
    if (!d.success) throw new Error('INVALID_PRICE_DATE');
    if (d.data < dates[0] || d.data > input.asOf) continue;
    const parsed = bar.safeParse(item);
    if (!parsed.success || !weekday(d.data) || item.knownAt < d.data) throw new Error('INVALID_PRICE');
    const key = d.data + ':' + item.knownAt;
    if (seen.has(key)) throw new Error('AMBIGUOUS_PRICE');
    seen.add(key);
    const prior = visible.get(d.data);
    if (!prior || prior.knownAt < item.knownAt) visible.set(d.data, parsed.data);
  }
  return dates.map(date => visible.get(date));
}

function selectActions(input: z.infer<typeof envelope>, start: string) {
  const latest = new Map<string, Record<string, unknown> & { knownAt: string }>();
  const seen = new Set<string>();
  for (const raw of input.actions) {
    const item = identity(raw);
    if (item.knownAt > input.asKnownOn) continue;
    const id = eventId.safeParse(item.eventId);
    if (!id.success) throw new Error('INVALID_EVENT_ID');
    const key = id.data + ':' + item.knownAt;
    if (seen.has(key)) throw new Error('AMBIGUOUS_ACTION');
    seen.add(key);
    const prior = latest.get(id.data);
    if (!prior || prior.knownAt < item.knownAt) latest.set(id.data, item);
  }
  const active = new Map<string, Action>();
  // Select the version FIRST: a previously announced event can be postponed.
  for (const item of latest.values()) {
    const ex = day.safeParse(item.exDate);
    if (!ex.success) throw new Error('INVALID_EX_DATE');
    if (ex.data <= start || ex.data > input.asOf) continue; // no affected in-scope close
    const parsed = action.safeParse(item);
    if (!parsed.success || !weekday(ex.data)) throw new Error('INVALID_ACTION');
    const a = parsed.data;
    if (a.kind === 'split' && a.oldShares === a.newShares) throw new Error('INVALID_SPLIT');
    if (active.has(a.exDate)) throw new Error('MIXED_EX_DATE');
    active.set(a.exDate, a);
  }
  return active;
}

/** No intermediate price rounding. A cash event uses the issuer's latest
 * visible RAW close on the exact previous weekday, in the same share units.
 * The ex-date close is emitted BEFORE its factor changes earlier prices. */
function calculate(
  selected: Bar[], active: Map<string, Action>, priceBasis: PriceBasis,
) {
  const prices: { date: string; close: number }[] = [];
  const actions: DatedActionEvidence[] = [];
  let num = 1n, den = 1n;
  for (let i = selected.length - 1; i >= 0; i--) {
    const { date, close } = selected[i];
    const rounded = (ticks(close!) * num + den / 2n) / den;
    if (rounded <= 0n || rounded > MAX_TICKS) throw new Error('UNREPRESENTABLE_PRICE');
    prices.push(Object.freeze({ date, close: Number(rounded) / SCALE }));
    const a = active.get(date);
    if (!a) continue;
    let n: bigint, d: bigint;
    let previous = {};
    if (a.kind === 'cash') {
      const prior = selected[i - 1];
      d = ticks(prior.close!);
      n = d - ticks(a.cash);
      if (n <= 0n) throw new Error('INVALID_CASH');
      if (priceBasis !== 'split-and-cash') continue;
      previous = { priorDate: prior.date, priorClose: prior.close!, priorKnownAt: prior.knownAt };
    } else {
      if (priceBasis === 'raw') continue;
      n = BigInt(a.oldShares);
      d = BigInt(a.newShares);
    }
    actions.push(Object.freeze({
      ...a, ...previous, numerator: String(n), denominator: String(d), factor: Number(n) / Number(d),
    }));
    num *= n;
    den *= d;
  }
  return { bars: prices.reverse(), actions: actions.reverse() };
}

/** Select bars by session and actions by stable event ID, not arrival order.
 * A missing or withdrawn session withholds the whole history, never a shortened
 * substitute, a fabricated close, or the previous available dividend anchor. */
export function projectDatedPrices(raw: DatedPriceInput) {
  const parsed = envelope.safeParse(raw);
  if (!parsed.success) throw new Error('INVALID_PRICE_INPUT');
  const input = parsed.data;
  const { mode, source, interval, symbolId, asOf, asKnownOn, basis: priceBasis } = input;
  if (asKnownOn < asOf) throw new Error('UNAVAILABLE_AT_KNOWLEDGE_DATE');
  const dates = sessions(asOf);
  const selected = selectBars(input, dates);
  const active = selectActions(input, dates[0]);
  const missingDates = dates.filter((_, i) => selected[i]?.close == null);
  const delayedPrices = selected.flatMap(v => v && v.knownAt > v.date
    ? [Object.freeze({ date: v.date, knownAt: v.knownAt })] : []);
  const { bars, actions } = missingDates.length ? { bars: [], actions: [] }
    : calculate(selected as Bar[], active, priceBasis);
  const historyChecksum = digest(bars);
  const status = missingDates.length ? 'unavailable' as const : 'complete' as const;
  const checksum = digest([
    METHOD, mode, source, interval, symbolId, asOf, asKnownOn, priceBasis, status,
    dates.map((date, i) => [date, selected[i]?.knownAt ?? null, selected[i]?.close ?? null]),
    actions, historyChecksum,
  ]);
  Object.freeze(bars);
  return Object.freeze({
    mode, source, method: METHOD, interval, symbolId, asOf, asKnownOn, basis: priceBasis, status,
    historyStart: dates[0], historyBars: bars.length, bars, historyChecksum, checksum,
    missingDates: Object.freeze(missingDates), delayedPrices: Object.freeze(delayedPrices),
    actions: Object.freeze(actions),
  });
}
export type DatedPriceResult = ReturnType<typeof projectDatedPrices>;

/** Eight invented, independently reproducible test tapes. Prices are generated
 * in integer cents; the projector alone determines visible adjustments. */
export function demoEventPrices(symbolId: number, asOf: string, asKnownOn: string, priceBasis: PriceBasis) {
  const i = symbolId - 910000;
  if (!Number.isInteger(i) || i < 1 || i > 8 || !['2026-07-31', '2026-08-05'].includes(asOf)) {
    throw new Error('UNSUPPORTED_EVENT_FIXTURE');
  }
  const cents = (date: string) => {
    const k = (Date.parse(date) - Date.UTC(2025, 0, 1)) / DAY;
    const base = 10000 + i * 1500 + (i - 3) * k + ((k * i * 17) % 53) * 2;
    if (i === 1 && date >= '2026-08-03') return Math.round(base / 2);
    if (i === 2 && date >= '2026-08-04') return base - 300;
    return base;
  };
  const bars: Bar[] = sessions(asOf).map(date => ({
    date, knownAt: i === 3 && date === '2026-08-04' ? '2026-08-10' : date, close: cents(date) / 100,
  }));
  const actions: Action[] = [];
  if (i === 1) actions.push({
    eventId: 'SPLIT1', kind: 'split', knownAt: '2026-07-29', exDate: '2026-08-03', oldShares: 1, newShares: 2,
  });
  if (i === 2) {
    const event = { eventId: 'CASH2', kind: 'cash', exDate: '2026-08-04' } as const;
    actions.push({ ...event, knownAt: '2026-07-29', cash: 2 }, { ...event, knownAt: '2026-08-10', cash: 3 });
    const date = '2026-08-03';
    bars.push({ date, knownAt: '2026-08-12', close: (cents(date) + 125) / 100 });
  }
  return projectDatedPrices({
    mode: 'demo', source: 'DETERMINISTIC_DEMO_V1', interval: '1D',
    symbolId, asOf, asKnownOn, basis: priceBasis, bars, actions,
  });
}
