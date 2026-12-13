// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { visitorAnalytics, type VisitorAnalyticsRequest, type VisitorAnalyticsSelection } from '../../client/visitorAnalytics';
import { ResultsDashboard } from '../../components/results/ResultsDashboard';
import { runBacktest } from '../../server/backtest/engine';
import type { TradeRecord } from '../../shared/strategy/types';
import { bars, strategy } from '../fixtures/research';

const prices = bars(Array.from({ length: 10 }, (_, i) => [100 + i, 102 + i, 99 + i, 101 + i] as [number, number, number, number]));
function trade(id: string, netPnl: number): TradeRecord {
  return {
    id, netPnl, pnl: netPnl, pnlPercent: netPnl, costs: 0, direction: 'LONG', quantity: 1,
    entryDate: '2025-01-02', exitDate: '2025-01-03', entryTimestamp: 0, exitTimestamp: 86400,
    entryPrice: 100, exitPrice: 100 + netPnl, exitReason: 'RULE_EXIT', holdingDays: 1,
  };
}
const result = {
  ...runBacktest(strategy(), prices, { seed: 91, simulations: 7 }), backtestId: 'run-one',
  trades: [...Array.from({ length: 12 }, (_, i) => trade('WIN_' + (i + 1), i + 1)), trade('LOSS_1', -3), trade('FLAT_1', 0)],
};
function request(text: string, requestId = 1, runId = result.backtestId): VisitorAnalyticsRequest {
  const action = visitorAnalytics(text);
  if (!action || !('selection' in action)) throw new Error('Missing analytics selection: ' + text);
  return { runId, requestId, selection: action.selection };
}
const panel = () => within(screen.getByRole('region', { name: 'Backtest results panel' }));
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('visitor analytics grammar', () => {
  it.each<[string, VisitorAnalyticsSelection]>([
    ['Show trades', { tab: 'trades' }],
    ['Show profitable closed trades', { tab: 'trades', filter: 'WINS' }],
    ['Filter trades to losses', { tab: 'trades', filter: 'LOSSES' }],
    ['Show winning trades', { tab: 'trades', filter: 'WINS' }],
    ['Please show me losing trades', { tab: 'trades', filter: 'LOSSES' }],
    ['Open all trades', { tab: 'trades', filter: 'ALL' }],
    ['Could you show flat trades?', { tab: 'trades', filter: 'FLAT' }],
    ['Show my break-even trades', { tab: 'trades', filter: 'FLAT' }],
    ['Show trade log page 2', { tab: 'trades', page: 2 }],
    ['Show losing trades on page 2', { tab: 'trades', filter: 'LOSSES', page: 2 }],
    ['Open the trade log filtered to winning in results', { tab: 'trades', filter: 'WINS' }],
    ['Filter the trade log to flat trades', { tab: 'trades', filter: 'FLAT' }],
    ['Open trade log in analytics', { tab: 'trades' }],
    ['Open the NSE Cost Waterfall', { tab: 'costs' }],
    ['View cost breakdown', { tab: 'costs' }],
    ['Show fee explanations', { tab: 'costs', details: 'show' }],
    ['Hide fee explanations', { tab: 'costs', details: 'hide' }],
    ['Open the sensitivity grid', { tab: 'robustness', panel: 'sensitivityHeatmap' }],
    ['Show train/test holdout', { tab: 'robustness', panel: 'trainTestSplit' }],
    ['Go to Monte Carlo diagnostics', { tab: 'robustness', panel: 'monteCarlo' }],
    ['Open robustness', { tab: 'robustness' }],
    ['View comparison matrix', { tab: 'compare' }],
    ['Show overview & charts', { tab: 'overview' }],
  ])('selects only the intended completed-run view: %s', (text, selection) => {
    expect(visitorAnalytics(text)).toEqual({ selection });
  });

  it.each([
    'Show trade log page 0', 'Show trade log page -1', 'Show trade log page 99999999',
    'Show next trade log page', 'Show previous page', 'Show page 2', 'Show trade log?',
    'Open sensitivity grid and rerun', 'Show winning trades; download csv',
    'Show winning trades\nand save', 'Do not show flat trades', 'No, open cost waterfall',
    'Toggle fee explanations', 'Filter the trade log to winning and losing trades',
  ])('does not execute guesses, compounds, bare questions or negation: %s', text => {
    expect(visitorAnalytics(text)).toEqual({ clarify: expect.any(String) });
  });

  it.each([
    'Open costs in Builder', 'Set costs to ₹10', 'Disable Indian fees', 'Run Monte Carlo again', 'Compute fees for 10 shares',
    'Download the trade log', 'Run this backtest again', 'Find stocks with high volume', 'Trade TCS', 'What is train/test holdout?',
  ])('leaves other commands unchanged: %s', text => {
    expect(visitorAnalytics(text)).toBeNull();
  });
});

describe('completed-run results controls from visitor chat', () => {
  it('matches manual controls, navigates to a validated page, retains ability to browse manually, and never reruns', () => {
    const run = vi.fn();
    const { rerender } = render(<ResultsDashboard result={result} isLoading={false} onReRun={run}
      visitorSelection={request('Show winning trades on page 2')}/>);
    expect(panel().getByRole('button', { name: 'Wins (12)' })).toHaveAttribute('aria-pressed', 'true');
    expect(panel().getByText('Page 2 of 2')).toBeTruthy();
    expect(panel().getByText('WIN_11')).toBeTruthy();
    expect(panel().queryByText('LOSS_1')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Backtest results panel' }));
    fireEvent.click(panel().getByRole('button', { name: 'Previous' }));
    expect(panel().getByText('Page 1 of 2')).toBeTruthy();
    expect(panel().getByText('WIN_1')).toBeTruthy();
    fireEvent.click(panel().getByRole('button', { name: 'Losses (1)' }));
    expect(panel().getByText('LOSS_1')).toBeTruthy();
    expect(panel().queryByText('WIN_1')).toBeNull();
    rerender(<ResultsDashboard result={result} isLoading={false} onReRun={run}
      visitorSelection={request('Show flat trades', 2)}/>);
    expect(panel().getByText('FLAT_1')).toBeTruthy();
    expect(panel().getByRole('button', { name: 'Flat (1)' })).toHaveAttribute('aria-pressed', 'true');
    expect(run).not.toHaveBeenCalled();
  });

  it('reports a missing numbered page without silently relabelling a different page', () => {
    render(<ResultsDashboard result={result} isLoading={false} onReRun={vi.fn()}
      visitorSelection={request('Show losing trades on page 3')}/>);
    expect(panel().getByRole('status')).toHaveTextContent('Page 3 is not available for this filter. Showing page 1 of 1.');
    expect(panel().getByText('LOSS_1')).toBeTruthy();
    fireEvent.click(panel().getByRole('button', { name: 'All (14)' }));
    expect(panel().queryByRole('status')).toBeNull();
    expect(panel().getByText('Page 1 of 2')).toBeTruthy();
  });

  it('opens diagnostic sub-panels without fabricating unavailable results or changing the run', () => {
    const run = vi.fn();
    const { rerender } = render(<ResultsDashboard result={result} isLoading={false} onReRun={run}
      visitorSelection={request('Show train/test holdout')}/>);
    expect(panel().getByRole('button', { name: 'Train/test holdout' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(panel().getByRole('button', { name: 'Monte Carlo' }));
    expect(panel().getByText(/7 simulated paths/)).toBeTruthy();
    rerender(<ResultsDashboard result={result} isLoading={false} onReRun={run}
      visitorSelection={request('Open sensitivity heatmap', 2)}/>);
    expect(panel().getByRole('table', { name: /by parameter setting/ })).toBeTruthy();
    expect(run).not.toHaveBeenCalled();
  });

  it('reveals and hides explanations without changing the fee schedule or charges', () => {
    const { rerender } = render(<ResultsDashboard result={result} isLoading={false} onReRun={vi.fn()}
      visitorSelection={request('Show fee explanations')}/>);
    const text = 'Already included in execution prices and gross P&L. Not an additional cash debit.';
    expect(panel().getByRole('button', { name: 'Hide fee explanations' })).toHaveAttribute('aria-expanded', 'true');
    expect(panel().getByText(text)).toBeTruthy();
    const charge = panel().getByText('Cash-Debited Fees').parentElement?.textContent;
    rerender(<ResultsDashboard result={result} isLoading={false} onReRun={vi.fn()}
      visitorSelection={request('Hide fee explanations', 2)}/>);
    expect(panel().getByRole('button', { name: 'Show fee explanations' })).toHaveAttribute('aria-expanded', 'false');
    expect(panel().queryByText(text)).toBeNull();
    expect(panel().getByText('Cash-Debited Fees').parentElement?.textContent).toBe(charge);
    fireEvent.click(panel().getByRole('button', { name: 'Show fee explanations' }));
    expect(panel().getByText(text)).toBeTruthy();
  });

  it('refuses wrong result IDs and in-flight results; old filters do not transfer to newer runs', () => {
    const action = request('Show winning trades');
    const { rerender } = render(<ResultsDashboard result={result} initialTab="trades" isLoading={true} onReRun={vi.fn()}
      visitorSelection={action}/>);
    expect(panel().getByRole('button', { name: 'All (14)' })).toHaveAttribute('aria-pressed', 'true');
    rerender(<ResultsDashboard result={result} initialTab="trades" isLoading={false} onReRun={vi.fn()}
      visitorSelection={action}/>);
    expect(panel().getByRole('button', { name: 'Wins (12)' })).toHaveAttribute('aria-pressed', 'true');
    rerender(<ResultsDashboard result={{ ...result, backtestId: 'run-two' }} initialTab="trades" isLoading={false} onReRun={vi.fn()}
      visitorSelection={action}/>);
    expect(panel().getByRole('button', { name: 'All (14)' })).toHaveAttribute('aria-pressed', 'true');
  });
});
