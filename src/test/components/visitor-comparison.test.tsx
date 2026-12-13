// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrategyComparisonView } from '../../components/results/StrategyComparisonView';
import {
  resolveVisitorComparison, sortVisitorComparisonRuns, visitorComparison,
  type VisitorComparisonDisplayState, type VisitorComparisonRequest, type VisitorComparisonSelection,
} from '../../client/visitorComparison';
import { planGeneratedBatch,verifiedBatchResult } from '../../client/comparisonBatch';
import { simulate } from '../../server/backtest/engine';
import type { BacktestResponse } from '../../shared/strategy/types';
import { bars, strategy } from '../fixtures/research';

const requestBacktest = vi.hoisted(() => vi.fn());
vi.mock('../../client/api', async importOriginal => ({
  ...(await importOriginal<typeof import('../../client/api')>()), requestBacktest,
}));

const original = simulate(strategy(), bars([[100,101,99,100],[110,112,109,111],[120,121,119,120]]),
  { initialCapital: 10000, robustness: false });
original.strategy.id = 'same-name-and-strategy-id';
original.strategy.name = 'Same visible name';
original.provenance = { source: 'FIXTURE', checksum: 'fixed-checksum', mode: 'demo',
  symbolId: original.symbol.id, adjustment: 'unadjusted', calendarVersion: 'fixture' };
original.manifest = { engineVersion: original.engineVersion, executionPolicy: original.executionPolicy,
  initialCapital: 10000, feeSchedule: 'illustrative-unverified', feeVerified: false };

function run(backtestId: string, totalReturnPercent: number, sharpeRatio: number | null): BacktestResponse {
  const clone = structuredClone(original);
  clone.backtestId = backtestId;
  clone.metrics = { ...clone.metrics, totalReturnPercent, sharpeRatio, netPnl: totalReturnPercent * 100 };
  return clone;
}
const base = run('run-baseline', 12, null);
const other = run('run-very-good', 28, 0.5);
const third = run('run-other', -3, 3);
const incompatible = run('run-remote-looking-fixture', 999, 999);
incompatible.provenance = { ...(incompatible.provenance as object), checksum: 'mismatched-local-fixture' };
const compared = [base, other, third, incompatible];

function request(text: string, requestId = 1, baselineRunId = base.backtestId): VisitorComparisonRequest {
  const action = visitorComparison(text);
  if (!action || !('selection' in action)) throw new Error('Expected comparison instruction: ' + text);
  return { requestId, baselineRunId, selection: action.selection };
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  requestBacktest.mockClear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('exact visitor comparison grammar', () => {
  it.each<[string, VisitorComparisonSelection]>([
    ['Sort comparison by net return descending', { operation: 'sort', key: 'totalReturnPercent', direction: 'desc' }],
    ['Sort the comparison matrix by Sharpe ratio lowest first', { operation: 'sort', key: 'sharpeRatio', direction: 'asc' }],
    ['Please sort matrix by net P&L asc.', { operation: 'sort', key: 'netPnl', direction: 'asc' }],
    ['Could you sort comparison by max drawdown?', { operation: 'sort', key: 'maxDrawdownPercent', direction: 'asc' }],
    ['Sort comparison grid by win rate', { operation: 'sort', key: 'winRate', direction: 'desc' }],
    ['Inspect comparison run Run-Exact-ID', { operation: 'inspect', runId: 'Run-Exact-ID' }],
    ['Inspect run "run-very-good" in the comparison matrix', { operation: 'inspect', runId: 'run-very-good' }],
    ['Remove comparison run ID "run-very-good" from comparison', { operation: 'remove', runId: 'run-very-good' }],
    ['Hide comparison series for run run-very-good', { operation: 'series', runId: 'run-very-good', visible: false }],
    ['Show comparison overlay for run run-very-good', { operation: 'series', runId: 'run-very-good', visible: true }],
    ['Show comparison drawdown chart', { operation: 'chart', metric: 'drawdown' }],
    ['Show the comparison equity overlay', { operation: 'chart', metric: 'equity' }],
  ])('parses an explicit comparison action: %s', (text, selection) => {
    expect(visitorComparison(text)).toEqual({ selection });
  });
  it.each([
    'Inspect comparison run 2', 'Inspect comparison run run-very-good?',
    'Inspect comparison run Same visible name', 'Inspect comparison run run-very-good on INFY',
    'Remove comparison run run-very-good', 'Remove comparison run all from comparison',
    'Remove run run-very-good from comparison; clear run history',
    'Remove run run-very-good from comparison and rerun',
    'Remove run run-very-good and run-other from comparison',
    'Sort comparison by profit factor', 'Sort comparison by net return and Sharpe',
    "Do not remove comparison run run-very-good from comparison",
    'Never hide comparison series for run run-very-good', 'Hide comparison series for run 2',
    'Hide comparison drawdown chart', 'Show comparison series for run run-very-good\nand save',
  ])('clarifies without selecting a row or running another action: %s', text => {
    expect(visitorComparison(text)).toEqual({ clarify: expect.any(String) });
  });
  it.each([
    'Compare my last two runs', 'Open the comparison matrix', 'Delete run run-very-good',
    'Remove my latest strategy', 'Start a parameter sweep', 'Show trades', 'What is max drawdown?',
  ])('leaves ordinary other commands untouched: %s', text => {
    expect(visitorComparison(text)).toBeNull();
  });
});

describe('bound immutable-row resolution', () => {
  it('matches exact IDs, not strategy IDs, display name, prefix or case and requires verified compatible context', () => {
    expect(resolveVisitorComparison(request('Inspect comparison run run-very-good'), base, compared))
      .toMatchObject({ ok: true, target: other });
    for (const id of ['run-very', 'RUN-VERY-GOOD', 'another', 'same-name-and-strategy-id']) {
      expect(resolveVisitorComparison(request('Inspect comparison run ' + id), base, compared))
        .toMatchObject({ ok: false, message: expect.stringMatching(/not loaded/) });
    }
    const remove = request('Remove comparison run run-remote-looking-fixture from comparison');
    expect(resolveVisitorComparison(remove, base, compared)).toMatchObject({ ok: false, message: expect.stringMatching(/excluded/) });
    expect(resolveVisitorComparison(request('Inspect comparison run run-very-good'), base, [other, structuredClone(other)]))
      .toMatchObject({ ok: false, message: expect.stringMatching(/More than one loaded record/) });
  });
  it('rejects a stale baseline, no pair, active baseline removal, and invalid request IDs', () => {
    const sort = request('Sort comparison by net return descending');
    expect(resolveVisitorComparison(sort, third, compared)).toMatchObject({ ok: false, message: expect.stringMatching(/baseline changed/) });
    expect(resolveVisitorComparison(sort, base, [incompatible])).toMatchObject({ ok: false, message: expect.stringMatching(/No verified compatible/) });
    expect(resolveVisitorComparison({ ...sort, requestId: 0 }, base, compared)).toMatchObject({ ok: false });
    expect(resolveVisitorComparison(request('Remove comparison run run-baseline from comparison'), base, compared))
      .toMatchObject({ ok: false, message: expect.stringMatching(/active baseline/) });
  });
  it('sorts both directions with unreported or nonfinite metrics last without changing the source', () => {
    const unknown = run('unknown', 0, Infinity);
    const list = [base, other, third, unknown];
    expect(sortVisitorComparisonRuns(list, 'sharpeRatio', true)).toEqual([other, third, base, unknown]);
    expect(sortVisitorComparisonRuns(list, 'sharpeRatio', false)).toEqual([third, other, base, unknown]);
    expect(list).toEqual([base, other, third, unknown]);
  });
});

describe('comparison controls through the actual matrix component', () => {
  const gridIds = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map(row => row.textContent?.match(/Run (run-[a-z-]+)/)?.[1]);
  it('sorts compatible rows like the manual control without touching excluded rows, reruns or saved runs', () => {
    const update = vi.fn();
    render(<StrategyComparisonView activeResult={base} comparisonResults={compared} onUpdateComparisonList={update}
      visitorSelection={request('Sort comparison by net return ascending')} />);
    expect(gridIds()).toEqual(['run-other', 'run-baseline', 'run-very-good']);
    fireEvent.click(screen.getByRole('button', { name: 'Net Return' }));
    expect(gridIds()).toEqual(['run-very-good', 'run-baseline', 'run-other']);
    expect(screen.getByLabelText('Comparison compatibility')).toHaveTextContent('Excluded from rankings and overlays: 1');
    expect(update).not.toHaveBeenCalled();
    expect(requestBacktest).not.toHaveBeenCalled();
  });

  it('inspects the exact existing result once and never requests a backtest', () => {
    const inspect = vi.fn();
    const selection = request('Inspect comparison run run-very-good');
    const { rerender } = render(<StrategyComparisonView activeResult={base} comparisonResults={compared}
      onSelectActiveResult={inspect} visitorSelection={selection} />);
    rerender(<StrategyComparisonView activeResult={base} comparisonResults={[...compared]}
      onSelectActiveResult={inspect} visitorSelection={selection} />);
    expect(inspect).toHaveBeenCalledExactlyOnceWith(other);
    expect(requestBacktest).not.toHaveBeenCalled();
  });

  it('does not silently use a comparison row as a substitute for an absent active baseline', () => {
    const inspect = vi.fn();
    render(<StrategyComparisonView comparisonResults={compared} onSelectActiveResult={inspect}
      visitorSelection={request('Inspect comparison run run-very-good')} />);
    expect(screen.getByText(/comparison baseline changed or is not available/)).toBeTruthy();
    expect(inspect).not.toHaveBeenCalled();
    expect(requestBacktest).not.toHaveBeenCalled();
  });

  it('only removes from the comparison after the named review confirms; there is no history mutation', () => {
    const update = vi.fn(), picked = vi.fn();
    const { rerender } = render(<StrategyComparisonView activeResult={base} comparisonResults={compared}
      onUpdateComparisonList={update} onSelectActiveResult={picked}
      visitorSelection={request('Remove comparison run run-very-good from comparison')} />);
    const review = () => within(screen.getByRole('region', { name: 'Review removal from comparison' }));
    expect(review().getByText('run-very-good')).toBeTruthy();
    expect(review().getByText('Run history, saved strategies and the active baseline will not change.')).toBeTruthy();
    expect(update).not.toHaveBeenCalled();
    fireEvent.click(review().getByRole('button', { name: 'Keep run' }));
    expect(update).not.toHaveBeenCalled();
    rerender(<StrategyComparisonView activeResult={base} comparisonResults={compared} onUpdateComparisonList={update}
      onSelectActiveResult={picked} visitorSelection={request('Remove comparison run run-very-good from comparison', 2)} />);
    fireEvent.click(review().getByRole('button', { name: 'Remove from comparison' }));
    expect(update).toHaveBeenCalledExactlyOnceWith([base, third, incompatible]);
    expect(screen.getByText('Removed run run-very-good from this comparison only. Run history is unchanged.')).toBeTruthy();
    expect(picked).not.toHaveBeenCalled();
    expect(requestBacktest).not.toHaveBeenCalled();
  });

  it('disables removal if the reviewed row is removed or replaced by any new record, even with the same ID', () => {
    const update = vi.fn();
    const selection = request('Remove comparison run run-very-good from comparison');
    const { rerender } = render(<StrategyComparisonView activeResult={base} comparisonResults={compared}
      onUpdateComparisonList={update} visitorSelection={selection} />);
    rerender(<StrategyComparisonView activeResult={base} comparisonResults={[base, structuredClone(other), third]}
      onUpdateComparisonList={update} visitorSelection={selection} />);
    expect(screen.getByRole('button', { name: 'Remove from comparison' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('The reviewed row changed or is no longer loaded.');
    fireEvent.click(screen.getByRole('button', { name: 'Remove from comparison' }));
    expect(update).not.toHaveBeenCalled();
    expect(requestBacktest).not.toHaveBeenCalled();
  });

  it('selects drawdown and individually shows/hides exact run overlays without starting any jobs', () => {
    const update = vi.fn();
    const props = { activeResult: base, comparisonResults: compared, onUpdateComparisonList: update };
    const { rerender } = render(<StrategyComparisonView {...props} visitorSelection={request('Show comparison drawdown chart')} />);
    expect(screen.getByRole('button', { name: 'Drawdown %' })).toHaveAttribute('aria-pressed', 'true');
    const switchFor = (id: string) => screen.getByRole('button', { name: new RegExp('Run ' + id + '$') });
    rerender(<StrategyComparisonView {...props} visitorSelection={request('Hide comparison series for run run-very-good', 2)} />);
    expect(switchFor('run-very-good')).toHaveAttribute('aria-pressed', 'false');
    expect(switchFor('run-other')).toHaveAttribute('aria-pressed', 'true');
    rerender(<StrategyComparisonView {...props} visitorSelection={request('Hide comparison series for run run-other', 3)} />);
    expect(switchFor('run-very-good')).toHaveAttribute('aria-pressed', 'false');
    expect(switchFor('run-other')).toHaveAttribute('aria-pressed', 'false');
    rerender(<StrategyComparisonView {...props} visitorSelection={request('Show comparison series for run run-very-good', 4)} />);
    expect(switchFor('run-very-good')).toHaveAttribute('aria-pressed', 'true');
    expect(switchFor('run-other')).toHaveAttribute('aria-pressed', 'false');
    expect(switchFor('run-baseline')).toHaveAttribute('aria-pressed', 'true');
    expect(update).not.toHaveBeenCalled();
    expect(requestBacktest).not.toHaveBeenCalled();
  });

  it('restores only display state after unmount, then resets when the eligible cohort changes', () => {
    let saved: VisitorComparisonDisplayState | undefined;
    const capture = (value: VisitorComparisonDisplayState) => { saved = value; };
    const initial = render(<StrategyComparisonView activeResult={base} comparisonResults={compared}
      onDisplayStateChange={capture} />);
    fireEvent.click(screen.getByRole('button', { name: 'Drawdown %' }));
    fireEvent.click(screen.getByRole('button', { name: /Run run-very-good$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Net Return' }));
    expect(saved).toMatchObject({ chartMetric: 'drawdown', sortKey: 'totalReturnPercent', visibleSeries: { 'run-very-good': false } });
    initial.unmount();
    const returned = render(<StrategyComparisonView activeResult={base} comparisonResults={[third, incompatible, other, base]}
      displayState={saved} onDisplayStateChange={capture} />);
    expect(screen.getByRole('button', { name: 'Drawdown %' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Run run-very-good$/ })).toHaveAttribute('aria-pressed', 'false');
    expect(gridIds()).toEqual(['run-very-good', 'run-baseline', 'run-other']);
    const previous = saved;
    returned.rerender(<StrategyComparisonView activeResult={base} comparisonResults={[base, other]}
      displayState={previous} onDisplayStateChange={capture} />);
    expect(screen.getByRole('button', { name: 'Portfolio Equity' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /Run run-very-good$/ })).toHaveAttribute('aria-pressed', 'true');
    expect(saved).toMatchObject({ chartMetric: 'equity', sortKey: 'sharpeRatio', visibleSeries: {} });
    expect(saved?.scopeKey).not.toBe(previous?.scopeKey);
    expect(screen.queryByRole('region', { name: 'Review removal from comparison' })).toBeNull();
    expect(requestBacktest).not.toHaveBeenCalled();
  });


  it('shows the exact risk units in both matrix and podium and does not invent disabled targets', () => {
    const units = structuredClone(other);
    units.metrics.maxDrawdownPercent = 1;
    units.strategy.risk.stopLoss = { type: 'points', value: 7.5 };
    units.strategy.risk.takeProfit = { type: 'rr', value: 2 };
    units.strategy.risk.trailingStop = { type: 'atr', value: 1.75, atrPeriod: 21 };
    const off = structuredClone(base);
    off.metrics.maxDrawdownPercent = 10;
    off.strategy.risk.stopLoss = { type: 'percent', value: 1.25 };
    off.strategy.risk.takeProfit = null;
    off.strategy.risk.trailingStop = null;
    render(<StrategyComparisonView activeResult={off} comparisonResults={[off, units]} />);
    const table = within(screen.getByRole('table'));
    expect(table.getByText('SL: 7.5 points')).toBeTruthy();
    expect(table.getByText('TP: 2R')).toBeTruthy();
    expect(table.getByText('Trail: 1.75×ATR(21)')).toBeTruthy();
    expect(table.getByText('SL: 1.25%')).toBeTruthy();
    expect(table.getByText('TP: Off')).toBeTruthy();
    expect(table.getByText('Trail: Off')).toBeTruthy();
    expect(table.queryByText('TP: 14%')).toBeNull();
    expect(screen.getByText('SL 7.5 points • Trail 1.75×ATR(21)')).toBeTruthy();
  });


  it('describes the existing bounded manual sweeps without duplicate or absolute-range claims', () => {
    render(<StrategyComparisonView activeResult={base} comparisonResults={compared} />);
    expect(screen.getByText('Review a generated sweep:')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review rerun (2–4 matrix runs)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop-loss sweep (0.8×, 1×, 1.2× current)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Trailing-stop sweep (0.8×, 1×, 1.2× current)' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Compare the first 4 templates' })).toHaveLength(1);
    expect(screen.queryByText(/Supertrend vs Golden Cross|Institutional Archetypes|Parallel Sweeps/)).toBeNull();
    expect(requestBacktest).not.toHaveBeenCalled();
  });

});

describe('review-only generated comparison batches',()=>{
  function verified(id:string){
    const row=run(id,10,1);
    row.strategy.id=undefined;
    row.manifest={...row.manifest as object,seed:17};
    row.provenance={...row.provenance as object,source:'DETERMINISTIC_DEMO_V1',checksum:'7'.repeat(64),asOf:row.bars.at(-1)!.date,
      evaluationRange:{start:row.bars[0].date,end:row.bars.at(-1)!.date}};
    return row;
  }
  it.each([
    'Do not prepare comparison stop-loss sweep','Confirm 4 generated backtests',
    'Prepare comparison trailing-stop sweep; repeat','Prepare comparison rerun and delete a strategy',
    'Prepare comparison stop-loss sweep if I win','Run comparison rerun','Prepare comparison stop-loss sweep?',
  ])('never takes text as batch approval: %s',sample=>{
    expect(visitorComparison(sample)).toEqual({clarify:expect.any(String)});
  });
  it('refuses incompatible, missing, ambiguous, stale or oversized reruns; never chooses a subset',()=>{
    const first=verified('a'),second=verified('b'),numbers=['c','d','e'].map(verified);
    const attempt=(list:BacktestResponse[])=>resolveVisitorComparison(request('Prepare comparison rerun',1,'a'),first,list);
    expect(attempt([first,second])).toMatchObject({ok:true});
    for(const list of [[first],[first,second,second],[first,structuredClone(first),second],[first,other],[first,second,...numbers]]){
      expect(attempt(list)).toMatchObject({ok:false});
    }
    expect(resolveVisitorComparison(request('Prepare comparison rerun',1,'x'),first,[second])).toMatchObject({ok:false});
    second.provenance={...second.provenance as object,mode:'real'};
    expect(attempt([first,second])).toMatchObject({ok:false});
  });
  it('does not invent stops or queue a batch when the matrix would overflow',()=>{
    const first=verified('a');
    expect(resolveVisitorComparison(request('Prepare comparison trailing-stop sweep',1,'a'),first,[])).toMatchObject({ok:false});
    const command=request('Prepare comparison template sweep',1,'a');
    expect(resolveVisitorComparison(command,first,[])).toMatchObject({ok:true});
    expect(resolveVisitorComparison(command,first,'bcdefghij'.split('').map(verified))).toMatchObject({ok:false});
  });
  it('does not accept a stale reviewed list or send any job after cancellation',()=>{
    const first=verified('a'),second=verified('b'),update=vi.fn();
    const selection=request('Prepare comparison stop-loss sweep',1,'a');
    const tree=render(<StrategyComparisonView activeResult={first} comparisonResults={[second]} visitorSelection={selection} onUpdateComparisonList={update}/>);
    const submit=()=>screen.getByRole('button',{name:'Run 3 generated backtests'});
    expect(submit()).toBeEnabled();
    tree.rerender(<StrategyComparisonView activeResult={first} comparisonResults={[]} visitorSelection={selection} onUpdateComparisonList={update}/>);
    expect(submit()).toBeDisabled();
    fireEvent.click(screen.getByRole('button',{name:'Cancel batch'}));
    expect(screen.queryByRole('region',{name:'Review generated comparison'})).toBeNull();
    expect(requestBacktest).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
  it.each(['ticker','calendar','price','timestamp'])('requires the same generated basis for template results: %s',field=>{
    const first=verified('first'),other=verified('other');
    const plan=planGeneratedBatch('templates',first,[]);
    if(!plan.ok)throw new Error(plan.message);
    expect(verifiedBatchResult(plan,0,other)).toBe(true);
    if(field==='ticker') other.symbol.ticker='UNRELATED';
    if(field==='calendar') other.provenance={...other.provenance as object,calendarVersion:'changed'};
    if(field==='price') other.bars[1].high++;
    if(field==='timestamp') other.bars[1].timestamp++;
    expect(verifiedBatchResult(plan,0,other)).toBe(false);
  });
  it.each(['list','baseline'])('invalidates a pending response if the %s is replaced with the same IDs',async which=>{
    const first=verified('a'),list=[verified('b')],update=vi.fn();
    let complete!:(r:BacktestResponse)=>void;
    requestBacktest.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
    const selection=request('Prepare comparison stop-loss sweep',1,'a');
    const view=(r:BacktestResponse,rows:BacktestResponse[])=> <StrategyComparisonView activeResult={r} comparisonResults={rows} visitorSelection={selection} onUpdateComparisonList={update}/>;
    const tree=render(view(first,list));
    fireEvent.click(screen.getByRole('button',{name:'Run 3 generated backtests'}));
    expect(requestBacktest).toHaveBeenCalledTimes(1);
    tree.rerender(which==='list'?view(first,[...list]):view(structuredClone(first),list));
    expect(requestBacktest.mock.calls[0][1].aborted).toBe(true);
    await act(async()=>{complete(verified('new'));});
    expect(requestBacktest).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
  });
  it('does not use the observed path if mode is unknown',()=>{
    const first=verified('a');
    first.provenance=undefined;
    render(<StrategyComparisonView activeResult={first} comparisonResults={[]} onUpdateComparisonList={vi.fn()}/>);
    fireEvent.click(screen.getByRole('button',{name:/Stop-loss sweep/}));
    expect(screen.getByText(/Use a verified, completed generated backtest/)).toBeTruthy();
    expect(requestBacktest).not.toHaveBeenCalled();
  });
  it('stops at the first mismatched result without merging a partial batch',async()=>{
    const first=verified('a'),update=vi.fn();
    const wrong=verified('wrong');
    wrong.manifest={...wrong.manifest as object,seed:999};
    requestBacktest.mockResolvedValueOnce(verified('good')).mockResolvedValueOnce(wrong);
    render(<StrategyComparisonView activeResult={first} comparisonResults={[]} visitorSelection={request('Prepare comparison stop-loss sweep',1,'a')} onUpdateComparisonList={update}/>);
    fireEvent.click(screen.getByRole('button',{name:'Run 3 generated backtests'}));
    expect(await screen.findByText(/No partial batch was added/)).toBeTruthy();
    expect(requestBacktest).toHaveBeenCalledTimes(2);
    expect(requestBacktest.mock.calls[0][0].risk.stopLoss.value).toBe(16);
    expect(requestBacktest.mock.calls[0][2]).toMatchObject({requireDemo:true,initialCapital:10000,asOf:first.bars.at(-1)!.date,seed:17});
    expect(update).not.toHaveBeenCalled();
  });
});

describe('comparison display uses financial labels, not performance claims',()=>{
  it.each([[-1,-5],[3,1],[0,0]])('shows one sign for net returns %s and %s, and names the actual metric',(x,y)=>{
    const first=run('worst-sharpe',x,-10),second=run('highest-sharpe',y,-1);
    first.strategy.name='First run'; second.strategy.name='Second run';
    const {container}=render(<StrategyComparisonView activeResult={first} comparisonResults={[first,second]}/>);
    expect(screen.getAllByText('Highest Sharpe').length).toBeGreaterThan(0);
    expect(screen.getByRole('columnheader',{name:'Total charges'})).toBeTruthy();
    expect(screen.getByText('Highest net return')).toBeTruthy();
    expect(container.textContent).not.toMatch(/Winner|Indian Taxes|Highest Absolute|\+\+|\+-|\+0\.0%/i);
    if(x<0)expect(screen.getAllByText('-5.0%').length).toBeGreaterThanOrEqual(1);
    if(x>0)expect(screen.getAllByText('+3.0%').length).toBeGreaterThanOrEqual(1);
  });
});
