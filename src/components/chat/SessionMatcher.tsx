import {revealChartResult} from '../../client/chartScroll';
import {
  CALENDAR_SCOPE,CALENDAR_METHOD,CalendarQuery,calendarDays,calendarLabels,calendarCutoff,calendarKnown,
  calendarStamp,calendarTime,calendarResult,calendarReceipt,calendarLines,scheduleLines,type CalendarReport,
} from '../../shared/chartCalendar';
import {useEffect,useRef,useState} from 'react';
import {readJson} from '../../client/api';
import {conditionLabel} from '../../shared/chartConditions';
import {
  SESSION_DAY,SESSION_SCOPE,SessionQuery,priceTimes,knownTimes,sessionWindows,stamp,clock,sessionZones,
  historyNeeded,sessionLines,sessionReceipt,sessionResult,type SessionReport,type SessionInterval,type SessionZone,
} from '../../shared/chartSession';
import type {FilterState} from './ChartRules';

type Comparison=SessionReport|CalendarReport;
const lines=(r:Comparison)=>r.method===CALENDAR_METHOD?calendarLines(r):sessionLines(r);
const timeLabel=(t:string,r:Comparison)=>r.method===CALENDAR_METHOD?calendarTime(t,r.displayZone):clock(t,r.displayZone);
type Props={
  calendarLab?:boolean;
  interval:SessionInterval;trace?:number[];detected?:number;busy:boolean;setBusy:(v:boolean)=>void;
  filter:FilterState;onJournal?:(r:unknown)=>void;onSummary:(text?:string)=>void;onClose:(s?:string)=>void;
  shape:(trace:number[],other:number[])=>React.ReactNode;
};
const control='mt-1 block w-full min-w-0 rounded-lg border border-white/15 bg-neutral-900 px-2 py-2 text-neutral-100 disabled:opacity-50';

function summary(r:Comparison){
  const first=r.matches[0];
  return 'Simulation only, not live. '+lines(r)[0]+'. '+r.window+' × '+r.interval+' · '+
    (r.expectedThrough?'expected through '+clock(r.expectedThrough,r.displayZone)+' · ':
      r.method===CALENDAR_METHOD?'closed session · no rollover · ':'')+
    r.coverage.evaluated+' of 6 invented instruments compared. '+(r.condition?conditionLabel(r.condition)+' · shape ≥ '+r.minScore+'/100. ':'')+
    (first?'Closest qualifying shape: '+first.ticker+' · '+first.score.toFixed(1)+'/100.':
      r.coverage.evaluated?'No evaluated shape qualified.':'No comparable histories. This is not a zero-match result.');
}
export function SessionMatcher({calendarLab,interval,trace,detected,busy,setBusy,filter,onJournal,onSummary,onClose,shape}:Props){
  const [bars,setBars]=useState(''),[date,setDate]=useState(''),[zone,setZone]=useState<SessionZone|''>('');
  const [price,setPrice]=useState(''),[known,setKnown]=useState('');
  const [completed,setResult]=useState<Comparison>(),[error,setError]=useState(false);
  const result=filter!=='pending'&&completed?.minScore===filter?.minScore&&
    JSON.stringify(completed?.condition)===JSON.stringify(filter?.condition)?completed:undefined;
  useEffect(()=>{setResult(undefined);setError(false);},[filter]);
  const pending=useRef<AbortController|null>(null),journalled=useRef<Comparison|undefined>(undefined);
  const results=useRef<HTMLDivElement>(null);
  const clear=()=>{setResult(undefined);setError(false);onSummary(undefined);};
  const clearTimes=()=>{setPrice('');setKnown('');clear();};
  const show=(t:string)=>zone?clock(stamp(t,zone),zone):'';
  const calendar=calendarLab&&calendarDays.some(d=>d===date);
  const mismatch=Boolean(bars&&detected&&detected!==Number(bars));
  const enabled=Boolean(trace&&bars&&zone&&date&&price&&known&&!busy&&!mismatch&&filter!=='pending');
  useEffect(()=>()=>{pending.current?.abort();},[]);
  useEffect(()=>{
    if(!result)return;
    revealChartResult(results.current);
    onSummary(summary(result));
    if(!onJournal||!result.coverage.evaluated||journalled.current===result)return;
    journalled.current=result;
    onJournal(result.method===CALENDAR_METHOD?calendarReceipt(result):sessionReceipt(result));
  },[result,onSummary,onJournal]);
  const find=async()=>{
    if(!enabled||!zone||filter==='pending'||pending.current)return;
    clear();setBusy(true);
    const controller=new AbortController();
    pending.current=controller;
    try{
      const settings={session:date,displayZone:zone,interval,window:Number(bars),trace,...(filter??{})};
      const query=calendar?CalendarQuery.parse({...settings,universe:CALENDAR_SCOPE,asOf:calendarStamp(date+'T'+price,zone),asKnownAt:calendarStamp(known,zone)}):
        SessionQuery.parse({...settings,universe:SESSION_SCOPE,asOf:stamp(price,zone),asKnownAt:stamp(known,zone)});
      const response=await fetch(calendar?'/api/v2/chart-calendar':'/api/v2/chart-session',{method:'POST',mode:'same-origin',redirect:'error',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(query),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(20000)])});
      const data=await readJson(response);
      const report=query.universe===CALENDAR_SCOPE?calendarResult(data,query):sessionResult(data,query);
      if(!controller.signal.aborted)setResult(report);
    }catch{if(!controller.signal.aborted)setError(true);}
    finally{pending.current=null;if(!controller.signal.aborted)setBusy(false);}
  };
  return <section className="space-y-3" aria-label="Intraday simulation">
    <div className="space-y-1 rounded-lg border border-sky-200/20 bg-sky-200/5 p-3 text-xs leading-5">
      <h3 className="font-medium text-sky-200">Intraday simulation · six invented stocks</h3>
      {calendar?<p>Calendar replay from 5 August. Complete bars from earlier sessions count toward the shape and study. Closed dates add no bars. A shorter session cannot spill into the next one. Not live or exchange-wide.</p>:
        calendarLab&&!date?<p>Choose 5 August for a single session, or another date for calendar replay. Six invented stocks, not a live or exchange-wide result.</p>:
        <p>One regular session, 09:15 to 15:30 Asia/Kolkata (UTC+05:30). No auction or overnight history. Not live or exchange-wide.</p>}
      {calendar&&<p className="text-sky-100">{date===calendarDays[0]?'Closed date. A comparison must not use the previous close.':
        date===calendarDays[1]?'Short session · 09:15 to 10:55 Asia/Kolkata.':'Regular session · 09:15 to 15:30 Asia/Kolkata.'}</p>}
      <p>{interval==='15m'?'Each 15m close needs three complete 5m bars, starting at 09:15.':'Only complete 5m bars count.'} The price cutoff limits bars. Known through limits the publications and corrections you can see.</p>
    </div>
    {!trace&&<p className="text-xs text-sky-200">Choose a chart and check its shape to unlock the session settings.</p>}
    <fieldset className="grid min-w-0 grid-cols-2 gap-3 text-xs text-neutral-300" disabled={busy||!trace}>
      <label className={calendarLab?'col-span-2 min-w-0':'min-w-0'}>Intraday bars
        <select aria-label="Intraday bars" value={bars} className={control} onChange={e=>{setBars(e.target.value);clear();}}>
          <option value="">Select…</option>{sessionWindows(interval).map(n=><option key={n} value={n}>{n} × {interval}</option>)}
        </select>
      </label>
      <label className={calendarLab?'col-span-2 min-w-0':'min-w-0'}>Trading session
        <select aria-label="Trading session" value={date} className={control} onChange={e=>{setDate(e.target.value);clearTimes();}}>
          <option value="">Select…</option><option value={SESSION_DAY}>{SESSION_DAY}{calendarLab?' · Single session':''}</option>
          {calendarLab&&calendarDays.map((d,i)=><option key={d} value={d}>{d} · {calendarLabels[i]}</option>)}
        </select>
      </label>
      <label className="col-span-2 min-w-0">Time zone
        <select aria-label="Time zone" value={zone} className={control} onChange={e=>{setZone(e.target.value as SessionZone|'');clearTimes();}}>
          <option value="">Select…</option>{sessionZones.map(z=><option key={z} value={z}>{z}{z==='UTC'?'':' · UTC+05:30'}</option>)}
        </select>
      </label>
      <label className="min-w-0">Price cutoff
        <select aria-label="Price cutoff" value={price} className={control} disabled={!zone||!date} onChange={e=>{setPrice(e.target.value);setKnown('');clear();}}>
          <option value="">Select…</option>{(calendar?[calendarCutoff(date)]:priceTimes).map(t=><option key={t} value={t}>{show(t)}</option>)}
        </select>
      </label>
      <label className={calendar?'col-span-2 min-w-0':'min-w-0'}>Known through
        <select aria-label="Known through" value={known} className={control} disabled={!price} onChange={e=>{setKnown(e.target.value);clear();}}>
          <option value="">Select…</option>{calendar&&price&&zone?calendarKnown(date).map(t=><option key={t} value={t}>{calendarTime(calendarStamp(t,zone),zone)}</option>):
            knownTimes(price).map(t=><option key={t} value={t}>{show(t)}</option>)}
        </select>
      </label>
    </fieldset>
    {mismatch&&<p role="alert" className="text-xs text-amber-200">Choose the detected {detected} bars, crop the plot or draw the intended shape. No interval was substituted.</p>}
    {error&&<p role="alert" className="text-xs text-amber-200">No verified intraday comparison was returned. Nothing was substituted or retried.</p>}
    <button type="button" disabled={!enabled} onClick={()=>void find()} className="w-full rounded-xl bg-sky-200 py-2.5 font-semibold text-slate-950 disabled:opacity-40">Find similar stocks</button>
    {busy&&<p role="status">Checking the simulated session…</p>}
    {result&&<div aria-label="Chart comparisons" className="scroll-mt-16 space-y-3 text-xs leading-5" ref={results}>
      <h3 className="text-sm font-semibold">Intraday simulation · {result.status}</h3>
      <p className="text-sky-200">{lines(result)[0]}<br/>{lines(result)[1]}</p>
      {result.method===CALENDAR_METHOD&&<section aria-label="Session calendar" className="space-y-1 rounded-lg border border-white/10 p-2">
        <h4 className="font-semibold">Session calendar · {result.displayZone}</h4>
        {scheduleLines(result).map(row=><p key={row}>{row}</p>)}
        <p className="text-neutral-400">A scheduled closure is not a missing publication. Study history starts at the first session shown.</p>
      </section>}
      <p>{result.coverage.evaluated} of 6 instruments compared · {result.coverage.unavailable} unavailable · {result.coverage.qualified} qualified. Not live.</p>
      {result.condition&&<p>{conditionLabel(result.condition)} · shape ≥ {result.minScore}/100 · {result.coverage.conditionMiss} missed the study · {result.coverage.belowScore} below score</p>}
      <ul className="rounded-lg bg-black/20 p-2">
        {result.members.map(m=><li key={m.symbolId} className={m.reason==='fresh'?'text-neutral-300':'text-amber-200'}>
          <strong>{m.ticker}</strong> · {m.reason}
          {m.reason==='insufficient-history'?' ('+m.historyBars+' of '+historyNeeded(result.window,result.condition)+' needed)':''}
          {' · last 5m '+(m.sourceThrough?timeLabel(m.sourceThrough,result):'none')}
          {!!m.missingEnds.length&&' · missing '+m.missingEnds.map(t=>timeLabel(t,result)).join(', ')}
        </li>)}
      </ul>
      {!result.matches.length&&<p role="status">{result.coverage.evaluated?'No evaluated shape met both requirements.':'No comparable histories. This is not a zero-match result.'}</p>}
      {!!result.matches.length&&<p><span className="text-sky-300">Your shape</span> · <span className="text-amber-300">Generated {result.interval} closes</span> · similarity, not a forecast.</p>}
      {result.matches.map(m=><article key={m.symbolId} aria-label={'Shape match '+m.ticker} className="rounded-xl border border-white/15 p-3">
        <div className="flex justify-between text-sm"><strong>{m.ticker}</strong><span className="font-mono">{m.score.toFixed(1)}/100</span></div>
        {shape(result.trace,m.trace)}
        {m.ruleEvidence&&result.condition&&<p>Close {m.ruleEvidence.close.toFixed(4)} · {result.condition.indicator}({result.condition.period}) {m.ruleEvidence.value.toFixed(4)} · {m.ruleEvidence.historyBars} complete closes · compared before rounding</p>}
        <p>{timeLabel(m.start,result)} to {timeLabel(m.through,result)} · {result.displayZone}</p>
      </article>)}
      <button type="button" onClick={()=>onClose(summary(result))} className="w-full rounded-xl border border-white/10 py-2 text-sm">Return to chat</button>
    </div>}
  </section>;
}
