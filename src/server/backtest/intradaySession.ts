/** One invented regular session, no wall clock, feed, venue calendar,
 * overnight carry, or inferred intraday cadence. The fixed offset is scoped
 * to this particular Kolkata date, not a general timezone implementation. */
import { createHash } from 'node:crypto';
import { z } from 'zod';

const METHOD = 'generated-intraday-session-v1';
const MINUTE = 60_000;
const STEP = 5 * MINUTE;
const localDay = Date.parse('2026-08-05T00:00:00+05:30');
const OPEN = localDay + (9 * 60 + 15) * MINUTE;
const CLOSE = localDay + (15 * 60 + 30) * MINUTE;
const iso = (timestamp: number) => new Date(timestamp).toISOString();
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const intervalSchema = z.enum(['5m', '15m']);
const sample = z.strictObject({
  end: z.string(), knownAt: z.string(), close: z.number().finite().positive(),
});
const scope = z.strictObject({
  mode: z.literal('demo'), source: z.literal('DETERMINISTIC_DEMO_V1'),
  symbolId: z.number().int().positive(), timezone: z.literal('Asia/Kolkata'),
  sourceInterval: z.literal('5m'), interval: intervalSchema,
  asOf: z.string(), asKnownAt: z.string(), bars: z.array(z.unknown()).max(300),
});
export type SessionInterval = z.infer<typeof intervalSchema>;
export type SessionReason = 'pre-open' | 'no-complete-bar' | 'stale' | 'gap' | 'fresh';
type Sample = z.infer<typeof sample>;
export type IntradaySessionInput = Omit<z.infer<typeof scope>, 'bars'> & { bars: Sample[] };

function instant(value: unknown): number {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?(?:Z|\+05:30)$/.test(value)) {
    throw new Error('INVALID_SESSION_INSTANT');
  }
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || timestamp < localDay || timestamp >= localDay + 86_400_000) {
    throw new Error('OUTSIDE_SESSION_DATE');
  }
  return timestamp;
}

// Version selection is by the instant of publication, not arrival order or
// lexical timezone. A later revision never re-prices an earlier decision.
function visibleSamples(rows: unknown[], cutoff: number, knowledge: number) {
  const latest = new Map<number, { known: number; close: number }>();
  const versions = new Set<string>();
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('INVALID_SOURCE_ROW');
    const item = raw as Record<string, unknown>;
    const known = instant(item.knownAt);
    if (known > knowledge) continue;
    const end = instant(item.end);
    if (end <= OPEN || end > CLOSE || (end - OPEN) % STEP !== 0) throw new Error('INVALID_SOURCE_BOUNDARY');
    if (known < end) throw new Error('PREMATURE_PUBLICATION');
    if (end > cutoff) continue; // including a partial 15-minute bucket
    const parsed = sample.safeParse(item);
    if (!parsed.success) throw new Error('INVALID_SOURCE_ROW');
    const key = end + ':' + known;
    if (versions.has(key)) throw new Error('AMBIGUOUS_PUBLICATION');
    versions.add(key);
    const before = latest.get(end);
    if (!before || known > before.known) latest.set(end, { known, close: parsed.data.close });
  }
  return latest;
}

/** Price cutoff and knowledge instant are separate coordinates. A late
 * publication may restore the same price cutoff, but can never roll it forward.
 * All input times can be UTC or +05:30. Output and hashes are canonical UTC. */
export function projectIntradaySession(raw: IntradaySessionInput) {
  const parsed = scope.safeParse(raw);
  if (!parsed.success) throw new Error('INVALID_SESSION_INPUT');
  const input = parsed.data;
  const { mode, source, symbolId, timezone, sourceInterval, interval } = input;
  const price = instant(input.asOf), knowledge = instant(input.asKnownAt);
  if (knowledge < price) throw new Error('KNOWLEDGE_BEFORE_CUTOFF');
  const sessionState = price < OPEN ? 'pre-open' as const : price >= CLOSE ? 'closed' as const : 'open' as const;
  const stride = interval === '5m' ? 1 : 3;
  const elapsed = Math.max(0, Math.min(price, CLOSE) - OPEN);
  const expectedBars = Math.floor(elapsed / (STEP * stride));
  const cutoff = OPEN + expectedBars * stride * STEP;
  const expectedThrough = expectedBars ? iso(cutoff) : null;
  const latest = visibleSamples(input.bars, cutoff, knowledge);
  const slots: [string, string | null, number | null][] = [];
  const missingEnds: string[] = [];
  let sourceThrough: string | null = null;
  for (let t = OPEN + STEP; t <= cutoff; t += STEP) {
    const end = iso(t), entry = latest.get(t);
    slots.push([end, entry ? iso(entry.known) : null, entry?.close ?? null]);
    if (entry) sourceThrough = end;
    else missingEnds.push(end);
  }
  // Missing terminal publication takes priority over earlier holes. Even a
  // non-output constituent of a 15m bucket is required for the entire history.
  const reason: SessionReason = sessionState === 'pre-open' ? 'pre-open'
    : !expectedBars ? 'no-complete-bar' : sourceThrough !== expectedThrough ? 'stale'
      : missingEnds.length ? 'gap' : 'fresh';
  const status = reason === 'fresh' ? 'complete' as const : 'unavailable' as const;
  const through = status === 'complete' ? expectedThrough : null;
  const bars: { end: string; close: number }[] = [];
  if (status === 'complete') {
    for (let i = stride - 1; i < slots.length; i += stride) {
      const [end, , value] = slots[i];
      bars.push(Object.freeze({ end, close: value! }));
    }
  }
  const historyChecksum = digest(bars);
  const asOf = iso(price), asKnownAt = iso(knowledge), open = iso(OPEN), close = iso(CLOSE);
  const checksum = digest([
    METHOD, mode, source, symbolId, timezone, sourceInterval, interval, asOf, asKnownAt,
    open, close, expectedThrough, reason, slots, historyChecksum,
  ]);
  Object.freeze(bars);
  return Object.freeze({
    method: METHOD, mode, source, symbolId, timezone, sourceInterval, interval,
    asOf, asKnownAt, open, close, sessionState, status, reason, expectedBars,
    expectedThrough, sourceThrough, through, historyBars: bars.length, bars,
    missingEnds: Object.freeze(missingEnds), historyChecksum, checksum,
  });
}

export type IntradaySessionResult = ReturnType<typeof projectIntradaySession>;

/** Six invented tapes. Only the projection above determines availability,
 * cadence, re-pricing and stale/gap classifications. */
export function demoIntradaySession(symbolId: number, asOf: string, asKnownAt: string, interval: SessionInterval) {
  const i = symbolId - 920000;
  if (!Number.isInteger(i) || i < 1 || i > 6) throw new Error('UNSUPPORTED_SESSION_FIXTURE');
  const bars: Sample[] = [];
  for (let n = 1; n <= 75; n++) {
    const end = OPEN + n * STEP;
    const cents = 10000 + 1200 * i + (i - 3) * n + ((n * 17 * i) % 53) * 3
      + Math.round(160 * Math.sin((n + i) / (i + 2)));
    let published = end + (i === 3 ? 120 : 20) * 1000;
    if (i === 4 && end === localDay + 12 * 60 * MINUTE) published = CLOSE + 10 * MINUTE;
    if (i === 5 && end === localDay + (14 * 60 + 10) * MINUTE) published = CLOSE - 40 * MINUTE;
    bars.push({ end: iso(end), knownAt: iso(published), close: cents / 100 });
    if (i === 6 && end === CLOSE) {
      bars.push({ end: iso(end), knownAt: iso(CLOSE + STEP), close: (cents + 250) / 100 });
    }
  }
  return projectIntradaySession({
    mode: 'demo', source: 'DETERMINISTIC_DEMO_V1', symbolId, timezone: 'Asia/Kolkata',
    sourceInterval: '5m', interval, asOf, asKnownAt, bars,
  });
}
