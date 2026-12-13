import {z} from 'zod';
import {ChartConditionSchema} from './chartConditions';
import {minmax, resample, MIN_USER_RANGE} from './chartScore';

export const SIM_SCOPE='SIMULATION_2051';
export const SIM_SIZE=2051;
export const SIM_START=900000;
export const SIM_HISTORY=320;
export const SIM_METHOD='generated-offline-study-v1';
export const snapshots=['2026-08-05','2026-08-06','2026-08-07'] as const;
export const knowledgeDays=['2026-08-05','2026-08-07','2026-08-10','2026-08-11','2026-08-12','2026-08-13'] as const;
export type Snapshot=typeof snapshots[number];
export const snapshotLabels:Record<Snapshot,string>={
  '2026-08-05':'Complete',
  '2026-08-06':'Missing, stale and intraday examples',
  '2026-08-07':'All histories stale',
};
export const simTicker=(id:number)=>'SIM'+String(id-SIM_START).padStart(4,'0');

export const SimulationQuery=z.strictObject({
  asKnownOn:z.enum(knowledgeDays).optional(),universe:z.literal(SIM_SCOPE),interval:z.literal('1D'),asOf:z.enum(snapshots),
  window:z.union([z.literal(20),z.literal(40),z.literal(60),z.literal(120)]),
  trace:z.array(z.number().min(0).max(1)).min(16).max(128),
  sameFamily:z.literal(true).optional(),condition:ChartConditionSchema.optional(),minScore:z.number().int().min(0).max(100).optional(),
}).refine(q=>!q.sameFamily||!q.condition).refine(q=>!q.asKnownOn||q.asOf===snapshots[0]).refine(q=>Boolean(q.condition)===(q.minScore!==undefined)).refine(({trace})=>{
  const line=resample(trace);
  return Math.max(...trace)-Math.min(...trace)>=MIN_USER_RANGE&&Boolean(minmax(line))&&
    Math.max(...line)-Math.min(...line)>=MIN_USER_RANGE;
});
export type SimulationRequest=z.infer<typeof SimulationQuery>;

const digest=z.string().regex(/^[0-9a-f]{64}$/);
const count=z.number().int().nonnegative().max(SIM_SIZE);
const RevisionProof=z.strictObject({
  revision:digest,parentRevision:digest.nullable(),publishedOn:z.iso.date(),asKnownOn:z.enum(knowledgeDays),
  sequence:z.number().int().min(0).max(2),seedChecksum:digest,
});
export function validRevision(proof:z.infer<typeof RevisionProof>|undefined,date:string,known?:string){
  if(!known)return !proof;
  if(!proof||date!==snapshots[0]||proof.asKnownOn!==known||proof.publishedOn>known)return false;
  const seq=known<'2026-08-10'?0:known<'2026-08-12'?1:2;
  if(proof.sequence!==seq||proof.publishedOn!==['2026-08-05','2026-08-10','2026-08-12'][seq])return false;
  if(!seq)return proof.parentRevision===null&&proof.revision===proof.seedChecksum;
  return Boolean(proof.parentRevision)&&proof.parentRevision!==proof.revision&&proof.revision!==proof.seedChecksum&&
    (seq===1)===(proof.parentRevision===proof.seedChecksum);
}
export const SimulationEvidence=z.strictObject({
  revisionProof:RevisionProof.optional(),
  checksum:digest,projectionChecksum:digest,historyStart:z.iso.date(),historyBars:z.literal(SIM_HISTORY),
  reasons:z.strictObject({missing:count,stale:count,interval:count}),
});

// These are pre-declared controls, not exchange data. The browser can verify
// counts and sufficient identity/date constraints, not reconstruct every price.
export function verifySimulation(data:z.infer<typeof SimulationEvidence>, date:string, window:number,
  unavailable:number, matches:readonly {symbolId:number;ticker:string;start:string;ruleEvidence?:{historyBars:number}}[]) {
  const dates=z.enum(snapshots).safeParse(date);
  if(!dates.success)return false;
  const {missing,stale,interval}=data.reasons;
  const partial=dates.data===snapshots[1], allStale=dates.data===snapshots[2];
  if(missing!==Number(partial)||interval!==Number(partial)||stale!==(allStale?SIM_SIZE:Number(partial))||
      unavailable!==missing+stale+interval)return false;
  const days:string[]=[];
  for(let t=Date.parse(date);days.length<SIM_HISTORY;t-=86400000){
    const d=new Date(t);
    if(d.getUTCDay()%6!==0)days.push(d.toISOString().slice(0,10));
  }
  return data.historyStart===days.at(-1)&&matches.every(m=>m.symbolId>SIM_START&&m.symbolId<=SIM_START+SIM_SIZE&&
    m.ticker===simTicker(m.symbolId)&&(!partial||![106,503,1012].includes(m.symbolId-SIM_START))&&
    m.start===days[window-1]&&(!m.ruleEvidence||m.ruleEvidence.historyBars===SIM_HISTORY));
}
