import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  AreaChart,
  Area
} from 'recharts';
import { BacktestResponse, StrategyAST, type RiskControls } from '../../shared/strategy/types';
import { requestBacktest, type RunRequestOptions } from '../../client/api';
import { comparisonSeriesKey, consolidateComparisonRuns, partitionComparisonRuns, toggleComparisonVisibility } from '../../client/comparisonCompatibility';
import { comparisonDisplayDefaults, comparisonSortLabels, resolveVisitorComparison, sortVisitorComparisonRuns, type VisitorComparisonDisplayState, type VisitorComparisonRequest, type VisitorComparisonSortKey } from '../../client/visitorComparison';
import { batchTitles, observedBaseline, planGeneratedBatch, verifiedBatchResult, type BatchPlan, type ComparisonBatch } from '../../client/comparisonBatch';
import { repairStrategyAST } from '../../shared/strategy/schema';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import {
  Layers,
  TrendingUp,
  Award,
  ShieldCheck,
  Zap,
  Play,
  RefreshCw,
  Plus,
  Trash2,
  Check,
  ArrowUpRight,
  ChevronRight,
  Sliders,
  Sparkles,
  Info,
  Scale,
  DollarSign
} from 'lucide-react';

export interface StrategyComparisonViewProps {
  currentResult?: BacktestResponse;
  activeResult?: BacktestResponse;
  comparisonResults: BacktestResponse[];
  onApplyStrategy?: (strategy: StrategyAST) => void;
  onUpdateComparisonList?: (results: BacktestResponse[]) => void;
  onSelectActiveResult?: (result: BacktestResponse) => void;
  onRunBacktest?: () => void;
  visitorSelection?: VisitorComparisonRequest | null;
  displayState?: VisitorComparisonDisplayState | null;
  onDisplayStateChange?: (next: VisitorComparisonDisplayState) => void;
}

// The matrix admits a baseline plus up to 12 comparison runs. Allocate by run
// identity in loaded order, never by hashes or the table's current sort order.
const PALETTE = ['#087760', '#b34520', '#305daf', '#7d45a3', '#a02e75', '#106b88',
  '#825b0d', '#5539c1', '#b13246', '#28683a', '#6c4c3d', '#166482', '#5c606c'];
const lineDash = (index: number) => [undefined, '7 3', '2 3', '8 3 2 3'][index % 4];
const seriesLabel = (name: string, index: number) => {
  const letters = Array.from(name || 'Strategy');
  return '#' + (index + 1) + ' ' + (letters.length > 18 ? letters.slice(0, 17).join('') + '…' : name || 'Strategy');
};
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

function ComparisonReadout({ active, label, payload, drawdown }: {
  active?: boolean;
  label?: unknown;
  payload?: readonly { name?: unknown; value?: unknown; color?: string }[];
  drawdown?: boolean;
}) {
  if (!active || !payload?.length) return null;
  return <div className="matrix-readout" role="status">
    <strong>{String(label ?? '')}</strong>
    <dl>{payload.map(({ name, value, color }, index) => (
      <div key={index}>
        <dt><i aria-hidden="true" style={{ backgroundColor: color }}/><span>{String(name ?? '')}</span></dt>
        <dd>{typeof value !== 'number' || !Number.isFinite(value) ? 'N/A'
          : drawdown ? (value === 0 ? '0.00' : (-Math.abs(value)).toFixed(2)) + '%' : money.format(value)}</dd>
      </div>
    ))}</dl>
  </div>;
}

const fmtNum = (v?: number | null, decimals: number = 2): string => {
  if (v === undefined || v === null || isNaN(v)) return 'N/A';
  return v.toFixed(decimals);
};

const fmtPct = (v?: number | null, decimals: number = 1): string => {
  if (v === undefined || v === null || isNaN(v)) return 'N/A';
  return `${v.toFixed(decimals)}%`;
};

const signedReturn = (value: number | null | undefined) =>
  (typeof value==='number' && Number.isFinite(value) && value>0 ? '+' : '') + fmtPct(value);

const fmtInr = (v?: number | null): string => {
  if (v === undefined || v === null || isNaN(v)) return 'N/A';
  return Math.round(v).toLocaleString('en-IN');
};

type RiskSetting = RiskControls['stopLoss'] | RiskControls['takeProfit'] | RiskControls['trailingStop'] | undefined;
function formatRiskSetting(setting: RiskSetting): string {
  if (setting === null) return 'Off';
  if (!setting || !Number.isFinite(setting.value)) return 'Not recorded';
  const value = String(setting.value);
  switch (setting.type) {
    case 'percent': return value + '%';
    case 'points': return value + (setting.value === 1 ? ' point' : ' points');
    case 'rr': return value + 'R';
    case 'atr': return value + '×ATR' + (typeof setting.atrPeriod === 'number' && Number.isSafeInteger(setting.atrPeriod) && setting.atrPeriod > 0
      ? '(' + setting.atrPeriod + ')' : ' (period not recorded)');
    default: return 'Not recorded';
  }
}

// A displayed zero on an untraded run is not evidence of superior risk.
function leaders(runs: BacktestResponse[], metric: 'sharpeRatio' | 'totalReturnPercent' | 'maxDrawdownPercent') {
  const measured = runs.filter(run => Number.isFinite(run.metrics[metric]));
  if (measured.length < 2) return [];
  const values = measured.map(run => run.metrics[metric]!);
  const best = metric === 'maxDrawdownPercent' ? Math.min(...values) : Math.max(...values);
  return measured.filter(run => run.metrics[metric] === best);
}

function SharedLead({ label, runs, value }: { label: string; runs: BacktestResponse[]; value: string }) {
  if (!runs.length) return null;
  return <div className="matrix-highlight matrix-shared">
    <h4>{label}</h4>
    <p>Tied at {value} across {runs.length} runs.</p>
  </div>;
}

export const StrategyComparisonView: React.FC<StrategyComparisonViewProps> = ({
  currentResult: providedCurrentResult,
  activeResult,
  comparisonResults = [],
  onApplyStrategy,
  onUpdateComparisonList,
  onSelectActiveResult,
  visitorSelection,
  displayState,
  onDisplayStateChange,
}) => {
  const visitorBaseline = activeResult || providedCurrentResult;
  const currentResult = visitorBaseline || comparisonResults?.find(r => r?.strategy);
  const effectiveCurrent = currentResult;
  const generation = useRef(0);
  const batchAbort = useRef<AbortController | null>(null);
  const [batchError, setBatchError] = useState('');
  // A replaced list or same-ID baseline invalidates even an in-flight batch.
  // Stop before an obsolete response can attach rows or start another job.
  React.useLayoutEffect(() => {
    if (confirming.current) {
      confirming.current=false;
      setBatchStatus('Comparison changed. The pending batch was stopped; no partial batch was added.');
    }
    setIsRunningBatch(false);
    return () => { generation.current++; batchAbort.current?.abort(); };
  }, [effectiveCurrent,comparisonResults,visitorSelection]);
  const [isRunningBatch, setIsRunningBatch] = useState(false);
  const [batchReview,setBatchReview] = useState<{plan:BatchPlan; list:BacktestResponse[]; request?:VisitorComparisonRequest}>();
  const [batchStatus,setBatchStatus]=useState('');
  const confirming=useRef(false);
  const [selectedPreset, setSelectedPreset] = useState<string | null>(null);

  const loadedResults = useMemo(() => consolidateComparisonRuns(effectiveCurrent, Array.isArray(comparisonResults) ? comparisonResults : []), [effectiveCurrent, comparisonResults]);
  const compatibility = useMemo(() => effectiveCurrent ? partitionComparisonRuns(effectiveCurrent, loadedResults) : { compatible: [], excluded: [], baselineIssues: [] }, [effectiveCurrent, loadedResults]);
  const allResults = compatibility.compatible;
  const canRank = allResults.length > 1 && compatibility.baselineIssues.length === 0;

  // Keep interactive display preferences in App memory across tab unmounts,
  // without preserving review, queues or hidden activity outside this view.
  const defaults = useMemo(
    () => comparisonDisplayDefaults(effectiveCurrent?.backtestId, allResults.map(run => run.backtestId)),
    [effectiveCurrent?.backtestId, allResults],
  );
  const [localDisplay, setLocalDisplay] = useState(defaults);
  const display = displayState?.scopeKey === defaults.scopeKey ? displayState : localDisplay.scopeKey === defaults.scopeKey ? localDisplay : defaults;
  const { sortKey, sortAsc, chartMetric, visibleSeries } = display;
  useEffect(() => {
    if (localDisplay.scopeKey !== defaults.scopeKey) setLocalDisplay(defaults);
    if (displayState?.scopeKey !== defaults.scopeKey) onDisplayStateChange?.(defaults);
  }, [defaults, localDisplay.scopeKey, displayState?.scopeKey, onDisplayStateChange]);
  const patchDisplay = useCallback((patch: Partial<Omit<VisitorComparisonDisplayState, 'scopeKey'>>) => {
    const next = { ...display, ...patch };
    setLocalDisplay(next);
    onDisplayStateChange?.(next);
  }, [display, onDisplayStateChange]);

  const measuredRuns = canRank ? allResults.filter(run => run.metrics.totalTrades > 0) : [];
  const sharpeLeaders = leaders(measuredRuns, 'sharpeRatio');
  const returnLeaders = leaders(measuredRuns, 'totalReturnPercent');
  const drawdownLeaders = leaders(measuredRuns, 'maxDrawdownPercent');
  const topPerformer = sharpeLeaders.length === 1 ? sharpeLeaders[0] : null;
  const highestReturn = returnLeaders.length === 1 ? returnLeaders[0] : null;
  const lowestDrawdown = drawdownLeaders.length === 1 ? drawdownLeaders[0] : null;

  const sortedResults = useMemo(
    () => sortVisitorComparisonRuns(allResults, sortKey, sortAsc),
    [allResults, sortKey, sortAsc],
  );
  const chooseSort = (key: VisitorComparisonSortKey) => {
    if (!review) setActionStatus(null);
    patchDisplay({ sortKey: key, sortAsc: key === sortKey ? !sortAsc : false });
  };
  const sortButton = (key: VisitorComparisonSortKey, label = comparisonSortLabels[key]) =>
    <button type="button" className="font-semibold uppercase hover:text-white" onClick={() => chooseSort(key)}>
      {label}{sortKey === key && <span aria-hidden="true">{sortAsc ? ' ▲' : ' ▼'}</span>}
    </button>;
  const ariaSort = (...keys: VisitorComparisonSortKey[]): 'ascending' | 'descending' | 'none' =>
    keys.includes(sortKey) ? (sortAsc ? 'ascending' : 'descending') : 'none';

  // Both manual and chat entry points use the same generated-only review.
  // Never accept a caller-supplied strategy list or silently truncate one.
  const stageBatch=useCallback((kind:ComparisonBatch,request?:VisitorComparisonRequest)=>{
    if(!currentResult || !onUpdateComparisonList || isRunningBatch || confirming.current) return;
    setReview(null); setActionStatus(null); setBatchStatus(''); setBatchError('');
    const plan=planGeneratedBatch(kind,currentResult,comparisonResults);
    setBatchReview(plan.ok ? {plan,list:comparisonResults,request} : undefined);
    if(!plan.ok) setBatchError(plan.message);
  },[currentResult,comparisonResults,onUpdateComparisonList,isRunningBatch]);
  const handledRequestId = useRef(0);
  const reviewControl = useRef<HTMLButtonElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [review, setReview] = useState<{ request: VisitorComparisonRequest; target: BacktestResponse; baseline: BacktestResponse } | null>(null);
  const [actionStatus, setActionStatus] = useState<{ requestId: number; scopeKey?: string; message: string } | null>(null);
  useEffect(() => {
    if (!visitorSelection || visitorSelection.requestId <= handledRequestId.current) return;
    handledRequestId.current = visitorSelection.requestId;
    const say = (message: string) => setActionStatus({ requestId: visitorSelection.requestId, scopeKey: defaults.scopeKey, message });
    setReview(null); setBatchReview(undefined);
    const action = resolveVisitorComparison(visitorSelection, visitorBaseline, comparisonResults);
    if (!action.ok) { say(action.message); return; }
    if (isRunningBatch && (action.selection.operation === 'inspect' || action.selection.operation === 'remove')) {
      say('A comparison sweep is in progress. This request did not interrupt it or change the list.');
      return;
    }
    switch (action.selection.operation) {
      case 'batch':
        stageBatch(action.selection.kind,visitorSelection);
        return;
      case 'sort':
        patchDisplay({ sortKey: action.selection.key, sortAsc: action.selection.direction === 'asc' });
        say('Comparison sorted by ' + comparisonSortLabels[action.selection.key] + ' (' + (action.selection.direction === 'asc' ? 'ascending' : 'descending') + ').');
        resultsRef.current?.scrollIntoView?.({ block: 'start' });
        return;
      case 'chart':
        patchDisplay({ chartMetric: action.selection.metric });
        say('Showing the ' + action.selection.metric + ' chart for compatible runs.');
        overlayRef.current?.scrollIntoView?.({ block: 'start' });
        return;
      case 'series': {
        const { runId, visible } = action.selection;
        patchDisplay({ visibleSeries: { ...visibleSeries, [runId]: visible } });
        say((visible ? 'Showing' : 'Hiding') + ' run ' + runId + ' in the overlay only.');
        overlayRef.current?.scrollIntoView?.({ block: 'start' });
        return;
      }
      case 'inspect':
        if (action.target && onSelectActiveResult) onSelectActiveResult(action.target);
        else say('Open the run from the comparison matrix to inspect it here.');
        return;
      case 'remove':
        if (action.target && visitorBaseline && onUpdateComparisonList) {
          setReview({ request: visitorSelection, target: action.target, baseline: visitorBaseline });
          say('Review the exact run below. Nothing has been removed.');
        } else say('Comparison removal is not available here. Nothing changed.');
    }
  }, [visitorSelection, visitorBaseline, comparisonResults, stageBatch, isRunningBatch, onSelectActiveResult, onUpdateComparisonList, patchDisplay, visibleSeries, defaults.scopeKey]);

  const reviewShowing = review && visitorSelection?.requestId === review.request.requestId
    && visitorSelection.baselineRunId === review.request.baselineRunId && visitorSelection.selection.operation === 'remove'
    && visitorSelection.selection.runId === review.target.backtestId;
  const currentReview = reviewShowing ? resolveVisitorComparison(review.request, visitorBaseline, comparisonResults) : null;
  const sameReviewedRow = currentReview?.ok && currentReview.target === review?.target && visitorBaseline === review?.baseline;
  useEffect(() => {
    if (!reviewShowing) return;
    reviewControl.current?.focus({ preventScroll: true });
    reviewControl.current?.scrollIntoView?.({ block: 'nearest' });
  }, [reviewShowing]);
  const discardReview = () => {
    if (!reviewShowing || !review) return;
    setReview(null);
    setActionStatus({ requestId: review.request.requestId, scopeKey: defaults.scopeKey, message: 'Kept the run. No comparison entry or history changed.' });
  };
  const confirmReview = () => {
    if (!reviewShowing || !review || !onUpdateComparisonList || isRunningBatch) return;
    const refreshed = resolveVisitorComparison(review.request, visitorBaseline, comparisonResults);
    if (!refreshed.ok || refreshed.target !== review.target || visitorBaseline !== review.baseline) {
      setReview(null);
      setActionStatus({ requestId: review.request.requestId, scopeKey: defaults.scopeKey, message: 'The reviewed row changed or is no longer loaded. Nothing was removed.' });
      return;
    }
    const id = review.target.backtestId;
    onUpdateComparisonList(comparisonResults.filter(run => run.backtestId !== id));
    setReview(null);
    setActionStatus({ requestId: review.request.requestId, message: 'Removed run ' + id + ' from this comparison only. Run history is unchanged.' });
  };

  // Build Unified Equity Multi-Curve Series aligned by Date
  const multiEquityData = useMemo(() => {
    if (allResults.length === 0) return [];

    // Map each date to all strategies' values
    const dateMap = new Map<number, Record<string, string | number>>();

    allResults.forEach((res) => {
      const stratKey = comparisonSeriesKey(res.backtestId, 'equity');
      const ddKey = comparisonSeriesKey(res.backtestId, 'drawdown');
      const curve = res.equityCurve || [];

      curve.forEach(pt => {
        if (!pt || !pt.date) return;
        if (!dateMap.has(pt.timestamp)) {
          dateMap.set(pt.timestamp, {
            date: pt.date,
            timestamp: pt.timestamp || 0,
            benchmark: pt.benchmarkEquity
          });
        }
        const row = dateMap.get(pt.timestamp)!;
        row[stratKey] = pt.equity;
        row[ddKey] = Math.abs(pt.drawdownPercent || 0);
      });
    });

    return Array.from(dateMap.values()).sort((a, b) => Number(a.timestamp) - Number(b.timestamp));
  }, [allResults, canRank]);

  const batchCurrent=!!(batchReview && currentResult===batchReview.plan.baseline && batchReview.list===comparisonResults &&
    (!batchReview.request || visitorSelection===batchReview.request) && onUpdateComparisonList);
  const confirmBatch=async()=>{
    if (!batchReview || !batchCurrent || !currentResult || !onUpdateComparisonList || isRunningBatch || confirming.current) return;
    const plan=planGeneratedBatch(batchReview.plan.kind,currentResult,comparisonResults);
    setBatchReview(undefined);
    if(!plan.ok || plan.signature!==batchReview.plan.signature){
      setBatchError('Comparison inputs changed. Review a fresh batch. Nothing was run.'); return;
    }
    const abort=new AbortController(); batchAbort.current=abort;
    const owner=++generation.current;
    confirming.current=true; setIsRunningBatch(true); setBatchError(''); setSelectedPreset(plan.kind);
    const previous=consolidateComparisonRuns(currentResult,comparisonResults);
    const ids=new Set(previous.map(row=>row.backtestId));
    const added:BacktestResponse[]=[];
    try{
      for(const [i,item] of plan.candidates.entries()){
        if(abort.signal.aborted || owner!==generation.current) return;
        setBatchStatus('Running generated comparison '+(i+1)+' of '+plan.candidates.length+'…');
        const response=await requestBacktest(item.strategy,abort.signal,{...plan.options,seed:item.seed});
        if(abort.signal.aborted || owner!==generation.current) return;
        if(ids.has(response.backtestId) || !verifiedBatchResult(plan,i,response)) throw new Error('Unverified comparison result');
        ids.add(response.backtestId); added.push(response);
      }
      // No partial or mismatched candidate is attached to the matrix.
      onUpdateComparisonList([...previous,...added]);
      setBatchStatus('Added '+added.length+' generated backtests to this comparison. Builder and saved strategies are unchanged.');
    }catch{
      if(owner===generation.current && !abort.signal.aborted){
        setBatchStatus('');
        setBatchError('The batch stopped. '+added.length+' results verified before interruption. No partial batch was added to the comparison.');
      }
    }finally{
      if(owner===generation.current){confirming.current=false;setIsRunningBatch(false);}
    }
  };

  const contextFor = (r: BacktestResponse): RunRequestOptions => ({ initialCapital: r.metrics.initialCapital, start: r.bars[0]?.date, end: r.bars.at(-1)?.date, seed: 42 });
  const runBatch = async (variants: StrategyAST[], baseline: BacktestResponse) => {
    if (!onUpdateComparisonList) return;
    batchAbort.current?.abort(); const abort = new AbortController(); batchAbort.current = abort;
    const owned = ++generation.current; setIsRunningBatch(true); setBatchError('');
    const results: BacktestResponse[] = [];
    try {
      for (const candidate of variants.slice(0, 4)) {
        if (abort.signal.aborted) return;
        try { results.push(await requestBacktest(candidate, abort.signal, contextFor(baseline))); }
        catch (error) { if (abort.signal.aborted) return; setBatchError((error as Error).message); }
      }
      if (generation.current === owned) onUpdateComparisonList?.([...comparisonResults, baseline, ...results].filter((r, i, list) => list.findIndex(x => x.backtestId === r.backtestId) === i).slice(-12));
    } finally { if (generation.current === owned) setIsRunningBatch(false); }
  };
  const handleRunPresetSweep = async (presetType: 'stoploss' | 'trailing' | 'templates') => {
    if (!currentResult) return;
    if (!observedBaseline(currentResult)) {stageBatch(presetType);return;}
    setSelectedPreset(presetType);
    const base = currentResult.strategy;
    let variants: StrategyAST[] = [];
    if (presetType === 'stoploss') variants = [.8, 1, 1.2].map(scale => repairStrategyAST({ ...base, name: base.name + ' SL x' + scale, risk: { ...base.risk, stopLoss: { ...base.risk.stopLoss, value: base.risk.stopLoss.value * scale } } }));
    else if (presetType === 'trailing') {
      if (!base.risk.trailingStop) { setBatchError('There is no existing trailing stop to vary. No control was invented.'); return; }
      variants = [.8, 1, 1.2].map(scale => repairStrategyAST({ ...base, name: base.name + ' Trail x' + scale, risk: { ...base.risk, trailingStop: { ...base.risk.trailingStop!, value: base.risk.trailingStop!.value * scale } } }));
    } else variants = STRATEGY_TEMPLATES.slice(0, 4).map(t => repairStrategyAST({ ...t.strategy, universe: { ...t.strategy.universe, symbolId: base.universe.symbolId } }));
    await runBatch(variants, currentResult);
  };
  const handleReRunAll = async () => {
    if(currentResult && !observedBaseline(currentResult)){stageBatch('rerun');return;}
    if (currentResult) await runBatch(allResults.slice(0, 4).map(r => r.strategy), currentResult); };

  // Remove a variation from the comparison list
  const handleRemove = (idToRemove: string) => {
    if (isRunningBatch || confirming.current) return;
    const safeComparisons = Array.isArray(comparisonResults) ? comparisonResults : [];
    const filtered = safeComparisons.filter(
      r => r?.strategy && r.backtestId !== idToRemove
    );
    onUpdateComparisonList?.(filtered);
  };

  const changeChart = (metric: 'equity' | 'drawdown') => {
    if (!review) setActionStatus(null);
    patchDisplay({ chartMetric: metric });
  };
  const handleToggleSeries = (runId: string) => {
    if (!review) setActionStatus(null);
    patchDisplay({ visibleSeries: toggleComparisonVisibility(visibleSeries, runId) });
  };
  const seriesColors = useMemo(() => new Map(allResults.map((run, index) => [
    run.backtestId, PALETTE[index] ?? 'hsl(' + ((index * 137.5) % 360) + ', 62%, 33%)',
  ])), [allResults]);
  const colorFor = (runId: string) => seriesColors.get(runId);
  const runNumber = (run: BacktestResponse) => '#' + (allResults.indexOf(run) + 1);
  // Touch synthesizes a mouseleave after each tap. Pin that point until the
  // next tap or blur; regular mouse and keyboard interactions stay native.
  const [tappingChart, setTappingChart] = useState(false);
  const tooltipTrigger = tappingChart ? 'click' : 'hover';

  if (!currentResult) {
    return (
      <div className="p-8 bg-[#161619]/90 border border-[#1d1d21] rounded-2xl text-center text-neutral-400 text-xs">
      {batchError && <p role="alert" className="text-red-400 text-xs">{batchError}</p>}
      <p className="text-xs text-neutral-400">Comparisons are immutable run snapshots. Different symbols, data windows, capital, or execution assumptions are not directly comparable.</p>
        No immutable server run loaded for comparison.
      </div>
    );
  }

  const symbolName = currentResult.symbol?.name || 'Asset';
  const symbolTicker = currentResult.symbol?.ticker || 'NSE';

  return (
    <div className="run-comparison space-y-5">
      {/* Top Banner & Quick Sweep Toolbar */}
      <div className="p-4 sm:p-5 bg-[#161619]/90 border border-[#1d1d21] rounded-2xl shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <div className="p-1.5 rounded-lg bg-cyan-500/10 border border-cyan-500/30 text-cyan-400">
                <Layers className="w-4 h-4" />
              </div>
              <h3 className="text-base sm:text-lg font-extrabold text-white tracking-tight">
                Multi-Strategy Comparison Matrix
              </h3>
              <span className="text-xs font-mono font-semibold px-2 py-0.5 rounded-full bg-[#1d1d21] border border-[rgba(236,236,237,0.12)] text-neutral-300">
                {allResults.length} Compatible / {loadedResults.length} Runs Loaded
              </span>
            </div>
            <p className="text-xs text-neutral-400">
              Compare completed strategy runs on {symbolName} ({symbolTicker}). Only compatible runs appear in rankings and overlays.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={handleReRunAll}
              disabled={isRunningBatch}
              className="flex items-center gap-1.5 px-3 py-1.5 bg-[#1d1d21] hover:bg-[rgba(236,236,237,0.12)] text-white font-semibold text-xs rounded-xl border border-[rgba(236,236,237,0.12)] shadow-sm active:scale-95 transition-all disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRunningBatch ? 'animate-spin text-cyan-400' : ''}`} />
              <span>{isRunningBatch ? 'Running comparison…' : observedBaseline(currentResult) ? 'Re-run up to 4 matrix runs' : 'Review rerun (2–4 matrix runs)'}</span>
            </button>
          </div>
        </div>

        {/* Quick Multi-Sweep Action Presets */}
        <div className="pt-2 border-t border-[#1d1d21]/80 flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-neutral-400 flex items-center gap-1">
            <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
            <span>{observedBaseline(currentResult) ? 'Sequential comparison sweeps:' : 'Review a generated sweep:'}</span>
          </span>

          <button
            type="button"
            onClick={() => handleRunPresetSweep('stoploss')}
            disabled={isRunningBatch}
            className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-all ${
              selectedPreset === 'stoploss'
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-[#0c0c0e]/80 hover:bg-[#1d1d21] text-neutral-300 border-[#1d1d21]'
            }`}
          >
            Stop-loss sweep (0.8×, 1×, 1.2× current)
          </button>

          <button
            type="button"
            onClick={() => handleRunPresetSweep('trailing')}
            disabled={isRunningBatch}
            className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-all ${
              selectedPreset === 'trailing'
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-[#0c0c0e]/80 hover:bg-[#1d1d21] text-neutral-300 border-[#1d1d21]'
            }`}
          >
            Trailing-stop sweep (0.8×, 1×, 1.2× current)
          </button>

          <button
            type="button"
            onClick={() => handleRunPresetSweep('templates')}
            disabled={isRunningBatch}
            className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-all ${
              selectedPreset === 'templates'
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40'
                : 'bg-[#0c0c0e]/80 hover:bg-[#1d1d21] text-neutral-300 border-[#1d1d21]'
            }`}
          >
            Compare the first 4 templates
          </button>
        </div>
      </div>

      {batchReview && (
        <section aria-label="Review generated comparison" className="space-y-3 rounded-xl border border-sky-300/35 bg-sky-300/5 p-4 text-sm text-neutral-200">
          <h4 className="font-semibold">{batchTitles[batchReview.plan.kind]} · {batchReview.plan.candidates.length} generated backtests</h4>
          <p>{batchReview.plan.baseline.symbol.ticker} · Daily · {batchReview.plan.options.start} to {batchReview.plan.options.end} · ₹{batchReview.plan.options.initialCapital.toLocaleString('en-IN')} per run</p>
          <p className="text-xs break-all">Baseline: {batchReview.plan.baseline.strategy.name} · <code>{batchReview.plan.baseline.backtestId}</code></p>
          <ol className="list-decimal space-y-1 pl-5 text-xs">
            {batchReview.plan.candidates.map(({strategy,sourceId,seed},i)=><li key={i}>
              <details>
                <summary className="cursor-pointer break-words">
                  {strategy.name} · Stop {formatRiskSetting(strategy.risk.stopLoss)} · Trail {formatRiskSetting(strategy.risk.trailingStop)}
                  {(batchReview.plan.kind==='rerun'||batchReview.plan.kind==='templates') && <code className="break-all"> · {sourceId}</code>}
                </summary>
                <p>Seed: {seed}</p>
                <pre className="mt-2 max-h-44 overflow-auto whitespace-pre-wrap break-all">{JSON.stringify(strategy,null,2)}</pre>
              </details>
            </li>)}
          </ol>
          <p className="text-xs text-neutral-300">Generated prices only. Runs start one at a time after confirmation. Only compatible results can be ranked. This does not apply or save a strategy.</p>
          {!batchCurrent && <p role="alert">The comparison changed. Prepare a fresh review. Nothing was run.</p>}
          <div className="flex flex-wrap gap-3">
            <button type="button" className="rounded-lg border border-white/30 px-3 py-2" onClick={()=>{setBatchReview(undefined);setBatchStatus('Batch cancelled. Nothing was run.');}}>Cancel batch</button>
            <button type="button" disabled={!batchCurrent || isRunningBatch} className="rounded-lg bg-sky-200 px-3 py-2 text-neutral-950 disabled:opacity-40" onClick={()=>void confirmBatch()}>
              Run {batchReview.plan.candidates.length} generated backtests
            </button>
          </div>
        </section>
      )}
      {batchStatus && <p role="status" className="text-sm text-sky-200">{batchStatus}</p>}
      {actionStatus && visitorSelection?.requestId === actionStatus.requestId && (!actionStatus.scopeKey || actionStatus.scopeKey === defaults.scopeKey) &&
        <p role="status" className="rounded-xl border border-cyan-500/30 p-3 text-xs text-neutral-200">{actionStatus.message}</p>}
      {reviewShowing && review && (
        <section aria-label="Review removal from comparison" className="space-y-2 rounded-xl border border-amber-500/40 p-4 text-xs text-neutral-200">
          <h4 className="font-bold">Remove from this comparison only?</h4>
          <p><strong>{review.target.strategy.name}</strong> ({review.target.symbol.ticker}) · <code className="break-all">{review.target.backtestId}</code></p>
          <p>Run history, saved strategies and the active baseline will not change.</p>
          {!sameReviewedRow && <p role="alert">The reviewed row changed or is no longer loaded. Nothing was removed.</p>}
          <div className="flex flex-wrap gap-3">
            <button type="button" ref={reviewControl} onClick={discardReview} className="rounded-lg border border-white/20 px-3 py-2">Keep run</button>
            <button type="button" disabled={!sameReviewedRow || isRunningBatch} onClick={confirmReview}
              className="rounded-lg border border-amber-500/40 px-3 py-2 disabled:opacity-40">Remove from comparison</button>
          </div>
        </section>
      )}

      <section aria-label="Comparison compatibility" className="p-4 border border-amber-500/30 rounded-xl text-xs text-neutral-300 space-y-2">
        <p>Only runs with verified matching symbol, dataset, window, timeframe, currency, capital, fees and execution assumptions are ranked or overlaid. Run IDs are immutable; strategy names are not identities.</p>
        {compatibility.baselineIssues.length > 0 && <p role="alert">Baseline context is unverified: {compatibility.baselineIssues.join(', ')}. Ranking is disabled.</p>}
        {!canRank && <p>No verified compatible pair is available. Load another matching run to enable ranking.</p>}
        {canRank && measuredRuns.length < allResults.length && <p className="matrix-no-trades">
          <strong>No closed trades</strong> in {allResults.length - measuredRuns.length} of {allResults.length} compatible runs.
          {' '}These runs stay in the chart and table, but not in the rankings.
          {measuredRuns.length < 2 && ' Ranking needs at least two runs with closed trades.'}
        </p>}
        {batchError && <p role="alert" className="text-red-400">{batchError}</p>}
        {compatibility.excluded.length > 0 && <div role="status">
          <p className="font-semibold">Excluded from rankings and overlays: {compatibility.excluded.length} incompatible or unverified runs.</p>
          <ul className="space-y-2 mt-2">{compatibility.excluded.map(({ result, reasons }) => <li key={result.backtestId}>
            <strong>{result.strategy.name}</strong> ({result.symbol.ticker}) <code>{result.backtestId}</code>: {reasons.join('; ')}.
            {onSelectActiveResult && <button type="button" className="ml-2 underline" onClick={() => onSelectActiveResult(result)}>Inspect run</button>}
            {onUpdateComparisonList && <button type="button" className="ml-2 underline" disabled={isRunningBatch} onClick={() => handleRemove(result.backtestId)}>Remove run</button>}
          </li>)}</ul>
        </div>}
      </section>

      {/* Podium / Highlight Cards */}
      <div className="matrix-highlights">
        {sharpeLeaders.length > 1 && <SharedLead label="Highest Sharpe" runs={sharpeLeaders} value={fmtNum(sharpeLeaders[0].metrics.sharpeRatio)} />}
        {returnLeaders.length > 1 && <SharedLead label="Highest net return" runs={returnLeaders} value={signedReturn(returnLeaders[0].metrics.totalReturnPercent)} />}
        {drawdownLeaders.length > 1 && <SharedLead label="Lowest Max Drawdown" runs={drawdownLeaders} value={fmtPct(drawdownLeaders[0].metrics.maxDrawdownPercent)} />}
        {/* Card 1: Top Sharpe Ratio Winner */}
        {topPerformer && (
          <div className="matrix-highlight">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                <Award className="w-3.5 h-3.5 text-emerald-400" />
                <span>Highest Sharpe</span>
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                Sharpe: {fmtNum(topPerformer.metrics?.sharpeRatio)}
              </span>
            </div>
            <h4 className="font-bold text-sm mt-2">
              {runNumber(topPerformer)} {topPerformer.strategy?.name || 'Highest Sharpe'}
            </h4>
            <div className="mt-2.5 flex items-center justify-between text-xs pt-2 border-t border-[#1d1d21]">
              <span className="text-neutral-400">Net Return:</span>
              <span className={topPerformer.metrics.totalReturnPercent < 0 ? "font-bold font-mono text-rose-300" : "font-bold font-mono text-emerald-400"}>
                {signedReturn(topPerformer.metrics?.totalReturnPercent)} (₹{fmtInr(topPerformer.metrics?.netPnl)})
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-xs">
              <span className="text-neutral-400">Profit Factor / Win Rate:</span>
              <span className="font-mono text-neutral-200">
                {fmtNum(topPerformer.metrics?.profitFactor)} • {fmtPct(topPerformer.metrics?.winRate)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => topPerformer.strategy && onApplyStrategy?.(topPerformer.strategy)}
              className="w-full mt-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 text-[#0c0c0e] font-bold text-xs rounded-xl shadow-md transition-all flex items-center justify-center gap-1 active:scale-95"
            >
              <span>Apply to Builder</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Card 2: Highest Return */}
        {highestReturn && (
          <div className="matrix-highlight">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-cyan-400 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-cyan-400" />
                <span>Highest net return</span>
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-300 font-bold">
                {signedReturn(highestReturn.metrics?.totalReturnPercent)}
              </span>
            </div>
            <h4 className="font-bold text-sm mt-2">
              {runNumber(highestReturn)} {highestReturn.strategy?.name || 'Highest net return'}
            </h4>
            <div className="mt-2.5 flex items-center justify-between text-xs pt-2 border-t border-[#1d1d21]">
              <span className="text-neutral-400">Total Net P&L:</span>
              <span className="font-bold font-mono text-cyan-400">
                ₹{fmtInr(highestReturn.metrics?.netPnl)}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-xs">
              <span className="text-neutral-400">CAGR / Trades:</span>
              <span className="font-mono text-neutral-200">
                {fmtPct(highestReturn.metrics?.cagr)} • {highestReturn.metrics?.totalTrades ?? 0} Trades
              </span>
            </div>
            <button
              type="button"
              onClick={() => highestReturn.strategy && onApplyStrategy?.(highestReturn.strategy)}
              className="w-full mt-3 py-1.5 bg-[#1d1d21] hover:bg-[rgba(236,236,237,0.12)] text-cyan-400 font-bold text-xs rounded-xl border border-[rgba(236,236,237,0.12)] transition-all flex items-center justify-center gap-1 active:scale-95"
            >
              <span>Load Setup</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Card 3: Safest / Lowest Drawdown */}
        {lowestDrawdown && (
          <div className="matrix-highlight">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-400 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                <span>Lowest Max Drawdown</span>
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
                Max DD: {fmtPct(lowestDrawdown.metrics?.maxDrawdownPercent)}
              </span>
            </div>
            <h4 className="font-bold text-sm mt-2">
              {runNumber(lowestDrawdown)} {lowestDrawdown.strategy?.name || 'Lowest drawdown'}
            </h4>
            <div className="mt-2.5 flex items-center justify-between text-xs pt-2 border-t border-[#1d1d21]">
              <span className="text-neutral-400">Calmar Ratio:</span>
              <span className="font-bold font-mono text-amber-400">
                {fmtNum(lowestDrawdown.metrics?.calmarRatio)}
              </span>
            </div>
            <div className="mt-1 flex items-center justify-between text-xs">
              <span className="text-neutral-400">Stop Loss / Trailing:</span>
              <span className="font-mono text-neutral-200">
                SL {formatRiskSetting(lowestDrawdown.strategy?.risk?.stopLoss)} • Trail {formatRiskSetting(lowestDrawdown.strategy?.risk?.trailingStop)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => lowestDrawdown.strategy && onApplyStrategy?.(lowestDrawdown.strategy)}
              className="w-full mt-3 py-1.5 bg-[#1d1d21] hover:bg-[rgba(236,236,237,0.12)] text-amber-400 font-bold text-xs rounded-xl border border-[rgba(236,236,237,0.12)] transition-all flex items-center justify-center gap-1 active:scale-95"
            >
              <span>Load Setup</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Multi-Equity Curve Overlay Chart */}
      <div ref={overlayRef} className="p-4 sm:p-5 bg-[#161619]/90 border border-[#1d1d21] rounded-2xl shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#1d1d21]/80 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="font-bold text-sm sm:text-base text-white">
                Multi-Strategy Comparative Overlay
              </h3>
              <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[#1d1d21] text-neutral-300">
                {multiEquityData.length} Trading Bars
              </span>
            </div>
            <p className="text-[11px] text-neutral-400 mt-0.5">
              Side-by-side growth of {fmtInr(currentResult.metrics.initialCapital)} initial capital across compatible runs only.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 bg-[#0c0c0e] p-1 rounded-xl border border-[#1d1d21] text-xs font-semibold text-neutral-400">
              <button
                type="button"
                aria-pressed={chartMetric === 'equity'}
                onClick={() => changeChart('equity')}
                className={`px-2.5 py-1 rounded-lg transition-all ${
                  chartMetric === 'equity' ? 'bg-cyan-500 text-[#0c0c0e] font-bold' : 'hover:text-neutral-200'
                }`}
              >
                Portfolio Equity
              </button>
              <button
                type="button"
                aria-pressed={chartMetric === 'drawdown'}
                onClick={() => changeChart('drawdown')}
                className={`px-2.5 py-1 rounded-lg transition-all ${
                  chartMetric === 'drawdown' ? 'bg-cyan-500 text-[#0c0c0e] font-bold' : 'hover:text-neutral-200'
                }`}
              >
                Drawdown %
              </button>
            </div>
          </div>
        </div>

        {/* Legend / Series Toggles */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {allResults.map((res, idx) => {
            const color = colorFor(res.backtestId);
            const isVis = visibleSeries[res.backtestId] !== false;
            const isWinner = topPerformer && (topPerformer.backtestId === res.backtestId);

            return (
              <button
                key={res.backtestId}
                type="button"
                aria-pressed={isVis}

                onClick={() => handleToggleSeries(res.backtestId)}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-all ${
                  isVis ? 'bg-[#0c0c0e] border-[rgba(236,236,237,0.12)] text-neutral-200' : 'bg-[#0c0c0e]/40 border-[#1d1d21]/40 text-neutral-500 line-through'
                }`}
              >
                <span
                  className="matrix-swatch"
                  style={{ backgroundColor: color, opacity: isVis ? 1 : 0.3 }}
                />
                <span className="truncate max-w-[160px]" title={res.strategy.name}>{'#' + (idx + 1) + ' ' + (res.strategy.name || 'Strategy')}</span>
                {isWinner && (
                  <span className="matrix-badge px-1 rounded">
                    Highest Sharpe
                  </span>
                )}
                <span className="sr-only"> · Run {res.backtestId}</span>
              </button>
            );
          })}
        </div>

        {/* Chart Canvas */}
        <div className="matrix-canvas h-72 sm:h-80 lg:h-96 w-full"
          onPointerDown={event => setTappingChart(event.pointerType === 'touch')}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setTappingChart(false); }}
          onKeyDown={() => setTappingChart(false)}
        >
          <ResponsiveContainer width="100%" height="100%">
            {chartMetric === 'equity' ? (
              <LineChart data={multiEquityData} margin={{ top: 10, right: 15, left: -15, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#dce1e7" />
                <XAxis
                  dataKey="date"
                  stroke="#64748b"
                  fontSize={10}
                  tickFormatter={val => (typeof val === 'string' && val.length > 5 ? val.slice(5) : val || '')}
                  minTickGap={30}
                />
                <YAxis
                  stroke="#64748b"
                  fontSize={10}
                  tickFormatter={val => `₹${((val || 0) / 1000).toFixed(0)}k`}
                  domain={['auto', 'auto']}
                />
                <Tooltip trigger={tooltipTrigger} content={props => <ComparisonReadout {...props} />} isAnimationActive={false} />
                <Line
                  type="monotone"
                  dataKey="benchmark"
                  stroke="#475569"
                  strokeDasharray="4 4"
                  strokeWidth={1.5}
                  dot={false}
                  name="Buy & hold" isAnimationActive={false}
                />
                {allResults.map((res, idx) => {
                  const isVis = visibleSeries[res.backtestId] !== false;
                  if (!isVis) return null;
                  const color = colorFor(res.backtestId);
                  return (
                    <Line
                      key={res.backtestId}
                      type="monotone"
                      dataKey={comparisonSeriesKey(res.backtestId, 'equity')}
                      stroke={color}
                      strokeWidth={idx === 0 || res === topPerformer ? 2.5 : 1.8}
                      dot={false}
                      name={seriesLabel(res.strategy.name, idx)}
                      strokeDasharray={lineDash(idx)} isAnimationActive={false}
                    />
                  );
                })}
              </LineChart>
            ) : (
              <AreaChart data={multiEquityData} margin={{ top: 10, right: 15, left: -15, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#dce1e7" />
                <XAxis
                  dataKey="date"
                  stroke="#64748b"
                  fontSize={10}
                  tickFormatter={val => (typeof val === 'string' && val.length > 5 ? val.slice(5) : val || '')}
                  minTickGap={30}
                />
                <YAxis
                  stroke="#64748b"
                  fontSize={10}
                  tickFormatter={val => (val === 0 ? '' : '-') + val + '%'}
                  domain={[0, 'auto']}
                />
                <Tooltip trigger={tooltipTrigger} content={props => <ComparisonReadout {...props} drawdown />} isAnimationActive={false} />
                {allResults.map((res, idx) => {
                  const isVis = visibleSeries[res.backtestId] !== false;
                  if (!isVis) return null;
                  const color = colorFor(res.backtestId);
                  return (
                    <Area
                      key={res.backtestId}
                      type="monotone"
                      dataKey={comparisonSeriesKey(res.backtestId, 'drawdown')}
                      stroke={color}
                      fill={color}
                      fillOpacity={0.08}
                      strokeWidth={1.8}
                      name={seriesLabel(res.strategy.name, idx)}
                      strokeDasharray={lineDash(idx)} isAnimationActive={false}
                    />
                  );
                })}
              </AreaChart>
            )}
          </ResponsiveContainer>
        </div>
      </div>

      {/* Comprehensive Multi-Strategy Comparison Table */}
      <div ref={resultsRef} className="bg-[#161619]/90 border border-[#1d1d21] rounded-2xl shadow-sm overflow-hidden space-y-0">
        <div className="p-4 border-b border-[#1d1d21] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h4 className="font-bold text-sm text-white">Full Quantitative Performance Matrix</h4>
            <span className="text-[11px] text-neutral-400">
              Choose a metric to sort
            </span>
          </div>

          <div className="flex items-center gap-1 text-xs text-neutral-400">
            <Info className="w-3.5 h-3.5 text-cyan-400" />
            <span>Costs reflect each immutable run's fee configuration; statutory rates may be illustrative.</span>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#0c0c0e] text-neutral-400 font-semibold border-b border-[#1d1d21] text-[11px] uppercase tracking-wider select-none">
              <tr>
                <th className="py-3 px-4 min-w-[200px]">Strategy Variation</th>
                <th className="py-3 px-3 min-w-[130px]">Risk Settings</th>
                <th className="py-3 px-3" aria-sort={ariaSort('totalReturnPercent', 'netPnl')}>
                  <div className="flex flex-wrap items-center gap-1">
                    {sortButton('totalReturnPercent', 'Net Return')} <span aria-hidden="true">/</span> {sortButton('netPnl')}
                  </div>
                </th>
                <th className="py-3 px-3" aria-sort={ariaSort('sharpeRatio')}>{sortButton('sharpeRatio')}</th>
                <th className="py-3 px-3" aria-sort={ariaSort('winRate')}>{sortButton('winRate')}</th>
                <th className="py-3 px-3">Profit Factor</th>
                <th className="py-3 px-3" aria-sort={ariaSort('maxDrawdownPercent')}>{sortButton('maxDrawdownPercent', 'Max DD %')}</th>
                <th className="py-3 px-3">Trades (W/L)</th>
                <th className="py-3 px-3">Total charges</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1d1d21]/60 font-mono text-xs">
              {sortedResults.map((res, index) => {
                if (!res || !res.strategy) return null;
                const isWinner = topPerformer && (topPerformer.backtestId === res.backtestId);
                const isCurrentActive = currentResult && (currentResult.backtestId === res.backtestId);
                const color = colorFor(res.backtestId);
                const netPnl = res.metrics?.netPnl ?? 0;
                const indicatorsList = Array.isArray(res.strategy?.indicators)
                  ? res.strategy.indicators.map(i => i.id).join(' • ')
                  : 'Price Rules';

                return (
                  <tr
                    key={res.backtestId}
                    className={`hover:bg-[#1d1d21]/40 transition-colors ${
                      isWinner ? 'bg-emerald-950/20' : isCurrentActive ? 'bg-cyan-950/20' : ''
                    }`}
                  >
                    {/* Strategy Name & Pills */}
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-2">
                        <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-sans font-bold text-white text-xs truncate max-w-[200px]">
                              {res.strategy.name || `Strategy ${index + 1}`}
                            </span>
                            {isWinner && (
                              <span className="matrix-badge font-sans px-1.5 rounded">
                                Highest Sharpe
                              </span>
                            )}
                            {isCurrentActive && !isWinner && (
                              <span className="text-[10px] font-sans px-1.5 py-0.2 rounded bg-cyan-500/20 text-cyan-400 font-bold border border-cyan-500/30">
                                Active Run
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] font-sans text-neutral-400 mt-0.5">
                            {indicatorsList || 'Price Rules'} • Run {res.backtestId}
                          </p>
                        </div>
                      </div>
                    </td>

                    {/* Risk Controls */}
                    <td className="py-3.5 px-3 font-sans text-[11px] text-neutral-300">
                      <div className="space-y-0.5">
                        <span className="inline-block px-1.5 py-0.5 rounded bg-[#1d1d21] text-neutral-200">
                          SL: {formatRiskSetting(res.strategy.risk?.stopLoss)}
                        </span>
                        <span className="inline-block ml-1 px-1.5 py-0.5 rounded bg-[#1d1d21] text-neutral-200">
                          TP: {formatRiskSetting(res.strategy.risk?.takeProfit)}
                        </span>
                        <div className="text-[10px] text-cyan-400 font-mono">
                          Trail: {formatRiskSetting(res.strategy.risk?.trailingStop)}
                        </div>
                      </div>
                    </td>

                    {/* Net Return & P&L */}
                    <td className="py-3.5 px-3">
                      <div className={`font-bold ${netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {signedReturn(res.metrics?.totalReturnPercent)}
                      </div>
                      <div className="text-[11px] text-neutral-400">
                        ₹{fmtInr(netPnl)}
                      </div>
                    </td>

                    {/* Sharpe Ratio */}
                    <td className="py-3.5 px-3">
                      <span className={`font-bold px-1.5 py-0.5 rounded text-xs ${
                        (res.metrics?.sharpeRatio ?? 0) >= 1.5
                          ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                          : (res.metrics?.sharpeRatio ?? 0) >= 1.0
                          ? 'bg-cyan-500/20 text-cyan-400'
                          : 'text-neutral-300'
                      }`}>
                        {fmtNum(res.metrics?.sharpeRatio)}
                      </span>
                    </td>

                    {/* Win Rate */}
                    <td className="py-3.5 px-3 text-neutral-200">
                      <div className="font-bold">{fmtPct(res.metrics?.winRate)}</div>
                      <div className="text-[10px] text-neutral-400">
                        {res.metrics?.winningTrades ?? 0}W / {res.metrics?.losingTrades ?? 0}L
                      </div>
                    </td>

                    {/* Profit Factor */}
                    <td className="py-3.5 px-3 font-bold text-neutral-200">
                      {fmtNum(res.metrics?.profitFactor)}
                    </td>

                    {/* Max Drawdown */}
                    <td className="py-3.5 px-3 text-rose-400">
                      <div className="font-bold">{fmtPct(res.metrics?.maxDrawdownPercent)}</div>
                      <div className="text-[10px] text-neutral-400">
                        ₹{fmtInr(res.metrics?.maxDrawdownAmount)}
                      </div>
                    </td>

                    {/* Trades */}
                    <td className="py-3.5 px-3 text-neutral-300">
                      <div>{res.metrics?.totalTrades ?? 0}</div>
                      <div className="text-[10px] text-neutral-400">
                        ~{fmtNum(res.metrics?.avgHoldingBars, 0)} bars hold
                      </div>
                    </td>

                    {/* Breakdown: STT is one component of total charges. */}
                    <td className="py-3.5 px-3 text-neutral-400">
                      <div>₹{fmtInr(res.costs?.totalCharges)}</div>
                      <div className="text-[10px] text-neutral-500">
                        STT: ₹{fmtInr(res.costs?.stt)}
                      </div>
                    </td>

                    {/* Action */}
                    <td className="py-3.5 px-4 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() => onApplyStrategy?.(res.strategy)}
                          className="px-2.5 py-1 bg-cyan-500 hover:bg-cyan-400 text-[#0c0c0e] font-bold text-xs rounded-lg shadow-sm active:scale-95 transition-all flex items-center gap-1 font-sans"
                          title="Copy this run's strategy into the builder. This does not run a simulation."
                        >
                          <Check className="w-3 h-3" />
                          <span>Apply</span>
                        </button>
                        {onSelectActiveResult && (
                          <button
                            type="button"
                            onClick={() => onSelectActiveResult?.(res)}
                            className="p-1 text-neutral-400 hover:text-white rounded-lg hover:bg-[#1d1d21] transition-colors font-sans"
                            title="Inspect full trade logs and price charts for this variation"
                          >
                            <ChevronRight className="w-4 h-4" />
                          </button>
                        )}
                        {allResults.length > 1 && !isCurrentActive && (
                          <button
                            type="button"
                            disabled={isRunningBatch} onClick={() => handleRemove(res.backtestId)}
                            className="p-1 text-neutral-500 hover:text-rose-400 rounded-lg hover:bg-[#1d1d21] transition-colors"
                            title="Remove variation from matrix"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
