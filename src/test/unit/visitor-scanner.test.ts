import { describe, expect, it } from 'vitest';
import { visitorScanner, SCANNER_TABS, applyVisitorScannerView, DEFAULT_VISITOR_SCANNER_SCOPE, scannerVisitorModel } from '../../client/visitorScanner';

const selection = (line: string) => {
  const result = visitorScanner(line);
  if (!result || !('selection' in result)) throw new Error('Not a scanner selection: ' + line);
  return result.selection;
};
describe('exact visitor scanner grammar', () => {
  it.each(Object.entries(SCANNER_TABS))('opens %s by its actual visible label', (tab,label) => {
    expect(selection('Open '+label+' in Market Scanner')).toMatchObject({kind:'view',tab});
  });
  it.each(['ALL','NSE','BSE','NIFTY_50','BANK_NIFTY','NIFTY_IT','NIFTY_AUTO','NIFTY_PHARMA',
    'NIFTY_METAL','NIFTY_FMCG','BSE_SENSEX','POPULAR_INDICES'])('accepts registered universe %s', universe => {
    expect(selection('Set scanner universe to '+universe)).toEqual({kind:'view',universe});
  });
  it('opens and narrows a specific panel by both universe and cutoff without dropping either constraint', () => {
    expect(selection('Open Strategy Matches in Scanner for NIFTY IT through 2026-07-14.'))
      .toEqual({kind:'view',tab:'strategy_matches',universe:'NIFTY_IT',date:'2026-07-14'});
    expect(selection('Open Market Watch for NIFTY_50 as of today'))
      .toEqual({kind:'view',tab:'movers',universe:'NIFTY_50',date:''});
    expect(selection('Open Market Watch today')).toEqual({kind:'view',tab:'movers',date:''});
    expect(selection('Show top volume in scanner')).toMatchObject({volumeMeaning:'surges-only'});
    expect(selection('Open market scanner')).toEqual({kind:'view'});
    expect(selection('Reset scanner to latest available cutoff')).toEqual({kind:'view',date:''});
    expect(selection('Set market watch date to 2024-02-29')).toEqual({kind:'view',date:'2024-02-29'});
  });
  it.each([['top gainers','movers','gainers'],['top losers','movers','losers'],['top volume','volume_52w','volume'],
    ['52-week highs','volume_52w','highs'],['52-week lows','volume_52w','lows'],['sector heatmap','breadth_sectors','sectors']])('focuses the exact %s panel section', (label,tab,focus) => {
    expect(selection('Show '+label+' in scanner')).toMatchObject({kind:'view',tab,focus});
  });
  it.each([['all','ALL'],['bullish','BULLISH'],['oversold','OVERSOLD'],['breakout','BREAKOUT'],['golden cross','GOLDEN_CROSS']])('filters existing trends to %s', (words,trendFilter) => {
    expect(selection('Filter scanner trends to '+words)).toEqual({kind:'view',tab:'trends',trendFilter});
  });
  it('supports calendar, bounded ticker search, paging and current row staging', () => {
    expect(selection('Open scanner calendar')).toEqual({kind:'calendar'});
    expect(selection('Search scanner trends for Tata Motors')).toEqual({kind:'view',tab:'trends',search:'tata motors'});
    expect(selection('Clear scanner trend search')).toEqual({kind:'view',tab:'trends',search:''});
    expect(selection('Show scanner trend page 2')).toEqual({kind:'view',tab:'trends',page:2});
    expect(selection('Next scanner trend page')).toEqual({kind:'view',tab:'trends',page:'next'});
    expect(selection('Review TCS in Scanner')).toEqual({kind:'row',ticker:'TCS'});
    expect(selection('Review scanner match 2')).toEqual({kind:'row',match:2});
  });
  it.each(['Do not open Scanner','Open market watch and then run all backtests', 'Open scanner if available',
    'Set scanner date to 2026-02-30','Set scanner date to last Monday','Set scanner universe to NASDAQ',
    'Open Market Scanner\nas Trader', 'Open market watch?', 'Review scanner match 36', 'Review XSS<script> in scanner',
    'Open scanner account orders','Open scanner and buy later'])('rejects unsupported or unsafe adjacent instruction %s', text => {
    expect(visitorScanner(text)).toHaveProperty('clarify');
  });
  it.each(['Show NIFTY_50 top gainers','Find NSE movers on 2026-07-14', 'Backtest the second match',
    '/market scan {"query":"RSI above 70"}','Is the scanner stale?', 'What is the option chain?'])('leaves existing research intent alone: %s', text => {
    expect(visitorScanner(text)).toBeNull();
  });
  it('preserves unnamed choices and resets paging only when scope or narrowing changes', () => {
    const scope = {...DEFAULT_VISITOR_SCANNER_SCOPE,universe:'NIFTY_IT' as const,date:'2026-07-14',page:2};
    expect(applyVisitorScannerView(scope,selection('open market scanner'))).toEqual(scope);
    expect(applyVisitorScannerView(scope,selection('next scanner trend page'))).toMatchObject({tab:'trends',page:3});
    expect(applyVisitorScannerView(scope,selection('filter scanner trends to bullish')))
      .toMatchObject({page:1,universe:scope.universe,date:scope.date,trendFilter:'BULLISH'});
    expect(applyVisitorScannerView(scope,selection('show 52-week highs in scanner'))).not.toHaveProperty('focus');
  });
});

describe('explicit demo-model ticker grammar', () => {
  const fill = 'Prefill demo GTT calculator for TCS in Scanner with capital 80000, risk 1.2%, reward 2.5R, trail 0.6%';
  it('binds exact commands to one model without copying transient inputs into scanner scope', () => {
    const command = selection(fill);
    expect(scannerVisitorModel(command)).toEqual({tab:'gtt_bracket',symbol:{symbolId:11,ticker:'TCS'},
      modelPrefill:{capitalAllocated:80000,riskPct:1.2,rewardRatio:2.5,trailPct:0.6}});
    const refresh = selection('Please refresh demo volume profile for INFY in Scanner.');
    expect(scannerVisitorModel(refresh)).toMatchObject({tab:'volume_profile',modelRefresh:true,symbol:{ticker:'INFY'}});
    for (const intent of [refresh,command]) {
      expect(applyVisitorScannerView(DEFAULT_VISITOR_SCANNER_SCOPE,intent)).toEqual({...DEFAULT_VISITOR_SCANNER_SCOPE,tab:scannerVisitorModel(intent)!.tab});
    }
  });
  it.each([
    'capital ₹1, risk 0.5%, reward 1R, trail 0.2%',
    'capital 100000000, risk 5%, reward 5R, trail 2%',
    'capital 27000, risk 2.3%, reward 3.75R, trail 0.7%',
  ])('uses the visible calculator limits and tick increments: %s', tail => {
    expect(scannerVisitorModel(selection(fill.split('capital')[0]+tail))?.modelPrefill).toBeDefined();
  });
  it.each([
    'Refresh demo option chain for TMPV in scanner','Refresh live option chain for TCS in Scanner',
    'Refresh demo GTT calculator for TCS in scanner','Refresh demo volume profile for ^NSEI in Scanner',
    'Refresh demo volume profile for INFY in Scanner through 2026-07-14',
    'Refresh demo option chain for TCS in Scanner and then run a backtest',
    'Never refresh demo option chain for TCS in Scanner', 'Do not '+fill, fill+' and submit', fill+' if possible',
    fill.replace('demo','live'),fill.replace('TCS','^NSEI'),fill.replace('TCS','unknown-ticker'),
    fill.replace('80000','0'),fill.replace('80000','100000001'),fill.replace('80000','8e4'),
    fill.replace('1.2%','1.25%'),fill.replace('1.2%','5.1%'),fill.replace('1.2%','0.4%'),
    fill.replace('2.5R','2.6R'),fill.replace('2.5R','0.75R'),fill.replace('2.5R','5.25R'),
    fill.replace('0.6%','0.1%'),fill.replace('0.6%','0.55%'),fill.replace('0.6%','2.1%'),
    fill.replace('reward 2.5R, ',''),fill.replace('risk 1.2%, ','risk 1.2%, risk 3%, '),fill.replace('trail 0.6%','trail 0.6'),
  ])('rejects partial, mislabeled or unrepresentable inputs: %s', text => {
    expect(visitorScanner(text)).toHaveProperty('clarify');
  });
  it.each([
    ['Show demo option chain for TCS in Scanner','option_chain','TCS'],
    ['Show modeled option chain & Greeks for ^NSEI in scanner','option_chain','^NSEI'],
    ['Select INFY for demo volume profile in Scanner','volume_profile','INFY'],
    ['Select RELIANCE for demo GTT calculator in Scanner','gtt_bracket','RELIANCE'],
  ])('maps %s to an exact bundled picker entry', (text,tab,ticker) => {
    const result = selection(text);
    expect(result).toMatchObject({kind:'view',tab,modelSymbol:{ticker,symbolId:expect.any(Number)}});
    expect(applyVisitorScannerView(DEFAULT_VISITOR_SCANNER_SCOPE,result)).not.toHaveProperty('modelSymbol');
  });

  it.each([
    'Show live option chain for TCS in Scanner', 'Show demo option chain for invalidticker in Scanner',
    'Show demo option chain for TMPV in scanner', 'Show demo volume profile for ^NSEI in scanner',
    'Select TCS for demo GTT calculator in Scanner and then place an order', 'Set risk in the demo GTT scanner to 2%',
    'Refresh demo option chain in scanner','Show demo option chain for TCS in scanner through 2026-07-14',
    'Do not select INFY for demo volume profile in scanner',
  ])('does not run any unsupported selection: %s', text => {
    expect(visitorScanner(text)).toHaveProperty('clarify');
  });
});
