import React, { useState, useEffect, useRef } from 'react';
import { useInstruments } from './client/useInstruments';
import { StrategyAST, BacktestResponse } from './shared/strategy/types';
import { STRATEGY_TEMPLATES } from './shared/strategy/templates';
import { loadWorkspaceState, saveWorkspaceWithLock, snapshotStrategy, RequestOwner, WORKSPACE_KEY, type WorkspaceRevision } from './client/workspace';
import { scannerBacktestOptions } from './components/scanner/scannerRequestContext';
import { requestBacktest } from './client/api';
import type { RunRequestOptions } from './client/api';
import { AppShell, type AppView } from './components/layout/AppShell';
import { SymbolSearchSelector } from './components/layout/SymbolSearchSelector';
import { commitStrategyLibrary, readStrategyLibrary } from './client/strategyLibrary';
import { AiCopilotDock } from './components/chat/AiCopilotDock';
import { StrategyBuilder } from './components/strategy/StrategyBuilder';
import { ResultsDashboard } from './components/results/ResultsDashboard';
import { MarketScannerView } from './components/scanner/MarketScannerView';
import { StrategyLibraryView } from './components/library/StrategyLibraryView';


type RunSource = 'Builder' | 'Scanner' | 'Rerun' | 'Chat';
interface FailedAttempt {
  source: RunSource;
  snapshot: StrategyAST;
  options: RunRequestOptions;
  message: string;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<AppView>('builder');
  const {symbols, dataMode, status: instrumentStatus, retry} = useInstruments();
  const [initialWorkspace] = useState(() => loadWorkspaceState(() => localStorage, STRATEGY_TEMPLATES[0].strategy, { deferLegacyCommit: true }));
  const [strategy, setStrategy] = useState<StrategyAST>(initialWorkspace.strategy);
  const savedRevision = useRef<WorkspaceRevision>(initialWorkspace.revision);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const saveGeneration = useRef(0);
  const currentSymbolId = strategy.universe.symbolId;
  const [backtestResult, setBacktestResult] = useState<BacktestResponse | null>(null);
  const [runDraftSignature, setRunDraftSignature] = useState<string | null>(null);
  const [previousStrategy, setPreviousStrategy] = useState<StrategyAST | null>(null);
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
    try { await runSnapshot(strategy); } catch { /* Reported above the workspace. */ }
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
  const handleLoadStrategy = (input: StrategyAST) => { try {changeStrategy(snapshotStrategy(input)); setActiveTab('builder'); return true;} catch(e) {setRunError((e as Error).message); return false;} };
  const exportDraft = () => {
    const blob = new Blob([JSON.stringify(strategy, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = 'stragy-draft.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };


  const footer = (
    <div role="status" aria-live="polite" className="text-xs">
      {saveStatus}
      {backtestResult && (runDraftSignature === null ? ' · Selected run, draft unchanged'
        : JSON.stringify(strategy) !== runDraftSignature ? ' · Draft differs from this run' : '')}
      {previousStrategy && <button type="button" onClick={undoDraftChange} className="ml-2 underline">Undo last draft change</button>}
      {saveStatus.startsWith('Not saved:') && <button type="button" onClick={exportDraft} className="ml-2 underline">Export unsaved draft</button>}
    </div>
  );

  return (
    <AppShell activeView={activeTab} dataMode={dataMode} onNavigate={setActiveTab} footer={footer}
      onNewChat={() => { setNewChat(n => n + 1); setActiveTab('chat'); setRunError(''); }}>
      {instrumentStatus === 'unavailable' && <div role="alert" className="instrument-warning">
        <span>Instrument list unavailable. You can still edit your strategy. No substitute was selected.</span>
        <button type="button" onClick={retry}>Retry instruments</button>
      </div>}
      {instrumentStatus === 'loading' && <div role="status" className="instrument-warning">Checking instruments…</div>}
      {runError && <div role="alert" className="px-4 py-2 text-sm text-red-300">{runError}</div>}
      {failed?.source === 'Builder' && activeTab === 'builder' && (
        <div role="alert" className="px-4 py-2 text-sm text-red-300">Backtest failed for {symbols.find(s => s.id === failed.snapshot.universe.symbolId)?.ticker ?? 'instrument ' + failed.snapshot.universe.symbolId}. {failed.message}{backtestResult && ' Analytics still shows the previous completed run.'}</div>
      )}
      <div hidden={activeTab !== 'chat'} style={activeTab === 'chat' ? undefined : {display:'none'}}
        className="flex min-h-0 flex-1 flex-col">
        <AiCopilotDock
          variant="full" strategy={strategy} symbols={symbols} dataMode={dataMode} newConversationSignal={newChat}
          onApplyVariation={input => { changeStrategy(snapshotStrategy(input)); return true; }}
          onResearchBacktest={(input, asOf) => runSnapshot(input, 'Chat', asOf ? scannerBacktestOptions(asOf) : {})}
          onOpenDetails={selectRun} onSaveStrategy={saveToLibrary} onCancelResearch={() => {
            invalidateRun();
            // A discarded chat review cannot be resumed from Analytics.
            setFailed(previous => previous?.source === 'Chat' ? null : previous);
          }}
        />
      </div>
      {activeTab === 'builder' && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <StrategyBuilder strategy={strategy} onChange={changeStrategy} onRunBacktest={handleRunBacktest}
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
          {(backtestResult || (!failed && !isLoading)) && <ResultsDashboard canRun={canRun} result={backtestResult} comparisonResults={comparisonResults}
            onReRun={rerun} onApplyStrategy={handleLoadStrategy} onUpdateComparisonList={setComparisonResults}
            onSelectActiveResult={selectRun} isLoading={isLoading} />}
        </div>
      )}
      {activeTab === 'scanner' && (
        <div role="region" aria-label="Market scanner" tabIndex={0} className="min-h-0 flex-1 overflow-y-auto">
          <MarketScannerView strategy={strategy} onSelectStockAndBacktest={(symId, asOf) => {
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
          <StrategyLibraryView onLoadStrategy={handleLoadStrategy} currentStrategy={strategy} />
        </div>
      )}
    </AppShell>
  );
}
