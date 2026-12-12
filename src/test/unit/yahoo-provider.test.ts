import { describe,it,expect,vi,afterEach } from 'vitest';
import { parseYahooChart,yahooSymbol,boundedPublicText,createYahooProvider } from '../../server/data/yahooProvider';
import { ALL_SYMBOLS } from '../../server/data/symbols';
import { configureMarketProvider,loadMarketSeries,validateBars } from '../../server/data/marketSeries';
function fixture(){return {chart:{result:[{meta:{symbol:'RELIANCE.NS',currency:'INR',exchangeTimezoneName:'Asia/Kolkata',regularMarketTime:Date.parse('2026-10-13T09:30:00Z')/1000},timestamp:[Date.parse('2026-10-12T03:45:00Z')/1000,Date.parse('2026-10-13T03:45:00Z')/1000],indicators:{quote:[{open:[100,101],high:[104,105],low:[99,100],close:[102,104],volume:[10000,11000]}]}}]}};}
const now=Date.parse('2026-10-13T09:00:00Z');
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();configureMarketProvider();});
describe('public Yahoo daily observations',()=>{
 it('omits current incomplete session and preserves exchange timestamp',()=>{const d=parseYahooChart(fixture(),'RELIANCE.NS',now);expect(d.bars).toHaveLength(1);expect(d.bars[0].date).toBe('2026-10-12');expect(d.evidence.source).toBe('YAHOO_PUBLIC_CHART');expect(d.evidence.warnings.join()).toContain('unfinished');expect(validateBars(d.bars)).toEqual(d.bars);});
 it('skips null OHLC without synthesizing it',()=>{const f=fixture();f.chart.result[0].indicators.quote[0].open[0]=null as any;const d=parseYahooChart(f,'RELIANCE.NS',Date.parse('2026-10-13T11:00:00Z'));expect(d.bars).toHaveLength(1);expect(d.evidence.warnings.join()).toContain('without synthesis');});
 it('rejects invalid prices, mismatched identity and empty data',()=>{const f=fixture();f.chart.result[0].indicators.quote[0].low[0]=200;expect(()=>parseYahooChart(f,'RELIANCE.NS',now)).toThrow('Invalid observed');expect(()=>parseYahooChart(fixture(),'SWIGGY.NS',now)).toThrow('mismatched');});
 it('maps a verified rename but never a different issuer or demerger',()=>{const z=ALL_SYMBOLS.find(s=>s.ticker==='ZOMATO')!;expect(yahooSymbol(z)).toBe('ETERNAL.NS');expect(yahooSymbol(ALL_SYMBOLS.find(s=>s.ticker==='RELIANCE')!)).toBe('RELIANCE.NS');expect(()=>yahooSymbol(ALL_SYMBOLS.find(s=>s.ticker==='TATAMOTORS')!)).toThrow('demerger');});
 it('requests two years, blocks redirects and caps response bytes',async()=>{const spy=vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture())));await createYahooProvider(spy).load(ALL_SYMBOLS.find(s=>s.ticker==='RELIANCE')!.id,new AbortController().signal);expect(spy.mock.calls[0][0]).toContain('https://query2.finance.yahoo.com/v8/finance/chart/RELIANCE.NS');expect(spy.mock.calls[0][0]).toContain('range=2y');expect(spy.mock.calls[0][1].redirect).toBe('error');await expect(boundedPublicText('https://example.com',new AbortController().signal,2,vi.fn().mockResolvedValue(new Response('oversized')))).rejects.toThrow('byte limit');const refused=vi.fn().mockResolvedValue(new Response('',{status:429}));await expect(createYahooProvider(refused).load(ALL_SYMBOLS.find(s=>s.ticker==='RELIANCE')!.id,new AbortController().signal)).rejects.toThrow('HTTP 429');expect(refused).toHaveBeenCalledTimes(1);});
 it('real mode never substitutes demo bars when adapter absent',async()=>{vi.stubEnv('MARKET_PROVIDER','none');await expect(loadMarketSeries(1,{mode:'real'})).rejects.toThrow('no demo fallback');});
 it('lazily enables Yahoo with no explicit configure call',async()=>{vi.stubEnv('MARKET_PROVIDER','yahoo');const spy=vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture())));vi.stubGlobal('fetch',spy);expect(spy).not.toHaveBeenCalled();const d=await loadMarketSeries(ALL_SYMBOLS.find(s=>s.ticker==='RELIANCE')!.id,{mode:'real'});expect(d.provenance.source).toBe('YAHOO_PUBLIC_CHART');expect(d.provenance.providerSymbol).toBe('RELIANCE.NS');expect(d.provenance.mode).toBe('real');});
});

it.each([
  ['120',120], [new Date(now + 90000).toUTCString(),90],
  ['garbage',60], ['-1',60], ['9999999999999999999',60],
  [new Date(now - 1000).toUTCString(),60], ['999999',86400],
])('bounds Retry-After %s from a throttled provider', async (header, seconds) => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(now);
    const fetcher = vi.fn(async () => new Response('',{status:429,headers:{'Retry-After':header}}));
    await expect(createYahooProvider(fetcher).load(1,new AbortController().signal))
      .rejects.toMatchObject({code:'PROVIDER_HTTP',retryAt:now + seconds * 1000});
    expect(fetcher).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
