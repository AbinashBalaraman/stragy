import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MarketToolName } from '../../shared/contracts/market-tools';
import { parseMarketToolCall } from '../../shared/contracts/market-tools';
import { getSymbolById, getSymbolByTicker } from '../../shared/data/symbols';
import { getMarketSeries } from '../../server/data/marketSeries';
import * as marketSeries from '../../server/data/marketSeries';
import { FixtureCandleStore } from '../../server/data/fixtureCandleStore';
import type { FixtureLab } from '../../server/data/fixtureLab';
import { defaultGeneratedCacheFixture } from '../../server/backtest/demoCacheSnapshot';
import { executeDataTool, DEFAULT_SERIES_ROWS, MAX_SERIES_RESULT_BYTES, MAX_SERIES_ROWS, MAX_SNAPSHOT_SYMBOLS, parseLocalMarketRule } from '../../server/ai/marketDataTools';

const externalFetch = vi.fn(() => { throw new Error('No external calls allowed'); });
const tcs = getSymbolByTicker('TCS')!;
beforeEach(() => {
  externalFetch.mockClear();
  vi.stubGlobal('fetch', externalFetch);
  vi.stubEnv('DATA_MODE', 'demo');
});

async function tool(name: Exclude<MarketToolName, 'market_scan' | 'market_backtest'>, args = {}, mode: 'demo' | 'real' = 'demo', fixtureLab?: FixtureLab) {
  const input = parseMarketToolCall(name, args);
  if (!input.success || input.data.name === 'market_scan' || input.data.name === 'market_backtest') throw new Error('invalid test input');
  const result = await executeDataTool(input.data, { mode, now: new Date('2026-07-16T19:05:00Z'), fixtureLab });
  expect(externalFetch).not.toHaveBeenCalled();
  return result;
}

describe('bounded Stragy market reference and data tool handlers', () => {
  it('reports only available generated coverage and no live connection', async () => {
    const status = await tool('market_status');
    expect(status).toMatchObject({ status: 'ok', data: { generatedInstruments: expect.any(Number), lastDate:'2026-09-30', datasetKind:'generated_on_demand', lastFetchAt:null, dbMB:null }, evidence: { mode: 'demo' } });
    expect(await tool('market_status', {}, 'real')).toMatchObject({ status:'ok', data:{ observedCoverage:null, cacheInspected:false, networkAccess:false, bars:null, datasetKind:'none_authorized' }});
    expect(JSON.stringify(status)).not.toMatch(/sk-[a-z0-9]/);
  });
  it('lists supported universes and exact catalog identities without quote fields', async () => {
    expect(await tool('market_universes')).toMatchObject({ status:'ok', data:{universes: expect.arrayContaining([expect.objectContaining({ id:'NIFTY_50', snapshotSymbolCap: MAX_SNAPSHOT_SYMBOLS })])}, evidence:{mode:'local'} });
    const matches = await tool('market_symbols', { query:'tcs', limit:1 });
    expect(matches).toMatchObject({status:'ok', data:{ symbols:[{ ticker:'TCS', id:tcs.id, hasData:true, lastGeneratedDate:'2026-09-30', lastCachedDate:null, dataSource:'DETERMINISTIC_DEMO_V1' }] }});
    expect(JSON.stringify(matches)).not.toMatch(/currentPrice|changePercent|lastTradedPrice/);
    expect(await tool('market_symbols', { query:'tcs' }, 'real')).toMatchObject({status:'ok', data:{ symbols:expect.arrayContaining([expect.objectContaining({ ticker:'TCS', hasData:false, lastCachedDate:null, lastGeneratedDate:null, dataSource:null })]) }});
  });
  it('resolves the exact catalog identity at id 50001 without implying observed history', async () => {
    const matches = await tool('market_symbols',{query:'tmpv'},'real');
    expect(matches).toMatchObject({status:'ok',data:{query:'tmpv',count:1,symbols:[{
      id:50001,ticker:'TMPV',hasData:false,lastCachedDate:null,availabilityBasis:'no_authorized_local_observation',
    }]}});
    expect(await tool('market_series',{symbolId:50001,limit:1})).toMatchObject({status:'ok',data:{
      symbol:{ticker:'TMPV',id:50001}, count:1, source:'DETERMINISTIC_DEMO_V1',
    }});
  });
  it('lists built-in templates and opens only a verified existing strategy', async () => {
    expect(await tool('market_strategy')).toMatchObject({status:'ok', data:{templates:expect.arrayContaining([expect.objectContaining({id:'rsi_mean_reversion'})])}});
    expect(await tool('market_strategy', {id:'RSI_MEAN_REVERSION'})).toMatchObject({status:'ok',
      data:{id:'rsi_mean_reversion', expectedWinRate:expect.stringMatching(/Unverified/), strategy:{indicators:expect.any(Array)}}});
    expect(await tool('market_strategy', {id:'unknown-template'})).toMatchObject({status:'error', code:'UNKNOWN_TEMPLATE'});
  });
  it('preserves explicit RSI period, comparator and threshold; never ignores compound rules', async () => {
    const parsed = parseLocalMarketRule('RSI(10) at least 61.5',tcs.id);
    expect(parsed).toMatchObject({method:'local_rule', candidates:[{strategy:{universe:{symbolId:tcs.id}, indicators:[{type:'RSI',params:{period:10}}],
      rules:{entry:[{operator:'gte',rightValue:61.5}],exit:[]}}}]});
    expect(await tool('market_parse', {rule:'RSI below 30.5'})).toMatchObject({status:'ok', data:{method:'local_rule'}});
    expect(await tool('market_parse', {rule:'RSI below 30 on the daily timeframe'})).toMatchObject({status:'ok', data:{method:'local_rule',
      candidates:[{strategy:{universe:{timeframe:'1D'},rules:{entry:[{operator:'lt',rightValue:30}]}}}]}});
    expect(await tool('market_parse', {rule:'RSI below 30 on the weekly timeframe'})).toMatchObject({status:'error',code:'RULE_UNSUPPORTED'});
    expect(await tool('market_parse', {rule:'RSI below 30 and volume above 5000'})).toMatchObject({status:'error',code:'RULE_UNSUPPORTED'});
    expect(await tool('market_parse', {rule:'RSI above 101'})).toMatchObject({status:'error',code:'RULE_OUT_OF_RANGE'});
    expect(await tool('market_parse', {rule:'RSI(14) above 65',symbolId:9999999})).toMatchObject({status:'error',code:'UNKNOWN_SYMBOL'});
  });
  it('distinguishes relative civil dates and snapped generated sessions', async () => {
    expect(await tool('market_calendar', {date:'2026-07-18'})).toMatchObject({status:'ok', data:{requestedDate:'2026-07-18',
      resolvedDate:'2026-07-17',snapped:true,holidaysVerified:false}, evidence:{asOf:'2026-07-17',mode:'demo'}});
    expect(await tool('market_calendar', {date:'today'})).toMatchObject({status:'ok',data:{requestedDate:'2026-07-17'}});
    expect(await tool('market_calendar', {date:'yesterday'})).toMatchObject({status:'ok',data:{requestedDate:'2026-07-16'}});
    expect(await tool('market_calendar', {date:'2023-12-31'})).toMatchObject({status:'unavailable',code:'OUT_OF_COVERAGE'});
  });
  it('returns bounded rankings, coverage, and no out-of-date future rows', async () => {
    const input = {universe:'ALL',date:'2026-07-15',rows:2};
    const movers = await tool('market_movers', input);
    expect(movers).toMatchObject({status:'ok',data:{asOf:'2026-07-15',comparisonDate:'2026-07-14',cacheOnly:false,cacheInspected:false,dataBasis:'generated_on_demand',
      scopeSummary:'Generated on demand; no cache inspected.',coverage:{evaluated:MAX_SNAPSHOT_SYMBOLS,sample:true}},
      evidence:{mode:'demo',asOf:'2026-07-15'}});
    if (movers.status === 'ok') {
      const up = movers.data.topGainers as Array<{date:string;changePercent:number}>;
      const down = movers.data.topLosers as Array<{date:string;changePercent:number}>;
      expect(up.length).toBe(2);
      expect(down.length).toBe(2);
      expect(up.every(row=>row.date==='2026-07-15' && row.changePercent>0)).toBe(true);
      expect(down.every(row=>row.date==='2026-07-15' && row.changePercent<0)).toBe(true);
    }
    expect(await tool('market_trends', input)).toMatchObject({status:'ok',
      data:{trendCounts:expect.any(Object),signalCounts:expect.any(Object),leaders:expect.any(Array),laggards:expect.any(Array)},evidence:{mode:'demo'}});
    expect(await tool('market_movers', {date:'2024-01-15'})).toMatchObject({status:'unavailable',code:'INSUFFICIENT_HISTORY'});
    expect(await tool('market_trends', {cacheOnly:false})).toMatchObject({status:'unavailable',code:'LIVE_REFRESH_DISABLED'});
    for (const name of ['market_movers','market_trends'] as const) {
      expect(await tool(name, {...input,cacheOnly:true})).toMatchObject({status:'unavailable',code:'CACHE_DISABLED',
        message:expect.stringContaining('No bars were generated or substituted')});
    }
  });
  it('ranks only SQLite rows with both requested comparison sessions, not unstaged or older symbols', async () => {
    const db = new FixtureCandleStore(':memory:');
    const fixture = defaultGeneratedCacheFixture();
    const through = fixture.overlay!.generatedSession;
    const prior = fixture.baseThrough;
    const appendIds = fixture.overlay!.symbolIds.filter(id => {
      const x = getSymbolById(id);
      return x.exchange === 'NSE' && !x.ticker.startsWith('^');
    });
    try {
      for (const id of fixture.symbolIds) {
        db.ingest(getMarketSeries(id, { mode:'demo', asOf:appendIds.includes(id) ? through : prior }));
      }
      const sqliteRead = vi.fn((id: number, start?: string, asOf?: string) => db.read(id, { start, asOf }));
      // This is a real in-memory SQLite store; stub only the startup wrapper around it.
      const fixtureLab = { fixture, report: { through }, read: sqliteRead } as unknown as FixtureLab;
      expect(db.summary()).toMatchObject({ instruments:73, series:expect.any(Array) });
      expect(appendIds).toHaveLength(15);
      const generated = vi.spyOn(marketSeries, 'getMarketSeries');
      try {
        const newer = await tool('market_movers', { universe:'ALL', cacheOnly:true, date:through, rows:10 }, 'demo', fixtureLab);
        const stagedEquities = fixture.symbolIds.filter(id => !getSymbolById(id).ticker.startsWith('^')).length;
        expect(newer).toMatchObject({
          status:'ok',
          data:{
            asOf:through, comparisonDate:prior, dateSnapped:false, cacheOnly:true, cacheInspected:true, dataBasis:'staged_sqlite_fixture',
            coverage:{ catalog:2081, staged:stagedEquities, evaluated:15, notEvaluated:2066,
              older:stagedEquities - 15, missingCached:0, insufficientHistory:0, sample:true },
            breadthSummary:expect.stringContaining('2026-09-30 vs 2026-09-29; evaluated instruments only'),
            volumeCoverage:{ compared:15, older:stagedEquities - 15, missing:0 },
          },
          evidence:{ mode:'demo', asOf:through, warnings:expect.arrayContaining(['Staged SQLite generated fixture only; no on-demand fallback.']) },
        });
        if (newer.status !== 'ok') throw new Error('SQLite result missing');
        const { advances, declines, unchanged } = newer.data.marketBreadth as { advances:number; declines:number; unchanged:number };
        expect(advances + declines + unchanged).toBe(15);
        expect(newer.data.sectorHeatmap).toBeInstanceOf(Array);
        const groups = ['topGainers','topLosers','volumeShockers','nearFiftyTwoWeekLow','nearFiftyTwoWeekHigh'];
        const listed = groups.flatMap(key => newer.data[key] as { id:number; date:string }[]);
        expect(listed.length).toBeGreaterThan(0);
        expect(listed.every(row => appendIds.includes(row.id) && row.date === through)).toBe(true);
        expect(sqliteRead).toHaveBeenCalledTimes(stagedEquities);
        expect(sqliteRead.mock.calls.every(([id, start, target]) => fixture.symbolIds.includes(id) && !start && target === through)).toBe(true);

        const older = await tool('market_trends', { universe:'ALL', cacheOnly:true, date:prior }, 'demo', fixtureLab);
        expect(older).toMatchObject({ status:'ok', data:{
          asOf:prior, comparisonDate:'2026-09-28', isHistorical:true, cacheInspected:true,
          coverage:{ evaluated:stagedEquities, older:0 },
          leaders:expect.arrayContaining([expect.objectContaining({ date:prior })]),
        }});
        expect(await tool('market_trends',{universe:'ALL',cacheOnly:true,date:'2026-10-01'},'demo',fixtureLab)).toMatchObject({
          status:'unavailable', code:'OUT_OF_COVERAGE',
        });
        const weekend = await tool('market_movers', {universe:'ALL',cacheOnly:true,date:'2026-09-27'}, 'demo', fixtureLab);
        expect(weekend).toMatchObject({status:'ok',data:{asOf:'2026-09-25',comparisonDate:'2026-09-24',dateSnapped:true}});
        expect(generated).not.toHaveBeenCalled();
      } finally { generated.mockRestore(); }
    } finally { db.close(); }
  }, 20000);

  it('does not count older or mismatched comparison dates as breadth, top movers, or unavailable as zero', async () => {
    const latest = getMarketSeries(tcs.id, { mode:'demo', asOf:'2026-09-30' });
    const bars = latest.bars.slice();
    bars.splice(bars.length - 2, 1); // no exact comparison/previous Tuesday
    const read = vi.fn(() => ({ bars, provenance:{...latest.provenance, coverage:'fixture-sqlite-partial'} }));
    const fixtureLab = {
      fixture:{ symbolIds:[tcs.id] }, report:{ through:'2026-09-30' }, read,
    } as unknown as FixtureLab;
    const result = await tool('market_movers',{universe:'ALL',cacheOnly:true},'demo',fixtureLab);
    expect(result).toMatchObject({status:'unavailable',code:'CACHE_MISS',message:expect.stringContaining('2026-09-30 vs 2026-09-29')});
    expect(read).toHaveBeenCalledExactlyOnceWith(tcs.id, undefined, '2026-09-30');
  });

  it('applies mover/trend defaults, disjoint ranks and OHLCV-only evidence', async () => {
    const movers = await tool('market_movers',{universe:'NIFTY_50',date:'2026-07-15',rows:10});
    expect(movers).toMatchObject({status:'ok', data:{rowsPerListLimit:10,mode:'demo',volumeThreshold:1.25,
      sourceCoverage:{DETERMINISTIC_DEMO_V1:expect.any(Number)},observationDates:{latest:'2026-07-15',earliest:'2026-07-15'},
      gainers:expect.arrayContaining([expect.objectContaining({volume:expect.any(Number),dataBasis:'DETERMINISTIC_DEMO_V1'})])}});
    if (movers.status === 'ok') {
      expect(movers.data.gainers).toEqual(movers.data.topGainers);
      expect((movers.data.gainers as unknown[])).toHaveLength(10);
      expect((movers.data.losers as unknown[])).toHaveLength(10);
    }
    expect(await tool('market_movers',{})).toMatchObject({status:'ok',data:{universe:'NIFTY_50',rowsPerListLimit:5}});
    const trends = await tool('market_trends',{universe:'NIFTY_50',rows:50});
    expect(trends).toMatchObject({status:'ok',data:{rowsPerListLimit:50,count:expect.any(Number)}});
    if (trends.status === 'ok') {
      const leaders = trends.data.leaders as Array<{id:number}>;
      const laggards = trends.data.laggards as Array<{id:number}>;
      expect(leaders.length).toBeGreaterThan(8);
      expect(leaders.every(leader=>!laggards.some(laggard=>laggard.id===leader.id))).toBe(true);
    }
    expect(JSON.stringify([movers,trends])).not.toMatch(/openInterest|pcrRatio|derivativesBuildup|oiChange/);
  });
  it('bounds daily series correctly and checks exact instrument identity', async () => {
    const asOf = '2026-07-15';
    const source = getMarketSeries(tcs.id,{mode:'demo',asOf});
    const result = await tool('market_series', {ticker:'tcs',symbolId:tcs.id,asOf,limit:3});
    expect(result).toMatchObject({status:'ok',data:{instrument:{ticker:'TCS'}, symbol:{ticker:'TCS'},
      returnedBars:3,count:3,limit:3,totalBars:source.bars.length,truncated:true,responseCapped:true,byteCapped:false,
      actualRange:{end:asOf},snapshotChecksum:source.provenance.checksum, checksumBars:source.bars.length,
      checksumScope:'selected-range-before-limit',cache:{hit:false,bars:null,lastDate:null,lastFetchAt:null}},
      evidence:{mode:'demo',source:'DETERMINISTIC_DEMO_V1',asOf}});
    if (result.status === 'ok') expect(result.data.bars).toEqual(source.bars.slice(-3));
    const widest = await tool('market_series', {symbolId:tcs.id,asOf,limit:MAX_SERIES_ROWS});
    expect(widest).toMatchObject({status:'ok',data:{count:source.bars.length,totalBars:source.bars.length,
      limit:MAX_SERIES_ROWS,truncated:false,byteCapped:false, checksum:source.provenance.checksum}});
    expect(Buffer.byteLength(JSON.stringify(widest))).toBeLessThanOrEqual(MAX_SERIES_RESULT_BYTES);
    expect(await tool('market_series',{ticker:'TCS'})).toMatchObject({status:'ok',data:{limit:DEFAULT_SERIES_ROWS,
      count:DEFAULT_SERIES_ROWS,truncated:true, totalBars:expect.any(Number),mode:'demo'}});
    expect(await tool('market_series', {ticker:'TCS',symbolId:getSymbolByTicker('INFY')!.id})).toMatchObject({status:'error',code:'SYMBOL_MISMATCH'});
  });
  it('fails closed for all real observations and never substitutes demo quotes', async () => {
    for (const [name,args] of [['market_calendar',{}], ['market_movers',{}], ['market_trends',{}], ['market_series',{ticker:'TCS'}]] as const) {
      expect(await tool(name,args,'real')).toMatchObject({status:'unavailable',code:'OBSERVATIONS_UNAVAILABLE'});
    }
    for (const mode of ['demo','real'] as const) {
      expect(await tool('market_quote',{tickers:['TCS']},mode)).toMatchObject({status:'unavailable',code:'LIVE_QUOTES_UNAVAILABLE'});
    }
  });
});
