import React from 'react';
import {
  Activity, ArrowRight, BarChart3, Calculator, CheckCircle2, Compass, Gauge, Layers,
  Search, TrendingDown, TrendingUp, TrendingUpDown, Zap,
} from 'lucide-react';
import { SCANNER_TABS, type VisitorScannerTab } from '../../client/visitorScanner';
import type { StockTrendData, MarketMoversData } from '../../shared/strategy/types';

const groups = [
  { name: 'Price screens', tabs: [
    ['movers', 'Gainers & Losers', TrendingUpDown],
    ['volume_52w', 'Volume', Zap],
    ['breadth_sectors', 'Breadth', BarChart3],
    ['trends', 'Regimes', Compass],
    ['strategy_matches', 'Matches', CheckCircle2],
  ] },
  { name: 'Model tools', tabs: [
    ['derivatives_oi', 'OI & PCR', Gauge],
    ['option_chain', 'Option Chain', Layers],
    ['volume_profile', 'VWAP', Activity],
    ['gtt_bracket', 'GTT', Calculator],
    ['basis_spreads', 'Spreads', TrendingUpDown],
  ] },
] as const;

export function ScannerViews({ current, matchesLabel, onSelect }: {
  current: VisitorScannerTab;
  matchesLabel: string;
  onSelect: (tab: VisitorScannerTab) => void;
}) {
  return <nav className="scan-views" aria-label="Scanner views">
    {groups.map(group => <div key={group.name} className="scan-view-group">
      <h2>{group.name}</h2>
      {group.tabs.map(([id, short, Icon]) => {
        const name = id === 'strategy_matches' ? SCANNER_TABS[id] + ' (' + matchesLabel + ')' : SCANNER_TABS[id];
        return <button type="button" key={id} aria-label={name} title={name}
          aria-pressed={current === id} onClick={() => onSelect(id)}>
          <Icon size={16} aria-hidden="true" />
          <span className="scan-view-full">{SCANNER_TABS[id]}</span>
          <span className="scan-view-short">{short}</span>
        </button>;
      })}
    </div>)}
  </nav>;
}

interface MoversProps {
  title: string;
  description: string;
  equities: boolean;
  session: string;
  movers: MarketMoversData | null;
  pending: boolean;
  evaluated: number;
  searchCount: number;
  search: (query: string) => void;
  jump: (section: 'gainers' | 'losers') => void;
  empty: (side: 'gainers' | 'losers') => string;
  launch: (symbolId: number, date?: string) => void;
}

function Ranking({ stocks, positive, empty, launch, jump }: {
  stocks: StockTrendData[];
  positive: boolean;
  empty: string;
  launch: MoversProps['launch'];
  jump: MoversProps['jump'];
}) {
  const side = positive ? 'gainers' : 'losers';
  const Direction = positive ? TrendingUp : TrendingDown;
  return <section className="scan-ranking" data-scanner-section={side} tabIndex={-1} aria-label={positive ? 'Top gainers' : 'Top losers'}>
    <header>
      <Direction size={18} aria-hidden="true" />
      <h3>{positive ? 'Top Gainers' : 'Top Losers'}</h3>
      <span>By % change</span>
      <button type="button" className="scan-rank-jump" onClick={() => jump(positive ? 'losers' : 'gainers')}>
        {positive ? 'Top losers' : 'Top gainers'} <ArrowRight size={14} aria-hidden="true" />
      </button>
    </header>
    {!stocks.length ? <p className="scan-no-rows">{empty}</p> :
      <ol>{stocks.map((stock, i) => (
        <li key={stock.id + ':' + stock.ticker + ':' + i}>
          <span className="scan-rank" aria-hidden="true">{String(i + 1).padStart(2, '0')}</span>
          <div className="scan-instrument">
            <div><strong>{stock.ticker}</strong>{stock.exchange && <span>{stock.exchange}</span>}</div>
            <p title={stock.name}>{stock.name}</p>
            <small>{stock.sector}{stock.sector && (stock.date || stock.formattedDate) ? ' · ' : ''}<time>{stock.date || stock.formattedDate}</time></small>
          </div>
          <div className="scan-quote">
            <span>₹{stock.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            <strong>{stock.changePercent > 0 ? '+' : ''}{stock.changePercent}%</strong>
          </div>
          <button type="button" onClick={() => launch(stock.id, stock.date)}
            aria-label={'Backtest ' + stock.ticker + (stock.date ? ' through ' + stock.date : '')}
            title={positive ? 'Backtest active strategy on this gainer' : 'Backtest active strategy on this dip candidate'}>
            Backtest <ArrowRight size={14} aria-hidden="true" />
          </button>
        </li>
      ))}</ol>}
  </section>;
}

export function MoversBoard({ title, description, equities, session, movers, pending, evaluated, searchCount, search, jump, empty, launch }: MoversProps) {
  const breadth = movers?.marketBreadth;
  const ranked = breadth ? breadth.advances + breadth.declines + breadth.unchanged : 0;
  const count = movers?.totalFilteredCount;
  return <div className="scan-board">
    <div className="scan-snapshot ink-surface">
      <div className="scan-universe">
        <span className={session.startsWith('Session:') && ranked > 0 ? 'scan-same-session' : undefined}>{session}</span>
        <h2>{title}</h2>
      </div>
      <p className="scan-caveat">{description.replace(/\.$/, '')}.{equities && count !== undefined && evaluated > count && ' Stock rankings exclude benchmark indices.'}</p>
      {breadth && ranked > 0 && <div className="scan-breadth">
        <div>
          <span>Market breadth</span>
          <span>{count ?? ranked} {equities ? 'stocks' : 'indices'} in rankings</span>
        </div>
        <div className="scan-bars" aria-hidden="true">
          <i style={{ flexGrow: breadth.advances }} />
          <i style={{ flexGrow: breadth.unchanged }} />
          <i style={{ flexGrow: breadth.declines }} />
        </div>
        <div className="scan-stats">
          <span><strong>{breadth.advances}</strong> advanced</span>
          <span><strong>{breadth.unchanged}</strong> flat</span>
          <span><strong>{breadth.declines}</strong> declined</span>
        </div>
      </div>}
    </div>
    {searchCount > 0 && <div className="scan-lookup">
      <form onSubmit={event => {
        event.preventDefault();
        const query = new FormData(event.currentTarget).get('term');
        if (typeof query === 'string' && query.trim()) search(query.trim());
      }}>
        <Search size={16} aria-hidden="true" />
        <input type="text" name="term" required maxLength={100} pattern=".*\S.*"
          aria-label="Find a stock or sector in this snapshot" placeholder={'Search ' + searchCount + ' symbols or sectors'} />
        <button type="submit">View trends <ArrowRight size={15} aria-hidden="true" /></button>
      </form>
      <span>Search this snapshot without reloading prices.</span>
    </div>}
    <div className="scan-rankings">
      <Ranking stocks={movers?.topGainers ?? []} positive empty={pending ? 'Checking gains…' : empty('gainers')} launch={launch} jump={jump} />
      <Ranking stocks={movers?.topLosers ?? []} positive={false} empty={pending ? 'Checking declines…' : empty('losers')} launch={launch} jump={jump} />
    </div>
  </div>;
}

export function TrendList({ stocks, launch }: { stocks: StockTrendData[]; launch: MoversProps['launch'] }) {
  return <ul className="scan-trends" aria-label="Technical regimes">
    {stocks.map(stock => (
      <li key={stock.id + ':' + stock.ticker}>
        <div className="scan-instrument">
          <div><strong>{stock.ticker}</strong>{stock.exchange && <span>{stock.exchange}</span>}</div>
          <p>{stock.name}</p>
          <small>{[stock.sector, stock.formattedDate || stock.date].filter(Boolean).join(' · ')}</small>
        </div>
        <div className="scan-quote">
          <span>₹{stock.ltp.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          <strong className={stock.changePercent < 0 ? 'ix-negative' : stock.changePercent > 0 ? 'ix-positive' : undefined}>
            {stock.changePercent > 0 ? '+' : ''}{stock.changePercent}%
          </strong>
        </div>
        <div className="scan-signals">
          <strong>{stock.trendLabel}</strong>
          <span>{stock.signalLabel}</span>
        </div>
        <dl>
          <div><dt>RSI (14)</dt><dd>{stock.rsi}</dd></div>
          <div><dt>20 EMA</dt><dd>₹{stock.ema20}</dd></div>
          <div><dt>50 SMA</dt><dd>₹{stock.sma50}</dd></div>
          <div><dt>Day high / low</dt><dd>{stock.high} / {stock.low}</dd></div>
        </dl>
        <button type="button" aria-label={'Backtest Active Strategy on ' + stock.ticker}
          onClick={() => launch(stock.id, stock.date)}>
          Backtest <ArrowRight size={14} aria-hidden="true" />
        </button>
      </li>
    ))}
  </ul>;
}
