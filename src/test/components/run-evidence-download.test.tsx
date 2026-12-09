// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ResultsDashboard } from '../../components/results/ResultsDashboard';
import { runBacktest } from '../../server/backtest/engine';
import { strategy, bars } from '../fixtures/research';

function sample(fee = 8) {
  const s = strategy(); s.costs.brokerageFlat = fee;
  return runBacktest(s, bars([[100,101,99,100],[100,103,98,102],[101,103,99,100]]), { initialCapital: 10000 });
}
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('completed-result evidence and trade journal', () => {
  it('exports the selected run into local files and releases both object URLs', () => {
    vi.useFakeTimers();
    const r = sample(); const blobs: Blob[] = [], downloads: string[] = [];
    const url = vi.fn((b: Blob) => { blobs.push(b as Blob); return 'blob:local-' + blobs.length; });
    const revoke = vi.fn();
    vi.stubGlobal('URL', class extends URL { static createObjectURL = url; static revokeObjectURL = revoke; });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download); });
    render(<ResultsDashboard result={r} initialTab="trades" isLoading={false} onReRun={() => { throw Error('Export must not run a backtest'); }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download run JSON' }));
    fireEvent.click(screen.getByRole('button', { name: 'Download trades CSV' }));
    expect(downloads).toEqual(['stragy-' + r.backtestId + '.json','stragy-' + r.backtestId + '.csv']);
    expect(blobs.map(b => b.type)).toEqual(['application/json','text/csv;charset=utf-8']);
    vi.advanceTimersByTime(1100); expect(revoke).toHaveBeenCalledTimes(2); expect(url).toHaveBeenCalledTimes(2);
  });
  it('uses net return after fees for the row percentage and does not count a break-even trade as a loss', () => {
    const { rerender } = render(<ResultsDashboard result={sample()} initialTab="trades" isLoading={false} onReRun={() => {}} />);
    const row = screen.getByText('T1').closest('tr')!;
    expect(within(row).getByText('-0.60%')).toBeTruthy();
    expect(within(row).queryByText('1.00%')).toBeNull();
    rerender(<ResultsDashboard result={sample(5)} initialTab="trades" isLoading={false} onReRun={() => {}} />);
    expect(screen.getByRole('button', { name: 'Losses (0)' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Flat (1)' }));
    expect(within(screen.getByText('T1').closest('tr')!).getByText('0.00%')).toBeTruthy();
  });
  it('visibly refuses a bad run instead of downloading it or modifying it', () => {
    const r = sample(); r.metrics.netPnl = 123;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ResultsDashboard result={r} initialTab="trades" isLoading={false} onReRun={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download run JSON' }));
    expect(screen.getByRole('alert').textContent).toMatch(/Could not export this run/);
    expect(click).not.toHaveBeenCalled(); expect(r.metrics.netPnl).toBe(123);
  });
});
