import {revealChartResult} from '../../client/chartScroll';
import React, {useEffect,useRef,useState} from 'react';
import {z} from 'zod';
import type {SymbolMeta} from '../../shared/strategy/types';
import {compareObservedShortlist,resolveObservedShortlist,type ObservedShortlistResult} from '../../client/observedShortlist';

type Props = {
  symbols: readonly SymbolMeta[];
  shape: number[];
  sessions: number;
  initialTickers?: string;
  onReview:(symbolId:number,through:string)=>void;
  onBusyChange?:(busy:boolean)=>void;
  onSummary?:(summary?:string)=>void;
};
type Selection = {tickers:string[];ids:string[];through?:string};

function Overlay({shape,closes}:{shape:number[];closes:number[]}) {
  const line=(values:number[])=>values.map((v,i)=>[2+156*i/(values.length-1),38-36*v].join(',')).join(' ');
  return <svg viewBox="0 0 160 40" className="h-12 w-full" preserveAspectRatio="none" aria-label="Trace and closing prices">
    <polyline points={line(shape)} fill="none" stroke="#067563" strokeWidth="1.7" vectorEffect="non-scaling-stroke"/>
    <polyline points={line(closes)} fill="none" stroke="#c34420" strokeDasharray="5 2" strokeWidth="1.6" vectorEffect="non-scaling-stroke"/>
  </svg>;
}

/** Only an explicit confirmation starts reads. Selecting a chart, typing,
 * previewing, navigating or receiving a model answer cannot start requests. */
export function ObservedShortlist({symbols,shape,sessions,initialTickers,onReview,onBusyChange,onSummary}:Props) {
  const [input,setInput]=useState(initialTickers??''), [date,setDate]=useState('');
  const [review,setReview]=useState<Selection>();
  const [message,setMessage]=useState(''), [busy,setBusy]=useState(false);
  const [report,setReport]=useState<ObservedShortlistResult>();
  const active=useRef<AbortController|null>(null), output=useRef<HTMLDivElement>(null);
  useEffect(()=>()=>{ active.current?.abort(); active.current=null; },[]);
  useEffect(()=>{if(report || review)revealChartResult(output.current);},[report,review]);
  useEffect(()=>{onBusyChange?.(busy);},[busy,onBusyChange]);
  useEffect(()=>{onSummary?.(report?'Selected stocks only. Compared '+report.coverage.evaluated+' of '+
    report.coverage.requested+' over '+sessions+' daily closes. Not a market-wide search.':undefined);},[report,sessions,onSummary]);
  useEffect(()=>()=>{onBusyChange?.(false);onSummary?.(undefined);},[onBusyChange,onSummary]);
  const reset=()=>{
    active.current?.abort();active.current=null;
    setBusy(false);setReview(undefined);setReport(undefined);setMessage('');
  };
  const preview=()=>{
    reset();
    const tickers=input.toUpperCase().split(',').map(item=>item.trim());
    const picked=resolveObservedShortlist(symbols,tickers);
    if (!picked) {setMessage('Choose one to three unique, exact tickers from the instrument list. Use NSE: or BSE: for an ambiguous symbol.');return;}
    const localToday=new Date(Date.now()+19800000).toISOString().slice(0,10);
    if (date && (!z.iso.date().safeParse(date).success || date>localToday)) {setMessage('Use an exact completed session date, not a future date.');return;}
    setReview({tickers,ids:picked.map(s=>s.exchange+':'+s.ticker+' (#'+s.id+')'),through:date||undefined});
  };
  const run=async()=>{
    if (!review || busy || active.current) return;
    const picked=resolveObservedShortlist(symbols,review.tickers);
    if (!picked||JSON.stringify(picked.map(s=>s.exchange+':'+s.ticker+' (#'+s.id+')'))!==JSON.stringify(review.ids)) {
      reset();setMessage('The catalog changed. Check your exact stocks again.');return;
    }
    const task=new AbortController();active.current=task;
    setBusy(true);setMessage('');setReport(undefined);
    try {
      const result=await compareObservedShortlist(symbols,review.tickers,shape,sessions,review.through,task.signal);
      if (!task.signal.aborted && active.current===task) setReport(result);
    } catch {
      if (!task.signal.aborted && active.current===task) setMessage('The shortlist could not be verified. No substitute data or automatic retry.');
    } finally {
      if (active.current===task) {active.current=null;setBusy(false);setReview(undefined);}
    }
  };
  const field='mt-1 block w-full min-w-0 rounded-lg border border-white/15 bg-neutral-900 px-2 py-2 text-sm text-neutral-100';
  return <details open={initialTickers?true:undefined} className="min-w-0 rounded-xl border border-sky-300/20 p-3 text-xs leading-5">
    <summary className="cursor-pointer text-sky-200">Compare up to 3 selected stocks</summary>
    <div className="mt-2 space-y-2">
      <p className="text-neutral-300">A shortlist, not a market scan. After you review it, Stragy can request daily prices for these stocks only. Your image and trace stay in this tab.</p>
      <label className="block">Tickers, separated by commas
        <input className={field} aria-label="Shortlist tickers" placeholder="TCS, INFY, NSE:RELIANCE" autoComplete="off" spellCheck={false}
          maxLength={150} disabled={busy} value={input} onChange={e=>{reset();setInput(e.target.value);}}/>
      </label>
      <label className="block">Exact end date (optional)
        <input className={field} aria-label="Exact end date" type="date" disabled={busy} value={date} onChange={e=>{reset();setDate(e.target.value);}}/>
      </label>
      {!review&&!busy&&<button className="rounded-lg border border-sky-200/30 px-3 py-2 text-sky-200" type="button" onClick={preview}>Review shortlist</button>}
      <div ref={output} className="space-y-2 [overflow-wrap:anywhere]">
        {review&&<div className="space-y-2">
          <p className="font-semibold">{review.ids.join(' · ')}</p>
          <p>Compare {sessions} daily sessions {review.through?'ending exactly '+review.through:'through the latest comparable session'}. Up to {review.ids.length} price {review.ids.length===1?'request':'requests'} via the configured source. No orders or AI call.</p>
          {!busy && <button className="mr-3 rounded-lg bg-sky-200 px-3 py-2 font-semibold text-slate-950" type="button" onClick={()=>void run()}>Fetch selected daily prices</button>}
          <button type="button" className="py-2 underline" onClick={()=>{reset();if(busy)setMessage('Stopped. A price request already sent may still finish on the server.');}}>{busy?'Stop comparison':'Cancel'}</button>
        </div>}
        {busy&&<p role="status">Checking the selected stocks…</p>}
        {message&&<p role="status" className="text-amber-200">{message}</p>}
        {report&&<>
          <h3 className="font-semibold">Shortlist · {report.coverage.evaluated} of {report.coverage.requested} compared</h3>
          <p>{report.coverage.attempted} requested from the app. {report.status==='complete'?'Complete':report.status==='partial'?'Partial coverage':'No verified comparison available'}.</p>
          {report.warnings.map((warning,i)=><p key={i} className="text-amber-200">{warning}</p>)}
          {!!report.rows.length&&<p><span className="text-sky-300">Your shape</span> · <span className="text-amber-300">Daily closes</span> · Similarity, not a probability.</p>}
          {report.rows.map(row=><article aria-label={'Shortlist result '+row.ticker} key={row.id} className="space-y-1 rounded-lg border border-white/10 p-2">
            <div className="flex flex-wrap justify-between"><strong>{row.exchange}:{row.ticker}</strong><span>{row.score.toFixed(1)}/100</span></div>
            <Overlay shape={report.query} closes={row.trace}/>
            <p>{row.start} to {row.through} · {row.source}</p>
            <button type="button" className="py-1 text-sky-200 underline" onClick={()=>onReview(row.id,row.through)}>Review on {row.ticker}</button>
          </article>)}
        </>}
      </div>
    </div>
  </details>;
}
