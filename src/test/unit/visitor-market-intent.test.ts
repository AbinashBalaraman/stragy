import {describe,expect,it} from 'vitest';
import {examples} from '../../client/marketTools';
import {parseVisitorMarketIntent} from '../../client/visitorMarketIntent';
import {MARKET_TOOL_NAMES, parseMarketToolCall, type MarketToolName} from '../../shared/contracts/market-tools';

function parsed(text:string) {
  const result=parseVisitorMarketIntent(text);
  if(!result||!('request' in result))throw Error('Expected a typed direct request: '+text);
  const [name,json]=result.request.split(/ (?=\{)/);
  const checked=parseMarketToolCall(name,json);
  if(!checked.success)throw Error('Direct request failed validation');
  return checked.data;
}

const manual:Record<MarketToolName,string>={
  market_status:'Show data status',
  market_universes:'List stock universes',
  market_symbols:'Find ticker TCS',
  market_strategy:'List strategy templates',
  market_parse:'Parse RSI(14) above 60',
  market_calendar:'Show trading calendar for 2026-07-18',
  market_movers:'Show me Nifty 50 top 3 gainers on 2026-07-15',
  market_trends:'Show me Nifty 50 top 3 trends on 2026-07-15',
  market_quote:'Check live quote for TCS',
  market_series:'Show daily price history for TCS as of 2026-07-15 last 5 bars',
  market_scan:'Scan Nifty 50 for RSI(14) above 50 on 2026-07-15 first 8 symbols limit 3',
  market_backtest:'Backtest template reliance_supertrend_ema_volume on TCS from 2026-06-01 to 2026-07-15 with 15 simulations',
};

describe('local visitor research intent',()=>{
  it.each(MARKET_TOOL_NAMES)('maps plain language to the manual %s control with the same parameters',name=>{
    expect(parsed(manual[name])).toEqual({name,args:examples[name][1]});
  });
  it.each([
    ['How did tcs close?',{name:'market_series',args:{ticker:'TCS',limit:1}}],
    ['How did TCS close on 2026-07-15?',{name:'market_series',args:{ticker:'TCS',asOf:'2026-07-15',limit:1}}],
    ['Show me Nifty 50 gainers',{name:'market_movers',args:{universe:'NIFTY_50'}}],
    ['Please show me a live quote for TCS.',{name:'market_quote',args:{tickers:['TCS']}}],
    ['Scan NIFTY_50 symbol IDs 9,11,12 for EMA(20) crosses above SMA(50) on 2026-07-15.',{name:'market_scan',args:{universe:'NIFTY_50',symbolIds:[9,11,12],query:'EMA(20) crosses above SMA(50)',date:'2026-07-15'}}],
    ['Screen Bank Nifty where RSI 14 below 30 as of 2026-07-15',{name:'market_scan',args:{universe:'BANK_NIFTY',query:'RSI 14 below 30',date:'2026-07-15'}}],
    ['Backtest reliance_supertrend_ema_volume on RELIANCE',{name:'market_backtest',args:{template:'reliance_supertrend_ema_volume',ticker:'RELIANCE'}}],
  ])('binds the complete user request: %s',(text,expected)=>{expect(parsed(text)).toEqual(expected);});
  it.each([
    'backtest my strategy','backtest my strategy on TCS','Backtest this on TCS','Backtest my draft on TCS',
    'Find Nifty 50 RSI oversold stocks after recently overbought','RSI oversold after previously overbought',
    '/context','/market status','market_status {}','/market market_backtest {}',
    'Find ticker TCS and then quote it','Find ticker TCS if the market is open',
    'Do not scan Nifty 50 for RSI(14) above 60 on 2026-07-15','Never backtest reliance_supertrend_ema_volume on TCS',
    'Backtest reliance_supertrend_ema_volume on TCS if it is profitable','Backtest reliance_supertrend_ema_volume on TCS after I approve',
    'How did TCS close and buy 5 shares?', 'How did TCS close?\nDo something else',
    'Show my portfolio','Show admin status','Publish my posts','Find ticker password','List my account settings',
    'Scan NIFTY_50 for RSI(14) above 60 on 2026-07-15 or TCS','Scan Nifty 50 for RSI(14) above 60 and volume above 100 on 2026-07-15',
  ])('does not intercept or partially act on %s',text=>expect(parseVisitorMarketIntent(text)).toBeNull());
  it.each(['Show me the top 5 gainers and losers in NIFTY_50 today.', 'Show me RELIANCE daily bars for the last 3 months.', 'Scan Nifty 50 for RSI(14) above 60','Scan Nifty 50 for RSI(14) above 60 on 2026-02-31',
    'Backtest unknown_template on TCS','Backtest reliance_supertrend_ema_volume on TCS from 2026-07-15 to 2026-06-05',
    'Scan NIFTY_50 symbol IDs 9,9 for RSI(14) above 50 on 2026-07-15'])('asks rather than guessing invalid or missing inputs: %s',text=>{
    expect(parseVisitorMarketIntent(text)).toMatchObject({clarify:expect.any(String)});
  });
});

describe('whole visitor phrases',()=>{
  it.each([
    ['Scan NIFTY_50 for RSI below 30 on the daily timeframe.',{name:'market_scan',args:{universe:'NIFTY_50',query:'RSI below 30'}}],
    ['What does the data freshness look like?',{name:'market_status',args:{}}],
    ['What is the live price of RELIANCE and TCS?',{name:'market_quote',args:{tickers:['RELIANCE','TCS']}}],
    ['Show me the top 5 gainers and losers in NIFTY_50 on 2026-07-15.',{name:'market_movers',args:{universe:'NIFTY_50',rows:5,date:'2026-07-15'}}],
    ['How fresh is the market data?',{name:'market_status',args:{}}],
    ['What is the live price of TCS?',{name:'market_quote',args:{tickers:['TCS']}}],
    ['Show me TCS’s current price',{name:'market_quote',args:{tickers:['TCS']}}],
    ['Show me the last 10 daily bars for TCS on 2026-07-15',{name:'market_series',args:{ticker:'TCS',limit:10,asOf:'2026-07-15'}}],
    ['Show price history for TCS from 2026-07-01 to 2026-07-15',{name:'market_series',args:{ticker:'TCS',start:'2026-07-01',end:'2026-07-15'}}],
    ['Show me Nifty 50 movers on 2026-07-15',{name:'market_movers',args:{universe:'NIFTY_50',date:'2026-07-15'}}],
    ['What is the market breadth for Nifty 50 on 2026-07-15?',{name:'market_movers',args:{universe:'NIFTY_50',date:'2026-07-15'}}],
  ])('preserves requested task and bounds for %s',(text,expected)=>expect(parsed(text)).toEqual(expected));
});

describe('explicit read-only visitor follow-ups',()=>{
  const saved='market_series {"ticker":"TCS","limit":5,"asOf":"2026-07-15"}';
  it.each([
    ['Actually, RELIANCE',saved,{ticker:'RELIANCE',limit:5,asOf:'2026-07-15'}],
    ['What about INFY?',saved,{ticker:'INFY',limit:5,asOf:'2026-07-15'}],
    ['No, I meant 2026-07-14.',saved,{ticker:'TCS',limit:5,asOf:'2026-07-14'}],
    ['Use 2026-07-14 instead','market_movers {"universe":"NIFTY_50","rows":3}',{universe:'NIFTY_50',date:'2026-07-14',rows:3}],
    ['Same for Bank Nifty','market_trends {"universe":"NIFTY_50","date":"2026-07-15"}',{universe:'BANK_NIFTY',date:'2026-07-15'}],
  ])('only replaces the requested field: %s',(text,previous,expected)=>{
    const got=parseVisitorMarketIntent(text,previous);
    if(!got||!('request' in got))throw Error('Missing correction');
    expect(got.request.split(' ')[0]).toBe(previous.split(' ')[0]);
    expect(JSON.parse(got.request.slice(got.request.indexOf(' ')))).toEqual(expected);
  });
  it('does not assume context, replay jobs, or change a two-date range silently',()=>{
    for(const previous of [undefined,'untrusted text','market_series {"ticker":"TCS","symbolId":9}',
      'market_scan {"query":"RSI(14) above 60"}','market_backtest {"template":"reliance_supertrend_ema_volume","ticker":"TCS"}']){
      expect(parseVisitorMarketIntent('What about INFY?',previous)).toBeNull();
    }
    expect(parseVisitorMarketIntent('Same on 2026-07-18','market_series {"ticker":"TCS","start":"2026-06-01","end":"2026-07-15"}')).toMatchObject({clarify:expect.any(String)});
    expect(parsed('How did INFY close?')).toEqual({name:'market_series',args:{ticker:'INFY',limit:1}});
  });
  it.each(['What about my account?','What about selling TCS?','Use INFY if available','Same for TCS then backtest','No, I meant admin','Actually, sell','Use 2026-07-10 and 2026-07-11'])('does not execute %s',text=>{
    expect(parseVisitorMarketIntent(text,saved)).toBeNull();
  });
});
