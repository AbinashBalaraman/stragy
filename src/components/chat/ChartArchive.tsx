import {revealChartResult} from '../../client/chartScroll';
import React, { useEffect, useRef, useState } from 'react';
import { FileSpreadsheet, Download, X } from 'lucide-react';
import {agreedFamily} from '../../shared/patternFamily';
import { ArchiveError, MAX_ARCHIVE_BYTES, readArchive, compareFile, archiveCSV, type ArchiveResult,
  type DailyArchive, type FileGroup } from '../../client/chartArchive';
import { chartSetup } from '../../client/chartSetup';

const labels:Record<FileGroup,string>={ALL:'All file rows',NIFTY_50:'Nifty 50 tags',NSE:'NSE rows',BSE:'BSE rows'};

type Props={
  trace:number[]; sessions:number; preferred?:FileGroup;
  shape:(trace:number[], candidate:number[])=>React.ReactNode;
  onBusyChange:(value:boolean)=>void;
  onFinish:(result?:ArchiveResult)=>void;
  onClose:()=>void;
};

export function ChartArchive({trace,sessions,preferred,shape,onBusyChange,onFinish,onClose}:Props) {
  const [archive,setArchive]=useState<DailyArchive>();
  const [group,setGroup]=useState<FileGroup|''>(preferred??'');
  const [report,setReport]=useState<ArchiveResult>();
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [floor,setFloor]=useState('0');
  const [start,setStart]=useState(0);
  const setup=chartSetup(trace).label;
  const [strict,setStrict]=useState(setup!=='Mixed movement');
  const family=agreedFamily(trace);
  const [requireAI,setRequireAI]=useState(Boolean(family));
  const [progress,setProgress]=useState<number>();
  const cancel=()=>{generation.current++;setProgress(undefined);setBusy(false);onBusyChange(false);};
  const generation=useRef(0),file=useRef<HTMLInputElement>(null),results=useRef<HTMLDivElement>(null);
  const reset=()=>{setStart(0);setReport(undefined);setError('');onFinish(undefined);};
  const clear=()=>{cancel();setArchive(undefined);setGroup('');reset();};
  useEffect(()=>()=>{generation.current++;onBusyChange(false);onFinish(undefined);},[onBusyChange,onFinish]);
  useEffect(()=>{if(report)revealChartResult(results.current);},[report]);
  const choose=async(input:File)=>{
    const owned=++generation.current;
    setBusy(true);onBusyChange(true);reset();setArchive(undefined);setGroup('');
    try {
      if(!input.size||input.size>MAX_ARCHIVE_BYTES)throw new ArchiveError('Choose a nonempty CSV up to 10 MiB.');
      const bytes=await input.arrayBuffer();
      if(owned!==generation.current)return;
      if(bytes.byteLength!==input.size)throw new ArchiveError('The file was incomplete.');
      const data=readArchive(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      setArchive(data);
      if(preferred && data.counts[preferred] && (preferred!=='NIFTY_50'||data.counts.NIFTY_50===50))setGroup(preferred);
    } catch(e) {
      if(owned===generation.current)setError(e instanceof ArchiveError?e.message:'Could not verify the file. Use plain UTF-8 CSV.');
    } finally {
      if(owned===generation.current){setBusy(false);onBusyChange(false);}
    }
  };
  const submit=async()=>{
    if(!archive||!group||busy)return;
    reset();
    const token=++generation.current;
    setBusy(true);onBusyChange(true);setProgress(0);
    try {
      const compared=await compareFile([archive,group,trace,sessions,strict,Number(floor),strict&&requireAI],n=>{
        if(token!==generation.current)return false;
        setProgress(n);return true;
      });
      if(token!==generation.current||!compared)return;
      setReport(compared);onFinish(compared);
    } catch(e){
      if(token===generation.current)setError(e instanceof ArchiveError?e.message:'Could not complete the file comparison.');
    } finally { if(token===generation.current)cancel(); }
  };
  const download=()=>{
    if(!report)return;
    let url:string|undefined;
    try {
      url=URL.createObjectURL(new Blob([archiveCSV(report)],{type:'text/csv;charset=utf-8'}));
      const link=document.createElement('a');
      link.href=url;link.download='stragy-file-matches-'+report.through+'.csv';link.click();
    } catch{setError('Could not prepare the CSV download.');}
    finally{if(url){const src=url;setTimeout(()=>URL.revokeObjectURL(src),1000);}}
  };
  const validFloor=/^\d{1,3}$/.test(floor)&&Number(floor)<=100;
  return <section aria-label="Local daily price file" className="chart-file space-y-3">
    <div>
      <h3>Compare a daily price file</h3>
      <p>Use a CSV you’re allowed to analyze. Prices, dates and membership are unverified. On return, chat keeps only the scope, window, setup and counts, not images, filenames, tickers or prices.</p>
    </div>
    <details>
      <summary>Required CSV format</summary>
      <p>One row per instrument. Start with <code>exchange,ticker,nifty50</code>, then 20–120 completed date columns (YYYY-MM-DD), oldest first. Use one consistent price basis and session calendar.</p>
      <p>Use NSE or BSE, a plain ticker and 1 for a Nifty 50 member at the final date, otherwise 0. Leave missing closes blank. No quotes or formulas. Up to 5,000 rows and 10 MiB.</p>
    </details>
    <div className="chart-file-actions">
      <input type="file" aria-label="Daily closes CSV" accept=".csv,text/csv" tabIndex={-1} className="sr-only" ref={file}
        onChange={e=>{const selected=e.target.files?.[0];e.target.value='';if(selected)void choose(selected);}}/>
      <button type="button" className="chart-secondary" disabled={busy} onClick={()=>file.current?.click()}>
        <FileSpreadsheet size={16} aria-hidden="true"/>{archive?'Replace CSV':'Choose daily CSV'}
      </button>
      {(busy||archive)&&<button type="button" className="chart-text" onClick={clear}><X size={15} aria-hidden="true"/> Remove file</button>}
    </div>
    {busy&&progress===undefined&&<p role="status">Checking the file in this tab…</p>}
    {progress!==undefined&&archive&&group&&<div className="chart-progress">
      <progress aria-label="File rows checked" value={progress} max={archive.counts[group]}/>
      <p role="status">Checking {progress} of {archive.counts[group]} rows in this tab…</p>
      <button type="button" className="chart-text" onClick={()=>{cancel();setError('Stopped. No partial rankings were kept.');}}>Stop comparison</button>
    </div>}
    {error&&<p role="alert">{error}</p>}
    {archive&&<>
      <p role="status">{archive.members.length.toLocaleString('en-US')} rows · {archive.dates.length} dates through {archive.dates.at(-1)}. Only the final {sessions} dates are compared.</p>
      {archive.dates.length<sessions&&<p role="alert">This file is shorter than the selected window. Choose a shorter window or another file.</p>}
      <div className="chart-file-grid">
        <label>File scope
          <select disabled={busy} aria-label="File scope" value={group} onChange={e=>{reset();setGroup(e.target.value as FileGroup);}}>
            <option value="">Choose scope…</option>
            {(Object.keys(labels) as FileGroup[]).map(key=><option key={key} value={key}
              disabled={!archive.counts[key]||(key==='NIFTY_50'&&archive.counts[key]!==50)}>
              {labels[key]} · {archive.counts[key].toLocaleString('en-US')}
            </option>)}
          </select>
        </label>
        <label>Minimum score
          <input disabled={busy} aria-label="Minimum file score" type="text" inputMode="numeric" value={floor} maxLength={3}
            onChange={e=>{reset();setFloor(e.target.value);}}/>
        </label>
      </div>
      {!validFloor&&<p role="alert">Use a whole number from 0 to 100.</p>}
      {archive.counts.NIFTY_50!==50&&<p>Found {archive.counts.NIFTY_50} membership tags. Exactly 50 are needed for the Nifty 50 file scope.</p>}
      {setup!=='Mixed movement'&&<label className="chart-check">
        <input type="checkbox" disabled={busy} checked={strict} onChange={e=>{reset();setStrict(e.target.checked);}}/>
        Require the same pattern family: {setup}
      </label>}
      {strict&&family&&<label className="chart-check">
        <input type="checkbox" disabled={busy} checked={requireAI} onChange={e=>{reset();setRequireAI(e.target.checked);}}/>
        Also require local AI agreement across the file
      </label>}
      <button type="button" className="chart-primary" disabled={busy||!group||!validFloor||sessions>archive.dates.length} onClick={submit}>
        Compare file{group?' · '+archive.counts[group].toLocaleString('en-US')+' rows':''}
      </button>
    </>}
    {report&&<div aria-label="File comparisons" ref={results} className="space-y-2">
      <h3>File only · {labels[report.group]}</h3>
      <p>{report.evaluated} of {report.requested} compared · {report.from} to {report.through} · {report.sessions} daily closes.
        {' '}{report.missing} incomplete, {report.flat} flat. No exchange coverage claim.</p>
      <p>{report.rows.length} met the settings{report.sameSetup?' · '+report.different+' different pattern':''} · {report.below} below {report.floor}/100. Similarity is not a probability or a forecast.</p>
      {report.ai&&<p>AI + outline: {report.ai}. Of the geometric matches, {report.modelMiss} lacked AI agreement and were excluded before ranking.</p>}
      {!report.evaluated&&<p role="status">No full, non-flat window was available. This does not mean there were no matches.</p>}
      {report.evaluated>0&&!report.rows.length&&<p role="status">No rows met these settings. Try lowering the score or checking the pattern family.</p>}
      {report.rows.length>0&&<p>Your outline (solid) · File closes (dashed) · Highest scores first</p>}
      {report.rows.length>8&&<div className="chart-file-actions">
        <button type="button" className="chart-secondary" aria-label="Previous file matches" disabled={!start} onClick={()=>setStart(start-8)}>Previous</button>
        <span role="status">{start+1}–{Math.min(start+8,report.rows.length)} of {report.rows.length}</span>
        <button type="button" className="chart-secondary" aria-label="Next file matches" disabled={start+8>=report.rows.length} onClick={()=>setStart(start+8)}>Next</button>
      </div>}
      <div className="chart-match-grid">
        {report.rows.slice(start,start+8).map(row=><article aria-label={'File match '+row.ticker} key={row.ticker} className="chart-match">
          <div><strong>{row.ticker}</strong><b>{row.score.toFixed(1)}/100</b></div>
          {shape(report.query,row.trace)}
          <p>{row.pattern}</p>
          <details><summary>Score breakdown</summary>
            <p>Fit {row.fit.toFixed(2)} · correlation {row.correlation.toFixed(2)} · slope {row.slope.toFixed(2)}. Weights 50/30/20, negative correlations count as zero.</p>
          </details>
        </article>)}
      </div>
      <div className="chart-file-actions">
        {report.rows.length>0&&<button type="button" className="chart-secondary" onClick={download}><Download size={15} aria-hidden/>Download matches CSV</button>}
        <button type="button" className="chart-secondary" onClick={onClose}>Return to chat</button>
      </div>
    </div>}
  </section>;
}
