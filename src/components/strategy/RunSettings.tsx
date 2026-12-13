import React,{useRef,useState} from 'react';
import {CalendarDays,ChevronDown,Save, X} from 'lucide-react';
import {checkWindow, defaultWindow, demoBounds, type TestWindow} from '../../client/testWindow';
import type {StrategyAST} from '../../shared/strategy/types';

const short=(value:string)=>new Date(value+'T00:00:00Z').toLocaleDateString('en-GB',{
  day:'numeric',month:'short',year:'2-digit',timeZone:'UTC',
});
const rupees=(value:string)=>Number(value).toLocaleString('en-IN',{maximumFractionDigits:2});
export function RunSettings({value,change,demo,disabled}:{
  value:TestWindow;change:(input:TestWindow)=>void;demo:boolean;disabled:boolean;
}){
  const panel=useRef<HTMLDialogElement>(null);
  const [draft,setDraft]=useState(value);
  const check=checkWindow(draft,demo);
  const dates=value.start||value.end ? (value.start?short(value.start):'First')+' – '+(value.end?short(value.end):'Latest'):'All history';
  return <div className="window-control">
    <span>Backtest settings</span>
    <button type="button" aria-label={'Edit backtest dates and capital: '+dates+' ₹'+rupees(value.capital)} aria-haspopup="dialog" className="window-open" disabled={disabled}
      onClick={()=>{setDraft(value);panel.current?.showModal();}}>
      <CalendarDays size={16} aria-hidden/><strong>{dates}</strong><span>₹{rupees(value.capital)}</span><ChevronDown size={15} aria-hidden/>
    </button>
    <dialog className="studio-modal settings-dialog" ref={panel} aria-labelledby="test-settings-title">
      <header><h2 id="test-settings-title">Backtest settings</h2><button type="button" aria-label="Close backtest settings" onClick={()=>panel.current?.close()}><X size={19}/></button></header>
      <p>These settings apply to Builder runs in this tab. Saving a strategy saves the rules, not this period or capital. Chat and scanner runs have their own settings.</p>
      <form onSubmit={e=>{
        e.preventDefault();
        const fields=[...e.currentTarget.querySelectorAll('input')];
        if(!check.ok||disabled||fields.some(x=>x.validity.badInput))return;
        change(draft);panel.current?.close();
      }}>
        <label>Starting capital (₹)<input type="number" min="100" max="1000000000" step=".01" value={draft.capital} required
          onChange={e=>setDraft({...draft,capital:e.currentTarget.value})} aria-label="Starting capital (₹) in rupees" inputMode="decimal"/></label>
        <div className="range-picks">
          <button type="button" onClick={()=>setDraft({...draft,start:'',end:''})}>All history</button>
          {demo && <>
            <button type="button" onClick={()=>setDraft({...draft,start:'2025-10-01',end:demoBounds.end})}>Last demo year</button>
            <button type="button" onClick={()=>setDraft({...draft,start:'2025-01-01',end:'2025-12-31'})}>2025</button>
          </>}
        </div>
        <div className="date-pair">
          {(['start','end'] as const).map(key=><label key={key}>{key==='start'?'Start date':'End date'}
            <input type="date" value={draft[key]} min={demo?demoBounds.start:undefined} max={demo?demoBounds.end:undefined}
              onChange={e=>setDraft({...draft,[key]:e.currentTarget.value})}/></label>)}
        </div>
        <p>{demo?'Generated weekdays: 1 Jan 2024 to 30 Sep 2026. ':''}Leave either date blank for available history. Only completed sessions count. Earlier prices may warm up indicators.</p>
        {!check.ok&&<p role="alert">{check.error}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={()=>setDraft(defaultWindow)}>Reset settings</button>
          <button type="submit" className="strong-action" disabled={!check.ok||disabled}>Apply settings</button>
        </div>
      </form>
    </dialog>
  </div>;
}

export function SaveDraft({strategy,save,disabled}:{
  strategy:StrategyAST;save:(value:StrategyAST)=>Promise<{name:string}>;disabled:boolean;
}){
  const panel=useRef<HTMLDialogElement>(null);
  const [name,setName]=useState(''),[saving,setSaving]=useState(false),[message,setMessage]=useState(''),[problem,setProblem]=useState('');
  const inFlight=useRef(false);
  const commit=async()=>{
    if(disabled||!name.trim()||inFlight.current)return;
    inFlight.current=true;setSaving(true);setProblem('');
    try {
      const saved=await save({...strategy,name:name.trim()});
      setMessage('“'+saved.name+'” saved in Library. Earlier copies are unchanged.');
    } catch(e) {
      setProblem(e instanceof Error?e.message:'Could not save. Check local storage.');
    } finally {inFlight.current=false;setSaving(false);}
  };
  return <>
    <button type="button" disabled={disabled} className="draft-save" aria-haspopup="dialog" aria-label="Save copy of this strategy" title="Save a strategy copy" onClick={()=>{
      setName(strategy.name.slice(0,80));setMessage('');setProblem('');panel.current?.showModal();
    }}><Save size={16} aria-hidden/><span>Save copy</span></button>
    <dialog ref={panel} className="studio-modal settings-dialog" aria-labelledby="save-rule-title" onCancel={e=>{if(saving)e.preventDefault();}}>
      <header><h2 id="save-rule-title">Save a strategy copy</h2>
        <button type="button" aria-label="Close save dialog" onClick={()=>panel.current?.close()} disabled={saving}><X size={19}/></button></header>
      {message?<><p role="status">{message}</p><button type="button" onClick={()=>panel.current?.close()} className="strong-action">Done</button></>
        : <form onSubmit={e=>{e.preventDefault();void commit();}}>
          <label>Copy name<input maxLength={80} required value={name} onChange={e=>setName(e.target.value)} disabled={saving}/></label>
          <p>Stored only in this browser, separate from your autosaved draft. This copy includes the instrument, rules, risk and costs, not the backtest settings or results.</p>
          {problem&&<p role="alert">{problem}</p>}
          <div className="dialog-actions"><button type="button" onClick={()=>panel.current?.close()} disabled={saving}>Cancel</button>
            <button type="submit" className="strong-action" disabled={saving||!name.trim()||disabled}>{saving?'Saving…':'Save to Library'}</button></div>
        </form>}
    </dialog>
  </>;
}
