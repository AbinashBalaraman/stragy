import React,{useEffect,useRef,useState} from 'react';
import { BookOpen, X } from 'lucide-react';
import { appendJournal, journalItem, readJournal, JOURNAL_PREFIX, JOURNAL_LIMIT, type JournalInput, type JournalRecord } from '../../client/researchJournal';
import { renderRuleInPlainLanguage } from '../../shared/strategy/renderPlainLanguage';
import type { SymbolMeta } from '../../shared/strategy/types';

export type JournalView={open:(filter:string)=>void};
type Props = {view?: React.Ref<JournalView>;enabled:boolean;direction?:'gainers'|'losers'|'both';symbols?:readonly SymbolMeta[]} & Partial<Record<JournalInput,unknown>>;
const keys:JournalInput[]=['proposal','run','scan','toolEvidence','chart'];
const stamp=(t:string)=>new Date(t).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const localDay=(t:string)=>{const d=new Date(t); return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);};
const date=(t:string)=>new Date(t).toLocaleDateString(undefined,{year:'numeric',month:'short',day:'numeric'});

function RecordCard({row:r}:{row:JournalRecord}){
  const s=r.strategy;
  return <details className="rounded-xl border border-white/10 bg-white/[.04] p-3 text-sm">
    <summary className="cursor-pointer break-words">
      <span className="text-xs text-emerald-200">{stamp(r.savedAt)} · {r.kind} · {r.scope}</span>
      <span className="mt-1 block font-semibold text-neutral-100">{r.title}</span>
      <span className="mt-1 block text-xs text-neutral-300">{r.detail}</span>
      {r.through&&<span className="block text-xs text-neutral-400">Data through {r.through}</span>}
    </summary>
    <p className="my-2 break-words text-xs text-neutral-400">Source: {r.source} · {s&&r.kind==='Strategy draft'?'Draft only':'Generated data, not observed'}</p>
    {!!r.lines.length&&<ul className="divide-y divide-white/5 text-xs tabular-nums text-neutral-200">
      {r.lines.map((line,i)=><li className="break-words py-1" key={i}>{line}</li>)}
    </ul>}
    {s&&<div className="space-y-2 text-xs text-neutral-200">
      {(['entry','exit'] as const).map(side=><p key={side} className="break-words">
        <strong className="capitalize">{side}: </strong>{s.rules[side].map(rule=>renderRuleInPlainLanguage(rule,s.indicators)).join(' AND ')||'None'}
      </p>)}
      <details><summary className="cursor-pointer text-sky-200">Inspect rules, risk and costs</summary>
        <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded bg-black/30 p-2">{JSON.stringify(s,null,2)}</pre>
      </details>
    </div>}
  </details>;
}

/** Render once in the dock. Store only allowlisted outputs after React has shown
 * them; locking, restoring chat text, or re-rendering is not a new artifact. */
export function ResearchJournal({enabled,...props}:Props){
  const countId = React.useId();
  const [records,setRecords]=useState<JournalRecord[]>([]);
  const [problem,setProblem]=useState('');
  const [filter,setFilter]=useState('');
  const modal=useRef<HTMLDialogElement>(null);
  const seen=useRef<Partial<Record<JournalInput,unknown>>>({});
  function refresh(){
    try {
      const data=readJournal(localStorage);
      setRecords(data.records);
      if(data.unreadable)setProblem('Some records cannot be read. Originals are untouched.');
    }catch{setProblem('Journal unavailable in this browser.');}
  }
  useEffect(()=>{
    if(!enabled)return;
    refresh();
    const sync=(e:StorageEvent)=>{if(!e.key||e.key.startsWith(JOURNAL_PREFIX))refresh();};
    window.addEventListener('storage',sync);
    return ()=>window.removeEventListener('storage',sync);
  },[enabled]);
  const {proposal,run,scan,toolEvidence,chart}=props;
  useEffect(()=>{
    if(!enabled)return;
    // Queue the write after the result's paint. A dismissed result cannot
    // be archived by a stale callback or by a StrictMode effect rehearsal.
    let timer:ReturnType<typeof setTimeout>|undefined;
    const flush=()=>{
      let saved=false,failed=false;
      for(const key of keys){
        const value=props[key];
        if(seen.current[key]===value)continue;
        seen.current[key]=value;
        const entry=journalItem(key,value,props.symbols,props.direction);
        if(!entry)continue;
        try {appendJournal(localStorage,entry);saved=true;}catch{failed=true;}
      }
      if(saved||failed){
        setProblem(failed?'Not saved to the journal. Check browser storage or the 200-entry limit.':'');
        refresh();
      }
    };
    const frame=typeof requestAnimationFrame==='function'?requestAnimationFrame(()=>{timer=setTimeout(flush,0);}):undefined;
    if(frame===undefined)timer=setTimeout(flush,0);
    return ()=>{if(frame!==undefined)cancelAnimationFrame(frame);clearTimeout(timer);};
  },[enabled,proposal,run,scan,toolEvidence,chart,props.direction]);
  function open(value:string){
    if(!enabled||!modal.current)return;
    refresh();setFilter(value);
    if(!modal.current.open)modal.current.showModal();
  }
  React.useImperativeHandle(props.view,()=>({open}));
  if(!enabled)return null;

  const groups=new Map<string,JournalRecord[]>();
  const normalize=(s:string)=>s.toLowerCase().replace(/[_\s]+/g,' ').trim();
  const q=normalize(filter);
  for(const row of records){
    const title=date(row.savedAt);
    if(q&&!normalize([row.kind,row.title,row.scope,title,localDay(row.savedAt),row.through,row.detail,...row.lines].join(' ')).includes(q))continue;
    if(!groups.has(title))groups.set(title,[]);
    groups.get(title)!.push(row);
  }
  return <>
    <button type="button" aria-label="Research journal" aria-describedby={countId} onClick={()=>open('')}
      className="chat-action chat-journal" title={'Research journal · ' + records.length + ' saved'}>
      <BookOpen size={16} aria-hidden="true"/><span>Journal</span>
    </button>
    <span className="sr-only" id={countId} aria-live="polite">Journal · {records.length >= JOURNAL_LIMIT ? 'Full' : records.length+' saved'}</span>
    {problem&&<span role="status" className="text-xs text-amber-200">{problem}</span>}
    <dialog ref={modal} aria-label="Research journal" onKeyDown={e=>e.stopPropagation()}
      className="m-auto max-h-[85dvh] w-[min(92vw,38rem)] overflow-y-auto rounded-2xl border border-white/10 bg-[#111719] p-0 text-neutral-100 shadow-xl backdrop:bg-black/70">
      <div className="sticky top-0 z-10 space-y-2 border-b border-white/10 bg-[#111719] p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Research journal</h2>
          <button type="button" aria-label="Close journal" className="rounded-lg bg-white/10 p-2" onClick={()=>modal.current?.close()}><X size={16}/></button>
        </div>
        <p className="text-xs leading-5 text-neutral-400">After display, eligible demo summaries and draft snapshots save automatically in this browser. The journal is separate from chat history and My Strategies. No observed results, images or messages. {records.length}/{JOURNAL_LIMIT} saved.{records.length >= JOURNAL_LIMIT && ' Full: no new entries will be saved.'}</p>
        <input value={filter} aria-label="Filter journal" placeholder="Search by name, symbol, type or date" onChange={e=>setFilter(e.target.value)}
          className="w-full rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-sm"/>
      </div>
      <div className="space-y-5 p-4">
        {!groups.size&&<p className="text-sm text-neutral-400">{records.length?'No matching records.':'Your first draft or completed research result will appear here.'}</p>}
        {[...groups.entries()].map(([label,rows])=><section className="space-y-2" key={label}>
          <h3 className="text-xs font-semibold uppercase tracking-wider text-neutral-400">{label} · {rows.length}</h3>
          {rows.map(row=><RecordCard key={row.id} row={row}/>)}
        </section>)}
      </div>
    </dialog>
  </>;
}
