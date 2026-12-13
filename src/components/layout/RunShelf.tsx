import React, {useRef} from 'react';
import {ArrowUpRight, Columns2, History, X} from 'lucide-react';
import type {BacktestResponse} from '../../shared/strategy/types';
import {summarizeRunData} from '../chat/runSummary';
import {compareCompatibility} from '../../client/comparisonCompatibility';

interface Props {
  runs: BacktestResponse[];
  active?: BacktestResponse|null;
  loading: boolean;
  onOpen: (row:BacktestResponse, compare:boolean)=>void;
}

/** Keep actual in-tab results separate from saved rules. Opening one makes no request. */
export function RunShelf({runs,active,loading,onOpen}:Props) {
  const dialog=useRef<HTMLDialogElement>(null);
  const current=active?.backtestId;
  const choose=(run:BacktestResponse, compare=false)=>{
    if (loading) return;
    if (compare && (!active || active.backtestId===run.backtestId ||
      !compareCompatibility(active,run).compatible)) return;
    dialog.current?.close();
    onOpen(run,compare);
  };
  return <>
    <button type="button" aria-haspopup="dialog" className="studio-recent"
      title="Recent backtests" onClick={()=>dialog.current?.showModal()}>
      <History size={18} aria-hidden/><span className="sr-only">Recent backtests </span><span>Runs</span>{runs.length>0 && <b>{runs.length}</b>}
    </button>
    <dialog ref={dialog} className="studio-modal run-shelf" aria-labelledby="studio-recent-title">
      <header><h2 id="studio-recent-title">Recent backtests</h2>
        <button type="button" aria-label="Close recent backtests" onClick={()=>dialog.current?.close()}><X size={18}/></button>
      </header>
      <p>Up to eight completed runs in this tab. Reopening one won’t change the Builder or fetch prices. Reloading clears this list.</p>
      {!runs.length && <p>Run a backtest from the Builder, scanner or chat to see it here.</p>}
      {loading && <p role="status">Finish the current request before switching runs.</p>}
      {runs.map(run=>{
        const selected=current===run.backtestId;
        const check=active&&!selected ? compareCompatibility(active,run) : undefined;
        const rate=run.metrics.totalReturnPercent;
        return <div className="shelf-row" key={run.backtestId}>
          <div><strong>{run.symbol.ticker}</strong>{selected&&<small>Selected</small>}
            <b data-sign={rate>0?'gain':rate<0?'loss':'flat'}>{Number.isFinite(rate)?(rate>0?'+':'')+rate.toFixed(2)+'%':'Unavailable'}</b></div>
          <h3>{run.strategy.name}</h3>
          <p>{run.bars[0]?.date} to {run.bars.at(-1)?.date} · ₹{run.metrics.initialCapital.toLocaleString('en-IN')} · {run.metrics.totalTrades} trades · {summarizeRunData(run).modeLabel}</p>
          <div><button type="button" disabled={loading} onClick={()=>choose(run)}><ArrowUpRight size={15}/> Open result</button>
            {check?.compatible && <button type="button" disabled={loading} onClick={()=>choose(run,true)}><Columns2 size={15}/> Compare with selected</button>}
          </div>
          {check&&!check.compatible && <p>Can’t compare: {check.reasons.join(', ')}.</p>}
        </div>;
      })}
    </dialog>
  </>;
}
