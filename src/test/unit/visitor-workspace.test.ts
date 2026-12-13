import {describe,expect,it} from 'vitest';
import {chartRequest,journalRequest} from '../../client/visitorWorkspace';
import {parseChartSemantics} from '../../client/chartSemantics';
import {vetoConflictingInterval} from '../../client/chartGeometry';

describe('typed chart review, never a match or upload',()=>{
  it.each([
    ['Attach a weekly chart','1W'],['Upload a 1M chart','1M'],['Find similar stocks from my daily chart','1D'],
    ['Find stocks with a similar setup to my 5-minute chart','5m'],['Find similar stocks from my chart on 15m','15m'],
    ['Find similar patterns from an image',''],['Find similar charts from my screenshot',''],['Attach a chart and find similar stocks',''],
  ])('preselects only one explicit interval: %s',(text,frame)=>{
    expect(chartRequest(text,'sessions')).toEqual(frame?{interval:frame}:{});
  });
  it.each(['Attach a 1m chart','Attach a 15M chart','Find stocks from my 4-hour chart','Find stocks with a similar setup to my 30-minute chart',
    'Find stocks matching my chart on any timeframe','Find similar stocks from my weekly chart on 15m',
    'Use this screenshot and place an order','Do not upload a chart','Attach a weekly chart and delete my draft',
    '/market find stocks from this screenshot','Attach a 1 M chart','Attach a 1D chart if TCS rises','Attach a chart\nand share it',
    'Find similar stocks from my weekly chart through 2026-07-14','Find stocks with a similar setup to this chart in NSE live',
    'Find similar stocks for this image with RSI(14) below 30',
  ])('refuses mixed, ungrounded or sensitive intent: %s',text=>{
    expect(chartRequest(text,'sessions')).toHaveProperty('clarify');
  });
  it('does not treat a correction as a new command without a clarification',()=>{
    expect(chartRequest('Actually, use weekly instead','demo')).toBeUndefined();
    expect(chartRequest('Actually, use weekly instead','demo',true)).toEqual({interval:'1W'});
    expect(chartRequest('Use 30m instead','demo',true)).toHaveProperty('clarify');
  });
  it('keeps supported intervals and modes separate',()=>{
    expect(chartRequest('Attach a 15-minute chart','demo')).toHaveProperty('clarify');
    expect(chartRequest('Attach a 15-minute chart','sessions')).toEqual({interval:'15m'});
    expect(chartRequest('Attach a weekly chart','observed')).toHaveProperty('clarify');
    expect(chartRequest('Attach a daily chart','observed')).toEqual({interval:'1D'});
    expect(chartRequest('Attach a chart','disabled')).toHaveProperty('clarify');
    expect(chartRequest('Compare my chart with TCS and INFY','observed')).toBeUndefined();
    expect(chartRequest('Compare my chart on 30m','observed')).toHaveProperty('clarify');
    for(const text of ['Show comparison drawdown chart','Open backtest charts','Show NIFTY 50 gainers','Scan for RSI below 30'])expect(chartRequest(text,'demo')).toBeUndefined();
  });
  it('recognizes a conflicting secondary header even with a qualifier',()=>{
    for(const text of ['30m intraday','Intraday 30m','15 minutes intraday','Timeframe: 30-minutes'])
      expect(parseChartSemantics('NSE TCS Weekly\n'+text).timeframeStatus).toBe('conflict');
    expect(parseChartSemantics('NSE TCS Daily\nNSE INFY Daily').multipleInstruments).toBe(true);
  });
  it('faint text can only revoke existing evidence, never populate missing labels',()=>{
    const first=parseChartSemantics('NSE TCS Daily\nEMA(20)'),empty=parseChartSemantics(''),contrast=parseChartSemantics('NSE INFY 30m\nRSI(14)');
    expect(vetoConflictingInterval(first,contrast)).toMatchObject({timeframeStatus:'conflict',timeframe:undefined,ticker:'TCS',indicators:first.indicators});
    expect(vetoConflictingInterval(empty,contrast)).toBe(empty);
    expect(vetoConflictingInterval(first,empty)).toBe(first);
    expect(vetoConflictingInterval(first,parseChartSemantics('1D\nRSI(14)'))).toBe(first);
  });
});

describe('journal actions use the existing view, not a data API',()=>{
  it.each([['Open my research journal',''],['Search my journal for TCS','TCS'],
    ['Filter journal by 2026-07-15','2026-07-15'],['Search journal for Strategy draft','Strategy draft'],
    ['Search journal for TCS daily strategy','TCS daily strategy'],['Filter journal by M&M','M&M'],
  ])('preserves the local filter: %s',(text,filter)=>expect(journalRequest(text)).toEqual({filter}));
  it.each(['Delete my journal','Do not open my journal','Search journal for TCS and run a backtest','Export my journal',
    'Filter journal by 2026-02-30','Search journal for TCS\nsend results','Share journal with another person',
    'Search journal for http://example.com','Search journal for '+ 'x'.repeat(81),
  ])('refuses unsafe or unknown journal requests locally: %s',text=>expect(journalRequest(text)).toHaveProperty('clarify'));
  it('does not displace other controls',()=>{
    expect(journalRequest('Open trade journal')).toBeUndefined();
    expect(journalRequest('Save my strategy as Weekend Journal')).toBeUndefined();
  });
});
