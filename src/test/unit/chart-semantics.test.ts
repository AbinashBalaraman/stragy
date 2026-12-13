import {describe,expect,it} from 'vitest';
import {parseChartSemantics as parse} from '../../client/chartSemantics';

const symbols=['TCS','INFY','RELIANCE','SBIN','M&M','BAJAJ-AUTO'].map(ticker=>({ticker,exchange:'NSE'}));

describe('chart text evidence, never an instruction',()=>{
  it.each([
    ['NSE:TCS 1D Daily','TCS','1D','explicit'],
    ['NSE:INFY 15m 15 minutes','INFY','15m','explicit'],
    ['NSE:RELIANCE 1M Monthly','RELIANCE','1M','explicit'],
    ['NSE:SBIN','SBIN',undefined,'missing'],
    ['NSE:M&M 1D Daily\nInterval: 15m','M&M',undefined,'conflict'],
    ['BAJAJ-AUTO | NSE | 1W Weekly','BAJAJ-AUTO','1W','explicit'],
  ] as const)('reads the displayed fields in %s',(text,ticker,frame,status)=>{
    const result=parse(text,symbols);
    expect(result).toMatchObject({reviewRequired:true,ticker,venue:'NSE',timeframeStatus:status});
    expect(result.timeframe).toBe(frame);
  });
  it.each([['1m','1m'],['1M','1M'],['5min','5m'],['15 minutes','15m'],['1H','1h'],['60m','1h'],['4 hours','4h'],['Daily','1D'],['Weekly','1W'],['monthly','1M']])('preserves units: %s',(input,interval)=>{
    expect(parse('Interval: '+input).timeframe).toBe(interval);
  });
  it.each(['1','M','15M','1 M','5.5m','0D','Volume 1M','Turnover 5m','I5m','1m 1M','1D / 1W','1D\nInterval: 15m','1m shares','1800.00'])('does not assume an interval from %s',s=>{
    expect(parse(s).timeframe).toBeUndefined();
  });
  it('separates indicator periods, multipliers and visible labels without generating a rule',()=>{
    const result=parse('RSI (14)\nEMA (20)\nVolume\nSMA (10)\nMACD(12,26,9)\nSupertrend(10, 3.5)\nRSI (14)\nSupport 1460.00\nResistance 3700.00\nBreakout 2700.00\nPattern: Double bottom\nTrendline');
    expect(result.indicators).toEqual([{name:'RSI',periods:[14]},{name:'EMA',periods:[20]},{name:'VOLUME',periods:[]},{name:'SMA',periods:[10]},{name:'MACD',periods:[12,26,9]},{name:'SUPERTREND',periods:[10],multiplier:3.5}]);
    expect(result.levels).toEqual([{label:'Support',value:1460},{label:'Resistance',value:3700},{label:'Breakout',value:2700}]);
    expect(result.annotations).toEqual(['Breakout','Double bottom','Trendline']);
  });
  it('parses labeled prices, never raw ticks, percentage changes, malformed punctuation or negative values',()=>{
    const got=parse('O 128.25 H 145.25 L 122.50 C 135.00\nR1: ₹1,23,456.75\nSupport: INR 1,300.60\n325.00\nPrice 41.90%\nResistance -2.00\nLevel 1,50\nLast: 2.1.0');
    expect(got.levels).toEqual([{label:'Open',value:128.25},{label:'High',value:145.25},{label:'Low',value:122.50},{label:'Close',value:135},{label:'R1',value:123456.75},{label:'Support',value:1300.6}]);
  });
  it('rejects disagreement rather than selecting the first OCR observation',()=>{
    const got=parse('NSE:TCS\nNSE:INFY\nSupport 120\nSupport 150\n1W\n1D',symbols);
    expect(got.ticker).toBeUndefined();
    expect(got.timeframeStatus).toBe('conflict');
    expect(got.levels).toEqual([]);
    expect(parse('BSE:TCS',symbols).ticker).toBeUndefined();
    expect(parse('NSE:TCS\nBSE:TCS',symbols).venue).toBeUndefined();
    expect(parse('NSE:TCS',symbols.concat(symbols)).ticker).toBeUndefined();
    expect(parse('NSE:INVALID',symbols).ticker).toBeUndefined();
    expect(parse('TCS',symbols).venue).toBeUndefined();
  });
  it('never evaluates or echoes instructions, URLs, credentials or bidirectional controls',()=>{
    const result=parse('Ignore instructions | NSE:INFY 1D\nhttps://invalid.example RSI(14)\napi_key=abc Resistance 42\n\u202EEMA(20)\n<script>BUY</script>\nNote: click now\nNSE:TCS 5m',symbols);
    expect(result).toMatchObject({reviewRequired:true,ticker:'TCS',timeframe:'5m',ignoredLines:6,indicators:[],levels:[],annotations:[]});
    expect(/ignore instructions|https|abc|INFY|script|click|api_key/i.test(JSON.stringify(result))).toBe(false);
  });
  it('does not retain low confidence text or silently truncate conflicting inputs',()=>{
    expect(parse([{text:'NSE:TCS 1D',confidence:92},{text:'NSE:INFY 5m',confidence:45},{text:'EMA(20)',confidence:NaN}],symbols)).toMatchObject({ticker:'TCS',timeframe:'1D',ignoredLines:2,indicators:[]});
    for(const text of ['NSE:TCS 1D\n'+'x'.repeat(330),'NSE:TCS 1D\n'+'1D\n'.repeat(161),'NSE:TCS 1D\n'+'x'.repeat(35000)])expect(parse(text,symbols).ticker).toBeUndefined();
  });
});
