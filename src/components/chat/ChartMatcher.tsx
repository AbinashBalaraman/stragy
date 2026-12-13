import {agreedFamily,FamilyReceipt,verifyFamily} from '../../shared/patternFamily';
import {archiveReceipt} from '../../client/chartArchive';
import {revealChartResult} from '../../client/chartScroll';
import {SessionMatcher} from './SessionMatcher';
import {sessionIntervals,type SessionInterval} from '../../shared/chartSession';
import {EventEvidence,EVENT_METHOD,EVENT_SCOPE,eventDays,eventBases,eventKnowledge,basisTitle,validEvents} from '../../shared/chartEvents';
import {EventReportCard} from './EventReport';
import {SimulationEvidence,SIM_METHOD,SIM_SCOPE,SIM_SIZE,snapshots,snapshotLabels,verifySimulation,knowledgeDays,validRevision} from '../../shared/chartSimulation';
import {ChartRules,type ChartFilter,type FilterState} from './ChartRules';
import {ChartConditionSchema,conditionLabel} from '../../shared/chartConditions';
import {lastCompletedDemoDay, chartIntervals, chartPeriod, chartWindows, type ChartInterval } from '../../shared/chartIntervals';
import { compare, finalTrace, minmax, resample } from '../../shared/chartScore';
import { UNIVERSE_OPTIONS } from '../../shared/data/symbols';
import { chartMembers, CHART_50 } from '../../shared/chartBaskets';
import { chartIntake, type ChartAttachment } from '../../client/chartIntake';
import { chartSetup } from '../../client/chartSetup';
import { isolateColorPlot } from '../../client/chartPlot';
import type { ArchiveResult } from '../../client/chartArchive';
import { ChartArchive } from './ChartArchive';
import { ChartPlot, ChartScope, ChartMatches } from './ChartAnalysis';
import { proposeChartRule, type ChartRuleChoice } from '../../client/visitorChartRule';
import { ObservedShortlist } from './ObservedShortlist';
import type { StrategyAST, SymbolMeta } from '../../shared/strategy/types';
import React, { useEffect,useRef,useState } from 'react';
import { X, Upload, Pencil, Crop } from 'lucide-react';
import { z } from 'zod';
import { decodeChartImage, ChartImageError } from '../../client/chartImage';
import { traceChart } from '../../client/chartTrace';
import { compareObservedCharts, inspectObservedCharts } from '../../client/observedChartScore';
import type { BacktestResponse } from '../../shared/strategy/types';
import { readJson } from '../../client/api';

import { traceAxisCandles } from '../../client/chartCandles';
import { readChartLabels } from '../../client/chartOcr';
import type { Reading } from '../../client/chartGeometry';
import { ChartLabelReview } from './ChartLabelReview';

type Point={x:number;y:number};
type Trace={kind:'line'|'candles'|'manual';values:number[];bars?:number;coverage?:number;isolated?:boolean};
const points=z.array(z.number().finite().min(0).max(1)).length(48);
const count=z.number().int().nonnegative();
const reply=z.object({
  mode:z.literal('demo'),source:z.literal('DETERMINISTIC_DEMO_V1'),method:z.enum(['generated-close-shape-v1',SIM_METHOD,EVENT_METHOD]),events:EventEvidence.optional(),simulation:SimulationEvidence.optional(),
  status:z.enum(['complete','partial','unavailable']),universe:z.string(),interval:z.enum(chartIntervals),window:count,requestedAsOf:z.iso.date().optional(),
  family:FamilyReceipt.optional(),condition:ChartConditionSchema.optional(),minScore:count.max(100).optional(),
  latestThrough:z.iso.date().optional(), warnings:z.array(z.string().max(500)).max(12),trace:points,
  coverage:z.object({requested:count,attempted:count,evaluated:count,unavailable:count,skippedBudget:count,stale:count,
    qualified:count.optional(),filteredOut:count.optional(),conditionMiss:count.optional(),belowScore:count.optional()}),
  matches:z.array(z.object({
    symbolId:count,ticker:z.string().max(45),score:z.number().finite().min(0).max(100),trace:points,
    start:z.iso.date(),through:z.iso.date(),bars:count,
    ruleEvidence:z.strictObject({value:z.number().finite(),close:z.number().positive().finite(),historyBars:count,checksum:z.string().regex(/^[0-9a-f]{64}$/)}).optional(),
    provenance:z.object({mode:z.literal('demo'),source:z.literal('DETERMINISTIC_DEMO_V1'),checksum:z.string().regex(/^[0-9a-f]{64}$/)}),
  })).max(8),
});
type Result=z.output<typeof reply>;

function validFilterResult(report:Result,filter:ChartFilter|undefined) {
  const c=report.coverage;
  if(!filter)return !report.condition&&report.minScore===undefined&&!report.matches.some(m=>m.ruleEvidence)&&
    [c.qualified,c.filteredOut,c.conditionMiss,c.belowScore].every(v=>v===undefined);
  const {condition:rule,minScore}=filter;
  if(JSON.stringify(rule)!==JSON.stringify(report.condition)||report.minScore!==minScore||
    c.qualified===undefined||c.filteredOut===undefined||c.conditionMiss===undefined||c.belowScore===undefined||
    c.qualified+c.filteredOut!==c.evaluated||c.conditionMiss+c.belowScore!==c.filteredOut||c.stale!==0)return false;
  if(c.evaluated&&report.requestedAsOf&&lastCompletedDemoDay(report.requestedAsOf,report.interval)!==report.latestThrough)return false;
  return report.matches.every(({score,ruleEvidence:e})=>{
    if(!e||score<minScore||e.historyBars<Math.max(report.window,rule.period+(rule.indicator==='RSI'?1:0)))return false;
    if(rule.indicator==='RSI'?e.value<0||e.value>100:e.value<=0)return false;
    const [left,right]=rule.indicator==='RSI'?[e.value,rule.threshold]:[e.close,e.value];
    return rule.direction==='above'?left>right:left<right;
  });
}

function sketch(input:Point[]):Trace|undefined {
  const start=input.at(0),end=input.at(-1);
  if(!start||!end||input.length<5||end.x-start.x<0.5)return;
  const ys=input.map(p=>1-p.y),low=Math.min(...ys),high=Math.max(...ys);
  if(high-low<0.04)return;
  let at=1;
  const values=Array.from({length:48},(_,i)=>{
    const x=start.x+i*(end.x-start.x)/47;
    while(at<input.length-1&&x>input[at].x)at++;
    const t=Math.min(1,Math.max(0,(x-input[at-1].x)/(input[at].x-input[at-1].x)));
    return ((1-t)*ys[at-1]+t*ys[at]-low)/(high-low);
  });
  return {kind:'manual',values:values.map(v=>Math.max(0,Math.min(1,v)))};
}

function Shape({trace,other}:{trace:number[];other?:number[]}) {
  const line=(values:number[])=>values.map((v,i)=>[2+156*i/(values.length-1),38-36*v].join(',')).join(' ');
  return <svg viewBox="0 0 160 40" className="h-12 w-full" preserveAspectRatio="none" aria-label={other?'Trace comparison':'Interpreted shape'}>
    <polyline points={line(trace)} fill="none" stroke="#0d7066" strokeWidth="1.7" vectorEffect="non-scaling-stroke" />
    {other&&<polyline points={line(other)} fill="none" stroke="#c34420" strokeDasharray="5 2" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
  </svg>;
}
function explain(trace:Trace, sessions:number) {
  const kind=trace.kind==='candles'?'Candle body midpoints':trace.kind==='manual'?'Your trace':'Extracted line';
  const v=trace.values;
  const direction=(start:number,end:number)=>v[end]-v[start]>.1?'rises':v[end]-v[start]<-.1?'falls':'finishes near its start';
  const middle = sessions ? Math.round(Math.floor((sessions-1)/2)/(sessions-1)*47) : 23;
  return kind+': the first half '+direction(0,middle)+'; the second half '+direction(middle,47)+'.';
}

type MatcherProps={
  /** Force a local-only review. Drops all job, observed and journal props. */
  archiveOnly?:boolean;
  composerAttachment?:ChartAttachment;
  onBusyChange?:(busy:boolean)=>void;
  requestedInterval?:ChartInterval|SessionInterval;
  simulationLab?:boolean;
  historyLab?:boolean;
  calendarLab?:boolean;
  sessionLab?:boolean;
  eventsLab?:boolean;
  strategy?: StrategyAST;
  symbols?: readonly SymbolMeta[];
  initialTickers?: string;
  onJournal?: (result:unknown)=>void;
  onDraft?: (candidate:StrategyAST,summary:string) => void;
  onClose:(summary?:string)=>void;
  onReview:(symbolId:number,through:string)=>void;
  observed?:readonly BacktestResponse[];
};
function basketTitle(name:string) {
  return name===CHART_50?'Nifty 50 illustration':name.replaceAll('_',' ');
}
function generatedBasket(name:string) {
  if(name===CHART_50)return 'Fixed demo group. Not current or historical Nifty 50 membership.';
  if(name===EVENT_SCOPE)return 'Simulation only: six invented members, daily prices and illustrative adjustments. Not live or an exchange ranking.';
  if(name===SIM_SCOPE)return 'Simulation only: invented tickers and weekday prices. No live data or exchange membership.';
  if(['NSE','BSE','ALL'].includes(name))return 'Simulated catalog, not verified exchange listings.';
  return 'Simulated basket, not the actual index constituents.'+(name==='BANK_NIFTY'?' May include non-bank stocks.':'');
}

export function ChartMatcher(props:MatcherProps) {
  return <GuardedChartMatcher key={props.composerAttachment?.id??'picker'} {...props}/>;
}
function GuardedChartMatcher(props:MatcherProps) {
  // Crossing modes must discard the image and trace, never forward them
  // from a browser-only comparison into a demo request.
  const mode=props.archiveOnly?'archive':props.observed===undefined?(props.simulationLab?
    [props.calendarLab,props.sessionLab,props.eventsLab,props.historyLab].map(Boolean).join(':'):'demo'):'observed';
  // A previously accepted file must not silently reopen across a change of
  // data mode. The owner supplies a fresh submission ID for each attachment.
  const [opening]=useState({mode,id:props.composerAttachment?.id});
  const stale=props.composerAttachment && opening.id===props.composerAttachment.id && opening.mode!==mode;
  if(stale)return <section className="chat-chart-inline" role="status">Data mode changed. Attach the chart again.
    <button type="button" onClick={()=>props.onClose()}>Close chart</button></section>;
  if(props.archiveOnly)return <Matcher key={mode} archiveOnly onReview={()=>{}}
    onClose={props.onClose} composerAttachment={props.composerAttachment} onBusyChange={props.onBusyChange}/>;
  return <Matcher key={mode} {...props}/>;
}
function Matcher({archiveOnly,requestedInterval,simulationLab,historyLab,eventsLab,sessionLab,calendarLab,onClose,onReview,onJournal,observed,strategy,onDraft,symbols,initialTickers,composerAttachment,onBusyChange}:MatcherProps) {
  const local=observed!==undefined;
  const inline=Boolean(composerAttachment);
  const [plan]=useState(()=>chartIntake(composerAttachment?.prompt,{
    simulation:!!simulationLab,observed:local||!!archiveOnly,sessions:!!(simulationLab&&sessionLab)
  }));
  const prefilled=plan.interval??requestedInterval;
  const [archive,setArchive]=useState(!!archiveOnly||plan.file);
  const [archiveReport,setArchiveReport]=useState<ArchiveResult>();
  const [fileBusy,setFileBusy]=useState(false);
  const [shortlistBusy,setShortlistBusy]=useState(false);
  const [shortlistSummary,setShortlistSummary]=useState<string>();
  const loaded=React.useMemo(()=>local?inspectObservedCharts(observed):undefined,[local,observed]);
  const [compared,setCompared]=useState(false);
  const modal=useRef<HTMLDialogElement>(null),canvas=useRef<HTMLCanvasElement>(null),file=useRef<HTMLInputElement>(null);
  const bitmap=useRef<ImageBitmap|null>(null),epoch=useRef(0),pending=useRef<AbortController|null>(null);
  const path=useRef<Point[]>([]);
  const [trace,setTrace]=useState<Trace>(),[image,setImage]=useState(false),[draw,setDraw]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<Result>();
  const [bars,setBars]=useState(plan.window?String(plan.window):''),[through,setDate]=useState('');
  const [universe,setUniverse]=useState<string>(inline?(plan.scope??''):'NIFTY_50');
  const [snapshot,setSnapshot]=useState('');
  const simulated=universe===SIM_SCOPE;
  const events=universe===EVENT_SCOPE;
  const [basis,setBasis]=useState('');
  const date=simulated||events?snapshot:through;
  const [known,setKnown]=useState('');
  const dated=historyLab&&simulated&&snapshot===snapshots[0];
  // Defaulting to daily silently misreads an unlabelled intraday screenshot.
  // A deliberate preselection may apply to the first file, never its replacement.
  const requestedSession=prefilled==='5m'||prefilled==='15m';
  const [interval,setInterval]=useState<ChartInterval>(requestedSession?'1D':prefilled??'1D');
  const [reading,setReading]=useState<Reading>();
  const [checkedLayer,setCheckedLayer]=useState(false);
  const sessions=Boolean(!local&&!archive&&simulationLab&&sessionLab);
  const [intraday,setIntraday]=useState<SessionInterval|undefined>(sessions&&requestedSession?prefilled:undefined);
  const [chosen,setChosen]=useState((local&&!inline)||!!prefilled);
  const [requested,setRequested]=useState(prefilled);
  const [replaced,setReplaced]=useState(false);
  const [sessionSummary,setSessionSummary]=useState<string>();
  const [confirmed,setConfirmed]=useState<ChartInterval|SessionInterval>();
  const [readingLabels,setReadingLabels]=useState(false),[readFailed,setReadFailed]=useState(false);
  const reader=useRef<AbortController|null>(null);
  const [filter,setFilter]=useState<FilterState>();
  const [requireFamily,setRequireFamily]=useState(inline);
  const family=(!filter&&!archive&&!events&&!local&&!intraday&&trace)?agreedFamily(trace.values):undefined;
  const familyFilter=requireFamily?family:undefined;
  const awaiting=(events&&(!eventsLab||!simulationLab||local||interval!=='1D'||!known||!basis||!snapshot))||(dated&&!known)||!universe||filter==='pending'||(simulated&&(!simulationLab||local||interval!=='1D'||!snapshot));
  const mismatch=Boolean(trace?.bars&&bars&&trace.bars!==Number(bars));
  const mismatchLabel=Boolean(reading?.timeframe&&requested&&requested!==reading.timeframe);
  const blocked=Boolean(trace?.isolated&&!checkedLayer)||readingLabels||readFailed||reading?.multipleInstruments||mismatchLabel||Boolean(reading&&(!confirmed||confirmed!==(intraday??interval)||confirmed!==reading.timeframe));
  const working=busy||readingLabels||fileBusy||shortlistBusy;
  useEffect(()=>{onBusyChange?.(working);},[working,onBusyChange]);
  useEffect(()=>()=>onBusyChange?.(false),[onBusyChange]);
  const results=useRef<HTMLDivElement>(null);
  const journalled=useRef<Result|undefined>(undefined);
  const comparedRuns=React.useMemo(()=>compared&&loaded&&trace?compareObservedCharts(loaded,trace.values,Number(bars)):undefined,[compared,loaded,trace,bars]);
  useEffect(()=>{
    modal.current?.showModal();
    return ()=>{epoch.current++;reader.current?.abort();pending.current?.abort();bitmap.current?.close();bitmap.current=null;};
  },[]);
  useEffect(()=>{if(result||comparedRuns)revealChartResult(results.current);},[result,comparedRuns]);
  useEffect(()=>{
    if(local||!onJournal||!result||!result.coverage.evaluated||journalled.current===result)return;
    journalled.current=result;
    // Only the visible, dated comparison receipt, never pixels, file details or normalized traces.
    const {mode,source,method,status,universe,window,interval,requestedAsOf,latestThrough,coverage,matches}=result;
    onJournal({...(result.family?{family:result.family}:{}),...(result.events?{events:result.events}:{}),...(result.simulation?{simulation:result.simulation}:{}),...(result.condition?{condition:result.condition,minScore:result.minScore}:{}),mode,source,method,status,universe,window,interval,requestedAsOf,latestThrough,coverage,
      matches:matches.map(({symbolId,ticker,score,start,through,bars,provenance})=>({symbolId,ticker,score,start,through,bars,provenance}))});
  },[result,onJournal,local]);
  const [choice,setChoice]=useState<ChartRuleChoice|''>('');
  const proposed=interval==='1D' && choice && trace && bars && strategy ? proposeChartRule(strategy,trace.values,Number(bars),choice) : undefined;
  const reset=()=>{setSessionSummary(undefined);setChoice('');setCompared(false);setResult(undefined);setError('');};
  const changeSource=(fileMode:boolean)=>{
    if(archiveOnly||working||fileMode===archive)return;
    setArchive(fileMode);setFilter(undefined);reset();setArchiveReport(undefined);setShortlistSummary(undefined);
    setIntraday(undefined);setUniverse('');setSnapshot('');setDate('');setKnown('');setBasis('');
    if(intraday||interval!=='1D'){
      setConfirmed(undefined);setRequested(undefined);setChosen(false);setBars('');setInterval('1D');
    }
  };
  const original=()=>{
    const c=canvas.current!,source=bitmap.current;
    if(source)c.getContext('2d')!.drawImage(source,0,0,c.width,c.height);
  };
  const inspect=(a={x:0,y:0},b={x:1,y:1})=>{
    const c=canvas.current!;
    const x=Math.floor(c.width*Math.min(a.x,b.x)),y=Math.floor(c.height*Math.min(a.y,b.y));
    const w=Math.floor(c.width*Math.abs(a.x-b.x)),h=Math.floor(c.height*Math.abs(a.y-b.y));
    const ctx=c.getContext('2d')!;
    reset();setCheckedLayer(false);setTrace(undefined);original();
    if(w<144||h<72){setError('Choose a larger area with a clear line or separate candles.');return;}
    const pixels=ctx.getImageData(x,y,w,h),direct=traceChart(pixels);
    const read=direct.ok?direct:isolateColorPlot(pixels)??direct;
    if(w!==c.width||h!==c.height){ctx.strokeStyle='#7dd3fc';ctx.lineWidth=3;ctx.strokeRect(x,y,w,h);}
    if(!read.ok){setError(read.reason+' Try cropping just the plot or draw the shape.');return;}
    setTrace({kind:read.kind,values:read.values,coverage:read.coverage,isolated:!direct.ok,...(read.bars?{bars:read.bars}:{})});
  };
  const readLabels=async()=>{
    if(archiveOnly||!bitmap.current||working||reader.current)return;
    const controller=new AbortController();
    reader.current=controller;
    setIntraday(undefined);reset();setFilter(undefined);setBars('');setConfirmed(undefined);setReadFailed(false);setReading(undefined);setReadingLabels(true);
    try{
      const value=await readChartLabels(bitmap.current,controller.signal,symbols);
      if(controller.signal.aborted)return;
      setReading(value);
      const c=canvas.current,source=bitmap.current;
      if(value.axis&&c&&source&&!trace&&!draw){
        const ctx=c.getContext('2d')!;
        ctx.drawImage(source,0,0,c.width,c.height);
        const candles=traceAxisCandles(ctx.getImageData(0,0,c.width,c.height),value.axis);
        if(candles){setTrace(candles);setError('');}
      }
    }catch{if(!controller.signal.aborted)setReadFailed(true);}
    finally{if(reader.current===controller){reader.current=null;setReadingLabels(false);}}
  };
  const select=async(selected:File)=>{
    reader.current?.abort();reader.current=null;setReadingLabels(false);
    if(reading||readingLabels||readFailed||image){
      setBars('');setChosen(local&&!inline);setInterval('1D');setRequested(undefined);setReplaced(true);
      setIntraday(undefined);setUniverse(inline?'':'NIFTY_50');setDate('');setSnapshot('');setBasis('');setKnown('');
    }
    setFilter(undefined);setReading(undefined);setReadFailed(false);setConfirmed(undefined);
    const ticket=++epoch.current;
    setBusy(true);reset();setTrace(undefined);setDraw(false);setImage(false);
    bitmap.current?.close();bitmap.current=null;
    try {
      const source=await decodeChartImage(selected);
      if(epoch.current!==ticket){source.close();return;}
      bitmap.current=source;
      const c=canvas.current!,scale=Math.min(1,1600/source.width,1000/source.height);
      c.width=Math.floor(source.width*scale);c.height=Math.floor(source.height*scale);
      setImage(true);inspect();
    } catch(e) {
      if(epoch.current===ticket)setError(e instanceof ChartImageError?e.message:'Cannot read this chart. Choose a still PNG or JPEG.');
    } finally {if(epoch.current===ticket)setBusy(false);}
  };
  useEffect(()=>{
    if(!composerAttachment)return;
    // React StrictMode may set up and tear down the same mount twice. The
    // queued decode belongs only to the surviving mount, never to a render.
    let active=true;
    void Promise.resolve().then(()=>{if(active)void select(composerAttachment.file);});
    return ()=>{active=false;};
  },[]);
  const position=(e:React.PointerEvent<HTMLCanvasElement>)=>{
    const box=e.currentTarget.getBoundingClientRect(),clamp=(v:number)=>Math.max(0,Math.min(1,v));
    return {x:clamp((e.clientX-box.left)/box.width),y:clamp((e.clientY-box.top)/box.height)};
  };
  const move=(e:React.PointerEvent<HTMLCanvasElement>)=>{
    const c=e.currentTarget;
    if(working||!c.hasPointerCapture(e.pointerId)||!path.current.length)return;
    const xy=position(e),origin=path.current[0],ctx=c.getContext('2d')!;
    if(draw && xy.x>path.current.at(-1)!.x && path.current.length<1500)path.current.push(xy);
    original();ctx.strokeStyle='#fbbf24';ctx.lineWidth=Math.max(c.width/240,2);ctx.beginPath();
    if(draw) path.current.forEach(pt=>ctx.lineTo(c.width*pt.x,c.height*pt.y));
    else ctx.rect(origin.x*c.width,origin.y*c.height,(xy.x-origin.x)*c.width,(xy.y-origin.y)*c.height);
    ctx.stroke();
  };
  const submit=async()=>{
    if(archiveOnly||archive||filter==='pending'||!chosen||intraday||!trace||!bars||working||blocked||mismatch||(!local&&awaiting)||pending.current)return;
    if(local){
      if(loaded?.ok)setCompared(true);
      return;
    }
    reset();setBusy(true);
    const controller=new AbortController();
    pending.current=controller;
    try {
      const body={...(familyFilter?{sameFamily:true}:{}),...(events?{asKnownOn:known,basis}:{}),...(dated?{asKnownOn:known}:{}),...(filter??{}),trace:trace.values,window:Number(bars),universe:universe==='NIFTY_50'?CHART_50:universe,interval,...(date?{asOf:date}:{})};
      const response=await fetch(events?'/api/v2/chart-events':simulated?'/api/v2/chart-simulation':'/api/v2/chart-similarity',{
        method:'POST',mode:'same-origin',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(body),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(25000)]),
      });
      const report=reply.parse(await readJson(response));
      const check=report.coverage;
      const query=minmax(resample(trace.values));
      const expected=check.evaluated===0?'unavailable':check.skippedBudget||check.unavailable?'partial':'complete';
      const basket=UNIVERSE_OPTIONS.find(option=>option.id===universe);
      const members=basket?chartMembers(basket.id==='NIFTY_50'?CHART_50:basket.id).sort((a,b)=>a.id-b.id):[];
      const eligible=new Map(members.slice(0,200).map(row=>[row.id,row.ticker]));
      const validScope=events
        ? report.method===EVENT_METHOD&&report.events&&!report.simulation&&interval==='1D'&&check.requested===6&&
          check.skippedBudget===0&&check.stale===0&&report.latestThrough===date&&
          validEvents(report.events,date,known,basis,body.window,check.unavailable,report.matches)
        :simulated
        ? !report.events&&report.method===SIM_METHOD&&report.simulation&&interval==='1D'&&check.requested===SIM_SIZE&&
          check.skippedBudget===0&&check.stale===0&&report.latestThrough===(check.evaluated?date:undefined)&&
          validRevision(report.simulation.revisionProof,date,dated?known:undefined)&&
          verifySimulation(report.simulation,date,body.window,check.unavailable,report.matches)
        : report.method==='generated-close-shape-v1'&&!report.events&&!report.simulation&&!!basket&&
          check.requested===members.length&&check.attempted===eligible.size&&(body.universe!==CHART_50||members.length===50)&&
          report.matches.every(match=>eligible.get(match.symbolId)===match.ticker);
      if(!validScope||!verifyFamily(familyFilter,report.family,check.evaluated,report.matches)||!validFilterResult(report,filter)||report.interval!==interval||!query||finalTrace(query).some((value,i)=>value!==report.trace[i])||
        report.status!==expected||check.stale>check.evaluated||
        report.matches.length!==Math.min(8,report.family?.matching??check.qualified??check.evaluated)||new Set(report.matches.map(row=>row.symbolId)).size!==report.matches.length||
        (check.evaluated>0&&(!report.latestThrough||Boolean(date&&report.latestThrough>date)))||
        report.window!==body.window||report.universe!==body.universe||report.requestedAsOf!==body.asOf||
        check.attempted!==check.evaluated+check.unavailable||check.requested!==check.attempted+check.skippedBudget||
        report.matches.some((match,i)=>Math.min(...match.trace)!==0||Math.max(...match.trace)!==1||
          Math.abs(compare(query,match.trace).score-match.score)>.052||match.bars!==body.window||match.start>=match.through||match.through!==report.latestThrough||
          (i>0&&match.score>report.matches[i-1].score)||Boolean(date&&match.through>date)))
        throw new Error('Invalid result');
      if(!controller.signal.aborted)setResult(report);
    }catch{if(!controller.signal.aborted)setError('No verified comparison was returned. Check the selected area and date. Nothing was retried.');}
    finally{if(!controller.signal.aborted)setBusy(false);pending.current=null;}
  };
  const close=()=>{
    if(archive){
      onClose(archiveReport?archiveReceipt(archiveReport):
        inline?'Closed file review without a completed comparison. No file was uploaded.':undefined);
      return;
    }
    if(local){
      const count=comparedRuns?.rows?.length;
      onClose(shortlistSummary??(count?'Compared '+count+' loaded run'+(count===1?'':'s')+' over '+bars+
        ' daily closes. This is not a market scan.':inline?'Closed observed chart review. No verified comparison to report.':undefined));
      return;
    }
    if(intraday){onClose(sessionSummary??(inline?'Closed the session review without a completed comparison.':undefined));return;}
    const prefix=result?.family?'AI + outline: '+result.family.name+'. '+result.family.matching+' in this family, '+result.family.excluded+' different or unclear. ':
      inline&&trace&&result?'Visual outline: '+chartSetup(trace.values).label+'. ':'';
    if(inline&&!result){onClose(working?'Chart review stopped. No verified result was retained.':'Closed chart review without a completed comparison.');return;}
    if(result&&(result.simulation||result.events)){
      const {evaluated,requested,unavailable}=result.coverage;
      const first=result.matches[0];
      const outcome=first?'Closest qualifying shape: '+first.ticker+' · '+first.score+'/100.':
        evaluated?'No evaluated shape met the selected filters.':'No comparable histories. This is not a zero-match result.';
      const rule=result.condition?' '+conditionLabel(result.condition)+' · shape ≥ '+result.minScore+'/100.':'';
      const proof=result.simulation?.revisionProof;
      const label=result.events?' · known through '+result.events.asKnownOn+' · '+basisTitle[result.events.basis]+' · roster v'+result.events.version:proof?' · known through '+proof.asKnownOn+' · release '+proof.publishedOn:'';
      onClose(prefix+'Simulation only, not live. '+result.requestedAsOf+label+' · '+result.window+' daily closes. '+evaluated+' of '+requested+
        ' invented instruments compared, '+unavailable+' excluded.'+rule+' '+outcome);
      return;
    }
    const first=result?.matches[0];
    onClose(first&&result?prefix+(inline?basketTitle(result.universe)+' demo. ':'')+'Closest generated shape: '+first.ticker+' · '+first.score+'/100 over '+result.window+' '+chartPeriod[result.interval]+' closes through '+first.through+'. Compared '+result.coverage.evaluated+' of '+result.coverage.requested+' bundled instruments.'+(result.condition?' Filter: '+conditionLabel(result.condition)+' · minimum shape '+result.minScore+'/100.':'')+(result.condition||result.family?'':' Ranked by proximity only, with no minimum score. Even the closest shape may be dissimilar.')+' Similarity is not a forecast.':result?
      prefix+'Generated data only. Compared '+result.coverage.evaluated+' of '+result.coverage.requested+
      (result.coverage.evaluated?' instruments. No result met the confirmed requirements.':' instruments. No comparable history; not a zero-match result.'):undefined);
  };
  const control='block w-full min-w-0 rounded-lg border border-white/15 bg-neutral-900 px-2 py-2 text-neutral-100';
  const body=<>
    <header className="chart-toolbar">
      {inline?<span>{archive?'File comparison':local?'Observed data':'Generated demo'} · No AI upload</span>:
        <h2 className="font-semibold">{local?'Compare with loaded runs':'Find a similar chart'}</h2>}
      <button type="button" aria-label="Close chart" className="chart-text" onClick={close}>
        {inline&&(working?'Stop':'Close')}<X size={17} aria-hidden="true"/>
      </button>
    </header>
    <section className="chart-body">
      <p className="chart-hint">{archiveOnly?'Browser only · No market feed. Your chart and price file stay in this tab.':
        archive?'Your chart and price file stay in this tab. No data is sent for matching.':local?
        'Compare loaded daily runs, or review up to three exact tickers before fetching prices. No exchange-wide feed. The image and shape stay in this tab.':
        'Only the outline and confirmed settings go to the demo. Your image stays here.'}</p>
      {!replaced&&plan.messages.filter(message=>!archiveOnly||!message.startsWith('No exchange-wide feed')).map(message=><p key={message} className="chart-notice">{message}</p>)}
      {requested&&<p className="text-xs text-sky-200">Check your requested interval: {requested}.</p>}
      {replaced&&!chosen&&!reading&&<p className="text-xs text-amber-200">New image. Choose its interval again. The previous settings were cleared.</p>}
      {!archive&&loaded&&!loaded.ok&&<p role="status" className="text-sm text-amber-200">{loaded.reason}</p>}
      {!archive&&loaded?.ok&&<ul className="space-y-1 text-xs text-neutral-300">{loaded.rows.map((row,i)=>
        <li key={row.id}>Run {i+1} · {row.exchange}:{row.ticker} · {row.bars.length} sessions through {row.bars.at(-1)!.date} · {row.source}</li>)}</ul>}
      {(!local||loaded?.ok||onDraft||inline)&&<>
      <input ref={file} type="file" aria-label="Chart image" accept="image/png,image/jpeg" disabled={busy||fileBusy||shortlistBusy} tabIndex={-1} className="sr-only" onChange={e=>{
        const pick=e.target.files?.[0];e.target.value='';if(pick)void select(pick);
      }}/>
      <div className="chart-tools">
      <button type="button" onClick={()=>file.current?.click()} disabled={busy||fileBusy||shortlistBusy}
        className={image?"chart-replace chart-text":"chart-upload chart-secondary"}>
        <Upload size={16}/>{image?'Replace chart':'Choose chart · PNG or JPEG, up to 5 MiB'}
      </button>
      {image&&<div className="chart-edit">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <button type="button" disabled={working} aria-pressed={!draw} className="flex items-center gap-1 aria-pressed:text-sky-300" onClick={()=>{setDraw(false);inspect();}}><Crop size={14}/>Crop plot</button>
          <button type="button" disabled={working} aria-pressed={draw} className="flex items-center gap-1 aria-pressed:text-sky-300" onClick={()=>{setDraw(true);setTrace(undefined);reset();original();}}><Pencil size={14}/>Draw trace</button>
          <button type="button" disabled={working} className="ml-auto text-neutral-300 underline" onClick={()=>{setDraw(false);inspect();}}>Reset</button>
        </div>
      </div>}
      </div>
      {image&&<p className="chart-tip">{draw?'Draw left to right across at least half the chart.':'Drag a box on the image to crop the plot.'}</p>}
      <div className="chart-board" data-traced={Boolean(trace)}>
      <canvas ref={canvas} aria-label="Local chart preview" hidden={!image}
        className="chart-preview mx-auto h-auto max-h-72 max-w-full touch-none cursor-crosshair rounded-lg"
        onPointerDown={e=>{
          if(working||!e.isPrimary)return;
          reset();original();e.currentTarget.setPointerCapture(e.pointerId);path.current=[position(e)];
        }} onPointerMove={move} onPointerCancel={()=>{path.current=[];original();setTrace(undefined);}}
        onPointerUp={e=>{
          if(working||!e.currentTarget.hasPointerCapture(e.pointerId)||!path.current.length)return;
          move(e);
          if(!draw)inspect(path.current[0],position(e));
          else {const read=sketch(path.current);setTrace(read);if(!read)setError('Draw a non-flat line from left to right across at least half the chart.');}
          path.current=[];
        }}/>
      {trace&&<ChartPlot values={trace.values} source={trace.kind} isolated={trace.isolated}
        coverage={trace.coverage} bars={trace.bars} explain={explain(trace,Number(bars))}/>}
      </div>
      {trace?.isolated&&<label className="chart-check"><input type="checkbox" checked={checkedLayer} disabled={working}
        onChange={e=>{setCheckedLayer(e.target.checked);reset();}}/>I checked the colored outline is the price plot.</label>}
      {image&&!archiveOnly&&<>
        <div className="chart-read">
          <button type="button" disabled={working} className="rounded-lg border border-sky-200/50 px-3 py-2 font-semibold text-sky-200 disabled:opacity-40" onClick={()=>void readLabels()}>Read chart labels</button>
          <span className="text-neutral-400">Optional · English · ~7 MB on device</span>
        </div>
        {readingLabels&&<p role="status" className="text-sky-200">Reading labels on your device…</p>}
        {readFailed&&<p role="alert" className="text-amber-200">Local label reading failed. No comparison. Try again or replace the image.</p>}
        {reading&&<ChartLabelReview requested={requested} sessionLab={sessions} reading={reading} local={local||archive} confirmed={confirmed} confirm={id=>{
          if(reading.multipleInstruments||mismatchLabel||id!==reading.timeframe||(local||archive)&&id!=='1D')return;
          setChosen(true);
          if(id==='5m'||id==='15m'){
            if(!sessions)return;
            setIntraday(id);setConfirmed(id);setBars('');setFilter(undefined);reset();return;
          }
          setIntraday(undefined);
          if((simulated||events)&&id!=='1D'){setBasis('');setUniverse('');setSnapshot('');setKnown('');setDate('');}
          setConfirmed(id);setInterval(id);setBars('');reset();
        }}/>}
      </>}
      {error&&<p role="alert" className="text-sm leading-5 text-amber-200">{error}</p>}


      {image&&archiveOnly&&!chosen&&<p className="chart-notice">The image alone can’t confirm the interval. Choose daily closes only if that’s what your chart shows.</p>}
      {image&&!archiveOnly&&<fieldset disabled={working} className="chart-source">
        <legend>Compare against</legend>
        <div>
          <button type="button" aria-pressed={!archive} onClick={()=>changeSource(false)}>{local?'Runs & shortlist':'Generated demo'}</button>
          <button type="button" aria-pressed={archive} onClick={()=>changeSource(true)}>My daily CSV</button>
        </div>
      </fieldset>}
      {!archiveOnly&&!archive&&<>
      {!local&&confirmed&&reading&&!blocked&&<ChartRules reading={reading} interval={confirmed} busy={busy} filter={filter}
        change={next=>{setFilter(next);reset();}}/>}
      {!blocked&&!local&&!chosen&&<p className="text-xs text-sky-200">Read the labels or choose one bar interval yourself. No interval is assumed.</p>}
      {!blocked&&sessions&&<label className="block min-w-0 text-xs text-neutral-400">Bar interval
        <select aria-label="Bar interval" className={control} disabled={working||Boolean(reading)||(chosen&&!intraday&&(simulated||events))} value={chosen?intraday??interval:''}
          onChange={e=>{
            const next=e.target.value;
            if(next!=='1D'&&(simulated||events)){setUniverse('');setSnapshot('');setKnown('');setBasis('');}
            setChosen(true);setRequested(undefined);
            if(next==='5m'||next==='15m')setIntraday(next);
            else{setIntraday(undefined);setInterval(next as ChartInterval);}
            setBars('');setFilter(undefined);reset();
          }}>
          <option disabled value="">Choose interval…</option>
          {chartIntervals.map(id=><option key={id} value={id}>{id} · {chartPeriod[id]}</option>)}
          {sessionIntervals.map(id=><option key={id} value={id}>{id} · session simulation</option>)}
        </select>
      </label>}
      {sessions&&intraday&&!blocked?<SessionMatcher calendarLab={calendarLab} key={intraday+':'+String(trace?.values)}
        trace={trace?.values} detected={trace?.bars} interval={intraday} busy={busy} setBusy={setBusy} filter={filter}
        onJournal={onJournal} onSummary={setSessionSummary} onClose={onClose} shape={(a,b)=><Shape trace={a} other={b}/>}/>:<>
      {!blocked&&<div className="chart-fields grid grid-cols-2 gap-3 text-xs text-neutral-400">
         {local?<div className="col-span-2">
          <p>Observed comparisons use daily closes only. No intraday or market-wide search.</p>
          {inline&&!chosen&&<button type="button" className="chart-secondary" disabled={working} onClick={()=>{setChosen(true);setRequested(undefined);}}>Use daily closes</button>}
        </div>:
          sessions?null:<label className="min-w-0">Bar interval<select aria-label="Bar interval" className={control} disabled={working||Boolean(reading)||(chosen&&(simulated||events))} value={chosen?interval:''}
            onChange={e=>{setChosen(true);setRequested(undefined);if(e.target.value!=='1D'&&(simulated||events)){setUniverse('');setSnapshot('');setKnown('');setBasis('');}setInterval(e.target.value as ChartInterval);setBars('');reset();}}>
            <option disabled value="">Choose interval…</option>
            {chartIntervals.map(id=><option key={id} value={id}>{id} · {chartPeriod[id]}</option>)}
          </select></label>}
        <label className="min-w-0">{interval==='1D'?'Daily sessions':interval==='1W'?'Complete weeks':'Complete months'}<select aria-label={interval==='1D'?'Daily sessions':interval==='1W'?'Complete weeks':'Complete months'} className={control} disabled={working||!chosen} value={bars} onChange={e=>{setBars(e.target.value);reset();}}>
          <option value="">Select…</option>{chartWindows(interval).map(v=><option key={v} value={v}>{v} {chartPeriod[interval]} bars</option>)}</select></label>
        {!local&&<><label className="min-w-0">Universe<select aria-label="Universe" className={control} disabled={working} value={universe}
          onChange={e=>{if(e.target.value===SIM_SCOPE||e.target.value===EVENT_SCOPE){if(!inline)setChosen(true);setInterval('1D');}setUniverse(e.target.value);setBasis('');setSnapshot('');setKnown('');setDate('');reset();}}>
          {!universe&&<option value="">Choose universe…</option>}
          {simulationLab&&eventsLab&&interval==='1D'&&<option value={EVENT_SCOPE}>Event simulation · 6 · daily only</option>}
          {simulationLab&&interval==='1D'&&<option value={SIM_SCOPE}>Full simulation · 2,051 · daily only</option>}
          {UNIVERSE_OPTIONS.filter(({id})=>id!=='POPULAR_INDICES').map(({id})=><option key={id} value={id}>{id==='ALL'?'Bundled sample · max 200':id.replaceAll('_',' ')+(id==='NSE'||id==='BSE'?' · max 200':'')}</option>)}</select></label>
        {events?<label className="min-w-0">Price through<select className={control} aria-label="Price through" value={snapshot}
          disabled={busy} onChange={e=>{setSnapshot(e.target.value);setKnown('');setBasis('');reset();}}>
          <option value="">Choose date…</option>
          {eventDays.map(d=><option value={d} key={d}>{d}</option>)}
        </select></label>:simulated?<label className="min-w-0">Simulation snapshot<select aria-label="Simulation snapshot" className={control} value={snapshot}
          disabled={busy} onChange={e=>{setSnapshot(e.target.value);setKnown('');reset();}}>
          <option value="">Choose date…</option>
          {snapshots.map(d=><option value={d} key={d}>{d} · {snapshotLabels[d]}</option>)}
        </select></label>:
        <label className="min-w-0">Through date (optional)<input className={control} disabled={busy} type="date" value={date} onChange={e=>{setDate(e.target.value);setResult(undefined);}}/></label>}</>}
      </div>}
      {!blocked&&!local&&<ChartScope selected={universe} daily={interval==='1D'} simulation={!!simulationLab}
        disabled={working} onChange={next=>{
          if(next===universe)return;setUniverse(next);setBasis('');setSnapshot('');setKnown('');setDate('');reset();
        }}/>}
      {!blocked&&events&&<div className="space-y-2 rounded-lg border border-sky-200/20 p-3 text-xs leading-5">
        <div className="grid grid-cols-2 gap-2">
          <label className="min-w-0">Known through<select aria-label="Known through" value={known} className={control}
            disabled={busy||!snapshot} onChange={e=>{setKnown(e.target.value);reset();}}>
            <option value="">Choose date…</option>
            {eventKnowledge(snapshot).map(d=><option key={d} value={d}>{d}</option>)}
          </select></label>
          <label className="min-w-0">Price basis<select aria-label="Price basis" value={basis} className={control}
            disabled={busy||!snapshot} onChange={e=>{setBasis(e.target.value);reset();}}>
            <option value="">Choose basis…</option>
            {eventBases.map(b=><option key={b} value={b}>{basisTitle[b]}</option>)}
          </select></label>
        </div>
        <p>Use only information published by the knowledge date. A split or cash adjustment changes earlier closes, never the event day itself.</p>
      </div>}
      {!blocked&&dated&&<div className="rounded-lg border border-sky-200/20 bg-sky-200/5 p-3 text-xs leading-5">
        <label className="font-medium text-sky-100">Known through
          <select className={control} aria-label="Known through" disabled={busy} value={known}
            onChange={e=>{setKnown(e.target.value);reset();}}>
            <option value="">Choose a knowledge date…</option>
            {knowledgeDays.map(day=><option key={day} value={day}>{day}</option>)}
          </select>
        </label>
        <p className="mt-2 text-neutral-300">The last price stays dated {snapshot}. Only corrections published by the selected date can change the result. No later bars are added.</p>
      </div>}
      {mismatch&&<p role="alert" className="text-amber-200">The selected window differs from the detected candle count. Choose the same number of bars, crop the plot or draw the intended shape.</p>}
      {!local&&<div className="chart-conditions space-y-1 text-xs leading-5 text-neutral-400">
        {events?<p>Test roster changes, ticker reuse and corrected prices. Pick all three settings. Select another universe to change intervals.</p>:simulated?<p>2,051 simulated instruments · daily only · 320 sessions per history. Change universe to switch intervals.
          {snapshot&&' '+snapshot+' · '+snapshotLabels[snapshot as keyof typeof snapshotLabels]+'.'}</p>:
          null}
        {(!universe||events||simulated||universe==='BANK_NIFTY')&&<p className="text-amber-200">{universe?generatedBasket(universe):'Choose one universe to enable the comparison.'}</p>}
        {!blocked&&interval!=='1D'&&<p className="text-amber-200">Comparing the last weekday close of each full {interval==='1W'?'Monday–Friday week':'calendar month'}. Unfinished periods are excluded. Strategy rules and backtests remain daily.</p>}
      </div>}
      {!blocked&&chosen&&trace&&family&&<div className="chart-family">
        <label className="chart-check"><input type="checkbox" checked={requireFamily} disabled={working}
          onChange={event=>{setRequireFamily(event.target.checked);reset();}}/>
          Match the same setup: {family}
        </label>
        <p>Check every eligible window before ranking. The local AI and outline rules must agree. Turn this off to see nearest shapes instead.</p>
      </div>}
      {!local&&!events&&!blocked&&chosen&&trace&&!family&&!filter&&<p>No agreed setup. Ranking by outline only, not a recognized family.</p>}
      {(!local || loaded?.ok) && <button type="button" disabled={!chosen||!trace||!bars||working||blocked||mismatch||(!local&&awaiting)} onClick={()=>void submit()} className="chart-primary">{local?'Compare with loaded runs':'Find similar stocks'}</button>}
      {!blocked && !mismatch && local && symbols && trace && bars && !busy && chosen && <ObservedShortlist
        key={bars+':'+trace.values.join(',')} initialTickers={initialTickers} symbols={symbols} sessions={Number(bars)} shape={trace.values} onReview={onReview} onBusyChange={setShortlistBusy} onSummary={setShortlistSummary}/>}
      {!simulated && !events && !filter && !blocked && !mismatch && chosen && interval==='1D' && trace && bars && strategy && onDraft && (
        <details className="rounded-xl border border-white/10 p-3 text-xs leading-5">
          <summary className="cursor-pointer text-sky-200">Turn this shape into entry conditions</summary>
          <p className="my-2 text-neutral-300">Choose a basic two-part direction. This approximation adds conditions to the current Builder entry. It does not infer prices, a ticker or a timeframe.</p>
          <label>Reviewed shape
            <select aria-label="Reviewed shape" className={control} value={choice} disabled={working}
              onChange={e=>setChoice(e.target.value as ChartRuleChoice|'')}>
              <option value="">Choose the two moves…</option>
              <option value="rising">Up, then up</option><option value="falling">Down, then down</option>
              <option value="recovery">Down, then up</option><option value="pullback">Up, then down</option>
            </select>
          </label>
          {proposed && ('clarify' in proposed
            ? <p role="status" className="mt-2 text-amber-200">{proposed.clarify}</p>
            : <><p className="mt-2">{proposed.summary}</p>
              <button type="button" disabled={working} onClick={()=>onDraft(proposed.candidate,proposed.summary)}
                className="mt-2 rounded-lg border border-sky-200/30 px-3 py-2 text-sky-200">Prepare editable draft</button></>)}
        </details>
      )}
      {comparedRuns&&<div ref={results} aria-label="Loaded run comparisons" className="scroll-mt-16 space-y-3">
        {comparedRuns.error&&<p role="status" className="text-amber-200">{comparedRuns.error}</p>}
        {comparedRuns.rows&&<>
          <h3 className="font-semibold">Loaded observed runs only</h3>
          <p className="text-xs text-neutral-300"><span className="text-sky-300">Your shape (solid)</span> · <span className="text-amber-300">Observed daily closes (dashed)</span> · Each run uses its own last {bars} sessions.</p>
          {comparedRuns.rows.map((row,i)=><article key={row.id} aria-label={'Run '+(i+1)+' shape '+row.ticker} className="space-y-2 rounded-xl border border-white/10 p-3">
            <div className="flex flex-wrap justify-between gap-2"><strong>Run {i+1} · {row.exchange}:{row.ticker}</strong><span className="font-mono">{row.score.toFixed(1)}/100</span></div>
            <Shape trace={comparedRuns.query} other={row.trace}/>
            <p className="text-xs text-neutral-300">{row.start} to {row.through} · {row.source}</p>
          </article>)}
          <p className="text-xs text-neutral-400">Shape similarity, not a probability or forecast. Scores combine normalized fit (50%), level correlation (30%) and slope alignment (20%). Price scale is ignored.</p>
        </>}
        <button type="button" onClick={close} className="w-full rounded-xl border border-white/10 py-2">Return to chat</button>
      </div>}
      {busy&&<p role="status" className="text-xs text-neutral-300">{simulated&&pending.current?'Comparing 2,051 simulated instruments locally…':'Working locally…'}</p>}
      {result&&<div ref={results} className="chart-results scroll-mt-16 space-y-3" aria-label="Chart comparisons">
        <h3 className="text-sm font-semibold">Closest generated shapes</h3>
        <p className="text-xs text-amber-200">{generatedBasket(result.universe)}</p>
        <p className="text-xs text-sky-200">{result.events?'Event simulation':result.simulation?'Simulation · '+result.requestedAsOf:basketTitle(result.universe)} · {result.window} {chartPeriod[result.interval]} closes · {result.interval}</p>
        {result.events&&<EventReportCard data={result.events} date={result.requestedAsOf!}/>}
        {result.simulation?.revisionProof&&<div className="rounded-lg border border-sky-200/20 p-2 text-xs text-sky-100">
          <strong>Known through {result.simulation.revisionProof.asKnownOn}</strong>
          <p>Release {result.simulation.revisionProof.publishedOn} · revision {result.simulation.revisionProof.revision.slice(0,12)}</p>
          <p>{result.simulation.revisionProof.sequence===0?'Original generated closes.':'Corrected generated closes. Price cutoff unchanged.'}</p>
        </div>}
        {result.simulation&&<p className="rounded-lg border border-amber-200/20 p-2 text-xs text-amber-100">
          {result.status==='complete'?'Complete simulation':result.status==='partial'?'Partial simulation':'Simulation unavailable'} · Excluded: {result.simulation.reasons.missing} missing,
          {' '}{result.simulation.reasons.stale} stale, {result.simulation.reasons.interval} non-daily. No substitutions.
        </p>}
        <p className="text-xs leading-5 text-neutral-300">{result.coverage.evaluated} of {result.coverage.requested} instruments compared{result.latestThrough?' through '+result.latestThrough:''}. {result.coverage.unavailable} unavailable, {result.coverage.skippedBudget} outside the limit.</p>
        {result.family&&<div className="chart-family" aria-label="Setup coverage">
          <strong>{result.family.name} · {result.family.matching} of {result.coverage.evaluated} agree</strong>
          <p>Local AI and shape checked before ranking · {result.family.excluded} different or unclear.
            {' '}Showing {result.matches.length} of {result.family.matching} in this family.</p>
        </div>}
        {result.condition&&<div className="rounded-lg bg-sky-200/5 p-3 text-xs leading-5">
          <p className="font-medium text-sky-200">{conditionLabel(result.condition)} · shape ≥ {result.minScore}/100</p>
          <p>{result.coverage.qualified} qualified · {result.coverage.conditionMiss} missed the study rule · {result.coverage.belowScore} met the rule but missed the shape minimum.</p>
          <p>One confirmed filter on completed {result.interval} closes. The minimum uses the displayed score. Other labels are not filters.</p>
        </div>}
        {!result.matches.length&&<p role="status">{!result.coverage.evaluated?'No comparable windows or sufficient indicator history for the cutoff.':result.family?
          'No confirmed setup in the windows checked. Untick “Match the same setup” for the closest shapes, even if the family differs.':
          'No evaluated instrument met both requirements.'}</p>}
        <p className="text-xs"><span className="text-sky-300">Your shape (solid)</span> · <span className="text-amber-300">Generated {chartPeriod[result.interval]} closes (dashed)</span> · Similarity, not probability</p>
        {!result.condition&&!result.family&&result.matches.length>0&&<p className="text-xs text-neutral-300">Ranked by proximity only, with no minimum score. Even the closest shape may be dissimilar.</p>}
        <ChartMatches filtered={!!result.family} query={result.trace} matches={result.matches}>
        {result.matches.map(row=><article key={row.symbolId} aria-label={'Shape match '+row.ticker} className="chart-match">
          <div className="mb-2 flex justify-between gap-2"><strong>{row.ticker}</strong><span className="font-mono">{row.score.toFixed(1)}/100</span></div>
          <Shape trace={result.trace} other={row.trace}/>
          <p>{chartSetup(row.trace).label}</p>
          {result.condition&&row.ruleEvidence&&<p className="text-xs text-sky-200">Close {row.ruleEvidence.close.toFixed(4)} · {result.condition.indicator}({result.condition.period}) {row.ruleEvidence.value.toFixed(4)} · {row.ruleEvidence.historyBars} complete closes · compared before rounding</p>}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-neutral-400">{row.start} to {row.through}</span>
            {!result.simulation&&!result.events&&<button type="button" onClick={()=>onReview(row.symbolId,row.through)} className="text-sky-200 underline">{interval==='1D'?'Review on ':'Review daily strategy on '}{row.ticker}</button>}
          </div>
        </article>)}
        </ChartMatches>
        <details className="text-xs text-neutral-300"><summary>Scoring and source</summary>
          {result.events&&<p className="mt-2 break-all">Synthetic fixture · SHA-256 {result.events.checksum}</p>}
          {result.simulation&&<p className="mt-2 break-all">Synthetic fixture · SHA-256 {result.simulation.checksum}</p>}
          <p className="mt-2">{result.source}</p>{result.warnings.map(w=><p className="mt-2" key={w}>{w}</p>)}
        </details>
        <button type="button" onClick={close} className="w-full rounded-xl border border-white/10 py-2 text-sm">Return to chat</button>
      </div>}
      </>}
      </>}
      </>}
      {archive&&!blocked&&<>
        {!chosen&&<button type="button" className="chart-secondary" disabled={working}
          onClick={()=>{setChosen(true);setRequested(undefined);setInterval('1D');}}>Use daily closes</button>}
        <label className="chart-window">Daily sessions
          <select aria-label={interval==='1D'?'Daily sessions':interval==='1W'?'Complete weeks':'Complete months'} className={control} disabled={working||!chosen} value={bars} onChange={e=>{setBars(e.target.value);reset();}}>
            <option value="">Choose window…</option>{chartWindows('1D').map(n=><option key={n} value={n}>{n} daily bars</option>)}
          </select>
        </label>
        {mismatch&&<p role="alert">The selected window differs from the detected candle count. Crop or draw the intended shape.</p>}
        {trace&&bars&&chosen&&!mismatch&&<ChartArchive key={bars+':'+trace.values.join(',')}
          trace={trace.values} sessions={Number(bars)} preferred={replaced?undefined:plan.fileGroup}
          onBusyChange={setFileBusy} onFinish={setArchiveReport} onClose={close}
          shape={(a,b)=><Shape trace={a} other={b}/>}/>}
      </>}
    </section>
  </>;
  if(inline)return <section aria-label="Chart review" className="chat-chart-inline chart-review">{body}</section>;
  return <dialog ref={modal} onCancel={e=>{e.preventDefault();close();}} aria-label="Find a similar chart"
    className="chart-review chart-dialog">{body}</dialog>;
}
