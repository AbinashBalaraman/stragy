import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { SymbolMeta } from '../../shared/strategy/types';
import { ALL_SYMBOLS, filterSymbolsByUniverse, normalizeUniverseId, UNIVERSE_OPTIONS, type MarketUniverseType } from './symbols';
import { MarketDataError } from './marketSeries';
import { boundedPublicText } from './yahooProvider';
export const NIFTY50_CSV_URL='https://nsearchives.nseindia.com/content/indices/ind_nifty50list.csv';
const UNIVERSE_CACHE_VERSION=1;
const UNIVERSE_CACHE_TTL_MS=30*60*1000;
const UNIVERSE_CACHE_MAX_BYTES=256*1024;
// Linked by https://www.nseindia.com/static/products-services/indices-nifty50-index
export interface ObservedUniverse {symbols:SymbolMeta[];requested:number;unmapped:{ticker:string;reason:string}[];source:string;observedAt:string;asOf?:string;freshness:string;warnings:string[];}
function csvRows(text:string):string[][] {const rows:string[][]=[];let row:string[]=[],cell='',quoted=false;for(let i=0;i<text.length;i++){const c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++;}else quoted=!quoted;}else if(!quoted&&(c===','||c==='\n')){row.push(cell.trim());cell='';if(c==='\n'){if(row.some(Boolean))rows.push(row);row=[];}}else if(c!=='\r')cell+=c;}if(quoted)throw new MarketDataError('MEMBERSHIP_UNAVAILABLE','Malformed constituent CSV');if(cell||row.length){row.push(cell.trim());rows.push(row);}return rows;}
export function parseNifty50Constituents(text:string,observedAt:string,lastModified?:string):ObservedUniverse {
 const rows=csvRows(text.replace(/^\uFEFF/,''));const header=rows.shift();if(!header||header.join(',')!=='Company Name,Industry,Symbol,Series,ISIN Code'||rows.length!==50)throw new MarketDataError('MEMBERSHIP_UNAVAILABLE','Official constituent file must contain exactly 50 equities');
 const seen=new Set<string>();const symbols:SymbolMeta[]=[];const unmapped:ObservedUniverse['unmapped']=[];
 for(const row of rows){const [name,sector,ticker,series,isin]=row;if(series!=='EQ'||!/^INE[A-Z0-9]{9}$/.test(isin)||seen.has(ticker)||!/^[A-Z0-9&-]+$/.test(ticker))throw new MarketDataError('MEMBERSHIP_UNAVAILABLE','Invalid or duplicate official constituent');seen.add(ticker);
 // Eternal is the same issuer as Zomato (NSE/CML/67420), not Swiggy. TMPV is not silently mapped across Tata demerger.
 const oldTicker=ticker==='ETERNAL'?'ZOMATO':ticker;const s=ALL_SYMBOLS.find(x=>x.exchange==='NSE'&&x.ticker===oldTicker);
 if(!s)unmapped.push({ticker,reason:'No verified corresponding instrument ID in bundled catalog'});else symbols.push({...s,name,sector,indices:[...new Set([...(s.indices??[]),'NIFTY_50'])]});
 }
 return {symbols,unmapped,requested:50,source:NIFTY50_CSV_URL,observedAt,asOf:lastModified,freshness:'official-feed-observed; effective date not supplied',warnings:['Present-day membership creates survivorship bias for historical research','Official CSV retrieved at observedAt; publisher supplies no effective membership date',...(unmapped.length?[unmapped.length+' official members have no verified catalog ID']:[])]};
}
let cached:ObservedUniverse|undefined;let pending:Promise<ObservedUniverse>|undefined;
function universeCacheFile(id:string):string{return path.join(process.cwd(),'.cache','universe',`${id}.json`);}
function validUniverseCache(value:unknown,now:number):ObservedUniverse|undefined{
 const record=value as {version?:unknown;data?:ObservedUniverse}|null;
 if(!record||record.version!==UNIVERSE_CACHE_VERSION||!record.data)return undefined;
 const data=record.data;
 if(data.source!==NIFTY50_CSV_URL||!Array.isArray(data.symbols)||!Array.isArray(data.unmapped)||data.symbols.length+data.unmapped.length!==50)return undefined;
 if(typeof data.observedAt!=='string'||!Number.isFinite(Date.parse(data.observedAt)))return undefined;
 const age=now-Date.parse(data.observedAt);
 if(age<-60_000||age>UNIVERSE_CACHE_TTL_MS)return undefined;
 return data;
}
async function readUniverseCacheFile(now:number):Promise<ObservedUniverse|undefined>{
 if(process.env.NODE_ENV==='test')return undefined;
 try{const file=universeCacheFile('NIFTY_50');const stat=await fs.stat(file);if(!stat.isFile()||stat.size>UNIVERSE_CACHE_MAX_BYTES)return undefined;const parsed=JSON.parse(await fs.readFile(file,'utf8'));return validUniverseCache(parsed,now);}catch{return undefined;}
}
async function writeUniverseCacheFile(value:ObservedUniverse):Promise<void>{
 if(process.env.NODE_ENV==='test')return;
 try{const file=universeCacheFile('NIFTY_50');const temporary=`${file}.${process.pid}.${Date.now()}.tmp`;await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(temporary,JSON.stringify({version:UNIVERSE_CACHE_VERSION,data:value}),'utf8');await fs.rename(temporary,file);}catch{/* best-effort cross-process cache */}
}
export async function resolveObservedUniverse(name:string):Promise<ObservedUniverse> {
 const id=normalizeUniverseId(name);
 if(!UNIVERSE_OPTIONS.some(x=>x.id===id))throw new MarketDataError('INVALID_UNIVERSE','Unknown universe');
 if(id==='NSE'){
  const symbols=filterSymbolsByUniverse('NSE').map(s=>({...s}));
  if(symbols.length>2500)throw new MarketDataError('SCAN_BUDGET_EXCEEDED','Configured NSE universe exceeds the scan budget.');
  return {symbols,requested:symbols.length,unmapped:[],source:'CONFIGURED_NSE_CATALOG+NSE_BHAVCOPY',observedAt:new Date().toISOString(),freshness:'configured-catalog with NSE bhavcopy history',warnings:['Configured NSE catalog membership is not official current exchange listing membership','Broad NSE history uses official NSE bhavcopy archives where mapped; symbols without history or with a corporate-action basis gap are reported unavailable']};
 }
 if(id!=='NIFTY_50'){
  if(!['ALL','BSE','POPULAR_INDICES'].includes(id))throw new MarketDataError('MEMBERSHIP_UNAVAILABLE','Verified current membership is available only for NIFTY_50; bundled index pools are illustrative');
  const symbols=filterSymbolsByUniverse(id as MarketUniverseType).map(s=>({...s}));if(symbols.length>100)throw new MarketDataError('SCAN_BUDGET_EXCEEDED','Broad unverified catalog scans are unavailable for '+id+'; choose NSE for the configured NSE catalog (NSE bhavcopy history) or NIFTY_50 for the official 50-stock feed.');return {symbols,requested:symbols.length,unmapped:[],source:'BUNDLED_INSTRUMENT_CATALOG',observedAt:new Date().toISOString(),freshness:'unverified-catalog',warnings:['Catalog instruments are not verified current exchange listings or index membership']};
 }
 if(cached&&Date.now()-Date.parse(cached.observedAt)<300000)return structuredClone(cached);
 if(!pending)pending=(async()=>{
  const now=Date.now();const shared=await readUniverseCacheFile(now);if(shared){cached=shared;return cached;}
  const signal=AbortSignal.timeout(5000);
  try{const r=await boundedPublicText(NIFTY50_CSV_URL,signal,65536);cached=parseNifty50Constituents(r.text,new Date().toISOString(),r.lastModified);await writeUniverseCacheFile(cached);return cached;}
  catch(e){throw new MarketDataError('MEMBERSHIP_UNAVAILABLE','Official NIFTY 50 constituents unavailable; no illustrative pool substituted'+(e instanceof MarketDataError?' ('+e.code+')':''));}
 })();
 try{return structuredClone(await pending);}finally{pending=undefined;}
}
/** Production observed data is sequential and provider-paced; offline/demo work remains bounded by four. */
export async function forEachMarketSymbol<T>(items:T[],run:(item:T)=>Promise<void>):Promise<void>{let cursor=0;const concurrency=process.env.NODE_ENV==='production'&&process.env.DATA_MODE==='real'?1:4;await Promise.all(Array.from({length:Math.min(concurrency,items.length)},async()=>{while(cursor<items.length){const item=items[cursor++];await run(item);}}));}
