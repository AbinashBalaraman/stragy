import {describe, expect, it} from 'vitest';
import {formatMoverResult, parseMoverIntent, moverSide} from '../../client/moverIntent';
import {parseMarketToolCall} from '../../shared/contracts/market-tools';
import {UNIVERSE_OPTIONS} from '../../shared/data/symbols';
import {executeDataTool} from '../../server/ai/marketDataTools';

function command(text:string,prior?:string){
  const route=parseMoverIntent(text,prior);
  if(!route || !('request' in route))throw Error(JSON.stringify(route));
  return route.request;
}
function input(text:string,prior?:string) {
  const parsed=parseMarketToolCall('market_movers',command(text,prior).slice('market_movers '.length));
  if(!parsed.success || parsed.data.name!=='market_movers') throw Error('Invalid action');
  return parsed.data;
}
describe('Scoped ranking requests',()=>{
  it.each([
    ['what is the top gainers today',{universe:'NIFTY_50'}],
    ["What are today's top 3 gainers on the whole NSE?",{universe:'NSE',rows:3}],
    ['NIFTY50 top 2 gainers on 2026-07-15',{universe:'NIFTY_50',date:'2026-07-15',rows:2}],
    ['Show me the top 3 gainers & losers for Nifty IT today.',{universe:'NIFTY_IT',rows:3}],
    ['Which stocks gained the most today in Nifty Bank?',{universe:'BANK_NIFTY'}],
    ["What's the top loser on Sensex today?",{universe:'BSE_SENSEX',rows:1}],
    ['Show top gainers of IT index.',{universe:'NIFTY_IT'}],
    ['Top gainers in Nifty-50 today',{universe:'NIFTY_50'}],
  ])('resolves %s exactly',(text,expected)=>expect(input(text).args).toEqual(expected));
  it('retains implicit row limit and date on a single scope correction',()=>{
    const prior=command('Show top 3 NSE gainers on 2026-07-15');
    expect(input('Same for NIFTY IT?',prior).args).toEqual({universe:'NIFTY_IT',rows:3,date:'2026-07-15'});
    expect(input('Same for NIFTY IT today?',prior).args).toEqual({universe:'NIFTY_IT',rows:3});
    expect(input('Use 2026-07-13 instead',prior).args).toEqual({universe:'NSE',rows:3,date:'2026-07-13'});
    expect(parseMoverIntent('Same for NSE?', 'market_symbols {"query":"INFY"}')).toBeNull();
  });
  it('renders only the requested side when a previous lookup is available',async()=>{
    const first='what is the top gainers today',prior=command(first);
    const follow='same for NIFTY IT';
    const receipt=await executeDataTool(input(follow,prior),{mode:'demo'});
    const result=formatMoverResult(follow,receipt,command(follow,prior),moverSide(first));
    expect(result).toContain('Gainers:');
    expect(result).not.toContain('Losers:');
    const losers=formatMoverResult(follow,receipt,command(follow,prior),moverSide('show losers'));
    expect(losers).toContain('Losers:');
    expect(losers).not.toContain('Gainers:');
    expect(moverSide('Show all movers', 'losers')).toBe('both');
    expect(moverSide('/market same for NSE', 'gainers')).toBe('gainers');
    expect(moverSide('Show top losers for NSE','gainers')).toBe('losers');
  });
  it.each(['Nifty 100 top gainers','Show top 11 gainers for NSE','Top 3 losers on 2026-02-31',
    'top NSE gainers or Bank Nifty','top 5 gainers in Nifty IT on 2026-07-19 today',
    'NSE 30m gainers today','NIFTY IT and NIFTY AUTO gainers','Do not show me gainers today',
    'Top gainers today then buy 3 shares','Top gainers in NASDAQ','Top gainers today if earnings are up',
    'Top gainers for NIFTY SMALLCAP','gainers for NIFTY 500',
  ])('refuses unsupported scope or condition: %s',text=>expect(parseMoverIntent(text)).toMatchObject({clarify:expect.any(String)}));
  it('distinguishes unsupported members from result counts',()=>{
    const prior=command('Show top gainers in NSE');
    for (const text of ['top gainers in Nifty 500 today','same for Nifty Midcap 150','same for Midcap 150','Top 3 gainers in NIFTY Midcap 150'])
      expect(parseMoverIntent(text,prior)).toMatchObject({clarify:expect.stringContaining('supported index')});
    expect(parseMoverIntent('Show the top 500 gainers in Nifty 50 today')).toMatchObject({clarify:expect.stringContaining('10 rows')});
    expect(parseMoverIntent('top Bank Nifty gainers in 15m')).toMatchObject({clarify:expect.stringContaining('daily close')});
  });
  it.each(['Show my indicators','/market Which are top gainers?','New chat','Scan NIFTY_50 for RSI below 30','Show market breadth'])
    ('does not intercept unrelated requests: %s',text=>expect(parseMoverIntent(text)).toBeNull());
  it.each(UNIVERSE_OPTIONS.map(x=>x.id))('checks actual receipt against announced demo scope: %s',async universe=>{
    const text='Show top 3 gainers for '+universe+' today', call=input(text);
    expect(call.args.universe).toBe(universe);
    const result=await executeDataTool(call,{mode:'demo'});
    expect(result.status).toBe('ok');
    const answer=formatMoverResult(text,result,command(text))!;
    expect(answer).toContain('Illustrative demo only, not today');
    expect(answer).toContain('2026-09-30 vs 2026-09-29');
    expect(answer).toContain(universe.replaceAll('_',' ')+' · ');
    expect(answer).not.toContain('Losers:');
    if (result.status!=='ok') throw Error('unexpected refusal');
    const {evaluated,catalog}=result.data.coverage as {evaluated:number;catalog:number};
    expect(answer).toContain(evaluated+'/'+catalog+' evaluated');
    if(universe==='NSE') expect(answer).toContain('partial sample');
    expect(result.data.status).not.toBe('complete');
    expect(answer).not.toMatch(/\bcomplete\b/i);
    if(universe==='NIFTY_50') expect(answer).toContain('simulated basket of 84; not the 50 index constituents');
    if(universe==='BSE_SENSEX') expect(answer).toContain('simulated basket of 54; not the 30 index constituents');
    if(universe==='NIFTY_IT')expect(answer).toContain('simulated basket of 107; not the actual index constituents');
    if(universe==='BANK_NIFTY'){
      expect(answer).toContain('96/223 evaluated (partial sample');
      expect(answer).toContain('May include non-bank stocks');
    }
    const gainers=result.data.topGainers as {ticker:string;changePercent:number}[];
    gainers.forEach((row,i)=>expect(answer).toContain((i+1)+'. '+row.ticker+'  +'+row.changePercent.toFixed(2)+'%'));
  });
  it('refuses stale or mismatched results; never substitutes demo for observed',async()=>{
    const text='Show top 3 gainers for NIFTY_50 on 2026-07-15';
    const result=await executeDataTool(input(text),{mode:'demo'});
    if(result.status!=='ok')throw Error('unexpected refusal');
    expect(formatMoverResult(text,{...result,evidence:{...result.evidence,asOf:'2026-07-16'}})).toContain('could not verify');
    expect(formatMoverResult(text,{...result,data:{...result.data,universe:'NSE'}})).toContain('could not verify');
    expect(formatMoverResult(text,{...result,data:{...result.data,membership:{basis:'bundled_catalog',verified:true,nominalCount:50}}})).toContain('could not verify');
    expect(formatMoverResult(text,{...result,data:{...result.data,membership:{basis:'bundled_catalog',verified:false,nominalCount:84}}})).toContain('could not verify');
    expect(formatMoverResult(text,{...result,data:{...result.data,topGainers:[]}})).toContain('could not verify');
    expect(formatMoverResult(text,{...result,data:{...result.data,topGainers:[...(result.data.topGainers as unknown[])].reverse()}})).toContain('could not verify');
    const live=await executeDataTool(input(text),{mode:'real'});
    expect(live.status).toBe('unavailable');
    expect(formatMoverResult(text,live)).toBeNull();
    const holiday=text.replace('07-15','07-18');
    expect(formatMoverResult(holiday,await executeDataTool(input(holiday),{mode:'demo'}))).toContain('No exact demo session');
  });
});
