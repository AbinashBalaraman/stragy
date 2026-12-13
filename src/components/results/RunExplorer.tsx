import React, { useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { BacktestResponse } from '../../shared/strategy/types';
import { formatCurrency, formatNumber } from '../../client/format';
import { EntryChecks } from './EntryChecks';
import { EquityCharts } from './EquityCharts';
import { PriceChart } from './PriceChart';

const chartViews = [
  ['equity', 'Equity'],
  ['drawdown', 'Drawdown'],
  ['price', 'Price & fills'],
] as const;
type ChartView = typeof chartViews[number][0];

export function RunExplorer({ result, onOpenBuilder }: { result: BacktestResponse; onOpenBuilder?: () => void }) {
  const { bars, equityCurve, symbol, strategy, metrics } = result;
  const [view, setView] = useState<ChartView>('equity');
  const [size, setSize] = useState(0);
  const [index, setIndex] = useState(bars.length - 1);
  const slider = useRef<HTMLInputElement>(null);
  const start = size > 0 ? Math.max(0, bars.length - size) : 0;
  const bar = bars[index];
  const equity = equityCurve[index];
  const aligned = bar && equity && equity.date === bar.date;
  const selectDate = (date: string) => {
    const next = bars.findIndex(row => row.date === date);
    if (next >= start) setIndex(next);
  };
  const inspect = (next: number) => {
    if (next < start) setSize(0);
    setIndex(next);
    setView('price');
    slider.current?.focus({preventScroll:true});
    slider.current?.scrollIntoView?.({block:'center'});
  };
  if (!bar) return <p>No daily bars available for this run.</p>;
  return <div className="run-explorer">
    <section className="run-chart" aria-label="Daily chart inspector">
      <div className="run-chart-settings">
        <div role="group" aria-label="Choose chart">
          {chartViews.map(([id, label]) =>
            <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
        </div>
        {bars.length > 63 && <select aria-label="Chart window" value={size} onChange={event => {
          const next = Number(event.target.value);
          setSize(next);
          if (next && index < bars.length - next) setIndex(bars.length - 1);
        }}>
          <option value={0}>Full run</option>
          {bars.length > 252 && <option value={252}>Last 252 bars</option>}
          <option value={63}>Last 63 bars</option>
        </select>}
      </div>
      {size > 0 && <p className="run-plot-note">Zoomed from {bars[start].date}. Summary metrics still cover the full run.</p>}
      {view === 'price'
        ? <PriceChart bars={bars} trades={result.trades} indicators={strategy.indicators} indicatorsData={result.indicatorsData}
          symbol={symbol} selected={bar.date} from={start} onSelect={selectDate} />
        : <EquityCharts equityCurve={equityCurve} initialCapital={metrics.initialCapital} benchmarkLabel={symbol.ticker + ' buy-and-hold'}
          view={view} selected={bar.date} from={start} onSelect={selectDate} />}
      <div className="run-scrubber">
        <button type="button" aria-label="Previous bar" disabled={index <= start} onClick={() => setIndex(index - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
        <input type="range" ref={slider} aria-label="Inspect daily bar" aria-valuetext={bar.date}
          min={start} max={bars.length - 1} step={1} value={index} onChange={event => setIndex(Number(event.target.value))} />
        <button type="button" aria-label="Next bar" disabled={index >= bars.length - 1} onClick={() => setIndex(index + 1)}><ChevronRight size={16} aria-hidden="true" /></button>
        <time dateTime={bar.date}>{bar.date}</time>
      </div>
      <dl className="run-readout" aria-live="polite" aria-label={'Bar details for ' + bar.date}>
        {view === 'price' ? <>
          <div><dt>Open</dt><dd>{formatCurrency(bar.open)}</dd></div>
          <div><dt>High</dt><dd>{formatCurrency(bar.high)}</dd></div>
          <div><dt>Low</dt><dd>{formatCurrency(bar.low)}</dd></div>
          <div><dt>Close</dt><dd>{formatCurrency(bar.close)}</dd></div>
        </> : <>
          <div><dt>Strategy equity</dt><dd>{formatCurrency(aligned ? equity.equity : null)}</dd></div>
          <div><dt>Buy-and-hold</dt><dd>{formatCurrency(aligned ? equity.benchmarkEquity : null)}</dd></div>
          <div><dt>Drawdown</dt><dd>{formatNumber(aligned ? equity.drawdownPercent : null, 2, '%')}</dd></div>
          <div><dt>{symbol.ticker} close</dt><dd>{formatCurrency(bar.close)}</dd></div>
        </>}
      </dl>
    </section>
    <EntryChecks result={result} inspect={inspect} onOpenBuilder={onOpenBuilder} />
  </div>;
}
