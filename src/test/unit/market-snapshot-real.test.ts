import {scanUniverseAsync} from '../../server/backtest/scanner';
import type {StrategyAST} from '../../shared/strategy/types';
import {MarketDataError} from '../../server/data/marketSeries';
import {parseScanResult} from '../../shared/contracts/scanner-results';
import {afterEach,it,expect,vi} from 'vitest';
import {buildMarketSnapshot} from '../../server/backtest/marketSnapshot';
import {configureMarketProvider,generateDemoBars,getMarketSeries,snapshotSeries} from '../../server/data/marketSeries';
import {NSE_SYMBOLS} from '../../server/data/symbols';
import {resolveObservedUniverse} from '../../server/data/observedUniverse';
import {parseMarketSnapshotResult} from '../../shared/contracts/scanner-results';
import {tradingSessionsFromDates} from '../../server/data/realMarketData';
vi.mock('../../server/data/observedUniverse',async importOriginal=>({...await importOriginal<typeof import('../../server/data/observedUniverse')>(),resolveObservedUniverse:vi.fn()}));
afterEach(()=>{configureMarketProvider();vi.unstubAllEnvs();vi.clearAllMocks();});
function setup(){vi.stubEnv('DATA_MODE','real');vi.stubEnv('MARKET_PROVIDER','none');const symbols=NSE_SYMBOLS.filter(s=>s.id!==NSE_SYMBOLS[0].id&&!s.ticker.startsWith('^')).slice(0,2).map(s=>({...s,indices:['NIFTY_50']}));vi.mocked(resolveObservedUniverse).mockResolvedValue({symbols,requested:2,unmapped:[],source:'OFFLINE_UNIVERSE_FIXTURE',observedAt:'2026-10-21T10:00:00Z',freshness:'synthetic-unit-fixture',warnings:['Offline synthetic fixture, not actual market observations']});return symbols;}
it('builds a real-mode snapshot from loaded constituent data without an unrelated cached calendar',async()=>{const symbols=setup(),load=vi.fn(async(id:number)=>generateDemoBars(id));configureMarketProvider({name:'OFFLINE_FIXTURE',load});const r=await buildMarketSnapshot('NIFTY_50','2025-06-03','real');expect(r.coverage).toEqual({requested:2,succeeded:2,unavailable:0});expect(load.mock.calls.map(c=>c[0]).sort()).toEqual(symbols.map(s=>s.id).sort());expect(()=>getMarketSeries(NSE_SYMBOLS[0].id)).toThrow();expect(r.movers?.availableTradingSessions?.[0].date).toBe('2025-06-03');expect(r.movers?.availableTradingSessions?.length).toBe(250);expect(parseMarketSnapshotResult(r).status).toBe('complete');});
it('returns honest unavailable coverage even when no calendar dataset was loaded',async()=>{setup();configureMarketProvider({name:'OFFLINE_FIXTURE',load:async()=>{throw Error('Fixture unavailable');}});const r=await buildMarketSnapshot('NIFTY_50',undefined,'real');expect(r.status).toBe('unavailable');expect(r.coverage).toEqual({requested:2,succeeded:0,unavailable:2});expect(r.movers?.availableTradingSessions).toEqual([]);parseMarketSnapshotResult(r);});
it('builds calendar choices only from unique observed dates and rejects invalid input',()=>{const dates=tradingSessionsFromDates(['2025-01-03','2025-01-02','2025-01-03'],'real');expect(dates.map(d=>d.date)).toEqual(['2025-01-03','2025-01-02']);expect(dates[0].isLatest).toBe(true);expect(()=>tradingSessionsFromDates(['2025-02-30'],'real')).toThrow();expect(()=>tradingSessionsFromDates([],'real',0)).toThrow();});

it('keeps provider-certified daily freshness after the in-memory TTL while still flagging raw stale bars', () => {
  const bars = [{ date: '2024-01-02', timestamp: Date.parse('2024-01-02T00:00:00+05:30'), open: 100, high: 102, low: 99, close: 101, volume: 1000 }];
  const evidence = { source: 'ANGEL_SMARTAPI', adjustment: 'provider adjusted', freshness: 'same-day-broker-close', calendarVersion: 'provider-observed-sessions', warnings: [] };
  const fetchedAt = new Date(Date.now() - 10 * 60_000).toISOString();
  const certified = snapshotSeries(1, bars, { mode: 'real' }, 'real', fetchedAt, evidence);
  expect(certified.provenance.freshness).toBe('same-day-broker-close');
  const raw = snapshotSeries(1, bars, { mode: 'real' }, 'real', fetchedAt);
  expect(raw.provenance.freshness).toBe('stale-observation');
});

it('preserves the latest cooldown across constituent failures through both client parsers', async () => {
  const [first] = setup();
  const latest = Date.now() + 120_000;
  configureMarketProvider({name:'OFFLINE_FIXTURE',load:async id=>{
    throw new MarketDataError('PROVIDER_HTTP','Rate limited',id === first.id ? latest : latest - 60_000);
  }});
  const strategy = {indicators:[],rules:{entry:[],exit:[]}} as unknown as StrategyAST;
  const market = await buildMarketSnapshot('NIFTY_50',undefined,'real');
  const scan = await scanUniverseAsync(strategy,'NIFTY_50',{mode:'real'});
  expect(parseMarketSnapshotResult(market).retryAt).toBe(latest);
  expect(parseScanResult(scan).retryAt).toBe(latest);
  expect(() => parseScanResult({...scan,retryAt:1e25})).toThrow();
  expect(() => parseMarketSnapshotResult({...market,retryAt:-1})).toThrow();
});
