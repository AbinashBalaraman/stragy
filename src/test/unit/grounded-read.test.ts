import {describe,expect,it} from 'vitest';
import {checkedIntent, visitorIntent, readSentence, blockConditionalJob} from '../../client/groundedRead';
import { matchesMarketIntent } from '../../server/ai/marketIntent';
import { parseMarketToolCall } from '../../shared/contracts/market-tools';

function action(text:string,old?:string){
  const a=checkedIntent(visitorIntent(text,old));
  if(!a)throw Error(text);
  return a;
}

describe('one research action, explicit fields only',()=>{
  it.each([
    'Show the last 3 candles for TCS on 2026-07-15',
    'Show price history for M&M from 2026-06-01 to 2026-07-15',
    'what is the top gainers today',
    'Top 5 losers on the whole NSE today',
    'Show me the top 3 gainers and losers in Nifty IT on 2026-07-15.',
  ])('roundtrips the same typed arguments for %s',text=>{
    const a=action(text);
    expect(action(readSentence(a)!)).toEqual(a);
    expect(matchesMarketIntent(text,a)).toBe(true);
    expect(matchesMarketIntent(text,{name:'market_status',args:{}})).toBe(false);
  });
  it('retains exact ticker bounds across a scoped read, but never silently changes them',()=>{
    const prior='market_series {"ticker":"TCS","asOf":"2026-07-15","limit":3}';
    const a=action('Same request for INFY',prior);
    expect(a).toEqual({name:'market_series',args:{ticker:'INFY',limit:3,asOf:'2026-07-15'}});
    const sentence=readSentence(a)!;
    for(const args of [{ticker:'INFY'},{ticker:'TCS',limit:3,asOf:'2026-07-15'},{ticker:'INFY',limit:3,asOf:'2026-07-15',cacheOnly:false}]){
      const changed=parseMarketToolCall('market_series',args);
      expect(changed.success&&matchesMarketIntent(sentence,changed.data)).toBe(false);
    }
  });
  it('does not silently drop optional fields or send a prior job for replay',()=>{
    expect(readSentence({name:'market_series',args:{ticker:'INFY',cacheOnly:true}})).toBeUndefined();
    expect(checkedIntent(visitorIntent('Same request for INFY','market_backtest {"template":"rsi","ticker":"TCS"}'))).toBeUndefined();
  });
  it.each([
    'Do not backtest my strategy on TCS',
    'Please wait before you scan NSE',
    '/market Never simulate this strategy',
    'Scan NIFTY_50 for close above SMA(20) on 2026-07-15 if permitted',
  ])('blocks conditions or negation: %s',text=>expect(blockConditionalJob(text)).toBe(true));
  it.each([
    'Could you find up to three companies in the Nifty 50 that closed above their 20-day simple moving average on July 15, 2026?',
    'Scan NIFTY_50 for close above SMA(20) on 2026-07-15 limit 3',
    'List 3 stocks in NIFTY_50 which closed above the 20 day SMA on 2026-07-15.',
  ])('isolates the rule rather than including scope and date: %s',text=>{
    const a=action(text);
    expect(a).toEqual({name:'market_scan',args:{query:'close above SMA(20)',date:'2026-07-15',limit:3,universe:'NIFTY_50'}});
    expect(matchesMarketIntent(text,a)).toBe(true);
    expect(matchesMarketIntent(text,{name:'market_scan',args:{query:text}})).toBe(false);
  });
  it.each(['on February 30, 2026','on July 15, 2026 then save','on July 15, 2026 if the market is open',''])('rejects incomplete or extended requests: %s',s=>{
    expect(checkedIntent(visitorIntent('List 3 stocks in NSE that closed above their 20-day SMA '+s))).toBeUndefined();
  });
});
