import React, { useMemo } from 'react';
import type { EquityPoint, TradeRecord } from '../../shared/strategy/types';
import { formatCurrency } from '../../client/format';
import { SeriesPlot } from './SeriesPlot';

interface EquityChartsProps {
  equityCurve: EquityPoint[];
  benchmarkReturnPercent?: number;
  benchmarkLabel?: string;
  trades?: TradeRecord[];
  initialCapital?: number;
  layoutMode?: 'grid' | 'stacked';
  view?: 'equity' | 'drawdown';
  from?: number;
  selected?: string;
  onSelect?: (date: string) => void;
}

export const EquityCharts: React.FC<EquityChartsProps> = ({
  equityCurve, initialCapital, benchmarkLabel = 'Instrument buy-and-hold',
  layoutMode = 'stacked', view, selected, onSelect, from = 0,
}) => {
  const points = useMemo(() => (equityCurve ?? []).slice(from).map(point => ({
    date: point.date, primary: point.equity, reference: point.benchmarkEquity,
  })), [equityCurve, from]);
  const declines = useMemo(() => (equityCurve ?? []).slice(from).map(point => ({
    date: point.date, primary: -Math.abs(point.drawdownPercent),
  })), [equityCurve, from]);
  if (!points.length) return null;
  const capital = initialCapital ?? equityCurve[0].equity;
  const last = equityCurve[equityCurve.length - 1];
  const change = (end: number) => capital > 0 ? ((end >= capital ? '+' : '') + ((end / capital - 1) * 100).toFixed(1) + '%') : 'N/A';
  const maxDrawdown = Math.max(...equityCurve.map(p => Math.abs(p.drawdownPercent)));
  return <div className={'run-series run-series-' + layoutMode}>
    {view !== 'drawdown' && <>
      <div className="run-legend">
        <span className="ix-line">Strategy {change(last.equity)}</span>
        <span className="ix-line ix-reference">{benchmarkLabel} {change(last.benchmarkEquity)}</span>
      </div>
      <SeriesPlot points={points} title="Strategy equity" reference={benchmarkLabel} selected={selected} onSelect={onSelect} />
      <p className="run-plot-note">Full run: {formatCurrency(capital)} starting capital · {formatCurrency(last.equity)} final equity</p>
    </>}
    {view !== 'equity' && <>
      <div className="run-legend"><span className="ix-line ix-decline">Drawdown from prior peak</span>
        <span>Full-run maximum: {maxDrawdown === 0 ? '0.0' : '-' + maxDrawdown.toFixed(1)}%</span>
      </div>
      <SeriesPlot points={declines} title="Drawdown" selected={selected} onSelect={onSelect} drawdown />
    </>}
  </div>;
};
