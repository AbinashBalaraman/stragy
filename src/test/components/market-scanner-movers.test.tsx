// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MarketScannerScreen } from '../../frontend/screens/MarketScannerScreen';
import { requestMarketSnapshot, requestScan } from '../../client/api';

vi.mock('../../client/api', () => ({ requestMarketSnapshot: vi.fn(), requestScan: vi.fn() }));
const market = vi.mocked(requestMarketSnapshot);
const scan = vi.mocked(requestScan);

const trend = (overrides: Record<string, unknown> = {}) => ({
  id: 11, ticker: 'GAINCO', name: 'Gain Co', sector: 'IT',
  ltp: 1234.5, changePercent: 4.25, high: 1250, low: 1200, volume: 2500000,
  avg20Volume: 1000000, volumeRatio: 2.5, fiftyTwoWeekHigh: 1400, fiftyTwoWeekLow: 800,
  distFrom52WHigh: 11.82, distFrom52WLow: 54.31, rsi: 62, ema20: 1200, sma50: 1150, sma200: 1000,
  trend: 'BULLISH', trendLabel: 'Bullish momentum', momentumScore: 70,
  signal: 'BUY_BREAKOUT', signalLabel: 'Buy breakout',
  openInterest: null, oiChangePercent: null, oiInterpretation: null, pcrRatio: null,
  dataSource: 'OHLCV_ANALYSIS', date: '2025-01-02', formattedDate: '02 Jan 2025',
  ...overrides,
});

const movers = (overrides: Record<string, unknown> = {}) => ({
  asOfDate: '2025-01-02', formattedDate: '02 Jan 2025', totalFilteredCount: 50,
  availableTradingSessions: [
    { date: '2025-01-02', label: '02 Jan 2025 (latest)', isLatest: true },
    { date: '2025-01-01', label: '01 Jan 2025', isLatest: false },
  ],
  topGainers: [trend()],
  topLosers: [trend({ id: 12, ticker: 'LOSECO', name: 'Lose Co', ltp: 987.25, changePercent: -3.5, volumeRatio: 1.2 })],
  volumeShockers: [trend({ id: 13, ticker: 'VOLCO', name: 'Vol Co', volumeRatio: 3.4, volume: 4200000 })],
  nearFiftyTwoWeekHigh: [trend({ id: 14, ticker: 'HIGHCO', name: 'High Co', distFrom52WHigh: 1.2 })],
  nearFiftyTwoWeekLow: [trend({ id: 15, ticker: 'LOWCO', name: 'Low Co', distFrom52WLow: 2.1 })],
  derivativesBuildup: { longBuildup: [], shortCovering: [], shortBuildup: [], longUnwinding: [] },
  marketBreadth: { advances: 30, declines: 15, unchanged: 5, advanceDeclineRatio: 2, bullishPercent: 60 },
  sectorHeatmap: [
    { sector: 'IT', avgChangePercent: 1.8, count: 10, advances: 8, declines: 2 },
    { sector: 'Bank', avgChangePercent: -0.7, count: 12, advances: 4, declines: 8 },
  ],
  ...overrides,
});

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  trends: [], errors: [], coverage: { requested: 50, succeeded: 50, unavailable: 0 },
  sourceCoverage: { OHLCV_ANALYSIS: 50 }, universe: 'NIFTY_50', mode: 'demo',
  movers: movers(),
  ...overrides,
}) as unknown as Awaited<ReturnType<typeof requestMarketSnapshot>>;

const scanResult = () => ({
  universe: 'NIFTY_50', scanned: 50, matched: 0, requested: 50, attempted: 50, succeeded: 50,
  unavailable: 0, failed: 0, scannedAt: '2025-01-02', dataSource: 'DETERMINISTIC_DEMO_V1',
  matches: [], offset: 0, limit: 100, sourceCoverage: { demo: 50 }, warnings: [], errors: [], mode: 'demo',
}) as unknown as Awaited<ReturnType<typeof requestScan>>;

const renderScreen = () => render(<MarketScannerScreen cache={null} />);
const openMovers = () => fireEvent.click(screen.getByTestId('scanner-mode-movers'));

beforeEach(() => {
  vi.resetAllMocks();
  market.mockResolvedValue(snapshot());
  scan.mockResolvedValue(scanResult());
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('live market scanner: mode, date and market movers', () => {
  it('switches from strategy scan to market movers and renders the movers sections', async () => {
    renderScreen();
    expect(screen.queryByTestId('movers-view')).toBeNull();
    expect(market).not.toHaveBeenCalled();

    openMovers();
    expect(screen.getByTestId('movers-loading')).toBeTruthy();
    expect(await screen.findByTestId('movers-gainers')).toBeTruthy();

    expect(market).toHaveBeenCalledTimes(1);
    expect(market.mock.calls[0][0]).toEqual({ universe: 'NIFTY_50' });
    expect(screen.getByTestId('movers-losers')).toBeTruthy();
    expect(screen.getByTestId('movers-volume')).toBeTruthy();
    expect(screen.getByTestId('movers-high')).toBeTruthy();
    expect(screen.getByTestId('movers-low')).toBeTruthy();
    expect(screen.getByTestId('movers-breadth')).toBeTruthy();
    expect(screen.getByTestId('movers-sectors')).toBeTruthy();
    expect(screen.getByTestId('scanner-mode-movers').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByTestId('scanner-mode-strategy').getAttribute('aria-checked')).toBe('false');
  });

  it('offers the snapshot session calendar and re-runs movers with the chosen asOf', async () => {
    renderScreen();
    openMovers();
    await screen.findByTestId('movers-gainers');

    const date = screen.getByTestId('scanner-date') as HTMLSelectElement;
    expect(Array.from(date.options).map((o) => o.value)).toEqual(['', '2025-01-02', '2025-01-01']);
    fireEvent.change(date, { target: { value: '2025-01-01' } });

    await waitFor(() => expect(market).toHaveBeenCalledTimes(2));
    expect(market).toHaveBeenLastCalledWith({ universe: 'NIFTY_50', asOf: '2025-01-01' }, expect.anything());
    expect(screen.getByTestId('scanner-session-line').textContent).toContain('01 Jan 2025');
    expect(await screen.findByTestId('movers-gainers')).toBeTruthy();
  });

  it('wires the date picker into the strategy scan too', async () => {
    renderScreen();
    // The session calendar arrives with the first movers snapshot.
    openMovers();
    await screen.findByTestId('movers-gainers');
    fireEvent.click(screen.getByTestId('scanner-mode-strategy'));
    fireEvent.click(screen.getByTestId('scanner-run'));
    await waitFor(() => expect(scan).toHaveBeenCalledTimes(1));
    expect(scan.mock.calls[0][0].asOf).toBeUndefined();

    fireEvent.change(screen.getByTestId('scanner-date'), { target: { value: '2025-01-01' } });
    await waitFor(() => expect(scan).toHaveBeenCalledTimes(2));
    expect(scan.mock.calls[1][0]).toEqual(expect.objectContaining({ universe: 'NIFTY_50', asOf: '2025-01-01' }));
    expect(market).toHaveBeenCalledTimes(1);
  });

  it('renders reported gainer and loser numbers and dashes for missing fields', async () => {
    market.mockResolvedValueOnce(snapshot({
      movers: movers({
        topGainers: [
          trend(),
          trend({ id: 16, ticker: 'NODATA', name: 'No Data', ltp: undefined, changePercent: undefined, volumeRatio: undefined }),
        ],
      }),
    }));
    renderScreen();
    openMovers();
    const gainers = await screen.findByTestId('movers-gainers');

    expect(within(gainers).getByText('GAINCO')).toBeTruthy();
    expect(within(gainers).getByText('₹1,234.50')).toBeTruthy();
    expect(within(gainers).getByText('+4.25%')).toBeTruthy();
    expect(within(gainers).getByText('2.50×')).toBeTruthy();
    expect(within(gainers).getAllByText('—').length).toBeGreaterThanOrEqual(3);

    const losers = screen.getByTestId('movers-losers');
    expect(within(losers).getByText('LOSECO')).toBeTruthy();
    expect(within(losers).getByText('₹987.25')).toBeTruthy();
    expect(within(losers).getByText('-3.50%')).toBeTruthy();
    expect(screen.getByTestId('movers-coverage').textContent).toContain('50/50');
    expect(screen.getByTestId('movers-asof').textContent).toContain('02 Jan 2025');
    expect(screen.getByTestId('movers-note').textContent).toMatch(/End-of-day/);
  });

  it('sorts each movers table from its headers and keeps missing values last', async () => {
    market.mockResolvedValueOnce(snapshot({
      movers: movers({
        topGainers: [
          trend({ id: 1, ticker: 'MIDCO', ltp: 500, changePercent: 1.5 }),
          trend({ id: 2, ticker: 'TOPCO', changePercent: 9.5 }),
          trend({ id: 3, ticker: 'NODATA', ltp: undefined, changePercent: undefined, volumeRatio: undefined }),
        ],
      }),
    }));
    renderScreen();
    openMovers();
    const gainers = await screen.findByTestId('movers-gainers');
    const tickers = () => within(gainers).getAllByTestId('movers-gainers-row').map((row) => row.textContent || '');

    // Default: change descending, with the unreported change last.
    expect(tickers()[0]).toContain('TOPCO');
    expect(tickers()[1]).toContain('MIDCO');
    expect(tickers()[2]).toContain('NODATA');

    fireEvent.click(within(gainers).getByTestId('movers-gainers-sort-change'));
    expect(tickers()[0]).toContain('MIDCO');
    expect(tickers()[1]).toContain('TOPCO');
    expect(tickers()[2]).toContain('NODATA');

    // A new numeric column starts descending: top price first, no price last.
    fireEvent.click(within(gainers).getByTestId('movers-gainers-sort-price'));
    expect(tickers()[0]).toContain('TOPCO');
    expect(tickers()[1]).toContain('MIDCO');
    expect(tickers()[2]).toContain('NODATA');
  });

  it('honours the 10/25/50 row limit and says how many rows are hidden', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => trend({ id: i + 1, ticker: `G${i + 1}`, changePercent: i + 1 }));
    market.mockResolvedValueOnce(snapshot({ movers: movers({ topGainers: twelve }) }));
    renderScreen();
    openMovers();
    await screen.findByTestId('movers-gainers');

    expect(screen.getAllByTestId('movers-gainers-row')).toHaveLength(10);
    expect(screen.getByTestId('movers-gainers-count').textContent).toContain('12');
    expect(screen.getByTestId('movers-gainers-truncated').textContent).toContain('10 / 12');

    fireEvent.change(screen.getByTestId('movers-row-limit'), { target: { value: '25' } });
    expect(screen.getAllByTestId('movers-gainers-row')).toHaveLength(12);
    expect(screen.queryByTestId('movers-gainers-truncated')).toBeNull();
  });

  it('navigates to older and newer trading sessions from the snapshot calendar', async () => {
    market.mockResolvedValue(snapshot());
    renderScreen();
    openMovers();
    await screen.findByTestId('movers-gainers');

    const prev = screen.getByTestId('movers-prev-session') as HTMLButtonElement;
    const next = screen.getByTestId('movers-next-session') as HTMLButtonElement;
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(true);
    expect(screen.getByTestId('movers-session-date').textContent).toBe('02 Jan 2025');

    fireEvent.click(prev);
    await waitFor(() => expect(market).toHaveBeenCalledTimes(2));
    expect(market).toHaveBeenLastCalledWith({ universe: 'NIFTY_50', asOf: '2025-01-01' }, expect.anything());
    await waitFor(() => expect(screen.getByTestId('movers-session-date').textContent).toBe('01 Jan 2025'));
    expect((screen.getByTestId('movers-next-session') as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId('movers-next-session'));
    await waitFor(() => expect(market).toHaveBeenCalledTimes(3));
    expect(market.mock.calls[2][0]).toEqual({ universe: 'NIFTY_50', asOf: '2025-01-02' });
    await waitFor(() => expect(screen.getByTestId('movers-session-date').textContent).toBe('02 Jan 2025'));
  });

  it('exports the visible movers with real snapshot metadata and cleans the blob URL', async () => {
    const create = vi.fn((_blob: Blob) => 'blob:movers');
    const revoke = vi.fn();
    const OriginalURL = URL;
    class DownloadURL extends OriginalURL { static createObjectURL = create; static revokeObjectURL = revoke; }
    vi.stubGlobal('URL', DownloadURL);
    let downloaded = '';
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloaded = this.download; });

    renderScreen();
    openMovers();
    await screen.findByTestId('movers-gainers');
    fireEvent.click(screen.getByTestId('movers-export'));

    expect(create).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(downloaded).toBe('stragy-movers-2025-01-02.csv');
    expect(revoke).toHaveBeenCalledWith('blob:movers');
    const text = await (create.mock.calls[0][0] as Blob).text();
    expect(text).toContain('"As of","02 Jan 2025"');
    expect(text).toContain('"Universe","NIFTY_50"');
    expect(text).toContain('"Mode","Demo (modeled — not observed prices)"');
    expect(text).toContain('"Coverage","50/50"');
    expect(text).toContain('"Rows per table","10"');
    expect(text).toContain('"Top gainers"');
    expect(text).toContain('"GAINCO"');
    expect(text).toContain('"Top losers"');
    expect(text).toContain('"LOSECO"');
    expect(text).toContain('"Volume shockers"');
    expect(text).toContain('"VOLCO"');
  });

  it('labels real observed snapshots and historical sessions, never demo', async () => {
    market.mockResolvedValueOnce(snapshot({
      mode: 'real',
      sourceCoverage: { YAHOO_PUBLIC_CHART: 50 },
      movers: movers({ isHistorical: true }),
    }));
    renderScreen();
    openMovers();
    await screen.findByTestId('movers-gainers');

    expect(screen.getByTestId('movers-mode').textContent).toContain('Observed OHLCV');
    expect(screen.getByTestId('movers-mode').textContent).not.toContain('Demo');
    expect(screen.getByTestId('movers-historical').textContent).toContain('Historical');
    expect(screen.getByTestId('movers-note').textContent).toContain('YAHOO_PUBLIC_CHART (50)');
  });

  it('sorts the sector heatmap by average change and shows breadth counts', async () => {
    renderScreen();
    openMovers();
    await screen.findByTestId('movers-sectors');
    const rows = screen.getAllByTestId('movers-sector-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('IT');
    expect(rows[1].textContent).toContain('Bank');
    expect(screen.getByTestId('movers-breadth').textContent).toContain('30');
    expect(screen.getByTestId('movers-breadth').textContent).toContain('15');
    expect(screen.getByTestId('breadth-advances').textContent).toContain('30');
    expect(screen.getByTestId('breadth-declines').textContent).toContain('15');
    expect(screen.getByTestId('breadth-unchanged').textContent).toContain('5');
    expect(screen.getByTestId('breadth-ad-ratio').textContent).toContain('2.00');
    expect(screen.getByTestId('breadth-net').textContent).toContain('+15');
  });

  it('shows an honest empty state instead of zeros when coverage is zero', async () => {
    market.mockResolvedValueOnce(snapshot({
      coverage: { requested: 50, succeeded: 0, unavailable: 50 },
      sourceCoverage: {},
      movers: movers({
        topGainers: [], topLosers: [], volumeShockers: [], nearFiftyTwoWeekHigh: [], nearFiftyTwoWeekLow: [],
        marketBreadth: { advances: 0, declines: 0, unchanged: 0, advanceDeclineRatio: 0, bullishPercent: 0 },
        sectorHeatmap: [],
      }),
    }));
    renderScreen();
    openMovers();

    expect(await screen.findByTestId('movers-empty')).toBeTruthy();
    expect(screen.getByText(/no evaluated price coverage/i)).toBeTruthy();
    expect(screen.queryByTestId('movers-gainers')).toBeNull();
    expect(screen.queryByTestId('movers-breadth')).toBeNull();
    expect(screen.getByTestId('movers-coverage').textContent).toContain('0/50');
  });

  it('shows a snapshot error with a working retry', async () => {
    market.mockRejectedValueOnce(new Error('HTTP 504'));
    renderScreen();
    openMovers();

    const alert = await screen.findByTestId('movers-error');
    expect(alert.textContent).toContain('HTTP 504');
    fireEvent.click(within(alert).getByRole('button', { name: /retry/i }));
    await waitFor(() => expect(market).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('movers-gainers')).toBeTruthy();
  });
});
