import {agreedFamily, type PatternFamily} from '../shared/patternFamily';
import { chartSetup } from './chartSetup';
import { compare, minmax, resample, round, MIN_RELATIVE_CLOSE_RANGE, MIN_USER_RANGE } from '../shared/chartScore';

/** An intentionally small, local-only dialect. Each row is a security and
 * columns are a single shared set of session dates. No URL, formula, quote,
 * arbitrary field, or user-supplied source/authority claim is accepted. */
export const MAX_ARCHIVE_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 5000;
type PriceRow = { exchange: 'NSE'|'BSE'; ticker: string; nifty: boolean; closes: Float64Array };
export type FileGroup = 'ALL' | 'NSE' | 'BSE' | 'NIFTY_50';
export type DailyArchive = { dates: string[]; members: PriceRow[]; counts: Record<FileGroup,number> };
export type ArchiveRank = {
  ticker: string; score: number; trace: number[]; pattern: string;
  fit: number; correlation: number; slope: number;
};
export type ArchiveResult = {
  requested:number; evaluated:number; missing:number; flat:number; different:number; below:number;
  from:string; through:string; sessions:number; group:FileGroup; query:number[];
  rows:ArchiveRank[]; sameSetup:boolean; floor:number;
  ai?:PatternFamily; modelMiss:number;
};
export class ArchiveError extends Error {}
function requireData(ok:unknown, reason:string): asserts ok {
  if (!ok) throw new ArchiveError(reason);
}

export function readArchive(text:string, now=Date.now()):DailyArchive {
  requireData(text.length>0 && text.length<=MAX_ARCHIVE_BYTES,'Choose a nonempty CSV up to 10 MiB.');
  if (text.charCodeAt(0)===0xfeff) text=text.slice(1);
  requireData(!/[^\x20-\x7e\n\r]/.test(text) && !/\r(?!\n)/.test(text),
    'Use a plain UTF-8 CSV with no hidden characters.');
  // Bound line count and width before allocating split arrays.
  let lineCount=0,start=0;
  for (let i=0;i<=text.length;i++) {
    if (i-start>2600) throw new ArchiveError('Each row must fit 120 short prices.');
    if (text[i]==='\n' || (i===text.length&&i>start)) {
      if (++lineCount > MAX_ROWS+1) throw new ArchiveError('Use at most 5,000 instruments.');
      start=i+1;
    }
  }
  const lines=text.replace(/\r?\n$/,'').split(/\r?\n/);
  requireData(lines.length>1 && lines.length<=MAX_ROWS+1,'Include 1 to 5,000 instrument rows.');
  const [exchange,ticker,nifty,...dates]=lines[0].split(',').map(v=>v.trim().toLowerCase());
  requireData(exchange==='exchange' && ticker==='ticker' && nifty==='nifty50' &&
    dates.length>=20 && dates.length<=120,'Use exchange,ticker,nifty50, then 20 to 120 dated columns.');
  const ist=new Date(now+19_800_000);
  if(ist.getUTCHours()*60+ist.getUTCMinutes()<930) ist.setUTCDate(ist.getUTCDate()-1);
  const latest=ist.toISOString().slice(0,10);
  for(const [i,d] of dates.entries()){
    const stamp=Date.parse(d+'T00:00:00Z');
    requireData(/^\d{4}-\d\d-\d\d$/.test(d) && Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0,10)===d &&
      d>='1900-01-01' && d<=latest && (!i||dates[i-1]<d),
    'Dates must be distinct completed days in YYYY-MM-DD order, oldest to newest. Today is accepted after 15:30 IST.');
  }
  const seen=new Set<string>(), members:PriceRow[]=[];
  const counts={ALL:0,NSE:0,BSE:0,NIFTY_50:0};
  for(let line=1; line<lines.length; ++line) {
    const [exchange,ticker,tag,...cells]=lines[line].split(',').map(v=>v.trim().toUpperCase());
    const row='Row '+(line+1)+': ';
    requireData((exchange==='NSE'||exchange==='BSE') && /^[A-Z0-9][A-Z0-9.&-]{0,24}$/.test(ticker??'') && !!ticker,
      row+'use NSE or BSE and one plain equity ticker.');
    requireData(tag==='0'||(tag==='1'&&exchange==='NSE'), row+'use 1 for a tagged NSE member, otherwise 0.');
    requireData(cells.length===dates.length, row+'each date needs one field. Leave unavailable closes blank.');
    const id=exchange+':'+ticker;
    requireData(!seen.has(id),row+'duplicate exchange and ticker. No rows were merged.');
    seen.add(id);
    const prices=new Float64Array(cells.length);
    for(let i=0;i<cells.length;++i){
      if(!cells[i]) continue; // zero is reserved as a missing sentinel
      requireData(/^(?:0|[1-9]\d{0,8})(?:\.\d{1,8})?$/.test(cells[i]) && Number(cells[i])>0,
        row+'prices must be positive plain decimals. No formulas, separators or quoted fields.');
      prices[i]=Number(cells[i]);
    }
    members.push({exchange,ticker,nifty:tag==='1',closes:prices});
    counts.ALL++; counts[exchange]++;
    if(tag==='1')counts.NIFTY_50++;
  }
  return {dates,members,counts};
}

/** A comparison is always over the final identical window for each member.
 * Missing, stale and flat series are counted, never imputed or backfilled. */
function* compareMembers(archive:DailyArchive, group:FileGroup, trace:readonly number[],
  sessions:number, sameSetup:boolean, floor:number, requireAI=false):Generator<number,ArchiveResult,void> {
  requireData(['ALL','NIFTY_50','NSE','BSE'].includes(group) && archive.counts[group]>0,'Choose a nonempty file scope.');
  requireData(group!=='NIFTY_50'||archive.counts[group]===50,'Nifty 50 needs exactly 50 file tags.');
  requireData([20,40,60,120].includes(sessions) && sessions<=archive.dates.length,'Choose a window covered by this file.');
  requireData(Number.isInteger(floor) && floor>=0 && floor<=100,'Use a score between 0 and 100.');
  requireData(trace.length===48 && trace.every(x=>Number.isFinite(x)&&x>=0&&x<=1) &&
    Math.max(...trace)-Math.min(...trace)>=MIN_USER_RANGE,'Choose a clear chart outline.');
  const query=minmax(resample(trace));
  requireData(query,'Choose a clear chart outline.');
  const target=chartSetup(query).label;
  requireData(!sameSetup || target!=='Mixed movement','There is no single pattern to require.');
  const ai=requireAI?agreedFamily(query):undefined;
  requireData(!requireAI||Boolean(sameSetup&&ai),'The local AI and geometry must agree to require this family.');
  const result:ArchiveResult={
    ...(ai?{ai}:{}),modelMiss:0,
    requested:archive.counts[group],evaluated:0,missing:0,flat:0,different:0,below:0,
    from:archive.dates.at(-sessions)!,through:archive.dates.at(-1)!,sessions,group,query,rows:[],sameSetup,floor,
  };
  let done=0;
  for(const row of archive.members) {
    if (group==='NIFTY_50' ? !row.nifty : (group!=='ALL' && group!==row.exchange)) continue;
    if(done>0&&done%100===0)yield done;
    done++;
    const cells=Array.from(row.closes.subarray(-sessions));
    if (cells.includes(0)) { result.missing++;continue; }
    const hi=Math.max(...cells), values=minmax(resample(cells));
    if (!values || (hi-Math.min(...cells))/hi<MIN_RELATIVE_CLOSE_RANGE) { result.flat++;continue; }
    const pattern=chartSetup(values).label;
    result.evaluated++;
    if (sameSetup && pattern!==target){result.different++;continue;}
    if (ai && agreedFamily(values)!==ai){result.modelMiss++;continue;}
    const metrics=compare(query,values), score=round(metrics.score,1);
    if(score<floor){result.below++;continue;}
    result.rows.push({ticker:row.exchange+':'+row.ticker,score,trace:values,pattern,fit:metrics.normalizedFit,
      correlation:metrics.shapeCorrelation,slope:metrics.slopeCorrelation});
  }
  result.rows.sort((a,b)=>b.score-a.score || (a.ticker<b.ticker?-1:1));
  return result;
}

type Inputs=Parameters<typeof compareMembers>;
/** Deterministic no-I/O entry point for fixtures and regression checks. */
export function scanArchive(...input:Inputs):ArchiveResult {
  const comparisons=compareMembers(...input);
  for(;;) {
    const next=comparisons.next();
    if(next.done)return next.value;
  }
}

/** Give mobile browsers a rendering/cancel point between series batches.
 * The consumer checks operation ownership before each new batch AND publish. */
export async function compareFile(input:Inputs, advance:(n:number)=>boolean) {
  const comparisons=compareMembers(...input);
  let done=0;
  for(;;){
    await new Promise<void>(resolve=>setTimeout(resolve,0));
    if(!advance(done))return;
    const next=comparisons.next();
    if(next.done)return next.value;
    done=next.value;
  }
}

const scopes:Record<FileGroup,string>={ALL:'all file rows',NSE:'NSE file rows',BSE:'BSE file rows',NIFTY_50:'50 tagged file rows'};
export function archiveReceipt(r:ArchiveResult) {
  const family=r.ai?'AI + outline: '+r.ai:r.sameSetup?'Outline: '+chartSetup(r.query).label:'Nearest outlines';
  return 'File comparison: '+r.evaluated+' of '+r.requested+' rows checked. '+r.rows.length+' met the selected settings. '+
    family+' · '+scopes[r.group]+' · '+r.sessions+' daily closes through '+r.through+'. '+
    r.missing+' incomplete, '+r.flat+' flat. '+(r.evaluated?'Minimum score '+r.floor+'/100. ':'No comparable histories. ')+
    'Unverified file, not exchange coverage. File data was not saved.';
}

/** Explicit download only. Instrument cells start with a validated exchange
 * prefix; no user-provided filename, formula, image or price is included. */
export function archiveCSV(r:ArchiveResult) {
  const header='source,scope,from,through,sessions,requested,evaluated,incomplete,flat,outline_filter,ai_filter,minimum_score,rank,instrument,shape_score,setup';
  const fixed=['UNVERIFIED_USER_FILE',r.group,r.from,r.through,r.sessions,r.requested,r.evaluated,r.missing,r.flat,
    r.sameSetup?chartSetup(r.query).label:'OFF',r.ai??'OFF',r.floor];
  return [header,...r.rows.map((row,i)=>{
    requireData(/^(NSE|BSE):[A-Z0-9][A-Z0-9.&-]{0,24}$/.test(row.ticker),'Cannot export an invalid instrument.');
    return [...fixed,i+1,row.ticker,row.score.toFixed(1),row.pattern].map(cell=>{
      const text=String(cell);
      requireData(!/^[\s=+@-]|[",\r\n]/.test(text),'An unsafe CSV cell was refused.');
      return text;
    }).join(',');
  })].join('\r\n')+'\r\n';
}
