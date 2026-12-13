import React from 'react';
import { formatNumber, formatCurrency } from '../../client/format';
import type { BacktestMetrics } from '../../shared/strategy/types';

function signed(value: number, unit: string) {
  return (value > 0 ? '+' : '') + formatNumber(value, 2, unit);
}
function direction(value: number) {
  return value > 0 ? 'gain' : value < 0 ? 'loss' : 'flat';
}

export function MetricsGrid({ metrics: m }: { metrics: BacktestMetrics }) {
  const relative = m.totalReturnPercent - m.benchmarkReturnPercent;
  const flat = m.totalTrades - m.winningTrades - m.losingTrades;
  const deeper = [
    ['CAGR (annualized)', formatNumber(m.cagr, 2, '%'), 'Compounded annual growth over this test period.'],
    ['Sharpe ratio', formatNumber(m.sharpeRatio), 'Excess return relative to total volatility.'],
    ['Sortino ratio', formatNumber(m.sortinoRatio), 'Return relative to downside volatility.'],
    ['Calmar ratio', formatNumber(m.calmarRatio), 'Annual growth relative to maximum drawdown.'],
    ['Profit factor', formatNumber(m.profitFactor), 'Total winning net P&L divided by the size of net losses.'],
    ['Alpha vs instrument', formatNumber(m.alpha, 2, '%'), 'Beta: ' + formatNumber(m.beta)],
    ['Mean trade P&L', m.totalTrades ? formatCurrency(m.averageTradePnl) : 'N/A', 'For closed trades only.'],
    ['Mean holding time', m.totalTrades ? formatNumber(m.avgHoldingBars, 1, ' bars') : 'N/A', 'For closed trades only.'],
  ];
  return <section aria-label="Performance summary" className="run-metrics">
    <dl className="run-kpis">
      <div>
        <dt>Net return</dt>
        <dd data-direction={direction(m.totalReturnPercent)}>{signed(m.totalReturnPercent, '%')}</dd>
        <dd className="run-context">{formatCurrency(m.netPnl)} net P&amp;L</dd>
      </div>
      <div>
        <dt>Buy-and-hold</dt>
        <dd>{signed(m.benchmarkReturnPercent, '%')}</dd>
        <dd className="run-context">Strategy gap: {signed(relative, ' pp')}</dd>
      </div>
      <div>
        <dt>Max drawdown</dt>
        <dd>{formatNumber(m.maxDrawdownPercent, 2, '%')}</dd>
        <dd className="run-context">{formatCurrency(m.maxDrawdownAmount)} peak to trough</dd>
      </div>
      <div>
        <dt>Closed trades</dt>
        <dd>{m.totalTrades}</dd>
        <dd className="run-context">{m.totalTrades
          ? m.winningTrades + ' won · ' + m.losingTrades + ' lost' + (flat > 0 ? ' · ' + flat + ' flat' : '') + ' · ' + formatNumber(m.winRate, 1, '%') + ' win rate'
          : 'Win rate unavailable'}</dd>
      </div>
    </dl>
    <details>
      <summary>More performance metrics</summary>
      <dl className="run-more-metrics">
        {deeper.map(([label, value, description]) => <div key={label}>
          <dt>{label}</dt><dd>{value}</dd><dd className="run-context">{description}</dd>
        </div>)}
      </dl>
      <p>N/A means a metric was unavailable or undefined. The strategy gap is net return minus this instrument’s buy-and-hold return, in percentage points.</p>
    </details>
  </section>;
}
