import {z} from 'zod';
import {BarSchema} from '../shared/contracts/research';
import {compare, finalTrace, minmax, resample, round, MIN_RELATIVE_CLOSE_RANGE, MIN_USER_RANGE} from '../shared/chartScore';
import type {SymbolMeta} from '../shared/strategy/types';

export interface ObservedShortlistRow {
  id:number; ticker:string; exchange:string; source:string; start:string; through:string; score:number; trace:number[];
}
export interface ObservedShortlistResult {
  status:'complete'|'partial'|'unavailable';
  query:number[];
  rows:ObservedShortlistRow[];
  coverage:{requested:number;attempted:number;evaluated:number};
  warnings:string[];
}
const day=z.iso.date();
const series=z.object({
  success:z.literal(true),count:z.number().int().min(1).max(5000),
  symbol:z.object({id:z.number().int().positive(),ticker:z.string(),exchange:z.enum(['NSE','BSE'])}),
  bars:z.array(BarSchema).min(1).max(5000),
  provenance:z.object({
    mode:z.literal('real'), source:z.enum(['ANGEL_SMARTAPI','FYERS_API','YAHOO_PUBLIC_CHART']),
    symbolId:z.number().int().positive(),asOf:day,exchangeTimezone:z.enum(['Asia/Kolkata','Asia/Calcutta']),
    requestedRange:z.object({start:day.optional(),end:day.optional()}),actualRange:z.object({start:day,end:day}),
    calendarVersion:z.literal('provider-observed-sessions'),
    freshness:z.enum(['same-day-broker-close','last-completed-session','stale-end-of-day','public-delayed-end-of-day','stale-observation','cached-observation']),
    adjustment:z.string().min(1).max(512).optional(),checksum:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }),
});
const MAX_BYTES=1_500_000;
const localDay=(ms:number)=>new Date(ms+19_800_000).toISOString().slice(0,10);
function completedDay(now:number) {
  const ist=new Date(now+19_800_000);
  if(ist.getUTCHours()*60+ist.getUTCMinutes()<930)ist.setUTCDate(ist.getUTCDate()-1);
  while(ist.getUTCDay()===0||ist.getUTCDay()===6)ist.setUTCDate(ist.getUTCDate()-1);
  return ist.toISOString().slice(0,10);
}
type Target=Pick<SymbolMeta,'id'|'ticker'|'exchange'>;
export function resolveObservedShortlist(symbols:readonly SymbolMeta[], tickers:readonly string[]):SymbolMeta[]|undefined {
  if(tickers.length<1||tickers.length>3)return undefined;
  const targets:SymbolMeta[]=[];
  for(const value of tickers) {
    const match=typeof value==='string' && /^(?:(NSE|BSE):)?([A-Z0-9][A-Z0-9.&-]{0,24})$/.exec(value.trim().toUpperCase());
    if(!match)return undefined;
    const hits=symbols.filter(s=>s.ticker===match[2]&&(!match[1]||s.exchange===match[1]));
    if(hits.length!==1)return undefined;
    const {id,ticker,exchange}=hits[0];
    if(!Number.isSafeInteger(id)||id<1||!['NSE','BSE'].includes(exchange)||
      symbols.filter(s=>s.id===id).length!==1||targets.some(s=>s.id===id||s.ticker===ticker))return undefined;
    targets.push({...hits[0]});
  }
  return targets;
}

async function bounded(response:Response,signal:AbortSignal):Promise<unknown>{
  if(!response.body||Number(response.headers.get('content-length'))>MAX_BYTES||
    !/^application\/json(?:;|$)/i.test(response.headers.get('content-type')??'')) {
    void response.body?.cancel().catch(()=>{});
    throw Error('Invalid response');
  }
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    let length=0,text='';
    for(;;){
      signal.throwIfAborted();
      const chunk=await reader.read();
      signal.throwIfAborted();
      if(chunk.done)break;
      length+=chunk.value.byteLength;
      if(length>MAX_BYTES)throw Error('Too large');
      text+=decoder.decode(chunk.value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  } catch(error){cancel();throw error;}
  finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
}

async function read(target:Target,date:string|undefined,signal:AbortSignal){
  const response=await fetch('/api/symbols/'+target.id+'/bars'+(date?'?date='+date:''),{
    method:'GET',mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',signal,
    headers:{Accept:'application/json'},
  });
  if(signal.aborted||response.redirected||response.status!==200){
    void response.body?.cancel().catch(()=>{});
    signal.throwIfAborted();
    return {status:response.status,raw:undefined};
  }
  return {status:response.status,raw:await bounded(response,signal)};
}

function verified(raw:unknown,target:Target,sessions:number,date:string|undefined,now:number) {
  const checked=series.safeParse(raw);
  if(!checked.success)return;
  const {symbol,bars,count,provenance:p}=checked.data;
  if(symbol.id!==target.id||symbol.ticker!==target.ticker||symbol.exchange!==target.exchange||
     p.symbolId!==target.id||count!==bars.length||count<sessions||p.requestedRange.start!==undefined||
     p.requestedRange.end!==date||p.actualRange.start!==bars[0].date||p.actualRange.end!==p.asOf||
     bars.at(-1)!.date!==p.asOf||p.asOf>completedDay(now)||(date&&p.asOf!==date))return;
  let previous='';
  for(const bar of bars) {
    if(!day.safeParse(bar.date).success||bar.date<=previous||bar.timestamp>now||localDay(bar.timestamp)!==bar.date||
       bar.high<Math.max(bar.open,bar.close)||bar.low>Math.min(bar.open,bar.close))return;
    previous=bar.date;
  }
  const window=bars.slice(-sessions);
  const closes=window.map(b=>b.close);
  const hi=Math.max(...closes),normalized=minmax(resample(closes));
  if(!normalized||(hi-Math.min(...closes))/hi<MIN_RELATIVE_CLOSE_RANGE)return;
  return {target,source:p.source,start:window[0].date,through:p.asOf,normalized,stale:p.freshness.startsWith('stale'),
    key:JSON.stringify([p.source,p.adjustment??null,window.map(b=>b.date)])};
}

/** Explicit reviewed selection only. This function sends symbol IDs and an optional
 * date to the app's existing read endpoint; the shape never enters the request. */
export async function compareObservedShortlist(symbols:readonly SymbolMeta[],tickers:readonly string[],trace:number[],
  sessions:number,date:string|undefined,signal:AbortSignal):Promise<ObservedShortlistResult>{
  signal.throwIfAborted();
  const coverage={requested:tickers.length,attempted:0,evaluated:0};
  const warnings:string[]=[];
  const unavailable=(message:string):ObservedShortlistResult=>({status:'unavailable',coverage,rows:[],query:[],warnings:[...warnings,message]});
  const targets=resolveObservedShortlist(symbols,tickers)?.map(({id,ticker,exchange})=>({id,ticker,exchange}));
  if(!targets)return unavailable('Choose one to three unique, exact catalog tickers. Use NSE: or BSE: for ambiguous names.');
  const now=Date.now();
  if(date!==undefined&&(!day.safeParse(date).success||date>completedDay(now)))return unavailable('Choose a completed session date in YYYY-MM-DD format.');
  if(![20,40,60,120].includes(sessions)||trace.length!==48||trace.some(v=>!Number.isFinite(v)||v<0||v>1)
    ||Math.max(...trace)-Math.min(...trace)<MIN_USER_RANGE)return unavailable('Choose a clear shape and a supported daily window.');
  const query=minmax(resample(trace));
  if(!query)return unavailable('The trace has too little movement.');
  const accepted:NonNullable<ReturnType<typeof verified>>[]=[];
  const overall=AbortSignal.timeout(75_000);
  for(const target of targets){
    signal.throwIfAborted();
    if(overall.aborted){warnings.push('The comparison deadline expired.');break;}
    const deadline=AbortSignal.any([signal,overall,AbortSignal.timeout(30_000)]);
    let abort:()=>void=()=>{};
    try {
      const cancelled=new Promise<never>((_,reject)=>{
        abort=()=>reject(deadline.reason);
        deadline.addEventListener('abort',abort,{once:true});
      });
      coverage.attempted++;
      const {status,raw}=await Promise.race([read(target,date,deadline),cancelled]);
      deadline.throwIfAborted();
      if(status===429||status===408||status>=500||status===401||status===403){
        warnings.push(target.ticker+': '+(status===429?'rate limit reached':'data source unavailable')+' (HTTP '+status+'). Stopped without retrying.');
        break;
      }
      const item=verified(raw,target,sessions,date,now);
      if(item)accepted.push(item);
      else warnings.push(target.ticker+': no verified full window'+(date?' ending on '+date:'')+'.');
    } catch (error) {
      signal.throwIfAborted();
      if(deadline.aborted||(error instanceof Error && error.name==='TimeoutError')){warnings.push(target.ticker+': request timed out. Stopped without retrying.');break;}
      warnings.push(target.ticker+': no verified response.');
    } finally {deadline.removeEventListener('abort',abort);}
  }
  signal.throwIfAborted();
  if(!accepted.length)return unavailable('No comparable observed sessions. No generated prices were substituted.');
  // Prioritize recency, never score, to select the anchor. Never shift a
  // window or silently substitute data to increase apparent coverage.
  const anchor=accepted.reduce((best,row)=>row.through>best.through?row:best);
  const rows:ObservedShortlistRow[]=[];
  for(const item of accepted){
    if(item.key!==anchor.key){warnings.push(item.target.ticker+': different source, adjustment or session dates. Excluded.');continue;}
    if(item.stale||(!date&&item.through<completedDay(now)))warnings.push(item.target.ticker+': latest available data may be stale.');
    rows.push({...item.target,source:item.source,start:item.start,through:item.through,
      score:round(compare(query,item.normalized).score,1),trace:finalTrace(item.normalized)});
  }
  rows.sort((a,b)=>b.score-a.score||a.id-b.id);
  coverage.evaluated=rows.length;
  warnings.push('Selected tickers only. Provider-reported daily closes, not live prices. Shape similarity is not a forecast.');
  return {status:rows.length===coverage.requested?'complete':'partial',coverage,rows,query:finalTrace(query),warnings};
}
