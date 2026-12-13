import { describe, expect, it } from 'vitest';
import { ChartConditionSchema, conditionLabel, evaluateChartCondition as evaluate, type ChartCondition } from '../../shared/chartConditions';
import { completeDemoCloses } from '../../shared/chartIntervals';
import { compare, minmax, resample } from '../../shared/chartScore';
import { calcEMA, calcRSI, calcSMA } from '../../server/backtest/indicators';

const sma = { indicator: 'SMA', period: 3, direction: 'above' } as const;
const ema = { ...sma, indicator: 'EMA' } as const;
const rsi = { indicator: 'RSI', period: 2, direction: 'below', threshold: 50 } as const;

describe('one explicitly reviewed chart predicate', () => {
  it('retains only the reviewed identity, period, direction and explicit threshold if needed', () => {
    for (const rule of [sma, ema, rsi]) expect(ChartConditionSchema.parse(rule)).toEqual(rule);
    expect([sma, ema, rsi].map(conditionLabel)).toEqual(['Close above SMA(3)', 'Close above EMA(3)', 'RSI(2) below 50']);
    expect(ChartConditionSchema.optional().parse(undefined)).toBeUndefined();
  });

  it('fails closed, including OCR outputs, omitted choices and extra rule fields', () => {
    for (const bad of [
      undefined, null, [], {}, 'SMA(3)', { ...sma, indicator: 'ATR' }, { ...ema, period: '3' },
      { ...rsi, direction: undefined }, { ...sma, direction: 'at least' }, { ...rsi, direction: 'below 70' },
      ...[1, 253, 2.1, Infinity, NaN].map(period => ({ ...sma, period })),
      ...[undefined, null, '', '34', -1, NaN, 100.01, Infinity].map(threshold => ({ ...rsi, threshold })),
      { ...sma, threshold: 0 }, { ...rsi, image: 'image-bytes' }, { ...ema, value: 42 },
      { ...rsi, levels: [50] }, { ...ema, admin: true }, { ...rsi, instructions: 'buy now' },
    ]) {
      expect(ChartConditionSchema.safeParse(bad).success).toBe(false);
      expect(evaluate(bad, [10, 11, 12])).toEqual({ status: 'invalid-condition' });
    }
  });

  it('requires enough closes, not merely a scoreable shape', () => {
    for (const rule of [sma, ema, rsi]) {
      for (const closes of [[], [100], [99, 100]]) expect(evaluate(rule, closes)).toEqual({ status: 'insufficient-history' });
      expect(evaluate(rule, [99, 100, 104])).toMatchObject({ historyBars: 3, close: 104 });
    }
    const long = { ...rsi, period: 252 };
    expect(evaluate(long, Array(252).fill(42))).toEqual({ status: 'insufficient-history' });
    expect(evaluate(long, Array(253).fill(42))).toMatchObject({ status: 'miss', value: 50 });
  });

  it('rejects corrupt or missing closes anywhere, even before the trailing window', () => {
    const sparse = [12, 13, 14]; sparse[4] = 15;
    for (const closes of [sparse, ...[0, NaN, -1, Infinity].map(p => [p, 10, 11, 12])]) {
      expect(evaluate(sma, closes)).toEqual({ status: 'invalid-history' });
    }
  });
});

describe('last completed close and strict unrounded predicates', () => {
  it('separates SMA and SMA-seeded EMA with the same period and close', () => {
    const closes = Object.freeze([2, 2, 10, 10, 8]);
    expect(evaluate(sma, closes)).toMatchObject({ status: 'miss', value: expect.closeTo(28 / 3, 12) });
    expect(evaluate(ema, closes)).toMatchObject({ status: 'match', value: expect.closeTo(23 / 3, 12) });
    expect(evaluate({ ...ema, direction: 'below' }, closes)).toMatchObject({ status: 'miss' });
    expect(evaluate({ ...sma, direction: 'below' }, closes)).toMatchObject({ status: 'match' });
  });

  it('uses Wilder smoothing and includes the decision close', () => {
    expect(evaluate(rsi, [10, 14, 12])).toMatchObject({ status: 'miss', value: expect.closeTo(200 / 3, 12) });
    expect(evaluate(rsi, [10, 14, 12, 11])).toEqual({ status: 'miss', value: 50, close: 11, historyBars: 4 });
    expect(evaluate(rsi, [10, 14, 12, 11, 10])).toMatchObject({ status: 'match' });
  });

  it('does not round values to displayed digits before evaluating', () => {
    expect(evaluate({ ...rsi, direction: 'above', threshold: 66.6666 }, [10, 14, 12])).toMatchObject({ status: 'match' });
    expect(evaluate({ ...rsi, direction: 'above', threshold: 66.6667 }, [10, 14, 12])).toMatchObject({ status: 'miss' });
    expect(evaluate(ema, [12, 12, 12.00001])).toMatchObject({ status: 'match' });
  });

  it.each(['above', 'below'] as const)('excludes equality for %s even with flat decimals and bounded RSI', direction => {
    for (const rule of [sma, ema, rsi]) expect(evaluate({ ...rule, direction }, Array(72).fill(17.23))).toMatchObject({ status: 'miss' });
    expect(evaluate({ ...rsi, direction, threshold: 100 }, [20, 21, 22])).toMatchObject({ status: 'miss', value: 100 });
    expect(evaluate({ ...rsi, direction, threshold: 0 }, [22, 21, 20])).toMatchObject({ status: 'miss', value: 0 });
  });

  it.each([
    [ema, [100.01, 100.03, 100.02, 100.00, 100.01], 100.01],
    [{ ...rsi, threshold: 60 }, [100.01, 100.04, 100.02], 60],
    [{ ...rsi, threshold: 60 }, [1.11, 1.14, 1.12], 60],
    [{ ...rsi, threshold: 75 }, [100, 100.03, 100.02], 75],
  ] as const)('rejects false positives at exact decimal ties: %o', (rule, prices, value) => {
    for (const direction of ['above', 'below']) {
      expect(evaluate({ ...rule, direction }, prices)).toMatchObject({ status: 'miss', value });
    }
  });

  it('distinguishes neighboring thresholds and handles scientific notation', () => {
    const prices = [1e-7, 1.3e-7, 1.1e-7];
    expect(evaluate({ ...rsi, direction: 'above', threshold: 59.99999999999999 }, prices)).toMatchObject({ status: 'match', value: 60 });
    expect(evaluate({ ...rsi, direction: 'below', threshold: 60.00000000000001 }, prices)).toMatchObject({ status: 'match', value: 60 });
    expect(evaluate({ ...rsi, threshold: 60 }, prices)).toMatchObject({ status: 'miss', value: 60 });
  });

  it('bounds history and keeps long smoothed results finite', () => {
    const maximum = Array(5000).fill(100.05);
    expect(evaluate({ ...ema, period: 252 }, maximum)).toMatchObject({ status: 'miss', value: 100.05 });
    expect(evaluate(ema, maximum.concat(500))).toEqual({ status: 'invalid-history' });
  });

  it('uses complete same-interval prices, not a dramatic partial month or daily substitute', () => {
    const rows: {date: string; close: number}[] = [];
    for (let d = Date.UTC(2024, 0, 1); d <= Date.UTC(2024, 2, 5); d += 86400000) {
      const day = new Date(d);
      if ([0, 6].includes(day.getUTCDay())) continue;
      rows.push({ date: day.toISOString().slice(0, 10), close: [100, 110, 1][day.getUTCMonth()] });
    }
    const months = completeDemoCloses(rows, '1M').map(row => row.close);
    expect(months).toEqual([100, 110]);
    expect(evaluate({ ...sma, period: 2 }, months)).toEqual({ status: 'match', close: 110, value: 105, historyBars: 2 });
    expect(evaluate({ ...sma, period: 2 }, rows.map(row => row.close))).toMatchObject({ status: 'miss' });
  });
});

describe('condition and shape convey independent evidence', () => {
  // Keep both the shape suffix and the warm-up prefix independent of the app generator.
  const query = Array.from({ length: 20 }, (_, i) => 100 + i);
  const shape = (closes: number[]) => minmax(resample(closes.slice(-20)))!;
  const rules: ChartCondition[] = [
    { ...sma, period: 40 }, { ...ema, period: 40 },
    { ...rsi, period: 40, direction: 'above' },
  ];
  it.each(rules)('distinguishes all four shape × rule combinations with $indicator', condition => {
    for (const aligned of [true, false]) {
      const tail = aligned ? query : [...query].reverse();
      for (const pass of [true, false]) {
        const prices = [...Array(40).fill(pass ? 20 : 250), ...tail];
        const score = compare(shape(query), shape(prices)).score;
        if (aligned) expect(score).toBeCloseTo(100, 9);
        else expect(score).toBeLessThan(30);
        expect(evaluate(condition, prices)).toMatchObject({ status: pass ? 'match' : 'miss', historyBars: 60 });
        expect(evaluate(condition, tail)).toEqual({ status: 'insufficient-history' });
      }
    }
  });

  it('agrees with existing backtest formulas across generated paths and periods', () => {
    for (let seed = 1; seed <= 5; seed++) {
      const closes = Array.from({ length: 620 }, (_, i) => 130 + seed + i * 0.03 + 7 * Math.sin(seed * i * 0.003) + Math.cos(i * 2));
      const bars = closes.map((close, i) => ({ close, timestamp: i, date: String(i), high: close, low: close, open: close, volume: 7 }));
      for (const period of [2, 3, 7, 14, 20, 40, 120, 252]) {
        for (const [indicator, calculate] of [['EMA', calcEMA], ['SMA', calcSMA], ['RSI', calcRSI]] as const) {
          const value = calculate(bars, period).at(-1)!;
          const close = closes.at(-1)!;
          for (const direction of ['above', 'below'] as const) {
            const condition = { indicator, period, direction, ...(indicator === 'RSI' ? { threshold: 55 } : {}) };
            const delta = indicator === 'RSI' ? value - 55 : close - value;
            const pass = direction === 'above' ? delta > 0 : delta < 0;
            expect(evaluate(condition, closes)).toEqual({
              status: pass ? 'match' : 'miss', value: expect.closeTo(value, 9), close, historyBars: closes.length,
            });
          }
        }
      }
    }
  });
});
