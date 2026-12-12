import { describe, expect, it } from 'vitest';
import { calculateMarketMovers, type StockTrendData } from '../../server/data/smartApi';

function rank(changes: number[]) {
  const inputs = changes.map((changePercent, id) => ({
    id, ticker: 'STOCK' + id, changePercent, sector: 'Fixture', date: '2026-09-30',
  } as StockTrendData));
  const result = calculateMarketMovers(inputs, 'ALL', '2026-09-30', []);
  expect(result.totalFilteredCount).toBe(changes.length);
  expect(result.marketBreadth.unchanged).toBe(changes.filter(change => change === 0).length);
  expect(inputs.map(row => row.changePercent)).toEqual(changes);
  return { gainers: result.topGainers.map(row => row.changePercent), losers: result.topLosers.map(row => row.changePercent) };
}

describe('market mover direction', () => {
  it.each([
    { changes: [], gainers: [], losers: [] },
    { changes: [0.25], gainers: [0.25], losers: [] },
    { changes: [-0.25], gainers: [], losers: [-0.25] },
    { changes: [0], gainers: [], losers: [] },
    { changes: [-3, 0, 1, -1, 4, -9], gainers: [4, 1], losers: [-9, -3, -1] },
  ])('ranks only changes of the correct sign: $changes', ({ changes, gainers, losers }) => {
    expect(rank(changes)).toEqual({ gainers, losers });
  });

  it('caps both sides independently without dropping the strongest moves', () => {
    expect(rank(Array.from({ length: 21 }, (_, i) => i - 10))).toEqual({
      gainers: [10, 9, 8, 7, 6, 5, 4, 3], losers: [-10, -9, -8, -7, -6, -5, -4, -3],
    });
  });
});

describe('volume rankings', () => {
  const today = '2026-09-30';
  const older = '2026-09-29';
  function row(id: number, ratio: number, date = today, average = 100) {
    return { id, ticker: 'STOCK' + id, date, formattedDate: 'Day ' + date, avg20Volume: average,
      volumeRatio: ratio, changePercent: 0, sector: 'Fixture' } as StockTrendData;
  }
  it('uses the newest eligible session independently of instrument order and leaves older quotes available', () => {
    const rows = [row(1, 9, older), row(2, 1), row(3, 1.7)];
    for (const sample of [rows, [...rows].reverse()]) {
      const result = calculateMarketMovers(sample, 'ALL', undefined, []);
      expect(result.asOfDate).toBe(today);
      expect(result.formattedDate).toBe('Day ' + today);
      expect(result.volumeShockers.map(item => item.id)).toEqual([3]);
      expect(result.volumeCoverage).toEqual({ compared: 2, older: 1, missing: 0 });
      expect(result.totalFilteredCount).toBe(3);
    }
  });
  it('does not rank normal, boundary, undated or zero-baseline volume', () => {
    const result = calculateMarketMovers([row(1, 1), row(2, 1.2), row(3, 2, today, 0), row(4, 5, '')], 'ALL', undefined, []);
    expect(result.volumeShockers).toEqual([]);
    expect(result.volumeCoverage).toEqual({ compared: 2, older: 0, missing: 2 });
  });
  it('uses the strict rounded threshold and stable tie order, and caps the list at eight', () => {
    const rows = [row(1, 1.2), row(2, 1.21), row(5, 2), row(3, 2)];
    expect(calculateMarketMovers(rows, 'ALL', undefined, []).volumeShockers.map(item => item.id)).toEqual([3, 5, 2]);
    const many = Array.from({length: 10}, (_, i) => row(i + 1, i + 2));
    expect(calculateMarketMovers(many, 'ALL', undefined, []).volumeShockers.map(item => item.id)).toEqual([10,9,8,7,6,5,4,3]);
  });
});
