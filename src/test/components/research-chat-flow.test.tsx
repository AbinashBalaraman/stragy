// @vitest-environment jsdom
import React from 'react';
import { JSDOM } from 'jsdom';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { AiCopilotDock } from '../../components/chat/AiCopilotDock';
import { validStrategy } from '../../server/ai/testFixtures';
import type { BacktestResponse, StrategyAST } from '../../shared/strategy/types';
import { researchChat } from '../../server/ai/researchChat';
import { requestResearchChat } from '../../client/researchChat';
import { requestScan } from '../../client/api';
import { validateStrategy } from '../../shared/strategy/schema';
vi.mock('../../client/researchChat',()=>({requestResearchChat:vi.fn()}));
vi.mock('../../client/api',()=>({requestScan:vi.fn()}));
let dom:JSDOM;
const zero=()=>({mode:'real' as const,universe:'NIFTY_50',scanned:50,matched:0,scannedAt:'2026-10-15T12:00:00Z',dataSource:'PROVENANCE_PER_SYMBOL',matches:[],requested:50,attempted:50,succeeded:50,unavailable:0,failed:0,offset:0,limit:100,errors:[],sourceCoverage:{YAHOO_PUBLIC_CHART:50},warnings:[]});
const reliantSymbol={id:7,ticker:'RELIANCE',name:'Reliance Industries',exchange:'NSE' as const,sector:'Energy',currentPrice:2900,changePercent:0.5};
const reliancePowerSymbol={id:8,ticker:'RELIANCEPOWER',name:'Reliance Power',exchange:'NSE' as const,sector:'Utilities',currentPrice:45,changePercent:-0.5};
const matched=()=>({...zero(),matched:1,matches:[{symbolId:7,ticker:'RELIANCE',name:'Reliance Industries',sector:'Energy',lastDate:'2026-10-15',lastClose:2900,changePercent:0.5,matchedRules:[],indicatorValues:{},provenance:{mode:'real' as const,source:'YAHOO_PUBLIC_CHART',symbolId:7,asOf:'2026-10-15',fetchedAt:'2026-10-15T12:00:00Z',requestedRange:{},actualRange:{start:'2024-10-15',end:'2026-10-15'},adjustment:'split',checksum:'fixture',coverage:'full',freshness:'FRESH',warnings:[],calendarVersion:'v1'}}]});
const resultFor=(strategy:StrategyAST,overrides:Record<string,unknown>={})=>({backtestId:'run-'+strategy.id,strategy,symbol:reliantSymbol,metrics:{initialCapital:100000,finalEquity:101000,netPnl:1000,totalReturnPercent:1,cagr:null,sharpeRatio:null,maxDrawdownPercent:1,totalTrades:1,unavailableReasons:{}},equityCurve:[],trades:[],costs:{},robustness:{},indicatorsData:{},bars:[],executedAt:'2026-10-15T12:00:00Z',warnings:[],provenance:{mode:'real',source:'YAHOO_PUBLIC_CHART',asOf:'2026-10-15'},...overrides} as unknown as BacktestResponse);
function send(){fireEvent.change(screen.getByLabelText('Research request'),{target:{value:'Find Nifty 50 RSI oversold now after recently overbought'}});fireEvent.click(screen.getByRole('button',{name:'Send request'}));}
function sendText(value:string){fireEvent.change(screen.getByLabelText('Research request'),{target:{value}});fireEvent.click(screen.getByRole('button',{name:'Send request'}));}
beforeEach(()=>{dom=new JSDOM('',{url:'https://research.test'});vi.stubGlobal('localStorage',dom.window.localStorage);vi.mocked(requestResearchChat).mockImplementation(input=>researchChat(input,{env:{AI_PROVIDER:'none'}}));});
afterEach(()=>{cleanup();dom.window.close();vi.clearAllMocks();vi.unstubAllGlobals();});
it('only displays generated scan data in an explicitly identified demo workspace', async () => {
  vi.mocked(requestScan).mockResolvedValue({ ...zero(), mode: 'demo', sourceCoverage: { DETERMINISTIC_DEMO_V1: 50 } });
  render(<AiCopilotDock strategy={validStrategy()} dataMode="demo" />);
  send();
  const screenCard = await screen.findByLabelText('Screen results');
  expect(screenCard.textContent).toContain('generated prices');
  expect(screen.getByText('Demo data — not observed')).toBeTruthy();
  expect(screen.queryByText('Observed public data')).toBeNull();
});
it('rejects a generated source hidden in real-mode summary coverage', async () => {
  vi.mocked(requestScan).mockResolvedValue({ ...zero(), sourceCoverage: { DETERMINISTIC_DEMO_V1: 50 } });
  render(<AiCopilotDock strategy={validStrategy()} dataMode="real" />);
  send();
  expect((await screen.findByRole('alert')).textContent).toContain('Demo results were not presented');
  expect(screen.queryByLabelText('Screen results')).toBeNull();
});
it('does not label an unobserved historical request as observed when the provider is throttling', async () => {
  vi.mocked(requestScan).mockResolvedValue({ ...zero(), asOf: '2024-03-08', succeeded: 0, unavailable: 50, sourceCoverage: {},
    errors: [{symbolId: 7, code: 'PROVIDER_HTTP', message: 'Public data HTTP 429'}] });
  render(<AiCopilotDock strategy={validStrategy()} dataMode="real" />);
  send();
  expect(await screen.findByText('No observed data available')).toBeTruthy();
  expect(screen.getByText(/observed through Unavailable/)).toBeTruthy();
  expect(screen.getByText(/limiting requests .*Try again later/)).toBeTruthy();
  expect(screen.queryByText('Observed public data')).toBeNull();
  expect(screen.queryByText(/observed through 2024-03-08/)).toBeNull();
});
it('reviews the selected ticker’s actual date rather than a later date for another stock', async () => {
  vi.mocked(requestScan).mockResolvedValue({ ...matched(), observationDates: {earliest:'2026-10-15', latest:'2026-10-16', staleSymbols:1} });
  render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} />);
  send();
  await screen.findByLabelText('Screen results');
  sendText('backtest this on RELIANCE');
  const review = await screen.findByRole('article', {name:'Backtest review'});
  expect(review.textContent).toContain('Observations through 2026-10-15');
});
it('runs an explicit read-only screen and requires a separate reviewed action before any backtest',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const apply=vi.fn(),run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onApplyVariation={apply} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');expect(requestScan).toHaveBeenCalledTimes(1);expect(apply).not.toHaveBeenCalled();expect(run).not.toHaveBeenCalled();expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Prepare backtest for RELIANCE'}));expect(await screen.findByRole('article',{name:'Backtest review'})).toBeTruthy();expect(run).not.toHaveBeenCalled();fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));await waitFor(()=>expect(run).toHaveBeenCalledTimes(1));expect(run.mock.calls[0]?.[0].rules.entry[1]?.lookback?.bars).toBe(20);expect(await screen.findByText(/Backtest completed/)).toBeTruthy();expect(apply).not.toHaveBeenCalled();});
it('does not present failed or all-unavailable data as zero matches',async()=>{vi.mocked(requestScan).mockRejectedValue(new Error('HTTP 504'));const view=render(<AiCopilotDock strategy={validStrategy()}/>);send();expect((await screen.findByRole('alert')).textContent).toContain('No zero-match conclusion');expect(screen.queryByText('0 matches in successfully evaluated stocks.')).toBeNull();view.unmount();vi.mocked(requestScan).mockResolvedValue({...zero(),succeeded:0,unavailable:50,sourceCoverage:{}});render(<AiCopilotDock strategy={validStrategy()}/>);send();await screen.findByText('No successful data coverage. Matches are unknown, not zero.');expect(screen.queryByText('0 matches in successfully evaluated stocks.')).toBeNull();});
it('rejects even empty demo scans instead of presenting them as current market answers',async()=>{vi.mocked(requestScan).mockResolvedValue({...zero(),mode:'demo'});render(<AiCopilotDock strategy={validStrategy()}/>);send();expect((await screen.findByRole('alert')).textContent).toContain('Demo results were not presented');expect(screen.queryByLabelText('Screen results')).toBeNull();});
it('aborts pending scan ownership when conversation is cleared',async()=>{let signal:AbortSignal|undefined;let finish!:(v:ReturnType<typeof zero>)=>void;vi.mocked(requestScan).mockImplementation((_input,s)=>{signal=s;return new Promise(resolve=>{finish=resolve;});});render(<AiCopilotDock strategy={validStrategy()}/>);send();await waitFor(()=>expect(screen.getAllByText(/Requesting daily price history/).length).toBeGreaterThan(0));fireEvent.click(screen.getByRole('button',{name:'New chat'}));expect(signal?.aborted).toBe(true);finish(zero());await waitFor(()=>expect(screen.queryByLabelText('Screen results')).toBeNull());});
it('prepares a reviewed backtest on the current screen only after explicit consent and refuses negation',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');const review=await screen.findByRole('article',{name:'Backtest review'});expect(within(review).getByText(/Backtest RELIANCE/)).toBeTruthy();expect(within(review).getByText(/Reliance Industries \(NSE\)/)).toBeTruthy();expect(within(review).getByText(/nothing has been run or applied/i)).toBeTruthy();expect(run).not.toHaveBeenCalled();sendText("no, don't run it");expect(await screen.findByText(/Nothing was run\. The review is still open/)).toBeTruthy();expect(run).not.toHaveBeenCalled();expect(screen.getByRole('article',{name:'Backtest review'})).toBeTruthy();sendText('use these assumptions and run');await waitFor(()=>expect(run).toHaveBeenCalledTimes(1));expect(run.mock.calls[0]?.[0].universe.symbolId).toBe(7);expect(run.mock.calls[0]?.[0].rules.entry[1]?.lookback?.bars).toBe(20);expect(await screen.findByText(/Backtest completed/)).toBeTruthy();});
it('asks for a missing or ambiguous stock instead of guessing one',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn().mockResolvedValue(undefined);render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol,reliancePowerSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this');expect(await screen.findByText(/Which stock should I test/)).toBeTruthy();expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();expect(run).not.toHaveBeenCalled();sendText('cancel');expect(await screen.findByText('No backtest was prepared. Nothing was run.')).toBeTruthy();sendText('backtest this on REL');expect(await screen.findByText(/more than one possible stock/i)).toBeTruthy();expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();expect(run).not.toHaveBeenCalled();sendText('RELIANCE');expect(await screen.findByRole('article',{name:'Backtest review'})).toBeTruthy();expect(run).not.toHaveBeenCalled();});

it('sets aside an unapproved review immediately when a new request fails, so a later run reply cannot approve it',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});vi.mocked(requestResearchChat).mockRejectedValueOnce(new Error('Provider unavailable'));sendText('change stop loss to 5%');expect(await screen.findByText(/previous backtest review was set aside/i)).toBeTruthy();expect((await screen.findByRole('alert')).textContent).toContain('Provider unavailable');expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();expect(run).not.toHaveBeenCalled();sendText('use these assumptions and run');expect(await screen.findByText(/There is no current backtest review to approve/)).toBeTruthy();expect(run).not.toHaveBeenCalled();});

it('does not treat choosing assumptions, conditional replies or mixed replies as execution consent',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');const review=await screen.findByRole('article',{name:'Backtest review'});sendText('use these assumptions');expect(await screen.findByText(/assumptions are selected, but nothing was run/i)).toBeTruthy();expect(run).not.toHaveBeenCalled();expect(screen.getByRole('article',{name:'Backtest review'})).toBeTruthy();sendText('use these assumptions but do not run');expect(await screen.findByText(/Nothing was run\. The review is still open/)).toBeTruthy();expect(run).not.toHaveBeenCalled();expect(screen.getByRole('article',{name:'Backtest review'})).toBeTruthy();sendText('use these assumptions and run');await waitFor(()=>expect(run).toHaveBeenCalledTimes(1));expect(await screen.findByText(/Backtest completed/)).toBeTruthy();expect(within(review).getByText(/Backtest RELIANCE/)).toBeTruthy();});

it('marks no run complete when the callback resolves without a validated result',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn().mockResolvedValue(undefined);render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));expect(await screen.findByText(/No headline was shown and nothing was marked complete/i)).toBeTruthy();expect(screen.queryByText(/Backtest completed/)).toBeNull();expect(screen.getByRole('article',{name:'Backtest review'})).toBeTruthy();});

it('discards a pending run and its review when the workspace changes, without announcing completion',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());let candidate:StrategyAST|undefined;let finish!:(value:BacktestResponse)=>void;const run=vi.fn((input:StrategyAST)=>{candidate=input;return new Promise<BacktestResponse>(resolve=>{finish=resolve;});});const first=validStrategy();const view=render(<AiCopilotDock strategy={first} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));await screen.findByText(/Backtest running on the reviewed assumptions/);view.rerender(<AiCopilotDock strategy={{...first,name:'Changed workspace'}} symbols={[reliantSymbol]} onResearchBacktest={run}/>);expect(await screen.findByText(/workspace changed, so the previous backtest review was set aside/i)).toBeTruthy();expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();finish(resultFor(candidate!));await new Promise(resolve=>setTimeout(resolve,30));expect(screen.queryByText(/Backtest completed/)).toBeNull();expect(screen.queryByText(/Backtest running on the reviewed assumptions/)).toBeNull();});

it('cancels a pending run without accepting its later callback',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const cancel=vi.fn();let candidate:StrategyAST|undefined;let finish!:(value:BacktestResponse)=>void;const run=vi.fn((input:StrategyAST)=>{candidate=input;return new Promise<BacktestResponse>(resolve=>{finish=resolve;});});render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run} onCancelResearch={cancel}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');const review=await screen.findByRole('article',{name:'Backtest review'});fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));await screen.findByText(/Backtest running on the reviewed assumptions/);fireEvent.click(within(review).getByRole('button',{name:'Cancel research'}));expect(cancel).toHaveBeenCalledTimes(1);expect(await screen.findByText('Research cancelled. No completed result was added to this chat.')).toBeTruthy();finish(resultFor(candidate!));await new Promise(resolve=>setTimeout(resolve,30));expect(screen.queryByText(/Backtest completed/)).toBeNull();});

it('clears a pending run when a new chat starts, without announcing the obsolete result',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const cancel=vi.fn();let candidate:StrategyAST|undefined;let finish!:(value:BacktestResponse)=>void;const run=vi.fn((input:StrategyAST)=>{candidate=input;return new Promise<BacktestResponse>(resolve=>{finish=resolve;});});render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run} onCancelResearch={cancel}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));await screen.findByText(/Backtest running on the reviewed assumptions/);fireEvent.click(screen.getByRole('button',{name:'New chat'}));expect(cancel).toHaveBeenCalledTimes(1);expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();finish(resultFor(candidate!));await new Promise(resolve=>setTimeout(resolve,30));expect(screen.queryByText(/Backtest completed/)).toBeNull();expect(screen.queryByText(/Backtest running on the reviewed assumptions/)).toBeNull();});

it('preserves an intentionally empty exit set instead of reinstating old screen exits',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const base=validStrategy();const noExit:StrategyAST={...base,rules:{...base.rules,exit:[]}};const run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate));render(<AiCopilotDock strategy={noExit} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');const review=await screen.findByRole('article',{name:'Backtest review'});expect(within(review).getByText(/No rule-based exit is configured/i)).toBeTruthy();fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));await waitFor(()=>expect(run).toHaveBeenCalledTimes(1));expect(run.mock.calls[0][0].rules.exit).toEqual([]);expect(await screen.findByText(/Backtest completed/)).toBeTruthy();});

it('refuses current exits that refer to a screen indicator with different settings',async()=>{const plan=await researchChat({message:'Find Nifty 50 RSI oversold now after recently overbought',currentStrategy:validStrategy(),originatingRevision:1,allowLocalFallback:true,history:[]},{env:{AI_PROVIDER:'none'}});if(plan.kind!=='screen')throw new Error('fixture screen expected');const altered=JSON.parse(JSON.stringify(plan)) as typeof plan;const fast=altered.strategy.indicators.find(indicator=>indicator.id==='sma_fast');if(!fast||fast.type!=='SMA')throw new Error('fixture sma_fast expected');fast.params.period=5;vi.mocked(requestResearchChat).mockResolvedValueOnce(altered);vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn();render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');fireEvent.click(screen.getByRole('button',{name:'Prepare backtest for RELIANCE'}));expect(await screen.findByText(/different settings from the screen/i)).toBeTruthy();expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();expect(run).not.toHaveBeenCalled();});

it('has no direct workspace-run or scanner shortcut in the primary conversation',async()=>{render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={vi.fn()}/>);expect(screen.queryByRole('button',{name:/Run current workspace/i})).toBeNull();expect(screen.queryByRole('button',{name:/Open scanner/i})).toBeNull();});

it('supersedes a prepared review when a later backtest asks for an unknown stock, so approval cannot run it',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});sendText('backtest this on UNKNOWN');expect(await screen.findByText(/previous backtest review was set aside/i)).toBeTruthy();expect(await screen.findByText(/Which stock should I test/)).toBeTruthy();expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();sendText('use these assumptions and run');expect(await screen.findByText(/There is no current backtest review to approve/)).toBeTruthy();expect(run).not.toHaveBeenCalled();});

it('supersedes a prepared review when a later backtest stock is ambiguous, so approval cannot run it',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol,reliancePowerSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});sendText('backtest this on REL');expect(await screen.findByText(/previous backtest review was set aside/i)).toBeTruthy();expect(await screen.findByText(/more than one possible stock/i)).toBeTruthy();expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();sendText('use these assumptions and run');expect(await screen.findByText(/There is no current backtest review to approve/)).toBeTruthy();expect(run).not.toHaveBeenCalled();});

it('completes with the engine-normalized strategy returned by the run',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>{const returned=validateStrategy(candidate).data!;expect(returned.execution).toMatchObject({executionPolicy:'next_open_long_cash_v1',liquidateAtEnd:true});return resultFor(returned);});render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));expect(await screen.findByText(/Backtest completed/)).toBeTruthy();expect(screen.getByRole('article',{name:'Backtest result'})).toBeTruthy();});

it('does not complete or render a headline when the result has different rules under the same strategy id',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>resultFor({...candidate,rules:{...candidate.rules,entry:[{...candidate.rules.entry[0],id:'changed-entry'}]}}));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');sendText('backtest this on RELIANCE');await screen.findByRole('article',{name:'Backtest review'});fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));expect(await screen.findByText(/No headline was shown and nothing was marked complete/i)).toBeTruthy();expect(screen.queryByText(/Backtest completed/)).toBeNull();expect(screen.queryByRole('article',{name:'Backtest result'})).toBeNull();});

it('does not complete or render a headline when the result ignores the reviewed cutoff',async()=>{vi.mocked(requestScan).mockResolvedValue(matched());const run=vi.fn(async(candidate:StrategyAST)=>resultFor(candidate,{provenance:{mode:'real',source:'YAHOO_PUBLIC_CHART',asOf:'2026-10-14'}}));render(<AiCopilotDock strategy={validStrategy()} symbols={[reliantSymbol]} onResearchBacktest={run}/>);send();await screen.findByText('1 matches in successfully evaluated stocks.');fireEvent.click(screen.getByRole('button',{name:'Prepare backtest for RELIANCE'}));await screen.findByRole('article',{name:'Backtest review'});fireEvent.click(screen.getByRole('button',{name:'Use these assumptions and run'}));expect(await screen.findByText(/No headline was shown and nothing was marked complete/i)).toBeTruthy();expect(screen.queryByText(/Backtest completed/)).toBeNull();expect(screen.queryByRole('article',{name:'Backtest result'})).toBeNull();});

describe('browser-scoped research memory', () => {
  const tcs = { ...reliantSymbol, id: 11, ticker: 'TCS', name: 'Tata Consultancy Services' };
  const mount = (run = vi.fn(), mode: 'real' | 'demo' = 'real') =>
    render(<AiCopilotDock strategy={validStrategy()} dataMode={mode} symbols={[reliantSymbol, tcs]} onResearchBacktest={run} />);
  async function remember(run = vi.fn()) {
    vi.mocked(requestScan).mockResolvedValue(matched());
    const view = mount(run);
    send();
    await screen.findByLabelText('Screen results');
    sendText('backtest this on RELIANCE');
    await screen.findByRole('article', {name: 'Backtest review'});
    view.unmount();
  }
  it('restores rules and cutoff but never old quotes, authorization, jobs or a pending review', async () => {
    const run = vi.fn();
    await remember(run);
    mount(run);
    expect(screen.queryByRole('article', { name: 'Backtest review' })).toBeNull();
    expect(screen.queryByLabelText('Screen results')).toBeNull();
    sendText('run it');
    expect(await screen.findByText(/no current backtest review to approve/)).toBeTruthy();
    sendText('what are we testing?');
    expect(await screen.findByText(/RELIANCE · Daily screen through 2026-10-15/)).toBeTruthy();
    sendText('same for TCS');
    const review = await screen.findByRole('article', { name: 'Backtest review' });
    expect(review.textContent).toContain('Backtest TCS');
    expect(review.textContent).toContain('2026-10-15');
    expect(review.textContent).toContain('preceding 20 completed bars');
    expect(requestResearchChat).toHaveBeenCalledTimes(1);
    expect(requestScan).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('invalidates approvals and state when switching chats or deleting this chat', async () => {
    const run = vi.fn();
    await remember(run);
    const view = mount(run);
    fireEvent.click(screen.getByRole('button', { name: 'Review again' }));
    await screen.findByRole('article', {name: 'Backtest review'});
    fireEvent.click(screen.getByRole('button', {name: 'New chat'}));
    expect(screen.queryByRole('article', {name: 'Backtest review'})).toBeNull();
    sendText('same for TCS');
    await screen.findByText(/No confirmed screen or draft/);
    fireEvent.click(screen.getByRole('button', {name: /Restore previous conversation/}));
    expect(screen.queryByRole('article', {name: 'Backtest review'})).toBeNull();
    fireEvent.click(screen.getByRole('button', {name: 'Forget context'}));
    expect(screen.getByText('backtest this on RELIANCE')).toBeTruthy();
    view.unmount();
    mount(run);
    expect(screen.queryByRole('button', {name:'Review again'})).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it('never reuses a remembered plan from a different data mode', async () => {
    await remember();
    mount(vi.fn(), 'demo');
    sendText('same for TCS');
    expect(await screen.findByText(/No confirmed screen or draft/)).toBeTruthy();
    expect(screen.queryByRole('article', {name: 'Backtest review'})).toBeNull();
  });

  it('summarizes a workspace and an unapplied proposal separately with their own risk settings', async () => {
    const run = vi.fn();
    const strategy = validStrategy({ universe: { symbolId: 7, timeframe: '1D' } });
    render(<AiCopilotDock strategy={strategy} dataMode="real" symbols={[reliantSymbol]} onResearchBacktest={run} />);
    sendText('what are we testing?');
    expect(await screen.findByText(/Workspace strategy · RELIANCE · no fixed cutoff.*Stop 2% · target 6%/)).toBeTruthy();
    sendText('set stop loss to 3%');
    await screen.findByRole('article', { name: 'Draft proposal' });
    sendText('what are we testing?');
    expect(await screen.findByText(/Draft proposal, not applied · RELIANCE · no fixed cutoff.*Stop 3% · target 6%/)).toBeTruthy();
    expect(requestResearchChat).toHaveBeenCalledTimes(1);
    expect(strategy.risk.stopLoss.value).toBe(2);
    expect(run).not.toHaveBeenCalled();
  });

  it('answers from the exact pending review after a symbol change without authorizing it', async () => {
    const run = vi.fn();
    await remember(run);
    mount(run);
    sendText('same for TCS');
    await screen.findByRole('article', {name: 'Backtest review'});
    sendText('What are we testing?');
    expect(await screen.findByText(/Screen review with workspace risk settings · TCS · cutoff 2026-10-15.*Stop 2% · target 6%/)).toBeTruthy();
    expect(requestResearchChat).toHaveBeenCalledTimes(1);
    expect(requestScan).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it('keeps local memory off the network by default and shares the validated cutoff only if enabled', async () => {
    await remember();
    mount();
    sendText('explain ATR');
    await waitFor(() => expect(requestResearchChat).toHaveBeenCalledTimes(2));
    expect(vi.mocked(requestResearchChat).mock.calls[1][0].screenContext).toBeUndefined();
    fireEvent.click(screen.getByText('Request options'));
    fireEvent.click(screen.getByLabelText(/Include active screen rules/));
    await waitFor(() => expect(screen.queryByText(/Preparing a response/)).toBeNull());
    sendText('explain the entry criteria');
    await waitFor(() => expect(requestResearchChat).toHaveBeenCalledTimes(3));
    const payload = vi.mocked(requestResearchChat).mock.calls[2][0];
    expect(payload.screenContext).toMatchObject({asOf:'2026-10-15', mode:'real', focusSymbolId:7, universe:'NIFTY_50'});
    expect(payload.history).toEqual([]);
  });

  it.each(['lock','uncheck'])('clears both sharing options and excludes local edits after %s', async action => {
    vi.stubGlobal('fetch', async () => Response.json({privateChatAvailable:true}));
    mount();
    fireEvent.click(screen.getByText('Request options'));
    const permission = await screen.findByRole('checkbox', {name:/Allow OpenRouter/});
    const share = screen.getByLabelText(/Share up to four/) as HTMLInputElement;
    const context = screen.getByLabelText(/Include active screen/) as HTMLInputElement;
    expect(share.disabled).toBe(true);
    fireEvent.click(permission);
    fireEvent.click(share);
    fireEvent.click(context);
    vi.mocked(requestResearchChat).mockImplementationOnce(async input => ({
      schemaVersion:1,kind:'conversation',message:'First answer',method:'external_ai',
      originatingRevision:input.originatingRevision ?? null,provider:{name:'openrouter',model:'fixture',aiGenerated:true},warnings:[],
    }));
    sendText('Explain a drawdown');
    await screen.findByText('First answer');
    fireEvent.click(action === 'lock' ? screen.getByRole('button',{name:'Lock private AI'}) : permission);
    expect(share.checked || context.checked).toBe(false);
    expect(share.disabled && context.disabled).toBe(true);
    sendText('set stop loss to 3%');
    await screen.findByRole('article',{name:'Draft proposal'});
    fireEvent.click(permission);
    expect(share.checked || context.checked).toBe(false);
    fireEvent.click(share);
    sendText('Explain volatility');
    await waitFor(()=>expect(requestResearchChat).toHaveBeenCalledTimes(3));
    expect(vi.mocked(requestResearchChat).mock.calls.map(([input])=>input.history)).toEqual([[],[],[]]);
  });

  it('shares only opted-in recent turns, never restored messages or local approvals', async () => {
    await remember();
    mount();
    fireEvent.click(screen.getByText('Request options'));
    fireEvent.click(screen.getByLabelText(/Share up to four/));
    sendText('run it');
    await screen.findByText(/no current backtest review to approve/);
    sendText('set stop loss to 3%');
    await screen.findByRole('article', {name:'Draft proposal'});
    expect(vi.mocked(requestResearchChat).mock.calls[1][0].history).toEqual([]);
    sendText('explain ATR');
    await waitFor(() => expect(requestResearchChat).toHaveBeenCalledTimes(3));
    const history = vi.mocked(requestResearchChat).mock.calls[2][0].history;
    expect(history).toHaveLength(2);
    expect(history?.[0]).toEqual({role:'user', text:'set stop loss to 3%'});
    expect(history?.[1].role).toBe('assistant');
    fireEvent.click(screen.getByRole('button',{name:'New chat'}));
    expect((screen.getByLabelText(/Share up to four/) as HTMLInputElement).checked).toBe(false);
  });
});

describe('builder and result context in chat', () => {
  const selected = () => validStrategy({universe:{symbolId:7, timeframe:'1D'}});
  const tcs = {...reliantSymbol, id:11, ticker:'TCS', name:'Tata Consultancy Services'};
  it('keeps a reviewed cutoff across stock changes and local clarification, and rejects invalid replacement dates', async () => {
    const run = vi.fn();
    render(<AiCopilotDock strategy={selected()} dataMode="demo" symbols={[reliantSymbol,tcs]} onResearchBacktest={run} />);
    sendText('Backtest my strategy on TCS through 2026-07-15');
    sendText('What are we testing?');
    await screen.findByText(/Workspace review · TCS · cutoff 2026-07-15/);
    sendText('same for RELIANCE');
    sendText('What are we testing?');
    await screen.findByText(/Workspace review · RELIANCE · cutoff 2026-07-15/);
    sendText('Not RELIANCE, use TCS');
    expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();
    await screen.findByText(/Which stock should I use instead/);
    sendText('TCS');
    expect(screen.getByRole('article',{name:'Backtest review'}).textContent).toContain('2026-07-15');
    sendText('Backtest my strategy on TCS as of 2026-02-31');
    sendText('run it');
    expect(screen.queryByRole('article',{name:'Backtest review'})).toBeNull();
    await screen.findByText(/Use one valid cutoff/);
    expect(requestResearchChat).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('requires approval for the exact builder snapshot, even after a stock change', async () => {
    const builder = selected();
    const run = vi.fn(async (strategy: StrategyAST) => resultFor(strategy, {symbol:tcs}));
    render(<AiCopilotDock strategy={builder} dataMode="real" symbols={[reliantSymbol, tcs]} onResearchBacktest={run} />);
    sendText('Backtest my strategy');
    const review = await screen.findByRole('article', { name: 'Backtest review' });
    expect(review.textContent).toContain('Backtest RELIANCE');
    sendText('same for TCS');
    expect(screen.getByRole('article', {name:'Backtest review'}).textContent).toContain('Backtest TCS');
    sendText('use these assumptions');
    expect(run).not.toHaveBeenCalled();
    sendText('use these assumptions and run');
    await screen.findByRole('article', {name:'Backtest result'});
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0]).toMatchObject({universe:{symbolId:11}, risk:builder.risk, rules:builder.rules});
    expect(builder.universe.symbolId).toBe(7);
    sendText('What are we testing?');
    await screen.findByText(/Completed backtest · TCS · cutoff 2026-10-15/);
    expect(requestResearchChat).not.toHaveBeenCalled();
  });
  it('keeps an old screen separate when the builder is explicitly selected', async () => {
    vi.mocked(requestScan).mockResolvedValue(matched());
    const run = vi.fn();
    render(<AiCopilotDock strategy={selected()} dataMode="real" symbols={[reliantSymbol,tcs]} onResearchBacktest={run} />);
    send();
    await screen.findByLabelText('Screen results');
    sendText('Backtest my strategy on TCS');
    const review = await screen.findByRole('article', {name:'Backtest review'});
    expect(review.textContent).toContain('Workspace strategy');
    expect(review.textContent).not.toContain('2026-10-15');
    expect(screen.getByLabelText('Research context').textContent).toContain('Saved screen');
    sendText('Backtest my strategy on UNKNOWN');
    sendText('run it');
    expect(screen.queryByRole('article', {name:'Backtest review'})).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });
  it('treats the builder as the subject only after an explicit local summary', async () => {
    const run = vi.fn();
    render(<AiCopilotDock strategy={selected()} dataMode="real" symbols={[reliantSymbol,tcs]} onResearchBacktest={run} />);
    sendText('same for TCS');
    await screen.findByText(/No confirmed screen or draft/);
    sendText('what are we testing?');
    sendText('same for TCS');
    expect((await screen.findByRole('article',{name:'Backtest review'})).textContent).toContain('Backtest TCS');
    expect(run).not.toHaveBeenCalled();
    expect(requestResearchChat).not.toHaveBeenCalled();
  });
  it('never substitutes a symbol or sends a remote prompt for a missing catalogue', async () => {
    const run = vi.fn();
    render(<AiCopilotDock strategy={selected()} symbols={[]} onResearchBacktest={run} />);
    sendText('backtest my strategy');
    await screen.findByText(/Choose Retry instruments/);
    expect(screen.queryByRole('article', {name:'Backtest review'})).toBeNull();
    expect(requestResearchChat).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('visitor draft ownership across short follow-up requests', () => {
  it('retains slippage, brokerage and one corrected value, applies only the reviewed current draft', async () => {
    const apply = vi.fn(() => true);
    const original = validStrategy();
    render(<AiCopilotDock strategy={original} onApplyVariation={apply} />);
    sendText('Set slippage to 4 bps');
    await screen.findByRole('article',{name:'Draft proposal'});
    sendText('Set brokerage to ₹10 per fill');
    const card = screen.getByRole('article',{name:'Draft proposal'});
    const candidate = () => JSON.parse(card.querySelector('pre')!.textContent!);
    expect(candidate().costs).toMatchObject({slippageBps:4,brokerageFlat:10});
    sendText('Actually, set slippage to 7 bps');
    sendText('Set stop loss to 2.75%');
    expect(candidate().costs).toMatchObject({slippageBps:7,brokerageFlat:10});
    expect(candidate().risk.stopLoss).toMatchObject({type:'percent',value:2.75});
    sendText('Do not change slippage to 55 bps');
    expect(candidate().costs.slippageBps).toBe(7);
    expect(apply).not.toHaveBeenCalled();
    sendText('Apply this draft');
    await waitFor(()=>expect(apply).toHaveBeenCalledTimes(1));
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({costs:expect.objectContaining({slippageBps:7,brokerageFlat:10})}));
    expect(requestResearchChat).not.toHaveBeenCalled();
  });

  it('does not carry pending changes into a different Builder revision', async () => {
    const apply=vi.fn(()=>true);
    const original=validStrategy();
    const view=render(<AiCopilotDock strategy={original} onApplyVariation={apply} />);
    sendText('Set slippage to 4 bps');
    await screen.findByRole('article',{name:'Draft proposal'});
    view.rerender(<AiCopilotDock strategy={{...original,name:'Separate manual draft',costs:{...original.costs,slippageBps:6}}} onApplyVariation={apply} />);
    sendText('Apply this draft');
    expect(apply).not.toHaveBeenCalled();
    sendText('Set brokerage to ₹10 per fill');
    const card=await screen.findByRole('article',{name:'Draft proposal'});
    expect(JSON.parse(card.querySelector('pre')!.textContent!).costs).toMatchObject({slippageBps:6,brokerageFlat:10});
    expect(requestResearchChat).not.toHaveBeenCalled();
  });
});
