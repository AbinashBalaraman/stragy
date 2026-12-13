import {CALENDAR_SCOPE,CALENDAR_METHOD,CalendarReceipt,calendarLines} from '../shared/chartCalendar';
import {SESSION_SCOPE,SESSION_METHOD,SessionReceipt,sessionLines} from '../shared/chartSession';
import {EVENT_SCOPE,EventEvidence,basisTitle,validEvents} from '../shared/chartEvents';
import {SimulationEvidence,SIM_SCOPE,validRevision} from '../shared/chartSimulation';
import { z } from 'zod';
import {FamilyReceipt} from '../shared/patternFamily';
import {ChartConditionSchema,conditionLabel} from '../shared/chartConditions';
import { StrategySchema } from '../shared/strategy/schema';
import type { SymbolMeta } from '../shared/strategy/types';

export const JOURNAL_PREFIX = 'stragy:local-demo:journal:v1:';
export const JOURNAL_LIMIT = 200;
const bytes = 48_000;
const source = z.enum(['DETERMINISTIC_DEMO_V1', 'DETERMINISTIC_DEMO_V1_STAGED_OVERLAY']);
const symbol = z.string().regex(/^[A-Za-z0-9^][A-Za-z0-9&._ -]{0,44}$/);
const count = z.number().int().min(0).max(1_000_000);
const day = z.iso.date();
const amount = z.number().finite();
const secret = /(?:\bsk-[\w-]{8}|\bbearer\s+|password|passphrase|api[_ -]?key|(?:secret|token)\s*[:=]|https?:\/\/|data:image\/|[\u0000-\u001f\u202a-\u202e\u2066-\u2069])/i;
const safeText = z.string().trim().min(1).max(260).refine(t => !secret.test(t));
const kind = z.enum(['Strategy draft','Scan','Backtest','Market movers','Momentum','Daily bars','Chart matches']);
const summary = z.object({
  kind, title:safeText, scope:safeText, detail:safeText,
  source:z.union([source,z.literal('Validated draft')]), through:day.optional(),
  lines:z.array(safeText).max(120), strategy:StrategySchema.optional(),
}).strict();
const stored = summary.extend({id:z.uuid(), savedAt:z.iso.datetime()}).strict();
export type JournalItem = z.infer<typeof summary>;
export type JournalRecord = z.infer<typeof stored>;
const pct=(n:number)=>n.toFixed(2)+'%';

// Keep only a validated rule definition. No provider rationale, original prompt,
// description, arbitrary metadata, chart pixels, traces or authorization data.
function definition(raw:unknown):z.infer<typeof StrategySchema> {
  const s = StrategySchema.parse(raw);
  const {symbolId,ticker,timeframe} = s.universe;
  const sides = (rules:typeof s.rules.entry) => rules.map(({id:_, ...rule})=>rule);
  const clean = StrategySchema.parse({
    name:s.name,version:s.version,universe:{symbolId,timeframe,...(ticker ? {ticker:symbol.parse(ticker)} : {})},
    indicators:s.indicators, rules:{entry:sides(s.rules.entry),exit:sides(s.rules.exit)},
    risk:s.risk,execution:s.execution,costs:s.costs,
  });
  if(secret.test(JSON.stringify(clean))) throw new Error('Unsafe definition');
  return clean;
}
function draft(raw:unknown,symbols:readonly SymbolMeta[]):JournalItem {
  const p=z.object({status:z.literal('draft'),validatedCandidate:StrategySchema}).parse(raw);
  const s=definition(p.validatedCandidate);
  const ticker=symbols.find(r=>r.id===s.universe.symbolId)?.ticker ?? s.universe.ticker;
  return {kind:'Strategy draft',title:s.name,source:'Validated draft',
    scope:(ticker ? symbol.parse(ticker) : 'Instrument #'+s.universe.symbolId)+' · '+s.universe.timeframe,
    detail:s.rules.entry.length+' entry and '+s.rules.exit.length+' exit rules · not a saved strategy revision',
    strategy:s,lines:[]};
}
const scanRow=z.object({ticker:symbol,through:day});
const scanData=z.object({universe:symbol,matched:count,evaluated:count,requested:count,rows:z.array(scanRow).max(500),strategy:StrategySchema.optional()});
const demo=z.object({mode:z.literal('demo'),source,asOf:day.optional()});
function scanItem(raw:unknown,ev:z.infer<typeof demo>):JournalItem {
  const a=scanData.parse(raw);
  if(a.rows.length>a.matched||a.matched>a.evaluated||a.evaluated>a.requested||!a.evaluated)throw new Error('Invalid scan coverage');
  return {kind:'Scan',title:a.strategy?.name ?? 'Screen results',scope:a.universe,source:ev.source,through:ev.asOf,
    detail:a.matched+' matches · '+a.evaluated+'/'+a.requested+' evaluated · '+Math.min(100,a.rows.length)+' listed · simulated basket, membership unverified',
    lines:a.rows.slice(0,100).map(x=>x.ticker+' · '+x.through),...(a.strategy?{strategy:definition(a.strategy)}:{})};
}
function fullScan(raw:unknown):JournalItem {
  const a=z.object({mode:z.literal('demo'),universe:symbol,matched:count,succeeded:count,requested:count,
    asOf:day.optional(),sourceCoverage:z.record(z.string(),count),
    matches:z.array(z.object({ticker:symbol,lastDate:day,provenance:demo})).max(500)}).parse(raw);
  const sources=Object.keys(a.sourceCoverage);
  if(sources.length!==1||a.sourceCoverage[sources[0]]!==a.succeeded||a.matches.some(m=>m.provenance.source!==sources[0]))throw new Error('Unverified source');
  return scanItem({...a,evaluated:a.succeeded,rows:a.matches.map(m=>({ticker:m.ticker,through:m.lastDate}))},
    {mode:'demo',source:source.parse(sources[0]),asOf:a.asOf});
}
const metrics=z.object({totalReturnPercent:amount,maxDrawdownPercent:amount,totalTrades:count});
function simulation(raw:unknown,ev:z.infer<typeof demo>):JournalItem {
  const a=z.object({ticker:symbol,start:day,through:day,metrics,backtestId:z.string().regex(/^[\w.-]{1,128}$/),strategy:StrategySchema.optional()}).parse(raw);
  if(a.start>a.through||ev.asOf&&ev.asOf!==a.through)throw new Error('Wrong cutoff');
  return {kind:'Backtest',title:a.strategy?.name ?? a.ticker+' simulation',scope:a.ticker,through:a.through,source:ev.source,
    detail:a.metrics.totalTrades+' simulated trades · '+pct(a.metrics.totalReturnPercent)+' return · '+pct(a.metrics.maxDrawdownPercent)+' max drawdown',
    lines:[a.start+' to '+a.through,'Run '+a.backtestId],...(a.strategy?{strategy:definition(a.strategy)}:{})};
}
function fullRun(raw:unknown):JournalItem {
  const a=z.object({symbol:z.object({ticker:symbol}),provenance:demo,strategy:StrategySchema,
    metrics,backtestId:z.string(),bars:z.array(z.object({date:day})).min(1)}).parse(raw);
  return simulation({...a,ticker:a.symbol.ticker,start:a.bars[0].date,through:a.bars.at(-1)!.date},a.provenance);
}
const rankRow=z.object({ticker:symbol,changePercent:amount,momentumScore:amount.optional()});
const ranked=z.array(rankRow).max(50);
type Direction='gainers'|'losers'|'both';
function tool(raw:unknown,direction:Direction):JournalItem | undefined {
  if(typeof raw!=='string'||!raw||raw.length>524288)return;
  const {tool:name,data,evidence:ev}=z.object({status:z.literal('ok'),tool:z.string(),data:z.unknown(),evidence:demo}).parse(JSON.parse(raw));
  if(name==='market_scan')return scanItem(data,ev);
  if(name==='market_backtest')return simulation(data,ev);
  if(name==='market_series'){
    const a=z.object({mode:z.literal('demo'),source,instrument:z.object({ticker:symbol}),
      bars:z.array(z.object({date:day,close:amount})).min(1).max(2000),matchedBars:count}).parse(data);
    if(a.source!==ev.source||a.bars.at(-1)!.date!==ev.asOf||a.bars.length>a.matchedBars)return;
    const b=a.bars.slice(-100);
    return {kind:'Daily bars',title:a.instrument.ticker+' price history',scope:a.instrument.ticker,through:ev.asOf,source:ev.source,
      detail:a.bars.length+' of '+a.matchedBars+' returned · last '+b.length+' closes saved',lines:b.map(i=>i.date+' · '+i.close.toFixed(2))};
  }
  if(name!=='market_movers'&&name!=='market_trends')return;
  const a=z.object({universe:symbol,asOf:day,comparisonDate:day.optional(),mode:z.literal('demo'),source,coverage:z.object({evaluated:count,catalog:count}),
    topGainers:ranked.optional(),topLosers:ranked.optional(),leaders:ranked.optional(),laggards:ranked.optional()}).parse(data);
  if(a.source!==ev.source||a.asOf!==ev.asOf||!a.coverage.evaluated||a.coverage.evaluated>a.coverage.catalog)return;
  const movers=name==='market_movers', up=movers?a.topGainers:a.leaders,down=movers?a.topLosers:a.laggards;
  if(!up||!down)return;
  const rows=(v:typeof a.topGainers,label:string)=>(v??[]).map((i,n)=>label+' '+(n+1)+' · '+i.ticker+' · '+pct(i.changePercent)
    +(!movers&&i.momentumScore!=null?' · score '+i.momentumScore.toFixed(2):''));
  return {kind:movers?'Market movers':'Momentum',title:movers?(direction==='gainers'?'Gainers':direction==='losers'?'Losers':'Gainers and losers'):'Leaders and laggards',
    scope:a.universe,source:ev.source,through:a.asOf,detail:a.coverage.evaluated+'/'+a.coverage.catalog+' evaluated · simulated basket, membership unverified'
      +(a.coverage.evaluated<a.coverage.catalog?' · partial coverage':''),
    lines:[...(a.comparisonDate?['Change vs '+a.comparisonDate]:[]),...(movers&&direction==='losers'?[]:rows(up,movers?'Gainer':'Leader')),
      ...(movers&&direction==='gainers'?[]:rows(down,movers?'Loser':'Laggard'))]};
}
function chartItem(raw:unknown):JournalItem {
  if(raw&&typeof raw==='object'&&('method' in raw&&raw.method===CALENDAR_METHOD||'universe' in raw&&raw.universe===CALENDAR_SCOPE)){
    const r=CalendarReceipt.parse(raw);
    if(!r.coverage.evaluated)throw new Error('Unavailable calendar');
    return {kind:'Chart matches',title:'Simulation · Calendar · '+r.session+' · '+r.window+' × '+r.interval,scope:r.universe,through:r.session,source:r.source,
      detail:r.coverage.evaluated+'/6 evaluated · '+r.status+' · invented instruments, not live · image not saved',lines:calendarLines(r)};
  }
  if(raw&&typeof raw==='object'&&('method' in raw&&raw.method===SESSION_METHOD||'universe' in raw&&raw.universe===SESSION_SCOPE)){
    const r=SessionReceipt.parse(raw);
    if(!r.coverage.evaluated)throw new Error('Unavailable session');
    return {kind:'Chart matches',title:'Simulation · '+r.session+' · '+r.window+' × '+r.interval,scope:r.universe,through:r.session,source:r.source,
      detail:r.coverage.evaluated+'/6 evaluated · '+r.status+' · invented instruments, not live · image not saved',lines:sessionLines(r)};
  }
  const a=z.object({events:EventEvidence.optional(),simulation:SimulationEvidence.optional(),mode:z.literal('demo'),source,universe:symbol,window:count,interval:z.enum(['1D','1W','1M']).default('1D'),latestThrough:day.optional(),
    family:FamilyReceipt.optional(),condition:ChartConditionSchema.optional(),minScore:count.max(100).optional(),
    status:z.enum(['complete','partial']),coverage:z.object({requested:count,evaluated:count,qualified:count.optional(),filteredOut:count.optional()}),
    matches:z.array(z.object({ticker:symbol,through:day,score:amount.min(0).max(100)})).max(100)}).parse(raw);
  if(!a.coverage.evaluated||a.coverage.evaluated>a.coverage.requested||a.matches.length>a.coverage.evaluated)throw new Error('Invalid coverage');
  if(Boolean(a.condition)!==(a.minScore!==undefined)||a.condition&&(
    a.coverage.qualified===undefined||a.coverage.filteredOut===undefined||a.coverage.qualified+a.coverage.filteredOut!==a.coverage.evaluated||
    a.matches.length!==Math.min(8,a.coverage.qualified)||a.matches.some(m=>m.score<a.minScore!)))throw new Error('Invalid chart rule');
  if(a.family && (a.condition||a.events||a.family.matching+a.family.excluded!==a.coverage.evaluated||
     a.matches.length!==Math.min(8,a.family.matching)))throw new Error('Invalid pattern coverage');
  if((a.universe===SIM_SCOPE)!==Boolean(a.simulation))throw new Error('Invalid simulation receipt');
  const ev=a.events;
  if((a.universe===EVENT_SCOPE)!==Boolean(ev)||ev&&(a.coverage.requested!==6||a.interval!=='1D'||!a.latestThrough||
    !validEvents(ev,a.latestThrough,ev.asKnownOn,ev.basis,a.window,6-a.coverage.evaluated,[])||
    a.matches.some(m=>!ev.members.some(row=>row.status==='complete'&&row.ticker===m.ticker&&m.through===a.latestThrough))))throw new Error('Invalid event receipt');
  const sim=a.simulation, proof=sim?.revisionProof;
  if(proof&&!validRevision(proof,a.latestThrough??'',proof.asKnownOn))throw new Error('Invalid revision receipt');
  return {kind:'Chart matches',title:(sim||ev?'Simulation · ':'')+(a.condition?'Filtered shapes · ':'Shape comparison · ')+a.window+' × '+a.interval,scope:a.universe,through:a.latestThrough,source:a.source,
    detail:a.coverage.evaluated+'/'+a.coverage.requested+' evaluated · '+a.status+' · image not saved · '+
      (sim||ev?'invented instruments, not live':'simulated basket, membership unverified'),
    lines:[...(a.family?['AI + shape: '+a.family.name+' · '+a.family.matching+' matched · '+a.family.excluded+' outside family or unclear']:[]),
      ...(ev?['Prices through '+a.latestThrough+' · known through '+ev.asKnownOn+' · '+basisTitle[ev.basis],
      'Roster v'+ev.version+' · released '+ev.knownAt+' · simulation '+ev.checksum.slice(0,12),
      ...ev.members.map(m=>m.ticker+' · ID '+m.symbolId+(m.startTicker===m.ticker?'':' · formerly '+m.startTicker)+
        (m.status==='complete'?'':' · excluded, missing '+m.missingDates.join(', ')))]:[]),
      ...(proof?['Known through '+proof.asKnownOn+' · release '+proof.publishedOn+' · revision '+proof.revision.slice(0,12)]:[]),
      ...(sim?['Excluded: '+sim.reasons.missing+' missing, '+sim.reasons.stale+' stale, '+sim.reasons.interval+' non-daily',
      'Simulation snapshot '+sim.checksum.slice(0,12)]:[]),...(a.condition?[conditionLabel(a.condition)+' · shape ≥ '+a.minScore+'/100 · '+a.coverage.qualified+' qualified']:[]),
      ...a.matches.map(m=>m.ticker+' · '+m.score.toFixed(2)+'/100 · '+m.through)]};
}
export type JournalInput='proposal'|'scan'|'run'|'toolEvidence'|'chart';
export function journalItem(key:JournalInput,value:unknown,symbols:readonly SymbolMeta[]=[],direction:Direction='both'):JournalItem|undefined {
  if(!value)return;
  try{
    const result=key==='proposal'?draft(value,symbols):key==='scan'?fullScan(value)
      :key==='run'?fullRun(value):key==='chart'?chartItem(value):tool(value,direction);
    if(result)return summary.parse(result);
  }catch{ /* Unknown, mixed, malformed or unapproved data never enter the journal. */ }
}

// Separate keys prevent read-modify-write races between tabs. No old records
// are evicted to make space. A damaged entry never erases its neighbors.
export function readJournal(store:Storage):{records:JournalRecord[]; unreadable:number} {
  const records:JournalRecord[]=[];
  let unreadable=0;
  for(let i=0;i<store.length;i++){
    const key=store.key(i);
    if(!key?.startsWith(JOURNAL_PREFIX))continue;
    try {
      const text=store.getItem(key);
      if(!text||text.length>bytes)throw new Error();
      const record=stored.parse(JSON.parse(text));
      if(key!==JOURNAL_PREFIX+record.id)throw new Error();
      if(record.strategy)record.strategy=definition(record.strategy);
      records.push(record);
    }catch{unreadable++;}
  }
  return {records:records.sort((a,b)=>b.savedAt.localeCompare(a.savedAt)),unreadable};
}
export function appendJournal(store:Storage,item:JournalItem,id=crypto.randomUUID(),now=new Date()):JournalRecord {
  let n=0;
  for(let i=0;i<store.length;i++)if(store.key(i)?.startsWith(JOURNAL_PREFIX))n++;
  if(n>=JOURNAL_LIMIT)throw new Error('Journal full');
  const parsed=stored.parse({...item,id,savedAt:now.toISOString()});
  if(parsed.strategy)parsed.strategy=definition(parsed.strategy);
  const key=JOURNAL_PREFIX+id,text=JSON.stringify(parsed);
  if(text.length>bytes||store.getItem(key)!==null)throw new Error('Cannot append');
  store.setItem(key,text);
  if(store.getItem(key)!==text)throw new Error('Write not confirmed');
  return parsed;
}
