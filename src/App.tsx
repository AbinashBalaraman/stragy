import {resolveVisitorComparison,type VisitorComparisonRequest,type VisitorComparisonDisplayState} from './client/visitorComparison';
import type { VisitorAnalyticsSelection } from './client/visitorAnalytics';
import { DEFAULT_VISITOR_SCANNER_SCOPE, type VisitorScannerSelection,type VisitorScannerScope,type VisitorScannerRow } from './client/visitorScanner';
import { downloadRunEvidence } from './components/results/RunEvidence';
import { runVisitorDownload, type VisitorAction } from './client/visitorActions';
import { compareCompatibility, consolidateComparisonRuns } from './client/comparisonCompatibility';
import React, { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { useInstruments } from './client/useInstruments';
import { StrategyAST, BacktestResponse } from './shared/strategy/types';
import { STRATEGY_TEMPLATES } from './shared/strategy/templates';
import { loadWorkspaceState, saveWorkspaceWithLock, snapshotStrategy, RequestOwner, WORKSPACE_KEY, type WorkspaceRevision } from './client/workspace';
import { scannerBacktestOptions } from './components/scanner/scannerRequestContext';
import { requestBacktest } from './client/api';
import type { RunRequestOptions } from './client/api';
import {checkWindow, defaultWindow} from './client/testWindow';
import {RunShelf} from './components/layout/RunShelf';
import { AppShell, type AppView } from './components/layout/AppShell';
import { SymbolSearchSelector } from './components/layout/SymbolSearchSelector';
import { commitStrategyLibrary, getSavedStrategy, readStrategyLibrary } from './client/strategyLibrary';
import { parseBacktestResult } from './shared/contracts/research';
import { StrategyBuilder } from './components/strategy/StrategyBuilder';
import { MarketScannerView } from './components/scanner/MarketScannerView';

// Split secondary views and the chat docks (including chart OCR/recharts) out
// of the initial bundle. They load on first visit and the chat stays mounted
// once opened so its local conversation state survives tab switches.
const SettingsView = lazy(() => import('./components/settings/SettingsView').then(module => ({ default: module.SettingsView })));
const AiCopilotDock = lazy(() => import('./components/chat/AiCopilotDock').then(module => ({ default: module.AiCopilotDock })));
const AgentChatDock = lazy(() => import('./components/chat/AgentChatDock').then(module => ({ default: module.AgentChatDock })));
const ResultsDashboard = lazy(() => import('./components/results/ResultsDashboard').then(module => ({ default: module.ResultsDashboard })));
const StrategyLibraryView = lazy(() => import('./components/library/StrategyLibraryView').then(module => ({ default: module.StrategyLibraryView })));
const ViewLoading = ({ label }: { label: string }) => <div role="status" className="p-4 text-sm text-slate-400">{label}</div>;


type RunSource = 'Builder' | 'Scanner' | 'Rerun' | 'Chat';
interface FailedAttempt {
  source: RunSource;
  snapshot: StrategyAST;
  options: RunRequestOptions;
  message: string;
}

export default function App() {
  const [analyticsView,setAnalyticsView] = useState<{runId:string;requestId:number;selection:VisitorAnalyticsSelection}>();
  const [matrixRequest,setMatrixRequest]=useState<VisitorComparisonRequest>();
  const [matrixDisplay,setMatrixDisplay]=useState<VisitorComparisonDisplayState>();
  const viewSerial=useRef(0);
  const [activeTab, setActiveTab] = useState<AppView>('builder');
  const [chatMounted,setChatMounted] = useState(false);
  const {symbols, dataMode, status: instrumentStatus, retry} = useInstruments();
  const [initialWorkspace] = useState(() => loadWorkspaceState(() => localStorage, STRATEGY_TEMPLATES[0].strategy, { deferLegacyCommit: true }));
  const [strategy, setStrategy] = useState<StrategyAST>(initialWorkspace.strategy);
  const [scannerScope,setScannerScope] = useState<VisitorScannerScope>(DEFAULT_VISITOR_SCANNER_SCOPE);
  const [scannerSelection,setScannerSelection] = useState<VisitorScannerSelection>();
  const [scannerRow,setScannerRow] = useState<VisitorScannerRow>();
  const [pausedDraft,setPausedDraft] = useState<StrategyAST>();
  const resetScanner = () => {
    setPausedDraft(undefined); setScannerRow(undefined); setScannerSelection(undefined);
    setScannerScope(DEFAULT_VISITOR_SCANNER_SCOPE);
  };
  const navigate = (view: AppView) => {
    // A demo scanner that the visitor just used may retain its completed rows
    // while the chat is visible. Observed screens never run behind the chat.
    if (view === 'chat' && activeTab === 'scanner' && dataMode === 'demo') setPausedDraft(strategy);
    else if (view !== 'chat' || dataMode !== 'demo') setPausedDraft(undefined);
    setAnalyticsView(undefined);
    setMatrixRequest(undefined);
    if (view === 'scanner') setScannerSelection(undefined);
    if (view === 'chat') setChatMounted(true);
    setActiveTab(view);
  };
  const openScanner = (selection: VisitorScannerSelection) => {
    setScannerSelection(selection);
    setPausedDraft(undefined);
    setActiveTab('scanner');
  };
  const reviewScannerRow = (row:VisitorScannerRow) => {
    setScannerRow(row);
    navigate('chat');
  };

  const savedRevision = useRef<WorkspaceRevision>(initialWorkspace.revision);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const saveGeneration = useRef(0);
  const currentSymbolId = strategy.universe.symbolId;
  const [backtestResult, setBacktestResult] = useState<BacktestResponse | null>(null);
  const [runDraftSignature, setRunDraftSignature] = useState<string | null>(null);
  const [previousStrategy, setPreviousStrategy] = useState<StrategyAST | null>(null);
  const compactOrPending = useRef(false);
  const [testWindow,setTestWindow] = useState(defaultWindow);
  const [shelfSelection,setShelfSelection] = useState(0);
  const [shelf,setShelf] = useState<BacktestResponse[]>([]);
  const [recent,setRecent] = useState<BacktestResponse[]>([]);
  const [resultTab,setResultTab] = useState<'overview'|'compare'|'robustness'|'costs'|'trades'>('overview');
  const [comparisonResults, setComparisonResults] = useState<BacktestResponse[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [failed, setFailed] = useState<FailedAttempt | null>(null);
  const resultsPanel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failed && resultsPanel.current) resultsPanel.current.scrollTop = 0;
  }, [failed]);
  const [runError, setRunError] = useState('');
  const [saveStatus, setSaveStatus] = useState('Saving');
  const [newChat, setNewChat] = useState(0);
  const [agentReady, setAgentReady] = useState(false);
  useEffect(() => {
    let active = true;
    fetch('/api/ai/status', { mode: 'same-origin', redirect: 'error', cache: 'no-store' })
      .then(response => response.ok ? response.json() : null)
      .then(status => { if (active && status?.privateChatAvailable === true) setAgentReady(true); })
      .catch(() => { /* keep the local conversation when status is unavailable */ });
    return () => { active = false; };
  }, []);
  const owner = useRef(new RequestOwner());
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    const generation = ++saveGeneration.current;
    let mounted = true;
    setSaveStatus('Saving locally');
    saveQueue.current = saveQueue.current.catch(() => {}).then(async () => {
      if (generation !== saveGeneration.current) return;
      const saved = await saveWorkspaceWithLock(localStorage, strategy, savedRevision.current);
      savedRevision.current = saved.revision;
      if (mounted && generation === saveGeneration.current) setSaveStatus(saved.recoveryRetained ? 'Saved locally; rejected workspace retained in a recovery backup' : 'Saved locally');
    }).catch(error => {
      if (mounted && generation === saveGeneration.current) setSaveStatus('Not saved: ' + (error as Error).message);
    });
    return () => { mounted = false; };
  }, [strategy]);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === WORKSPACE_KEY && event.newValue !== savedRevision.current) setSaveStatus('Not saved: another tab changed this workspace. Your draft is retained; export it before replacing or reloading.');
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);
  useEffect(() => () => {controller.current?.abort(); owner.current.invalidate();}, []);
  const canRun = symbols.some(symbol => symbol.id === currentSymbolId);
  const invalidateRun = () => {owner.current.invalidate(); controller.current?.abort(); setIsLoading(false);};
  const changeStrategy = (next: StrategyAST) => { invalidateRun(); setPreviousStrategy(strategy); setStrategy(next); };
  const undoDraftChange = () => { if (previousStrategy) { invalidateRun(); setStrategy(previousStrategy); setPreviousStrategy(null); } }; 
  const handleSymbolChange = (symbolId: number) => changeStrategy(snapshotStrategy(strategy, symbolId));
  const runSnapshot = async (input: StrategyAST, source: RunSource = 'Builder', options: RunRequestOptions = {}): Promise<BacktestResponse | null> => {
    compactOrPending.current = true;
    setMatrixRequest(undefined);
    setAnalyticsView(undefined);
    const inputSignature = JSON.stringify(input);
    let snapshot: StrategyAST;
    try { snapshot = snapshotStrategy(input); } catch (error) { setRunError((error as Error).message); throw error; }
    controller.current?.abort(); controller.current = new AbortController();
    const id = owner.current.begin(); setIsLoading(true); setRunError(''); setFailed(null);
    try {
      const result = await requestBacktest(snapshot, controller.current.signal, options);
      if (!owner.current.owns(id)) return null;
      if (result.symbol.id !== snapshot.universe.symbolId || (options.asOf && result.bars.at(-1)?.date !== options.asOf)) {
        throw new Error('The result did not match the requested stock and cutoff. Check the instrument and try again.');
      }
      compactOrPending.current = false;
      setShelf(previous => consolidateComparisonRuns(result,previous).slice(0,8));
      setRecent(previous => consolidateComparisonRuns(result,previous).slice(0,2));
      setAnalyticsView(undefined);
      setResultTab('overview');
      setBacktestResult(result); setRunDraftSignature(inputSignature); if (source !== 'Chat') setActiveTab('results');
      return result;
    } catch (error) {
      if (!owner.current.owns(id)) return null;
      const message = (error as Error).message;
      setFailed({source, snapshot, options, message});
      throw error;
    }
    finally {if (owner.current.owns(id)) setIsLoading(false);}
  };
  const handleRunBacktest = async () => {
    if (!canRun) {
      setRunError('Select an available instrument, or retry loading the list.');
      return;
    }
    const bounds=checkWindow(testWindow,dataMode==='demo');
    if(!bounds.ok){ setRunError(bounds.error); return; }
    try { await runSnapshot(strategy,'Builder',bounds.options); } catch { /* Reported above the workspace. */ }
  };
  const rerun = async () => {
    if (!backtestResult) return handleRunBacktest();
    const {bars, strategy: displayed, metrics} = backtestResult;
    const end = bars.at(-1)?.date;
    if (!end) {setRunError('The evaluation window is unavailable.'); return;}
    try {
      await runSnapshot(displayed, 'Rerun', {start: bars[0].date, end, asOf: end, initialCapital: metrics.initialCapital});
    } catch { /* Reported above the workspace. */ }
  };
  const selectRun = (result: BacktestResponse) => {
    invalidateRun();
    setFailed(null);
    setRunError('');
    setAnalyticsView(undefined);
    setMatrixRequest(undefined);
    setBacktestResult(result);
    setRunDraftSignature(null);
    setActiveTab('results');
  };
  const saveToLibrary = async (input: StrategyAST) => {
    const draft = snapshotStrategy(input);
    const current = readStrategyLibrary(localStorage);
    await commitStrategyLibrary(localStorage, current.revision, {type:'saveAs', strategy:draft, name:draft.name});
    return { name: draft.name };
  };
  const showAgentRun = async (runId: string) => {
    const response = await fetch('/api/v2/backtests/' + encodeURIComponent(runId), { mode: 'same-origin', redirect: 'error', cache: 'no-store' });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error?.message ?? 'That completed run could not be loaded.');
    }
    const body = await response.json();
    const result = parseBacktestResult(body.result);
    invalidateRun();
    compactOrPending.current = false;
    setFailed(null); setRunError(''); setAnalyticsView(undefined); setMatrixRequest(undefined);
    setShelf(previous => consolidateComparisonRuns(result, previous).slice(0, 8));
    setRecent(previous => consolidateComparisonRuns(result, previous).slice(0, 2));
    setResultTab('overview');
    setBacktestResult(result);
    setRunDraftSignature(null);
    return { ticker: result.symbol.ticker, asOf: result.bars.at(-1)?.date };
  };
  const handleLoadStrategy = (input: StrategyAST) => { try {changeStrategy(snapshotStrategy(input)); setActiveTab('builder'); return true;} catch(e) {setRunError((e as Error).message); return false;} };
  const exportDraft = () => {
    const blob = new Blob([JSON.stringify(strategy, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = 'stragy-draft.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };


  const onVisitorAction = async (action: VisitorAction): Promise<string> => {
    if (action.kind === 'comparison') {
      if (compactOrPending.current || failed || isLoading || !backtestResult) {
        if (action.selection.operation==='batch') return action.selection.kind==='rerun'
          ? 'Complete and compare two to four compatible generated runs first. No jobs were started.'
          : 'Complete one generated backtest first, then prepare the sweep from that run. No jobs were started.';
        return 'No current full comparison is available. Complete and compare two compatible runs first.';
      }
      if (action.selection.operation==='batch' && dataMode!=='demo') return 'Batch review requires generated data. No jobs started.';
      const request={baselineRunId:backtestResult.backtestId, requestId:++viewSerial.current, selection:action.selection};
      const answer=resolveVisitorComparison(request,backtestResult,comparisonResults);
      if (!answer.ok) return answer.message;
      if (action.selection.operation==='inspect') {
        if (!answer.target) return 'That exact run is no longer in the comparison.';
        setResultTab('overview');
        selectRun(answer.target);
        return 'Opened run '+answer.target.backtestId+' for '+answer.target.symbol.ticker+'. Nothing was re-run.';
      }
      setResultTab('compare');
      setMatrixRequest(request);
      setAnalyticsView({runId:backtestResult.backtestId,requestId:request.requestId,selection:{tab:'compare'}});
      setActiveTab('results');
      if (action.selection.operation==='batch') return 'Review the generated comparison in Analytics. No backtests start until you confirm the batch there.';
      return action.selection.operation==='remove'
        ? 'Review the exact comparison row before removing it. Saved records and completed runs stay unchanged.'
        : 'Opened the comparison for '+backtestResult.symbol.ticker+'. No backtest or new market request.';
    }
    if (action.kind === 'navigate') {
      if (action.view === 'scanner' && dataMode !== 'demo') {
        return 'Open Market Scanner in the navigation to request observed rankings. Chat did not start a broad market request.';
      }
      if (action.view === 'results') {setMatrixRequest(undefined);setAnalyticsView(undefined);setResultTab(action.resultTab ?? 'overview');}
      setActiveTab(action.view);
      if (action.section) {
        requestAnimationFrame(() => {
          const section = document.querySelector<HTMLElement>('[data-step="' + action.section + '"]');
          section?.focus({preventScroll:true});
          section?.scrollIntoView({block:'start'});
        });
      }
      return action.hint ?? 'Opened ' + ({builder:'Builder',results:'Analytics',scanner:'Market Scanner',library:'My Strategies'})[action.view] + '.';
    }
    if (action.kind === 'save-strategy') {
      const copy = await saveToLibrary({...strategy, name:action.name ?? strategy.name});
      return 'Saved the current Builder strategy as a new copy, “' + copy.name + '”. Existing versions are unchanged.';
    }
    if (action.kind === 'library') {
      const state = readStrategyLibrary(localStorage);
      if (state.corrupt) return 'The local library needs recovery. Nothing changed.';
      const entries = state.entries.filter(entry =>
        (action.operation === 'restore' ? !!entry.deletedAt : !entry.deletedAt)
        && getSavedStrategy(entry).name.toLowerCase() === action.name.toLowerCase());
      if (entries.length !== 1) return entries.length ? 'Multiple copies have that name. Select the intended one in My Strategies.' : 'No matching copy in this browser. Check My Strategies.';
      const entry = entries[0];
      const selected = getSavedStrategy(entry,action.revision);
      if (action.operation === 'load') return handleLoadStrategy(selected)
        ? 'Loaded “' + selected.name + '” into Builder. Undo last draft change is available.' : 'This saved draft could not be loaded.';
      const op = action.operation === 'rename' ? {type:'rename' as const, id:entry.id, name:action.newName!}
        : action.operation === 'duplicate' ? {type:'duplicate' as const,id:entry.id,revision:action.revision}
        : action.operation === 'delete' ? {type:'delete' as const,id:entry.id}
        : {type:'restore' as const,id:entry.id};
      await commitStrategyLibrary(localStorage,state.revision,op);
      return action.operation === 'rename' ? 'Renamed the saved copy to “' + action.newName + '”. Previous revisions retained.'
        : action.operation === 'duplicate' ? 'Duplicated “' + selected.name + '” in My Strategies.'
        : action.operation === 'delete' ? 'Moved “' + selected.name + '” to trash. All revisions remain until restored.'
        : 'Restored “' + selected.name + '” from trash.';
    }
    if (action.kind==='analytics' || action.kind==='save-tested') {
      const last=recent[0];
      if (compactOrPending.current || !last || failed || isLoading) {
        return 'No full Analytics evidence for the latest request. Complete a successful backtest first. Nothing was changed.';
      }
      const identity=last.symbol.ticker+' through '+last.bars.at(-1)?.date;
      if (action.kind==='save-tested') {
        const copy=await saveToLibrary({...last.strategy,name:action.name ?? last.strategy.name});
        return 'Saved the tested strategy for '+identity+' as a new copy, “'+copy.name+'”. Builder and earlier revisions are unchanged.';
      }
      if (backtestResult?.backtestId !== last.backtestId) {
        if (action.selection.tab !== 'overview') return 'Analytics is showing a different run. Say “Open my latest backtest” before filtering it.';
        selectRun(last);
      }
      setMatrixRequest(undefined);
      setResultTab(action.selection.tab);
      setAnalyticsView({runId:last.backtestId,requestId:++viewSerial.current,selection:action.selection});
      setActiveTab('results');
      return 'Opened Analytics for '+identity+'. No new run or provider request.';
    }
    if (compactOrPending.current && (action.kind === 'compare-recent' || action.kind === 'replay' || (action.kind === 'download' && action.file !== 'strategy-json'))) {
      return 'The latest request has no complete Analytics evidence. A compact research result or failed run does not replace an earlier full run. Nothing was exported or rerun.';
    }
    if (action.kind === 'replay') {
      const last = recent[0], end = last?.bars.at(-1)?.date;
      if (dataMode !== 'demo' || !last || !end || failed || isLoading) return 'There is no current successful generated run to replay.';
      const replay = await runSnapshot(last.strategy,'Rerun',{
        start:last.bars[0].date,end,asOf:end,initialCapital:last.metrics.initialCapital,
      });
      if (!replay) return 'The replay did not finish. Nothing is presented as verified.';
      const check = compareCompatibility(last,replay);
      return check.compatible ? 'Replayed the same generated strategy, data, period and capital in Analytics for ' + last.symbol.ticker + '.'
        : 'A new run completed, but it is not an exact replay: ' + check.reasons.join('; ') + '.';
    }
    if (action.kind === 'download') {
      const latest = !isLoading && !failed ? recent[0] : undefined;
      const started = await runVisitorDownload(action.file,{
        'strategy-json':exportDraft,
        'last-run-json':latest ? () => downloadRunEvidence(latest,'json') : undefined,
        'trades-csv':latest ? () => downloadRunEvidence(latest,'csv') : undefined,
      });
      if (started.status === 'unavailable') return 'No completed run is available for the latest request. Nothing was downloaded.';
      if (started.status === 'failed') return 'The export could not be validated or started. Check Analytics or the browser’s download settings.';
      return 'Started a local ' + (action.file === 'strategy-json' ? 'Builder strategy JSON' :
        (action.file === 'trades-csv' ? 'closed trades CSV' : 'run JSON') + ' for ' + latest?.symbol.ticker + ' through ' + latest?.bars.at(-1)?.date) + ' download.';
    }
    if (action.kind === 'compare-recent') {
      if (failed || isLoading || recent.length < 2) return 'Complete two successful Builder, scanner or chat backtests in this tab before comparing.';
      const [latest,previous] = recent;
      const check = compareCompatibility(latest,previous);
      if (!check.compatible) return 'These runs are not comparable: ' + check.reasons.join('; ') + '. No ranking was made.';
      setComparisonResults(consolidateComparisonRuns(latest,[previous,...comparisonResults]));
      setResultTab('compare'); selectRun(latest);
      return 'Opened the two compatible runs in the comparison matrix. Existing comparison entries were retained.';
    }
    if (action.kind === 'load-template') {
      const template = STRATEGY_TEMPLATES.find(row => row.id === action.templateId);
      return template && handleLoadStrategy(template.strategy)
        ? 'Loaded “' + template.name + '” in Builder. Undo last draft change is available.'
        : 'No matching template ID was found. See the templates in My Strategies.';
    }
    if (action.kind === 'undo') {
      if (!previousStrategy) return 'There is no Builder change to undo in this tab.';
      undoDraftChange();
      return 'Restored the previous Builder draft. No backtest was run.';
    }
    return 'That operation is not available here. Nothing changed.';
  };

  // Agent chat should not yank the user out of the conversation when it loads a
  // template or saved strategy internally; apply the draft in place and keep
  // the chat answer visible. Explicit navigation/library actions still route
  // through the shared visitor action handler.
  const onAgentVisitorAction = async (action: VisitorAction): Promise<string> => {
    if (action.kind === 'load-template') {
      const template = STRATEGY_TEMPLATES.find(row => row.id === action.templateId);
      if (!template) return 'No matching template ID was found. See the templates in My Strategies.';
      changeStrategy(snapshotStrategy(template.strategy));
      return 'Loaded “' + template.name + '” into Builder; stayed in chat. Undo last draft change is available.';
    }
    if (action.kind === 'library' && action.operation === 'load') {
      const state = readStrategyLibrary(localStorage);
      if (state.corrupt) return 'The local library needs recovery. Nothing changed.';
      const entries = state.entries.filter(entry => !entry.deletedAt && getSavedStrategy(entry).name.toLowerCase() === action.name.toLowerCase());
      if (entries.length !== 1) return entries.length ? 'Multiple copies have that name. Select the intended one in My Strategies.' : 'No matching copy in this browser. Check My Strategies.';
      const selected = getSavedStrategy(entries[0], action.revision);
      changeStrategy(snapshotStrategy(selected));
      return 'Loaded “' + selected.name + '” into Builder; stayed in chat. Undo last draft change is available.';
    }
    return onVisitorAction(action);
  };

  const footer = (
    <div role="status" aria-live="polite" className="text-xs">
      Builder: {saveStatus}
      {backtestResult && (runDraftSignature === null ? ' · Selected run, draft unchanged'
        : JSON.stringify(strategy) !== runDraftSignature ? ' · Draft differs from this run' : '')}
      {previousStrategy && <button type="button" onClick={undoDraftChange} className="ml-2 underline">Undo last draft change</button>}
      {saveStatus.startsWith('Not saved:') && <button type="button" onClick={exportDraft} className="ml-2 underline">Export unsaved draft</button>}
    </div>
  );

  return (
    <AppShell activeView={activeTab} dataMode={dataMode} onNavigate={navigate} footer={footer}
      recent={<RunShelf runs={shelf} active={backtestResult} loading={isLoading} onOpen={(row,compare)=>{
        if (isLoading) return;
        setPausedDraft(undefined);
        setShelfSelection(n=>n+1);
        if (compare && backtestResult && compareCompatibility(backtestResult,row).compatible) {
          setComparisonResults(consolidateComparisonRuns(backtestResult,[row,...comparisonResults]));
          setResultTab('compare');
          selectRun(backtestResult);
        } else {
          setResultTab('overview');
          selectRun(row);
        }
      }}/>}
      onNewChat={() => { setMatrixRequest(undefined); setNewChat(n => n + 1); setChatMounted(true); setActiveTab('chat'); setRunError(''); }}>
      {instrumentStatus === 'unavailable' && <div role="alert" className="instrument-warning">
        <span>Instrument list unavailable. You can still edit your strategy. No substitute was selected.</span>
        <button type="button" onClick={retry}>Retry instruments</button>
      </div>}
      {instrumentStatus === 'loading' && <div role="status" className="instrument-warning">Checking instruments…</div>}
      {runError && <div role="alert" className="px-4 py-2 text-sm text-red-300">{runError}</div>}
      {failed?.source === 'Builder' && activeTab === 'builder' && (
        <div role="alert" className="px-4 py-2 text-sm text-red-300">Backtest failed for {symbols.find(s => s.id === failed.snapshot.universe.symbolId)?.ticker ?? 'instrument ' + failed.snapshot.universe.symbolId}. {failed.message}{backtestResult && ' Analytics still shows the previous completed run.'}</div>
      )}
      {activeTab === 'builder' && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StrategyBuilder testWindow={testWindow} onWindow={setTestWindow} saveCopy={saveToLibrary}
            onOpenLibrary={() => {
              navigate('library');
              requestAnimationFrame(() => {
                const field = document.getElementById('template-filter');
                field?.focus({ preventScroll: true });
                field?.closest('section')?.scrollIntoView({ block: 'start' });
              });
            }} ticker={symbols.find(s=>s.id===currentSymbolId)?.ticker}
            strategy={strategy} onChange={changeStrategy} onRunBacktest={handleRunBacktest}
            canRun={canRun} isLoading={isLoading} dataMode={dataMode}
            instrument={<SymbolSearchSelector symbols={symbols} currentSymbolId={currentSymbolId}
              showReferencePrices={dataMode === 'demo'} onSymbolChange={handleSymbolChange} />} />
        </div>
      )}
      {activeTab === 'results' && (
        <div ref={resultsPanel} className="min-h-0 flex-1 overflow-y-auto">
          {(failed || isLoading) && (
            <div role={failed ? 'alert' : 'status'} className="mx-auto max-w-6xl p-4 text-sm text-amber-200">
              {failed ? (
                <p>{failed.source === 'Rerun' ? 'Rerun' : failed.source + ' backtest'} failed for {symbols.find(s => s.id === failed.snapshot.universe.symbolId)?.ticker ?? 'instrument ' + failed.snapshot.universe.symbolId}
                  {failed.options.asOf && ' through ' + failed.options.asOf}. {failed.message}</p>
              ) : <p>Backtest in progress…</p>}
              {backtestResult
                ? <p>Showing the previous successful run for {backtestResult.symbol.ticker} through {backtestResult.bars.at(-1)?.date}. All metrics and downloads below belong to that run.</p>
                : <p>No results are available for this request.</p>}
              {failed?.source === 'Scanner' && (
                <button type="button" className="btn-primary-mint mt-2"
                  onClick={() => void runSnapshot(failed.snapshot, 'Scanner', failed.options).catch(() => { /* The failure remains visible for another explicit retry. */ })}>
                  Retry scanner backtest through {failed.options.asOf}
                </button>
              )}
              {failed && !backtestResult && failed.source !== 'Scanner' && (
                <button type="button" className="mt-2 underline" onClick={() => setActiveTab(failed.source === 'Chat' ? 'chat' : 'builder')}>
                  Return to {failed.source === 'Chat' ? 'chat' : 'builder'}
                </button>
              )}
            </div>
          )}
          {(backtestResult || (!failed && !isLoading)) && <Suspense fallback={<ViewLoading label="Loading results…" />}>
            <ResultsDashboard key={shelfSelection} draftName={strategy.name} draftTicker={symbols.find(s => s.id === currentSymbolId)?.ticker} onOpenBuilder={() => {
              navigate('builder');
              if(backtestResult) requestAnimationFrame(()=>{
                const entry=document.querySelector<HTMLElement>('.draft-controls[data-step="entry"]');
                entry?.focus({preventScroll:true});
                entry?.scrollIntoView({block:'start'});
              });
            }}
            comparisonRequest={matrixRequest} comparisonDisplay={matrixDisplay} onComparisonDisplay={setMatrixDisplay}
            visitorSelection={analyticsView} initialTab={resultTab} canRun={canRun} result={backtestResult} comparisonResults={comparisonResults}
            onReRun={rerun} onApplyStrategy={handleLoadStrategy} onUpdateComparisonList={setComparisonResults}
            onSelectActiveResult={selectRun} isLoading={isLoading} />
          </Suspense>}
        </div>
      )}
      {(activeTab === 'scanner' || (activeTab === 'chat' && pausedDraft === strategy && dataMode === 'demo')) && (
        <div role="region" aria-label="Market scanner" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto"
          hidden={activeTab !== 'scanner'} style={activeTab==='scanner' ? undefined : {display:'none'}}>
          <MarketScannerView strategy={strategy} visitorDemoMode={dataMode === 'demo'}
            visitorSelection={scannerSelection} visitorInitialScope={scannerScope} onScannerScopeChange={setScannerScope} onVisitorReviewRow={reviewScannerRow}
            onSelectStockAndBacktest={(symId, asOf) => {
            let options: RunRequestOptions;
            try { options = scannerBacktestOptions(asOf); }
            catch (error) { setRunError((error as Error).message); return; }
            const next = snapshotStrategy(strategy, symId);
            changeStrategy(next);
            setActiveTab('results');
            void runSnapshot(next, 'Scanner', options).catch(() => {});
          }} />
        </div>
      )}
      {activeTab === 'library' && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Suspense fallback={<ViewLoading label="Loading strategies…" />}>
            <StrategyLibraryView onLoadStrategy={handleLoadStrategy} currentStrategy={strategy} />
          </Suspense>
        </div>
      )}
      {activeTab === 'settings' && (
        <div className="min-h-0 flex-1 overflow-y-auto studio-settings">
          <Suspense fallback={<ViewLoading label="Loading settings…" />}>
            <SettingsView />
          </Suspense>
        </div>
      )}
      {chatMounted && (
        <div hidden={activeTab !== 'chat'} style={activeTab === 'chat' ? undefined : {display:'none'}}
          className="flex min-h-0 flex-1 flex-col">
          <Suspense fallback={<ViewLoading label="Loading chat…" />}>
            {agentReady ? (
              <AgentChatDock
                strategy={strategy} symbols={symbols} dataMode={dataMode}
                lastResult={backtestResult} recentRuns={recent} newConversationSignal={newChat}
                onApplyStrategy={input => { try { changeStrategy(snapshotStrategy(input)); return true; } catch { return false; } }}
                onShowRun={showAgentRun}
                onSaveStrategy={async (input, name) => saveToLibrary(name ? { ...snapshotStrategy(input), name } : snapshotStrategy(input))}
                onVisitorAction={onAgentVisitorAction}
                onNavigate={navigate}
              />
            ) : (
              <AiCopilotDock
                scannerScope={scannerScope} onOpenScanner={openScanner} scannerRow={scannerRow} onResetScanner={resetScanner}
                onComparisonDraft={runId=>{
                  if (compactOrPending.current || failed || isLoading || !backtestResult) return;
                  const source=resolveVisitorComparison({baselineRunId:backtestResult.backtestId,requestId:++viewSerial.current,selection:{operation:'inspect',runId}},backtestResult,comparisonResults);
                  if (source.ok && source.target && source.target.symbol.id===source.target.strategy.universe.symbolId) return source.target;
                }}
                onVisitorAction={onVisitorAction} recentRuns={recent} onCompactBacktest={() => {compactOrPending.current=true;}}
                variant="full" strategy={strategy} symbols={symbols} dataMode={dataMode} newConversationSignal={newChat}
                onApplyVariation={input => { changeStrategy(snapshotStrategy(input)); return true; }}
                onResearchBacktest={(input, asOf) => runSnapshot(input, 'Chat', asOf ? scannerBacktestOptions(asOf) : {})}
                onOpenDetails={selectRun} onSaveStrategy={saveToLibrary} onCancelResearch={() => {
                  invalidateRun();
                  // A discarded chat review cannot be resumed from Analytics.
                  setFailed(previous => previous?.source === 'Chat' ? null : previous);
                }}
              />
            )}
          </Suspense>
        </div>
      )}
    </AppShell>
  );
}
