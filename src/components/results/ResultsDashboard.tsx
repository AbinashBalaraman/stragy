import React, { useEffect, useRef, useState } from 'react';
import type { VisitorComparisonRequest,VisitorComparisonDisplayState } from '../../client/visitorComparison';
import type { VisitorAnalyticsRequest } from '../../client/visitorAnalytics';
import { BacktestResponse, StrategyAST } from '../../shared/strategy/types';
import { consolidateComparisonRuns } from '../../client/comparisonCompatibility';
import { MetricsGrid } from './MetricsGrid';
import { RunExplorer } from './RunExplorer';
import { RunEvidence } from './RunEvidence';
import { RunProvenance } from './RunProvenance';
import { RobustnessView } from './RobustnessView';
import { IndianCostWaterfall } from './IndianCostWaterfall';
import { TradeLogTable } from './TradeLogTable';
import { StrategyComparisonView } from './StrategyComparisonView';
import { Activity, ShieldCheck, Receipt, List, RefreshCw, Scale, ArrowRight, Play, ChartNoAxesCombined, FileText } from 'lucide-react';

interface ResultsDashboardProps {
  draftName?: string;
  draftTicker?: string;
  onOpenBuilder?: () => void;
  result: BacktestResponse | null;
  comparisonResults?: BacktestResponse[];
  canRun?: boolean;
  onReRun: () => void;
  onApplyStrategy?: (strategy: StrategyAST) => void;
  onUpdateComparisonList?: (results: BacktestResponse[]) => void;
  onSelectActiveResult?: (result: BacktestResponse) => void;
  isLoading: boolean;
  initialTab?: 'overview' | 'compare' | 'robustness' | 'costs' | 'trades';
  comparisonRequest?: VisitorComparisonRequest;
  comparisonDisplay?: VisitorComparisonDisplayState;
  onComparisonDisplay?: (display:VisitorComparisonDisplayState)=>void;
  visitorSelection?: VisitorAnalyticsRequest | null;
}

export const ResultsDashboard: React.FC<ResultsDashboardProps> = (props) => {
  const request = !props.isLoading && props.visitorSelection?.runId === props.result?.backtestId
    ? props.visitorSelection : undefined;
  // Only a fresh request for this exact result resets the interactive controls.
  // An older request cannot select a panel, filter or page on a different run.
  return <Dashboard key={request ? request.runId + ':' + request.requestId : 'manual'} {...props} visitorSelection={request} />;
};

const Dashboard: React.FC<ResultsDashboardProps> = ({
  result, draftName, draftTicker, onOpenBuilder,
  comparisonResults = [],
  canRun = true,
  onReRun,
  onApplyStrategy,
  onUpdateComparisonList,
  onSelectActiveResult,
  isLoading,
  initialTab = 'overview',
  comparisonRequest,
  comparisonDisplay,
  onComparisonDisplay,
  visitorSelection
}) => {
  const selection = visitorSelection?.selection;
  const selectedPanel = useRef<HTMLDivElement>(null);
  const requestId = visitorSelection?.requestId;
  const [activeTab, setActiveTab] = useState(selection?.tab ?? initialTab);
  const [navigatedManually, setNavigatedManually] = useState(false);
  const panelSelection = navigatedManually ? undefined : selection;
  const chooseTab = (tab: ResultsDashboardProps['initialTab']) => {
    if (!tab) return;
    setNavigatedManually(true);
    setActiveTab(tab);
  };

  useEffect(() => {
    if (requestId === undefined) return;
    selectedPanel.current?.focus({ preventScroll: true });
    selectedPanel.current?.scrollIntoView?.({ block: 'start' });
  }, [requestId]);

  if (!result) {
    return <div className="insight-workspace run-empty">
      <div className="run-empty-card">
        <div className="ix-kicker">Backtest analytics</div>
        <h1>How did your strategy perform?</h1>
        <p>Run your draft to compare its net return with buying and holding the same stock over the same dates.</p>
        <div className="run-empty-draft">
          <span>Current draft{draftTicker ? ' · ' + draftTicker : ''}</span>
          <strong>{draftName || 'Strategy from the Builder'}</strong>
        </div>
        <div className="run-actions">
          <button type="button" className="ix-action ix-primary" disabled={isLoading || !canRun} onClick={onReRun}>
            <Play size={15} aria-hidden="true" /> Run Backtest Now
          </button>
          {onOpenBuilder && <button type="button" className="ix-action" onClick={onOpenBuilder}>
            Review draft <ArrowRight size={15} aria-hidden="true" />
          </button>}
        </div>
        {!canRun && <p role="status">Check your instrument in the Builder before running a test.</p>}
      </div>
      <section className="run-empty-guide ink-surface" aria-label="What the report includes">
        <div><ChartNoAxesCombined aria-hidden="true" /><h2>Daily performance</h2>
          <p>Inspect equity, price and drawdown one session at a time.</p></div>
        <div><ShieldCheck aria-hidden="true" /><h2>Rule checks</h2>
          <p>See how often your entry conditions agreed and which inputs were missing.</p></div>
        <div><FileText aria-hidden="true" /><h2>Trade records</h2>
          <p>Review fills, costs and closed trades. Download the result as JSON or the trade log as CSV.</p></div>
      </section>
    </div>;
  }

  const comparisonCount = consolidateComparisonRuns(result, comparisonResults).length;
  const sections = [
    ['overview', 'Overview & Charts', 'Overview', Activity],
    ['compare', 'Multi-Strategy Matrix (' + comparisonCount + ')', 'Matrix', Scale],
    ['robustness', 'Robustness & Monte Carlo', 'Robustness', ShieldCheck],
    ['costs', 'NSE Cost Waterfall', 'Cost', Receipt],
    ['trades', 'Trade Log (' + result.trades.length + ')', 'Trade log', List],
  ] as const;

  return (
    <div className="insight-workspace run-workspace">
      <header className="run-heading">
        <div>
          <span className="ix-kicker">Backtest report · {result.symbol.exchange} · {result.strategy.universe.timeframe}</span>
          <h1>{result.symbol.ticker} <span>{result.strategy.name}</span></h1>
          <p>{result.bars[0]?.date} to {result.bars.at(-1)?.date} · {result.bars.length} daily bars</p>
        </div>
        <div className="run-actions">
          <button type="button" className="ix-action" onClick={() => {
            chooseTab('compare');
            selectedPanel.current?.scrollIntoView?.({ block: 'start' });
          }}>
            <Scale size={16} aria-hidden="true" /> Compare Variations ({comparisonCount})
          </button>
          <button type="button" className="ix-action ix-primary" onClick={onReRun} disabled={isLoading}
            title="Run the displayed strategy again with this evaluation window and starting capital">
            <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} aria-hidden="true" /> Re-Simulate
          </button>
        </div>
      </header>
      <RunProvenance key={'source:' + result.backtestId} result={result} />
      <MetricsGrid key={'stats:' + result.backtestId} metrics={result.metrics} />
      <h2 className="sr-only">Report details</h2>
      <nav className="run-tabs" aria-label="Report sections">
        {sections.map(([tab, name, short, Icon]) =>
          <button type="button" key={tab} aria-label={name} title={name}
            aria-pressed={activeTab === tab} onClick={() => chooseTab(tab)}>
            <Icon size={16} aria-hidden="true" />
            <span className="run-tab-label">{name}</span>
            <span className="run-tab-short">{short}</span>
          </button>)}
      </nav>
      <div ref={selectedPanel} tabIndex={-1} className="run-panel" aria-label="Backtest results panel" role="region">
        {activeTab === 'overview' && <RunExplorer key={result.backtestId} result={result} onOpenBuilder={onOpenBuilder} />}

        {activeTab === 'compare' && (
          <StrategyComparisonView
            visitorSelection={comparisonRequest?.requestId===requestId && panelSelection?.tab==='compare' ? comparisonRequest : undefined}
            displayState={comparisonDisplay} onDisplayStateChange={onComparisonDisplay}
            activeResult={result}
            comparisonResults={comparisonResults}
            onSelectActiveResult={onSelectActiveResult}
            onUpdateComparisonList={onUpdateComparisonList}
            onApplyStrategy={onApplyStrategy}
            onRunBacktest={onReRun}
          />
        )}

        {activeTab === 'robustness' && (
          <RobustnessView
            result={result}
            onRunNewSimulation={onReRun}
            initialPanel={panelSelection?.tab === 'robustness' ? panelSelection.panel : undefined}
          />
        )}

        {activeTab === 'costs' && (
          <IndianCostWaterfall
            costs={result.costs}
            config={result.strategy.costs}
            netPnl={result.metrics.netPnl}
            tradesCount={result.metrics.totalTrades}
            tradeType={result.strategy.costs.tradeType}
            initialDetailsShown={panelSelection?.tab === 'costs' && panelSelection.details === 'show'}
          />
        )}

        {activeTab === 'trades' && (
          <TradeLogTable
            trades={result.trades}
            symbol={result.symbol}
            initialFilter={panelSelection?.tab === 'trades' ? panelSelection.filter : undefined}
            initialPage={panelSelection?.tab === 'trades' ? panelSelection.page : undefined}
          />
        )}
      </div>
      <RunEvidence key={'record:' + result.backtestId} result={result} />
    </div>
  );
};
