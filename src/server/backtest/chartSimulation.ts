import {readGeneratedJournal} from './generatedRevisionJournal';
import {verifiedRevision} from './simulationTimeline';
import type {GeneratedStudyInput} from './generatedStudyIndex';
import {buildGeneratedStudyIndex} from './generatedStudyIndex';
import {SIM_SCOPE,SIM_SIZE,SIM_START,SIM_HISTORY,simTicker,snapshots,SimulationQuery,type Snapshot} from '../../shared/chartSimulation';

const DAY=86_400_000;
const start=Date.UTC(2024,0,1);
// A fixed price for each invented instrument and weekday, independent of the
// query and of the selected cutoff. Deliberately not a quote or NSE identifier.
function price(i:number,day:number){
  const k=(day-start)/DAY;
  return Math.round(10000+i*3+k*(i%11-5)+1200*Math.sin((k+i)/(6+i%31))+
    370*Math.cos((3*k+i)/(8+i%17))+90*Math.sin(k*i/23))/100;
}
function histories(asOf:Snapshot){
  const sessions:{date:string;day:number}[]=[];
  for(let day=Date.parse(asOf);sessions.length<=SIM_HISTORY;day-=DAY){
    const d=new Date(day);
    if(d.getUTCDay()%6!==0)sessions.unshift({day,date:d.toISOString().slice(0,10)});
  }
  const members=Array.from({length:SIM_SIZE},(_,offset)=>{
    const symbolId=SIM_START+offset+1;
    return {symbolId,ticker:simTicker(symbolId)};
  });
  const damage=asOf===snapshots[1];
  const series=members.filter(m=>!(damage&&m.symbolId===SIM_START+106)).map(m=>{
    const id=m.symbolId-SIM_START;
    const stale=asOf===snapshots[2]||damage&&id===503;
    const dates=stale?sessions.slice(0,-1):sessions.slice(1);
    return {...m,knownAt:asOf,interval:damage&&id===1012?'5m':'1D',
      bars:dates.map(({date,day})=>({date,close:price(id,day)}))};
  });
  return {memberships:[{effectiveFrom:'2026-08-05',effectiveUntil:'2026-08-08',
    knownAt:'2026-08-04',expected:SIM_SIZE,members}],series};
}

export function studySeed(window:GeneratedStudyInput['window']):GeneratedStudyInput{
  const asOf=snapshots[0];
  const {memberships,series}=histories(asOf);
  return {memberships,series:series.map(row=>{
    if(row.interval!=='1D')throw new Error('Daily simulation required');
    return {...row,interval:'1D' as const};
  }),universe:SIM_SCOPE,window,interval:'1D',asOf,mode:'demo',source:'DETERMINISTIC_DEMO_V1'};
}

/** An isolated worker, no user fixture, prompt, external request or writes.
 * Historical replay reads only an operator-prepared synthetic journal. */
export function simulateChart(raw:unknown){
  const {asKnownOn,...query}=SimulationQuery.parse(raw);
  const {window,asOf,interval,condition,minScore}=query;
  const r=asKnownOn
    ? verifiedRevision(studySeed(window),readGeneratedJournal(process.env.STRAGY_SIMULATION_HISTORY_ROOT??'',asKnownOn),asKnownOn).search(query)
    : buildGeneratedStudyIndex({...histories(asOf),universe:SIM_SCOPE,window,interval,asOf,
        mode:'demo',source:'DETERMINISTIC_DEMO_V1'}).search(query);
  const {requested,evaluated,unavailable,reasons,qualified,filteredOut,conditionMiss,belowScore}=r.coverage;
  const {missing,stale,interval:wrongInterval}=reasons;
  if(missing+stale+wrongInterval!==unavailable)throw new Error('Unexpected simulation exclusion');
  return {
    mode:r.mode,method:r.method,source:r.source,universe:r.universe,status:r.status,window,interval,requestedAsOf:asOf,
    ...(evaluated?{latestThrough:asOf}:{}),trace:r.trace,
    ...(condition?{condition,minScore}:{}),
    ...(r.family?{family:r.family}:{}),
    coverage:{requested,attempted:requested,evaluated,unavailable,skippedBudget:0,stale:0,
      ...(condition?{qualified,filteredOut,conditionMiss,belowScore}:{})},
    simulation:{...('revisionProof' in r?{revisionProof:r.revisionProof}:{}),checksum:r.checksum,projectionChecksum:r.projectionChecksum,historyBars:r.historyBars,
      historyStart:r.historyStart,reasons:{missing,stale,interval:wrongInterval}},
    matches:r.matches.map(({checksum,...m})=>({...m,provenance:{mode:r.mode,source:r.source,checksum}})),
    warnings:[
      'Simulation only. Invented tickers and generated weekday closes. No observed prices or exchange membership.',
      'One exact daily window per eligible instrument. Missing, stale and intraday histories are excluded.',
      'Similarity is descriptive, not a prediction. Study rules use 320 completed generated closes, not the shorter shape window.',
    ],
  };
}
