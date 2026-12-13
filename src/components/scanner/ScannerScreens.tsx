import React, { useRef } from 'react';
import { ArrowRight, TrendingDown, TrendingUp, Zap } from 'lucide-react';
import type { MarketMoversData, StockTrendData } from '../../shared/strategy/types';

type Launch = (id: number, from?: string) => void;
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

function RangeRanking({ high, rows, pending, ranked, partial, launch }: {
  high: boolean;
  rows: StockTrendData[];
  pending: boolean;
  ranked: number;
  partial: boolean;
  launch: Launch;
}) {
  const name = high ? 'high' : 'low';
  const Icon = high ? TrendingUp : TrendingDown;
  const list = useRef<HTMLOListElement>(null);
  return <section className="scan-range" aria-label={'Near 52-week ' + name + 's'}
    tabIndex={-1} data-scanner-section={high ? 'highs' : 'lows'}>
    <header>
      <h3><Icon size={17} aria-hidden="true"/>Near 52-Week {high ? 'High' : 'Low'} (proxy)</h3>
      <p>Within 6% of the {high ? 'highest' : 'lowest'} price in up to 250 daily bars</p>
      {rows.length > 8 && <select aria-label={'Find a ticker near a 52-week ' + name}
        value="" onChange={event => {
          if (!event.target.value) return;
          const item = list.current?.children.item(Number(event.target.value)) as HTMLLIElement | null;
          item?.focus({ preventScroll:true });
          item?.scrollIntoView?.({ block:'center' });
        }}>
        <option value="">Jump to a symbol ({rows.length})</option>
        {rows.map((stock, index) => ({ stock, index }))
          .sort((a, b) => a.stock.ticker.localeCompare(b.stock.ticker))
          .map(({ stock, index }) => <option key={stock.id} value={index}>{stock.ticker} {stock.exchange}</option>)}
      </select>}
    </header>
    {!rows.length ? <p className="scan-no-rows">{pending ? 'Checking the available price range…' :
      !ranked ? 'Range unavailable: no ranked instruments.' :
      'None in this range among the ranked instruments.' + (partial ? ' Other instruments could not be evaluated.' : '')}</p> :
      <ol ref={list}>{rows.map(stock => (
        <li key={stock.id} tabIndex={-1}>
          <div className="scan-instrument">
            <div><strong>{stock.ticker}</strong>{stock.exchange && <span>{stock.exchange}</span>}</div>
            <small><time>{stock.date || stock.formattedDate}</time></small>
          </div>
          <div className="scan-distance">
            <strong>{money.format(stock.ltp)}</strong>
            <span>{high ? stock.distFrom52WHigh + '% below high' : stock.distFrom52WLow + '% above low'}</span>
            <span>Window {name}: {money.format(high ? stock.fiftyTwoWeekHigh : stock.fiftyTwoWeekLow)}</span>
          </div>
          <button type="button" aria-label={'Backtest ' + stock.ticker} title="Backtest"
            onClick={() => launch(stock.id, stock.date)}>Backtest <ArrowRight size={14} aria-hidden="true"/></button>
        </li>
      ))}</ol>}
  </section>;
}

export function VolumeRadar({ movers, pending, partial, ranked, launch, jump }: {
  movers: MarketMoversData | null;
  pending: boolean;
  partial: boolean;
  ranked: number;
  launch: Launch;
  jump: (section: 'volume' | 'highs' | 'lows') => void;
}) {
  const coverage = movers?.volumeCoverage;
  const volume = movers?.volumeShockers ?? [];
  const highs = movers?.nearFiftyTwoWeekHigh ?? [];
  const lows = movers?.nearFiftyTwoWeekLow ?? [];
  return <div className="scan-radar">
    <h2 className="sr-only">Volume and price ranges</h2>
    <nav aria-label="Jump to radar section">
      <button type="button" onClick={() => jump('volume')}>Volume{coverage?.compared ? ' (' + volume.length + ')' : ''}</button>
      <button type="button" onClick={() => jump('highs')}>Near highs{ranked ? ' (' + highs.length + ')' : ''}</button>
      <button type="button" onClick={() => jump('lows')}>Near lows{ranked ? ' (' + lows.length + ')' : ''}</button>
    </nav>
    <section data-scanner-section="volume" className="scan-volumes" tabIndex={-1} aria-label="Volume surges">
      <header>
        <h3><Zap size={17} aria-hidden="true"/>Volume surges</h3>
        <p>Above 1.20× the 20-session average</p>
        {coverage && movers && <>
          <p>{movers.asOfDate} · {coverage.compared} compared
            {coverage.older > 0 && ' · ' + coverage.older + ' older quote' + (coverage.older === 1 ? '' : 's') + ' excluded'}
            {coverage.missing > 0 && ' · ' + coverage.missing + ' without comparable volume'}</p>
          <p>Up to eight results. The average includes this session. Multiples are rounded to two decimals.</p>
        </>}
      </header>
      {!volume.length ? <p role="status" className="scan-no-rows">
        {pending ? 'Checking volume…' : !coverage?.compared ? 'Volume comparison unavailable for this session.' :
          'No volume surges among the instruments compared.' + (partial ? ' Other instruments could not be evaluated.' : '')}
      </p> : <ol>
        {volume.map(stock => (
          <li key={stock.id}>
            <div className="scan-instrument">
              <div><strong>{stock.ticker}</strong>{stock.exchange && <span>{stock.exchange}</span>}</div>
              <small>{stock.sector} · <time>{stock.date}</time></small>
            </div>
            <div className="scan-quote">
              <span>{money.format(stock.ltp)}</span>
              <strong className={stock.changePercent > 0 ? 'ix-positive' : stock.changePercent < 0 ? 'ix-negative' : ''}>
                {stock.changePercent > 0 ? '+' : ''}{stock.changePercent}%
              </strong>
            </div>
            <div className="scan-surge">
              <strong>{stock.volumeRatio.toFixed(2)}× average</strong>
              <span>Session volume: {stock.volume.toLocaleString('en-IN')}</span>
            </div>
            <button type="button" onClick={() => launch(stock.id, stock.date)}>
              Backtest {stock.ticker}<ArrowRight size={14} aria-hidden="true"/>
            </button>
          </li>
        ))}
      </ol>}
    </section>
    <div className="scan-ranges">
      <RangeRanking high rows={highs} pending={pending} ranked={ranked} partial={partial} launch={launch}/>
      <RangeRanking high={false} rows={lows} pending={pending} ranked={ranked} partial={partial} launch={launch}/>
    </div>
  </div>;
}

/** The average and movement counts come from the snapshot, not the full exchange. */
export function SectorHeatmap({ sectors, search }: {
  sectors: MarketMoversData['sectorHeatmap'];
  search?: (term: string) => void;
}) {
  const maxMove = sectors.reduce((max, sector) => Math.max(max, Math.abs(sector.avgChangePercent)), 0);
  return <section className="scan-sectors" data-scanner-section="sectors" aria-label="Sector heatmap">
    <header>
      <h3>Sector heatmap</h3>
      <p>Average change across ranked instruments in each sector. Darker shading means a larger move in this snapshot.</p>
    </header>
    <ol>
      {sectors.map(row => {
        const move = row.avgChangePercent;
        const tone = move > 0 ? '6,117,99' : move < 0 ? '177,50,70' : '85,98,116';
        const tint = maxMove ? .04 + .12 * Math.abs(move) / maxMove : .04;
        return <li key={row.sector}>
          <div className="scan-sector-name">
            <h4>{row.sector}</h4>
            <small>{row.count} {row.count === 1 ? 'instrument' : 'instruments'} · {row.advances} advancing · {row.declines} declining</small>
          </div>
          <strong className={move > 0 ? 'ix-positive' : move < 0 ? 'ix-negative' : ''}
            style={{ backgroundColor: 'rgba(' + tone + ',' + tint + ')' }}>{move > 0 ? '+' : ''}{move.toFixed(2)}%</strong>
          {search && <button type="button" className="scan-sector-link"
            onClick={() => search('sector:' + row.sector)} aria-label={'Search trends for ' + row.sector}>
            Trends <ArrowRight size={14} aria-hidden="true"/>
          </button>}
        </li>;
      })}
    </ol>
  </section>;
}
