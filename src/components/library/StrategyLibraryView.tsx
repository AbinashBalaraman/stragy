import React, { useEffect, useRef, useState } from 'react';
import { STRATEGY_TEMPLATES } from '../../shared/strategy/templates';
import { StrategyAST } from '../../shared/strategy/types';
import {
  ArrowRight, Search, BookOpen, ChartSpline, TrendingUp, Waves, Activity,
  Orbit, Landmark, CloudOff, FilePlus2, History, Trash2, Folder, RefreshCw,
} from 'lucide-react';
import { renderStrategyInPlainLanguage } from '../../shared/strategy/renderPlainLanguage';

import { parseStrategy } from '../../client/workspace';
import { commitStrategyLibrary, exportSavedStrategy, getSavedStrategy, readStrategyLibrary, STRATEGY_LIBRARY_KEY, StrategyLibraryConflictError } from '../../client/strategyLibrary';
import type { LibraryOperation, SavedStrategy, StrategyLibraryState } from '../../client/strategyLibrary';

export interface StrategyLibraryViewProps {
  onLoadStrategy: (strategy: StrategyAST) => void;
  currentStrategy?: StrategyAST;
}

const controlClass = 'library-control';
const errorMessage = (error: unknown) => {
  // DOMException can belong to a different realm than Error (including quota/denial).
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return error.message;
  return 'Local library operation failed.';
};

function RulesPreview({value,previous,draft}:{value:StrategyAST; previous?:StrategyAST; draft?:StrategyAST}) {
  const plain = renderStrategyInPlainLanguage(value);
  const sections: [string, (s:StrategyAST) => unknown][] = [
    ['name', s=>s.name], ['description', s=>s.description], ['instrument or timeframe',s=>s.universe],
    ['indicators',s=>s.indicators], ['entries',s=>s.rules.entry], ['exits',s=>s.rules.exit],
    ['stop',s=>s.risk.stopLoss], ['target',s=>s.risk.takeProfit], ['trailing stop',s=>s.risk.trailingStop],
    ['sizing',s=>s.risk.positionSizing], ['drawdown',s=>s.risk.maxDrawdownCutoff],
    ['execution',s=>s.execution], ['costs',s=>s.costs],
  ];
  const changes = (other:StrategyAST) => sections.filter(([,get])=>JSON.stringify(get(value))!==JSON.stringify(get(other))).map(([label])=>label).join(', ');
  return <details className="library-diff">
    <summary>Review rules and changes</summary>
    {previous && <p><strong>Changed since previous revision: </strong>{changes(previous)||'No visible rule changes'}</p>}
    {draft && <p><strong>Differs from your Builder draft: </strong>{changes(draft)||'No visible rule changes'}</p>}
    <p><strong>Entry: </strong>{plain.entrySummary.join(' AND ')}</p>
    <p><strong>Exit: </strong>{plain.exitSummary.join(' AND ')}</p>
    <p>{plain.riskSummary}</p>
    <p>{plain.costSummary}</p>
  </details>;
}

function MyStrategies({ currentStrategy, onLoadStrategy }: StrategyLibraryViewProps) {
  const [library, setLibrary] = useState<StrategyLibraryState | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const committing = useRef(false);
  const [name, setName] = useState('');
  const [search, setSearch] = useState('');
  const [trash, setTrash] = useState(false);
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [revisions, setRevisions] = useState<Record<string, number>>({});
  const reload = () => {
    try {
      setLibrary(readStrategyLibrary(window.localStorage));
      setStale(false); setError(''); setNotice(''); setRevisions({}); setRenameId(null);
    } catch (e) { setError('Cannot access My Strategies: ' + errorMessage(e)); }
  };
  useEffect(() => {
    reload();
    const changed = (event: StorageEvent) => {
      if (event.key === STRATEGY_LIBRARY_KEY || event.key === null) {
        setStale(true); setNotice('');
        setError('My Strategies changed in another tab. Reload the library before saving. Your builder draft is unchanged.');
      }
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);
  const commit = async (operation: LibraryOperation, success: string) => {
    if (!library || stale || committing.current) return;
    committing.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const next = await commitStrategyLibrary(window.localStorage, library.revision, operation);
      setLibrary(next); setRevisions({}); setRenameId(null);
      setNotice(success + (library.corrupt ? ' Original corrupt bytes were retained in a recovery backup.' : ''));
    } catch (e) {
      if (e instanceof StrategyLibraryConflictError) setStale(true);
      setError('Not saved: ' + errorMessage(e));
    } finally { committing.current = false; setBusy(false); }
  };
  const exportEntry = (entry: SavedStrategy, revision: number) => {
    let url: string | undefined;
    let anchor: HTMLAnchorElement | undefined;
    try {
      const json = exportSavedStrategy(entry, revision);
      url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      anchor = document.createElement('a'); anchor.href = url;
      anchor.download = getSavedStrategy(entry, revision).name.replace(/[^a-z0-9_-]/gi, '_') + '-r' + revision + '.json';
      document.body.appendChild(anchor); anchor.click();
      setError(''); setNotice('Validated JSON download requested.');
    } catch (e) { setNotice(''); setError('Export failed: ' + errorMessage(e)); }
    finally { anchor?.remove(); if (url) URL.revokeObjectURL(url); }
  };
  const disabled = busy || stale || !library;
  const entries = library?.entries.filter(entry => Boolean(entry.deletedAt) === trash) ?? [];
  const matching = entries.filter(e=>e.revisions.some(r=>r.strategy.name.toLowerCase().includes(search.trim().toLowerCase())));
  return (
    <section aria-labelledby="my-strategies-title" className="library-mine">
      <div className="library-head">
        <div>
          <h2 id="my-strategies-title">My Strategies</h2>
          <p>Save the current Builder rules as a separate copy. Backtest settings and results stay out of the library.</p>
        </div>
        <details className="library-capacity">
          <summary>Storage · {library?.entries.length ?? 0} of 50</summary>
          <p>Only in this browser, including trash. Up to 20 immutable revisions each, 200 in total and 1 MiB. Nothing is automatically removed.</p>
        </details>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
      {library?.corrupt && <p role="alert" className="text-sm text-amber-300">Stored library is invalid and has not been overwritten. An explicit save starts a fresh library only after preserving the original bytes. Existing recovery backup conflicts will block the save.</p>}
      <form className="library-create" onSubmit={event => {
        event.preventDefault();
        setTrash(false); setSearch('');
        if (currentStrategy) void commit({ type: 'saveAs', strategy: currentStrategy, name: name.trim() || currentStrategy.name }, 'Strategy saved as a new copy.');
      }}>
        <input aria-label="Save as name" maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder={currentStrategy?.name ?? 'Open a strategy in the builder first'} className={controlClass + ' bg-neutral-950'} disabled={disabled || !currentStrategy} />
        <button type="submit" className={controlClass} disabled={disabled || !currentStrategy}><FilePlus2 size={16} aria-hidden/> Save current strategy as new</button>
        <button type="button" onClick={reload} disabled={busy} className={controlClass}><RefreshCw size={15} aria-hidden/> Reload library</button>
      </form>
      {!currentStrategy && <p className="text-xs text-neutral-400">No current builder strategy is available to save.</p>}
      <div className="library-filters">
        <button type="button" aria-pressed={!trash} onClick={()=>{setTrash(false);setSearch('');}}><Folder size={15} aria-hidden/>Saved strategies</button>
        <button type="button" aria-pressed={trash} onClick={()=>{setTrash(true);setSearch('');}}><Trash2 size={15} aria-hidden/>Trash ({library?.entries.filter(e=>e.deletedAt).length ?? 0})</button>
        {(entries.length>0||search)&&<label className="library-search"><Search size={16} aria-hidden/>
          <input type="search" placeholder="Find a saved revision" aria-label="Search saved strategies" value={search} onChange={e=>setSearch(e.target.value)}/>
        </label>}
      </div>
      {library && matching.length===0 && <p className="library-empty">{search?'No revisions match your search.':trash?'Trash is empty.':'No saved strategies yet.'}</p>}
      {matching.map(entry => {
        const latest = entry.revisions[entry.revisions.length - 1];
        const selected = revisions[entry.id] ?? latest.revision;
        const position = entry.revisions.findIndex(s=>s.revision===selected);
        const selectedRevision = entry.revisions[position];
        return <article key={entry.id} aria-label={latest.strategy.name} className="library-record">
          <div className="library-record-head"><h3>{latest.strategy.name}</h3><span><History size={15} aria-hidden/> {entry.revisions.length} {entry.revisions.length===1?'revision':'revisions'}</span></div>
          <label className="block text-xs text-neutral-400">Saved revision <select aria-label={'Revision for ' + latest.strategy.name} value={selected} onChange={e => setRevisions(prev => ({ ...prev, [entry.id]: Number(e.target.value) }))} className={controlClass + ' block mt-1 max-w-full bg-neutral-950'}>
            {entry.revisions.map(rev => <option key={rev.revision} value={rev.revision}>r{rev.revision}: {rev.strategy.name} ({rev.savedAt})</option>)}
          </select></label>
          <RulesPreview value={selectedRevision.strategy} previous={entry.revisions[position-1]?.strategy} draft={currentStrategy}/>
          {renameId === entry.id && <form className="flex gap-2 flex-wrap" onSubmit={e => { e.preventDefault(); void commit({ type: 'rename', id: entry.id, name: renameName }, 'Strategy renamed; previous revision retained.'); }}>
            <input aria-label="New strategy name" required maxLength={80} value={renameName} onChange={e => setRenameName(e.target.value)} className={controlClass + ' bg-neutral-950'} />
            <button type="submit" disabled={disabled || !renameName.trim()} className={controlClass}>Confirm rename</button>
            <button type="button" onClick={() => setRenameId(null)} className={controlClass}>Cancel rename</button>
          </form>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { try { onLoadStrategy(getSavedStrategy(entry, selected)); } catch (e) { setError(errorMessage(e)); } }} className={controlClass}>Load saved revision</button>
            <button type="button" onClick={() => exportEntry(entry, selected)} className={controlClass}>Export JSON</button>
            {trash ? <button type="button" disabled={disabled} onClick={() => void commit({ type: 'restore', id: entry.id }, 'Strategy restored.')} className={controlClass}>Restore</button> : <>
              <button type="button" disabled={disabled} onClick={() => { setRenameId(entry.id); setRenameName(latest.strategy.name); }} className={controlClass}>Rename</button>
              <button type="button" disabled={disabled} onClick={() => void commit({ type: 'duplicate', id: entry.id, revision: selected }, 'Strategy duplicated with a new identity.')} className={controlClass}>Duplicate</button>
              <button type="button" disabled={disabled || !currentStrategy} onClick={() => { if (currentStrategy) void commit({ type: 'revise', id: entry.id, strategy: currentStrategy }, 'Current strategy saved as a new immutable revision.'); }} className={controlClass}>Save current as new revision</button>
              <button type="button" disabled={disabled} onClick={() => void commit({ type: 'delete', id: entry.id }, 'Strategy moved to trash. All revisions retained.')} className={controlClass}>Move to trash</button>
            </>}
          </div>
        </article>;
      })}
    </section>
  );
}

const categories = [
  'ALL','Trend Following','Mean Reversion','Volatility','Momentum','Breakout','Institutional',
] as const;
const icons = {
  'Trend Following': TrendingUp, 'Mean Reversion': ChartSpline,
  Momentum: Activity, Volatility: Waves, Breakout: Orbit, Institutional: Landmark,
};

export const StrategyLibraryView: React.FC<StrategyLibraryViewProps> = ({ onLoadStrategy, currentStrategy }) => {
  const [category,setCategory] = useState<string>('ALL');
  const [search,setSearch] = useState('');
  const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
  const templates = STRATEGY_TEMPLATES.filter(t=>{
    if(category!=='ALL' && category!==t.category) return false;
    const text = [t.name,t.category,t.description,t.suitability,...t.strategy.indicators.map(i=>i.type)].join(' ').toLowerCase();
    return terms.every(term=>text.includes(term));
  });
  return <div className="strategy-shelf">
    <header className="library-head">
      <h1>Strategy library</h1>
      <p><CloudOff size={16} aria-hidden/> Saved in this browser</p>
    </header>
    <MyStrategies onLoadStrategy={onLoadStrategy} currentStrategy={currentStrategy}/>
    <section className="library-catalog" aria-labelledby="template-title">
      <div className="library-head">
        <div>
          <h2 id="template-title"><BookOpen size={21} aria-hidden/> Templates <small>{templates.length} of {STRATEGY_TEMPLATES.length}</small></h2>
          <p>Starting points, not proven results. Check costs and run your own backtest.</p>
        </div>
        <label className="library-search"><Search size={16} aria-hidden/>
          <input id="template-filter" aria-label="Search strategy templates" type="search"
            placeholder="Search templates or indicators" value={search} onChange={e=>setSearch(e.target.value)}/>
        </label>
      </div>
      <div className="library-filters" role="group" aria-label="Template category">
        {categories.map(c=><button type="button" aria-pressed={category===c} key={c} onClick={()=>setCategory(c)}>{c==='ALL'?'All':c}</button>)}
      </div>
      {!templates.length && <div className="library-reset"><p>No templates match these filters.</p>
        <button type="button" onClick={()=>{setCategory('ALL');setSearch('');}}>Clear filters</button></div>}
      <div className="template-grid">
        {templates.map(t=>{
          const plain=renderStrategyInPlainLanguage(t.strategy);
          const Icon=icons[t.category];
          return <div className="template-card" key={t.id}>
            <div>
              <div className="library-tag"><span><Icon size={15} aria-hidden/>{t.category}</span>
                <small>{t.strategy.universe.timeframe} · {t.strategy.rules.entry.length} entry {t.strategy.rules.entry.length===1?'rule':'rules'}</small></div>
              <div><h3>{t.name}</h3><p>{t.description}</p></div>
              <div className="template-entry">
                <strong>Entry</strong>
                <span>{plain.entrySummary.join(' AND ')}</span>
              </div>
              <details className="library-diff">
                <summary>Exit, sizing and assumptions</summary>
                <p><strong>Exit: </strong>{plain.exitSummary.join(' AND ')}</p>
                <p>{plain.riskSummary}</p>
                <p><strong>Sizing: </strong>{sizingLabel(t.strategy)}</p>
                <p>{plain.costSummary}</p>
                <p>{t.suitability}</p><p>{t.expectedWinRate}</p>
              </details>
            </div>
            <button type="button" onClick={()=>onLoadStrategy(parseStrategy(JSON.parse(JSON.stringify(t.strategy))))}>
              Load Template into Builder <ArrowRight size={15} aria-hidden/>
            </button>
          </div>;
        })}
      </div>
    </section>
  </div>;
};

function sizingLabel(strategy:StrategyAST) {
  const sizing=strategy.risk.positionSizing;
  if(sizing.type==='fixedQty') return sizing.quantity+' whole units';
  const base=sizing.type==='fixedRisk'?sizing.riskPerTrade:sizing.fraction;
  return Number(((base??0)*100).toFixed(4))+'% '+(sizing.type==='fixedRisk'?'at risk including fees':'of available cash');
}
