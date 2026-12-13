// @vitest-environment jsdom
import React from 'react';
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { act,cleanup,fireEvent,render,screen,waitFor } from '@testing-library/react';
import { MarketScannerView } from '../../components/scanner/MarketScannerView';
import { requestMarketSnapshot, requestScan } from '../../client/api';
import { visitorScanner, DEFAULT_VISITOR_SCANNER_SCOPE, type VisitorScannerSelection } from '../../client/visitorScanner';
import { strategy as fixture } from '../fixtures/research';

vi.mock('../../client/api', () => ({ requestMarketSnapshot:vi.fn(),requestScan:vi.fn() }));
const market = vi.mocked(requestMarketSnapshot), scan = vi.mocked(requestScan);
const strategy = fixture(), manual = vi.fn(), review = vi.fn();
const command = (line: string): VisitorScannerSelection => {
  const result = visitorScanner(line);
  if (!result || !('selection' in result)) throw new Error('Unparsed control '+line);
  return result.selection;
};
const match = (symbolId: number,ticker: string,lastDate: string,mode = 'demo') =>
  ({symbolId,ticker,lastDate,name:ticker+' Company',sector:'IT',lastClose:105,changePercent:1,
    matchedRules:[],indicatorValues:{},provenance:{mode,symbolId,source:'DETERMINISTIC_DEMO_V1',actualRange:{end:lastDate}}});
const scanResult = (rows: ReturnType<typeof match>[], mode = 'demo') =>
  ({mode,universe:'NIFTY_IT',requested:3,scanned:3,attempted:3,succeeded:3,matched:rows.length,unavailable:0,
    failed:0,scannedAt:'2026-07-15',warnings:[],dataSource:'DETERMINISTIC_DEMO_V1',
    matches:rows,sourceCoverage:{DETERMINISTIC_DEMO_V1:3},errors:[],offset:0,limit:35}) as unknown as Awaited<ReturnType<typeof requestScan>>;
const snapshot = () => ({trends:[],errors:[],coverage:{requested:3,succeeded:3,unavailable:0},provenance:[],
  mode:'demo',observationDates:{earliest:'2026-07-13',latest:'2026-07-14',staleSymbols:0},
  movers:{asOfDate:'2026-07-14',formattedDate:'2026-07-14',totalFilteredCount:0,availableTradingSessions:[
    {date:'2026-07-14',label:'2026-07-14',isLatest:true},{date:'2026-07-13',label:'2026-07-13',isLatest:false}],topGainers:[],
    topLosers:[],nearFiftyTwoWeekHigh:[],nearFiftyTwoWeekLow:[],sectorHeatmap:[],derivativesBuildup:{
      longBuildup:[],shortCovering:[],shortBuildup:[],longUnwinding:[]},
    marketBreadth:{advances:0,declines:0,unchanged:0,advanceDeclineRatio:0,bullishPercent:0}},
}) as unknown as Awaited<ReturnType<typeof requestMarketSnapshot>>;
const props = {strategy,onSelectStockAndBacktest:manual,onVisitorReviewRow:review};
const scanView = (line?: string) => <MarketScannerView {...props} visitorSelection={line ? command(line) : undefined}/>;

beforeEach(() => {
  vi.resetAllMocks();
  market.mockResolvedValue(snapshot());
  scan.mockResolvedValue(scanResult([match(1,'TCS','2026-07-14'),match(2,'INFY','2026-07-13')]));
});
afterEach(cleanup);

describe('actual scanner view with local visitor commands', () => {
  it('sets requested date and universe before its first scan, without loading the default pool or automatically running a row', async () => {
    const { rerender } = render(scanView('Open Strategy Matches in Scanner for NIFTY IT through 2026-07-14'));
    await screen.findByText('INFY');
    expect(market).not.toHaveBeenCalled();
    expect(scan).toHaveBeenCalledTimes(1);
    expect(scan.mock.calls[0][0]).toMatchObject({universe:'NIFTY_IT',asOf:'2026-07-14'});
    expect((screen.getByLabelText('Stock universe') as HTMLSelectElement).value).toBe('NIFTY_IT');
    expect((screen.getByLabelText('Custom cutoff date') as HTMLInputElement).value).toBe('2026-07-14');

    rerender(scanView('Review scanner match 2'));
    expect(screen.getByText('INFY · Generated session 2026-07-13. Nothing has been run.')).toBeTruthy();
    expect(review).not.toHaveBeenCalled();
    expect(manual).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button',{name:'Continue to backtest review'}));
    expect(review).toHaveBeenCalledExactlyOnceWith({symbolId:2,ticker:'INFY',asOf:'2026-07-13'});
    expect(manual).not.toHaveBeenCalled();
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('does not use a removed row, newer-than-requested fixture, wrong ordinal, or observed stamp', async () => {
    scan.mockResolvedValue(scanResult([match(1,'TCS','2026-07-14'),match(2,'INFY','2026-07-15'),match(3,'X','2026-07-14','real')]));
    const { rerender } = render(scanView('Open Strategy Matches in Scanner through 2026-07-14'));
    await screen.findByText('INFY');
    for (const text of ['Review scanner match 2','Review scanner match 3','Review scanner match 4']) {
      rerender(scanView(text));
      expect(screen.getByText(/not in the current generated results/)).toBeTruthy();
      expect(screen.queryByRole('button',{name:'Continue to backtest review'})).toBeNull();
    }
    rerender(scanView('Review scanner match 1'));
    expect(screen.getByRole('button',{name:'Continue to backtest review'})).toBeTruthy();
    rerender(scanView('Set scanner universe to BSE'));
    expect(screen.queryByRole('button',{name:'Continue to backtest review'})).toBeNull();
    expect(review).not.toHaveBeenCalled();
    await waitFor(() => expect(scan.mock.calls[1][0]).toMatchObject({universe:'BSE',asOf:'2026-07-14'}));
  });

  it('does not silently load a market when initially asked for an absent row', async () => {
    const {rerender} = render(scanView('Review TCS in scanner'));
    expect(screen.getByText(/not in the current generated results/)).toBeTruthy();
    expect(scan).not.toHaveBeenCalled();
    expect(market).not.toHaveBeenCalled();
    rerender(scanView('Open market watch as of today'));
    await screen.findByText('Session: 2026-07-14');
    expect(market).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/live price/i)).toBeNull();
  });

  it('switches existing panels and filters with no duplicate snapshot, and can open the covered calendar', async () => {
    const {rerender} = render(scanView('Open Market Watch for Bank Nifty'));
    await screen.findByText('Session: 2026-07-14');
    rerender(scanView('Filter scanner trends to bullish'));
    expect(screen.getByRole('button',{name:'Technical Regimes',pressed:true})).toBeTruthy();
    expect(screen.getByRole('button',{name:/Strong Bullish/})).toBeTruthy();
    rerender(scanView('Search scanner trends for INFY'));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('infy');
    rerender(scanView('Show 52-week lows in scanner'));
    expect(screen.getByText(/Near 52-Week Low/)).toBeTruthy();
    rerender(scanView('Show sector heatmap in scanner'));
    expect(screen.getByRole('button',{name:'Market Breadth & Heatmap',pressed:true})).toBeTruthy();
    rerender(scanView('Show top volume in scanner'));
    expect(screen.getByText(/not a ranking by absolute volume/)).toBeTruthy();
    rerender(scanView('Open Strategy Matches in Scanner'));
    await screen.findByText('INFY');
    rerender(scanView('Open scanner calendar'));
    expect(screen.getByText('Available Data Session Calendar')).toBeTruthy();
    expect(market).toHaveBeenCalledExactlyOnceWith({universe:'BANK_NIFTY',asOf:undefined},expect.anything());
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('seeds a relative page exactly once and keeps the retained row hidden until the scanner is shown', async () => {
    const scopeChange = vi.fn();
    const view = (show:boolean,line:string) => <div hidden={!show}><MarketScannerView {...props}
      onScannerScopeChange={scopeChange} visitorInitialScope={{...DEFAULT_VISITOR_SCANNER_SCOPE,page:2}}
      visitorSelection={command(line)}/></div>;
    const {rerender} = render(view(true,'Next scanner trend page'));
    await screen.findByText('Session: 2026-07-14');
    expect(scopeChange).toHaveBeenLastCalledWith(expect.objectContaining({tab:'trends',page:3}));
    expect(market).toHaveBeenCalledTimes(1);
    rerender(view(true,'Show scanner trend page 99'));
    rerender(view(true,'Previous scanner trend page'));
    expect(scopeChange).toHaveBeenLastCalledWith(expect.objectContaining({tab:'trends',page:1}));
    rerender(view(true,'Open Strategy Matches in Scanner'));
    await screen.findByText('INFY');
    rerender(view(false,'Review scanner match 2'));
    expect(screen.queryByRole('button',{name:'Continue to backtest review'})).toBeNull();
    expect(review).not.toHaveBeenCalled();
    rerender(view(true,'Review scanner match 2'));
    expect(screen.getByRole('button',{name:'Continue to backtest review'})).toBeTruthy();
    expect(review).not.toHaveBeenCalled();
    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('ignores older completed result if the scanner request has changed scope', async () => {
    let complete!: (data:Awaited<ReturnType<typeof requestScan>>)=>void;
    scan.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const {rerender} = render(scanView('Open Strategy Matches in Scanner for NSE'));
    rerender(scanView('Set scanner cutoff to 2026-07-14'));
    await screen.findByText('INFY');
    await act(async () => complete(scanResult([match(7,'HIDE','2026-07-14')])));
    rerender(scanView('Review HIDE in scanner'));
    expect(screen.getByText(/not in the current generated results/)).toBeTruthy();
    expect(review).not.toHaveBeenCalled();
  });
});
