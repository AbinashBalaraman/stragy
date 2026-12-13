import { describe, expect, it, vi } from 'vitest';
import {
  describeFixtureMembership, describeFixtureQuoteBoundary, fixtureRoutingSummary, routeFixtureSeries,
  FIXTURE_MEMBERSHIP_FETCHED_AT, FIXTURE_FRESH_MS,
  type FixtureBasis, type FixtureBatch, type FixtureProvider, type FixtureRow,
} from '../../server/data/fixtureRouting';

const retrieved = Date.parse(FIXTURE_MEMBERSHIP_FETCHED_AT);
const now = new Date('2026-09-30T12:00:00.000Z');
const base = { mode:'primary-fallback', asOf:'2026-09-30', now, symbolIds:[11,12] } as const;
function batch(
  source: FixtureProvider = 'FIXTURE_PRIMARY', adjustment: FixtureBasis = 'fixture-split-adjusted',
  ids: number[] = [11,12], rowOverride: Partial<FixtureRow> = {},
): FixtureBatch {
  return { source, adjustment, rows: ids.map(symbolId => ({
    symbolId, source, adjustment, observedAsOf:'2026-09-29', fetchedAt:'2026-09-30T11:00:00.000Z', ...rowOverride,
  })) };
}

describe('fixture-only membership', () => {
  it('uses a 24h retrieval-age window and no invented membership effective date', () => {
    const before = describeFixtureMembership('NIFTY_50', '2020-01-01', new Date(retrieved - 1));
    const recent = describeFixtureMembership('NIFTY_50', '2020-01-01', new Date(retrieved + FIXTURE_FRESH_MS - 1));
    const expired = describeFixtureMembership('NIFTY_50', '2020-01-01', new Date(retrieved + FIXTURE_FRESH_MS));
    expect(before).toMatchObject({ freshness:'unknown',ageHours:null });
    expect(recent).toMatchObject({
      mode:'fixture',source:'FIXTURE_NIFTY50_MEMBERSHIP',requestedAsOf:'2020-01-01',
      effectiveAsOf:null, fetchedAt:FIXTURE_MEMBERSHIP_FETCHED_AT,
      requested:50,mapped:4,unmapped:46,freshness:'fresh',coverage:'partial',
    });
    expect(expired).toMatchObject({freshness:'stale',ageHours:24});
    expect(expired.warnings.join(' ')).toMatch(/survivorship bias.*24 hours/i);
  });

  it('never presents a catalog or fallback as verified membership or freshness', () => {
    const report = describeFixtureMembership('NSE', '2026-09-30', now);
    expect(report).toMatchObject({
      mode:'fixture',source:'BUNDLED_INSTRUMENT_CATALOG',coverage:'unknown',freshness:'unknown',
      requested:null,unmapped:null,fetchedAt:null,effectiveAsOf:null,
    });
    expect(report.memberIds.length).toBeLessThanOrEqual(200);
    expect(report.warnings.join(' ')).toMatch(/not verified/);
  });

  it('fails closed on invalid dates or a broken clock', () => {
    expect(()=>describeFixtureMembership('NIFTY_50','2026-02-29',now)).toThrow(expect.objectContaining({code:'FIXTURE_INVALID_DATE'}));
    expect(()=>describeFixtureMembership('NIFTY_50','2026-09-30',new Date(NaN))).toThrow(expect.objectContaining({code:'FIXTURE_INVALID_CLOCK'}));
  });
});

describe('fixture-only single-source routing', () => {
  it('selects one primary cohort, with separate retrieval, observed and requested dates', async () => {
    const primary = vi.fn(() => batch()), fallback = vi.fn();
    const result = await routeFixtureSeries({...base,primary,fallback});
    expect(result).toMatchObject({
      dataMode:'fixture',status:'available',path:'primary',source:'FIXTURE_PRIMARY',adjustment:'fixture-split-adjusted',
      requestedAsOf:'2026-09-30',fetchedAt:'2026-09-30T11:00:00.000Z',
      observedRange:{earliest:'2026-09-29',latest:'2026-09-29'},freshness:'fresh',
      coverage:{requested:2,evaluated:2,missing:0},
    });
    expect(primary).toHaveBeenCalledTimes(1);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('isolates a fallback cohort on primary error, omitting raw exception text', async () => {
    const result = await routeFixtureSeries({...base,
      primary:vi.fn().mockRejectedValue(new Error('PRIVATE_FIXTURE_METADATA')),
      fallback:()=>batch('FIXTURE_FALLBACK','fixture-raw'),
    });
    expect(result).toMatchObject({
      status:'available',path:'fallback',source:'FIXTURE_FALLBACK',adjustment:'fixture-raw',
      attempts:[{path:'primary',outcome:'unavailable'},{path:'fallback',outcome:'selected'}],
    });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_FIXTURE_METADATA');
  });

  it('does not mix a partial primary selection with fallback or count missing rows as matches', async () => {
    const fallback = vi.fn(() => batch('FIXTURE_FALLBACK','fixture-raw'));
    const result = await routeFixtureSeries({...base,primary:()=>batch('FIXTURE_PRIMARY','fixture-split-adjusted',[11]),fallback});
    expect(result).toMatchObject({status:'partial',path:'primary',coverage:{requested:2,evaluated:1,missing:1,missingSymbolIds:[12]}});
    expect(fallback).not.toHaveBeenCalled();
    expect(result.warnings.join(' ')).toMatch(/without borrowing/);
  });

  it.each([
    { symbolId: 11 },
    { observedAsOf:'2026-10-01' },
    { fetchedAt:'2026-10-01T00:00:00.000Z' },
    { fetchedAt:'2026-09-28T00:00:00.000Z' },
    { source:'FIXTURE_FALLBACK' as const },
    { adjustment:'fixture-raw' as const },
  ])('drops the entire invalid/mixed candidate %# before accepting an independent fallback', async override => {
    const result = await routeFixtureSeries({...base, primary:()=>batch('FIXTURE_PRIMARY','fixture-split-adjusted',[11,12],override),
      fallback:()=>batch('FIXTURE_FALLBACK','fixture-raw') });
    expect(result).toMatchObject({source:'FIXTURE_FALLBACK',status:'available',
      attempts:[{path:'primary',outcome:'invalid_batch'},{path:'fallback',outcome:'selected'}]});
  });

  it('separates stale retrieval from heterogeneous session dates and explicitly marks them', async () => {
    const supplied = batch();
    const result = await routeFixtureSeries({...base, now:new Date('2026-10-02T12:00:00.000Z'),
      primary:()=>({...supplied, rows:[supplied.rows[0], {...supplied.rows[1], observedAsOf:'2026-09-30'}]}) });
    expect(result).toMatchObject({status:'available',freshness:'stale',fetchedAt:'2026-09-30T11:00:00.000Z',
      observedRange:{earliest:'2026-09-29',latest:'2026-09-30'}});
    expect(result.warnings.join(' ')).toMatch(/24 hours.*not suitable for same-session/i);
  });

  it('does not accept a different adjustment basis when caller explicitly pinned one', async () => {
    const result = await routeFixtureSeries({...base,expectedAdjustment:'fixture-split-adjusted',primary:()=>null,
      fallback:()=>batch('FIXTURE_FALLBACK','fixture-raw')});
    expect(result).toMatchObject({
      status:'unavailable',source:null,adjustment:null,
      coverage:{requested:2,evaluated:0,missing:2},freshness:'unknown',
      attempts:[{path:'primary',outcome:'unavailable'},{path:'fallback',outcome:'basis_mismatch'}],
    });
  });

  it('makes no provider fixture calls for cache-only hit, miss or invalid cache', async () => {
    const primary=vi.fn(()=>batch()), fallback=vi.fn(()=>batch());
    const options = {...base,mode:'cache-only' as const,primary,fallback};
    const [hit,miss,rejected]=await Promise.all([
      routeFixtureSeries({...options,cache:batch()}),
      routeFixtureSeries(options),
      routeFixtureSeries({...options,cache:batch('FIXTURE_PRIMARY','fixture-split-adjusted',[11],{source:'FIXTURE_FALLBACK'})}),
    ]);
    expect([hit.status,miss.status,rejected.status]).toEqual(['available','unavailable','unavailable']);
    expect(hit.path).toBe('cache'); expect(hit.source).toBe('FIXTURE_PRIMARY');
    expect(primary).not.toHaveBeenCalled(); expect(fallback).not.toHaveBeenCalled();
  });

  it('uses a stable, sanitized fallback/unavailable/quote fixture summary', async () => {
    const x = await fixtureRoutingSummary(), y = await fixtureRoutingSummary();
    expect(x).toEqual(y);
    expect(x).toMatchObject({mode:'fixture',cacheOnlyLoaderInvocations:0,
      fallback:{path:'fallback',status:'available'},none:{path:null,status:'unavailable',observedRange:null,fetchedAt:null},
      wrongBasis:{status:'unavailable'},cacheHit:{status:'available'},cacheMiss:{status:'unavailable'},
      quote:{available:false,source:null,brokerPolls:0}});
    expect(describeFixtureQuoteBoundary()).toEqual(x.quote);
  });

  it('rejects empty and duplicated requests without querying loaders', async () => {
    const primary=vi.fn();
    await expect(routeFixtureSeries({...base,primary,symbolIds:[]})).rejects.toMatchObject({code:'FIXTURE_INVALID_SCOPE'});
    await expect(routeFixtureSeries({...base,primary,symbolIds:[11,11]})).rejects.toMatchObject({code:'FIXTURE_INVALID_SCOPE'});
    expect(primary).not.toHaveBeenCalled();
  });
});
