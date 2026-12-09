// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ResultsDashboard } from '../../components/results/ResultsDashboard';
import { runBacktest } from '../../server/backtest/engine';
import { bars, strategy } from '../fixtures/research';

const prices = bars(Array.from({ length: 10 }, (_, i) => [100+i,102+i,99+i,101+i] as [number,number,number,number]));
const run = (opts = {}) => runBacktest(strategy(), prices, { seed: 91, simulations: 7, ...opts });

function open(result: ReturnType<typeof run>) {
  render(<ResultsDashboard result={result} initialTab="trades" isLoading={false} onReRun={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Robustness & Monte Carlo' }));
  return within(screen.getByRole('region', { name: 'Backtest diagnostics' }));
}
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(cleanup);

describe('reading completed backtest diagnostics from Results', () => {
  it('reports the real run size and keeps Monte Carlo assumptions on the correct panel', () => {
    const ui = open(run());
    expect(ui.getByText(/7 simulated paths across 9 return intervals; seed 91/)).toBeTruthy();
    expect(ui.queryByText(/500/)).toBeNull();
    fireEvent.click(ui.getByRole('button', { name: 'Train/test holdout' }));
    expect(ui.getByRole('table', { name: 'Chronological holdout comparison' })).toBeTruthy();
    expect(ui.getByText(/Not classified/)).toBeTruthy();
    expect(ui.queryByText(/simulated paths/)).toBeNull();
    expect(ui.getAllByText('N/A').length).toBeGreaterThan(0);
    expect(ui.queryByText('%')).toBeNull();
  });

  it('uses real sensitivity units and separates missing measurements from negative outcomes', () => {
    const s = strategy();
    s.risk.stopLoss = { type: 'points', value: 20 };
    const result = runBacktest(s, prices, { seed: 91, simulations: 7 });
    // Include the same failed-cell shape the engine returns on an invalid parameter combination.
    result.robustness.sensitivityHeatmap.matrix[0][0] = {
      ...result.robustness.sensitivityHeatmap.matrix[0][0], metricValue: null, reason: 'Sample setting unavailable',
    };
    const ui = open(result);
    fireEvent.click(ui.getByRole('button', { name: 'Sensitivity grid' }));
    const grid = within(ui.getByRole('table', { name: 'Net return (%) by parameter setting' }));
    expect(grid.getByRole('columnheader', { name: 'Stop loss (points) / Slippage (bps)' })).toBeTruthy();
    expect(grid.getByRole('columnheader', { name: '2' })).toBeTruthy();
    expect(grid.getByRole('rowheader', { name: '20' })).toBeTruthy();
    expect(grid.queryByRole('columnheader', { name: '2%' })).toBeNull();
    expect(grid.getByRole('cell', { name: /N\/A.*Sample setting unavailable/ })).toBeTruthy();
  });

  it('does not invent units for older results that did not record the grid metric', () => {
    const result = run(); delete result.robustness.sensitivityHeatmap.metric;
    const ui = open(result);
    fireEvent.click(ui.getByRole('button', { name: 'Sensitivity grid' }));
    const grid = within(ui.getByRole('table', { name: 'Metric not recorded by parameter setting' }));
    expect(grid.queryAllByRole('cell', { name: /%/ })).toHaveLength(0);
  });

  it('does not show a chart, placeholder zero metrics, or a classification for unavailable panels', () => {
    const s = strategy(); s.rules.entry[0].rightValue = 99;
    const result = runBacktest(s, prices.slice(0, 2));
    const ui = open(result);
    expect(ui.getByRole('status').textContent).toMatch(/No eligible trades/);
    expect(ui.queryByText('Median final equity')).toBeNull();
    fireEvent.click(ui.getByRole('button', { name: 'Train/test holdout' }));
    expect(ui.getByRole('status').textContent).toMatch(/window is too short/);
    expect(ui.queryByRole('table')).toBeNull();
    fireEvent.click(ui.getByRole('button', { name: 'Sensitivity grid' }));
    expect(ui.getByRole('table')).toBeTruthy();
    expect(ui.getAllByRole('cell', { name: '0.00%' }).length).toBeGreaterThan(0);
  });
});
