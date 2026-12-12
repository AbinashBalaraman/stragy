// @vitest-environment jsdom
import React from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import App from '../../App';
import {requestBacktest} from '../../client/api';
import type {BacktestResponse} from '../../shared/strategy/types';

vi.mock('../../client/api', () => ({requestBacktest: vi.fn()}));
vi.mock('../../components/chat/AiCopilotDock', () => ({AiCopilotDock: () => null}));
vi.mock('../../components/strategy/StrategyBuilder', () => ({StrategyBuilder: () => null}));
vi.mock('../../components/scanner/MarketScannerView', () => ({
  MarketScannerView: ({onSelectStockAndBacktest}: {onSelectStockAndBacktest: (id:number, date:string)=>void}) =>
    <>
      <button onClick={() => onSelectStockAndBacktest(1, '2025-04-01')}>Launch A</button>
      <button onClick={() => onSelectStockAndBacktest(2, '2025-04-02')}>Launch B</button>
      <button onClick={() => onSelectStockAndBacktest(2, '')}>Missing date</button>
    </>
}));
vi.mock('../../components/results/ResultsDashboard', () => ({
  ResultsDashboard: ({result, onReRun}: {result: BacktestResponse | null, onReRun: ()=>void}) =>
    result ? <><span>Evidence {result.backtestId}</span><button onClick={onReRun}>Re-Simulate</button></> : <span>Run Backtest Now</span>
}));

const run = vi.mocked(requestBacktest);
function succeed(id: string) {
  run.mockImplementationOnce(async (strategy, _, options) => ({
    strategy, backtestId: id, bars: [{date: options?.asOf}], metrics: {initialCapital: 10000},
    symbol: {id: strategy.universe.symbolId, ticker: strategy.universe.symbolId === 1 ? 'AAA' : 'BBB'}
  } as BacktestResponse));
}
function click(name: string) { fireEvent.click(screen.getByRole('button', {name})); }
function openScanner() {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({symbols: ['AAA', 'BBB'].map((ticker,i) => ({id:i+1,ticker,name:ticker,exchange:'NSE',sector:'Test',currentPrice:1,changePercent:0})), mode:'demo'})));
  render(<App/>);
  click('Market scanner');
}
afterEach(() => {cleanup();  vi.unstubAllGlobals(); run.mockReset();});

it('requires a click to retry the first failed scanner request with the exact cutoff', async () => {
  run.mockRejectedValueOnce(new Error('Daily data unavailable'));
  openScanner();
  click('Launch B');
  expect((await screen.findByRole('alert')).textContent).toContain('Daily data unavailable');
  expect(screen.queryByText('Run Backtest Now')).toBeNull();
  expect(run).toHaveBeenCalledTimes(1);
  succeed('second');
  click('Retry scanner backtest through 2025-04-02');
  await screen.findByText('Evidence second');
  expect(run.mock.calls[1][0]).toEqual(run.mock.calls[0][0]);
  expect(run.mock.calls[1][2]).toEqual({asOf:'2025-04-02',end:'2025-04-02'});
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['rerun','scanner'])('labels previous evidence after a failed %s until success', async source => {
  succeed('first');
  openScanner();
  click('Launch A');
  await screen.findByText('Evidence first');
  run.mockRejectedValueOnce(new Error('HTTP 503'));
  if (source === 'scanner') {click('Market scanner'); click('Launch B');}
  else click('Re-Simulate');
  expect((await screen.findByRole('alert')).textContent).toContain('previous successful run for AAA through 2025-04-01');
  expect(screen.getByText('Evidence first')).toBeTruthy();
  expect(run).toHaveBeenCalledTimes(2);
  succeed('next');
  click(source === 'scanner' ? 'Retry scanner backtest through 2025-04-02' : 'Re-Simulate');
  await screen.findByText('Evidence next');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(run.mock.calls[2][2]).toEqual(run.mock.calls[1][2]);
});

it('keeps the scanner open when its cutoff is absent', async () => {
  openScanner();
  click('Missing date');
  expect((await screen.findByRole('alert')).textContent).toContain('Data cutoff unavailable');
  expect(screen.getByText('Launch B')).toBeTruthy();
  expect(run).not.toHaveBeenCalled();
});
