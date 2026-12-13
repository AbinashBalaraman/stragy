import React, { useMemo, useState } from 'react';
import type { OHLCVBar, TradeRecord, IndicatorConfig, SymbolMeta } from '../../shared/strategy/types';
import { getIndicatorLabel } from '../../shared/strategy/renderPlainLanguage';
import { formatCurrency } from '../../client/format';
import { SeriesPlot, type PlotPoint } from './SeriesPlot';

interface PriceChartProps {
  bars?: OHLCVBar[];
  trades?: TradeRecord[];
  indicators?: IndicatorConfig[];
  indicatorsData?: Record<string, (number | null)[]>;
  symbol?: SymbolMeta;
  ticker?: string;
  from?: number;
  selected?: string;
  onSelect?: (date: string) => void;
}

export const PriceChart: React.FC<PriceChartProps> = ({
  bars = [], trades = [], indicators = [], indicatorsData = {}, symbol, ticker, from = 0, selected, onSelect,
}) => {
  const [overlay, setOverlay] = useState('');
  const [showFills, setShowFills] = useState(true);
  // Respect the units. RSI, volume and oscillator series do not belong on this axis.
  const choices = indicators.flatMap(ind => {
    if (ind.type === 'BBANDS') return ['_upper', '_middle', '_lower'].map(suffix => ind.id + suffix);
    return ['SMA', 'EMA', 'SUPERTREND', 'HIGHEST', 'LOWEST'].includes(ind.type) ? [ind.id] : [];
  }).filter(name => Array.isArray(indicatorsData[name]) && indicatorsData[name].some(value => value !== null));
  const active = choices.includes(overlay) ? overlay : '';
  const points = useMemo(() => {
    const buy = new Map(trades.map(t => [t.entryDate, t.entryPrice]));
    const sell = new Map(trades.map(t => [t.exitDate, t.exitPrice]));
    return bars.slice(from).map((bar, index): PlotPoint => ({
      date: bar.date, primary: bar.close,
      reference: active ? indicatorsData[active][from + index] : undefined,
      entry: buy.get(bar.date), exit: sell.get(bar.date),
    }));
  }, [bars, trades, from, indicatorsData, active]);
  if (!points.length) return <p>No price action bars available to display.</p>;
  const markCount = points.reduce((count, point) =>
    count + Number(point.entry != null) + Number(point.exit != null), 0);
  const overlayName = active ? getIndicatorLabel(active, indicators) : undefined;
  return <div className="run-series">
    <div className="run-legend">
      <span className="ix-line">{[symbol?.ticker || ticker, 'close'].filter(Boolean).join(' ')}</span>
      {trades.length > 0 && <label>
        <input type="checkbox" checked={showFills} onChange={event => setShowFills(event.target.checked)} />
        <span className="ix-entry">Entries</span> &amp; <span className="ix-exit">exits</span>
      </label>}
      {!!choices.length && <select aria-label="Show price indicator" value={active} onChange={event => setOverlay(event.target.value)}>
        <option value="">No overlay</option>
        {choices.map(id => <option value={id} key={id}>{getIndicatorLabel(id, indicators)} · {id}</option>)}
      </select>}
    </div>
    <SeriesPlot points={points} title="Close price" selected={selected} onSelect={onSelect}
      reference={overlayName} showFills={showFills && trades.length > 0} />
    <p className="run-plot-note">
      {active && <span className="ix-line ix-reference">{overlayName} on {selected}: {formatCurrency(points.find(row => row.date === selected)?.reference)}. </span>}
      {!trades.length ? 'No closed trades for this run.' :
        !showFills ? 'Entry and exit markers hidden.' :
        markCount ? markCount + ' fills in view, from closed trades only.' : 'No fills from closed trades in this window.'}
    </p>
  </div>;
};
