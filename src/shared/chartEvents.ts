import {z} from 'zod';
import {ChartConditionSchema} from './chartConditions';
import {minmax,resample,MIN_USER_RANGE} from './chartScore';

export const EVENT_SCOPE='EVENT_DEMO';
export const EVENT_METHOD='generated-dated-events-v1';
export const eventDays=['2026-07-31','2026-08-05'] as const;
export const eventKnowledge=(asOf:string)=>asOf?[asOf,'2026-08-10','2026-08-12']:[];
export const eventBases=['raw','split','split-and-cash'] as const;
export const basisTitle={
  raw:'Unadjusted',
  split:'Split adjusted',
  'split-and-cash':'Split and cash adjusted',
} as const;
export const EventQuery=z.strictObject({
  universe:z.literal(EVENT_SCOPE),interval:z.literal('1D'),window:z.union([z.literal(20),z.literal(40),z.literal(60),z.literal(120)]),
  asOf:z.enum(eventDays),asKnownOn:z.iso.date(),basis:z.enum(eventBases),
  trace:z.array(z.number().min(0).max(1)).min(16).max(128),
  condition:ChartConditionSchema.optional(),minScore:z.number().int().min(0).max(100).optional(),
}).refine(q=>eventKnowledge(q.asOf).includes(q.asKnownOn)&&Boolean(q.condition)===(q.minScore!==undefined))
  .refine(({trace})=>{
    const line=resample(trace);
    return Math.max(...trace)-Math.min(...trace)>=MIN_USER_RANGE&&Boolean(minmax(line))&&
      Math.max(...line)-Math.min(...line)>=MIN_USER_RANGE;
  });
export type EventRequest=z.infer<typeof EventQuery>;

const day=z.iso.date();
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const ticker=z.string().regex(/^EV(?:0[1-8]|NEW)$/);
const action=z.strictObject({
  eventId:z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/),exDate:day,knownAt:day,kind:z.enum(['split','cash']),
  oldShares:z.number().int().positive().optional(),newShares:z.number().int().positive().optional(),
  cash:z.number().positive().optional(),priorKnownAt:day.optional(),factor:z.number().positive(),priorDate:day.optional(),priorClose:z.number().positive().optional(),
});
const evidence=z.strictObject({
  symbolId:z.number().int().min(910001).max(910008),ticker,startTicker:ticker,
  status:z.enum(['complete','unavailable']),missingDates:z.array(day).max(320),actions:z.array(action).max(8),
  delayedPrices:z.array(z.strictObject({date:day,knownAt:day})).max(8),checksum:digest,historyChecksum:digest,
});
export const EventEvidence=z.strictObject({
  asKnownOn:day,basis:z.enum(eventBases),version:z.number().int().min(1).max(3),knownAt:day,
  effectiveFrom:day,effectiveUntil:day,checksum:digest,releaseChecksum:digest,rosterChecksum:digest,
  members:z.array(evidence).length(6),
});
export type EventReport=z.infer<typeof EventEvidence>;
type Displayed={symbolId:number;ticker:string;start:string;ruleEvidence?:{historyBars:number;checksum:string}};

// Check the dated identities of this small, declared fixture. This is not a
// substitute for a custody chain or numerical verification of its prices.
export function validEvents(data:EventReport,asOf:string,known:string,basis:string,window:number,
  unavailable:number,matches:readonly Displayed[]){
  if(!eventKnowledge(asOf).includes(known)||data.asKnownOn!==known||data.basis!==basis||
    data.knownAt>known||data.effectiveFrom>asOf||data.effectiveUntil<=asOf)return false;
  const amended=known>='2026-08-12',after=asOf>='2026-08-03';
  if(data.version!==(amended?3:2)||data.knownAt!==(amended?'2026-08-12':'2026-07-29')||
    data.effectiveFrom!==(after?'2026-08-03':'2025-01-01')||
    data.effectiveUntil!==(after?'2027-01-01':'2026-08-03'))return false;
  const ids=!after?[1,2,3,4,5,6]:amended?[1,2,3,4,7,8]:[1,2,3,4,5,7];
  const gap=after&&known<'2026-08-10';
  if(unavailable!==Number(gap))return false;
  for(const [offset,m] of data.members.entries()){
    const i=ids[offset];
    if(m.symbolId!==910000+i||m.startTicker!=='EV0'+i||
      m.ticker!==(after&&i===2?'EVNEW':after&&i===7?'EV02':m.startTicker))return false;
    const absent=gap&&i===3;
    if(m.status!==(absent?'unavailable':'complete')||m.missingDates.length!==Number(absent)||
      (absent&&m.missingDates[0]!=='2026-08-04'))return false;
    const delayed=after&&(i===2&&amended||i===3&&known>='2026-08-10');
    if(m.delayedPrices.length!==Number(delayed)||delayed&&(
      m.delayedPrices[0].date!==(i===2?'2026-08-03':'2026-08-04')||
      m.delayedPrices[0].knownAt!==(i===2?'2026-08-12':'2026-08-10')))return false;
    if(m.delayedPrices.some(p=>p.date>asOf||p.knownAt>known||p.date>=p.knownAt))return false;
    const split=after&&i===1&&basis!=='raw',cash=after&&i===2&&basis==='split-and-cash';
    if(m.actions.length!==Number(split||cash))return false;
    const a=m.actions[0];
    if(a&&(a.knownAt>known||a.exDate>asOf||a.kind!==(split?'split':'cash')||
      a.exDate!==(split?'2026-08-03':'2026-08-04')||a.knownAt!==(cash&&known>='2026-08-10'?'2026-08-10':'2026-07-29')||
      (split?a.factor!==0.5||a.oldShares!==1||a.newShares!==2||a.cash!==undefined||a.priorDate!==undefined||a.priorKnownAt!==undefined||a.priorClose!==undefined
        :a.priorDate!=='2026-08-03'||!a.priorClose||a.oldShares!==undefined||a.newShares!==undefined||
          a.priorKnownAt!==(amended?'2026-08-12':'2026-08-03')||a.cash!==(known>='2026-08-10'?3:2)||
          Math.abs(a.factor-(a.priorClose-a.cash)/a.priorClose)>1e-12)))return false;
  }
  const days:string[]=[];
  for(let t=Date.parse(asOf);days.length<window;t-=86400000){
    const date=new Date(t);if(date.getUTCDay()%6)days.push(date.toISOString().slice(0,10));
  }
  return matches.every(m=>data.members.some(r=>r.status==='complete'&&r.symbolId===m.symbolId&&r.ticker===m.ticker&&
    m.start===days.at(-1)&&(!m.ruleEvidence||m.ruleEvidence.historyBars===320&&m.ruleEvidence.checksum===r.historyChecksum)));
}
