import {z} from 'zod';
import {ChartConditionSchema,conditionLabel,type ChartCondition} from './chartConditions';
import {compare,finalTrace,minmax,resample,MIN_USER_RANGE,round} from './chartScore';

// Deliberately separate from calendar intervals and observed series.
export const SESSION_METHOD='generated-session-chart-v1';
export const SESSION_SCOPE='SESSION_DEMO';
export const SESSION_DAY='2026-08-05';
export const sessionIntervals=['5m','15m'] as const;
export const sessionZones=['Asia/Kolkata','UTC'] as const;
export type SessionInterval=typeof sessionIntervals[number];
export type SessionZone=typeof sessionZones[number];
export const sessionWindows=(i:SessionInterval)=>i==='5m'?[20,40,60]:[20];
export const priceTimes=['09:10:00','09:20:00','10:57:30','14:16:00','15:30:00','16:00:00'];
export const knownTimes=(price:string)=>price?[price,...['10:59:00','14:18:00','15:31:00','15:35:00','15:41:00','16:00:00'].filter(k=>k>price)]:[];
const utc=(d:string|number)=>new Date(d).toISOString();
export function stamp(ist:string,zone:SessionZone){
  const local=SESSION_DAY+'T'+ist+'+05:30';
  return zone==='UTC'?utc(local).replace('.000Z','Z'):local;
}
// Single synthetic day. Never infer a local offset from the device.
export const clock=(instant:string,zone:SessionZone)=>utc(Date.parse(instant)+(zone==='UTC'?0:19800000)).slice(11,19);
export const historyNeeded=(window:number,rule?:ChartCondition)=>Math.max(window,rule?rule.period+Number(rule.indicator==='RSI'):0);
const interval=z.enum(sessionIntervals);
const point=z.number().min(0).max(1);
const points=z.array(point).length(48);
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const instant=z.iso.datetime({precision:3});
const identity={symbolId:z.number().int().min(920001).max(920006),ticker:z.string().regex(/^IN0[1-6]$/)};
const common={universe:z.literal(SESSION_SCOPE),session:z.literal(SESSION_DAY),displayZone:z.enum(sessionZones),
  interval,window:z.number().int(),condition:ChartConditionSchema.optional(),minScore:z.number().int().min(0).max(100).optional()};
const where={mode:z.literal('demo'),source:z.literal('DETERMINISTIC_DEMO_V1')};
const count=z.number().int().min(0).max(6);
const barCount=z.number().int().min(0).max(75);
const settings=z.strictObject(common);
export const filtersValid=(s:Pick<z.infer<typeof settings>,'condition'|'minScore'|'interval'|'window'>)=>sessionWindows(s.interval).includes(s.window)&&Boolean(s.condition)===(s.minScore!==undefined)&&
  (s.condition?.indicator!=='RSI'||round(s.condition.threshold,4)===s.condition.threshold);
export const SessionQuery=z.strictObject({...common,asOf:z.string(),asKnownAt:z.string(),
  trace:z.array(point).min(16).max(128).refine(v=>{
    const line=resample(v);
    return Math.max(...v)-Math.min(...v)>=MIN_USER_RANGE&&Math.max(...line)-Math.min(...line)>=MIN_USER_RANGE;
  })})
  .refine(q=>filtersValid(q)&&priceTimes.some(p=>stamp(p,q.displayZone)===q.asOf&&knownTimes(p).some(k=>stamp(k,q.displayZone)===q.asKnownAt)));
export type SessionRequest=z.infer<typeof SessionQuery>;
const member=z.strictObject({...identity,reason:z.enum(['pre-open','no-complete-bar','stale','gap','insufficient-history','fresh']),
  sourceThrough:instant.nullable(),through:instant.nullable(),missingEnds:z.array(instant).max(75),historyBars:barCount,historyChecksum:digest,checksum:digest});
const hit=z.strictObject({...identity,score:z.number().min(0).max(100),start:instant,through:instant,bars:barCount,
  provenance:z.strictObject({...where,checksum:digest}),
  ruleEvidence:z.strictObject({value:z.number().finite(),close:z.number().positive(),historyBars:barCount,checksum:digest}).optional()});
const base={...common,...where,method:z.literal(SESSION_METHOD),sourceInterval:z.literal('5m'),timezone:z.literal('Asia/Kolkata'),
  asOf:instant,asKnownAt:instant,open:instant,close:instant,sessionState:z.enum(['pre-open','open','closed']),
  expectedThrough:instant.nullable(),expectedBars:barCount,status:z.enum(['complete','partial','unavailable']),
  coverage:z.strictObject({requested:z.literal(6),evaluated:count,unavailable:count,qualified:count,conditionMiss:count,belowScore:count}),
  members:z.array(member).length(6)};
const receipt=z.strictObject({...base,matches:z.array(hit).max(6)});
type Receipt=z.infer<typeof receipt>;
const full=z.strictObject({...base,trace:points,matches:z.array(hit.extend({trace:points})).max(6)});
export type SessionReport=z.infer<typeof full>;

// Independently reconcile shape cadence, omitted slots and the two clocks.
// A terminal hole is stale. Interior holes invalidate even non-output 5m
// constituents and holes outside the trailing shape window.
function consistent(r:Receipt){
  if(!filtersValid(r)||!priceTimes.some(p=>utc(stamp(p,'UTC'))===r.asOf&&knownTimes(p).some(k=>utc(stamp(k,'UTC'))===r.asKnownAt)))return false;
  const open=Date.parse(stamp('09:15:00','UTC')),close=Date.parse(stamp('15:30:00','UTC')),price=Date.parse(r.asOf);
  const stride=r.interval==='5m'?1:3,step=300000;
  const n=Math.floor(Math.max(0,Math.min(price,close)-open)/(step*stride));
  const ends=Array.from({length:n*stride},(_,i)=>utc(open+(i+1)*step));
  if(r.open!==utc(open)||r.close!==utc(close)||r.expectedBars!==n||r.expectedThrough!==(ends.at(-1)??null)||
     r.sessionState!==(price<open?'pre-open':price>=close?'closed':'open'))return false;
  for(const [i,m] of r.members.entries()){
    if(m.symbolId!==920001+i||m.ticker!=='IN0'+(i+1)||
       m.missingEnds.some((t,j)=>!ends.includes(t)||j>0&&t<=m.missingEnds[j-1]))return false;
    const latest=ends.filter(e=>!m.missingEnds.includes(e)).at(-1)??null;
    const complete=n>0&&!m.missingEnds.length;
    const reason=price<open?'pre-open':!n?'no-complete-bar':latest!==r.expectedThrough?'stale':
      !complete?'gap':n<historyNeeded(r.window,r.condition)?'insufficient-history':'fresh';
    if(m.reason!==reason||m.sourceThrough!==latest||m.historyBars!==(complete?n:0)||m.through!==(complete?r.expectedThrough:null))return false;
  }
  return validSessionHits(r,920001,ends[(n-r.window+1)*stride-1]);
}

// Scope, expected slots and IDs are validated separately by each calendar.
type HitCheck=Pick<Receipt,'matches'|'coverage'|'window'|'expectedThrough'|'expectedBars'|'condition'|'minScore'|'status'>&{
  members:{symbolId:number;ticker:string;reason:string;historyChecksum:string}[];
};
export function validSessionHits(r:HitCheck,first:number,start:string|undefined){
  const c=r.coverage,n=r.expectedBars;
  if(c.evaluated!==r.members.filter(m=>m.reason==='fresh').length||c.evaluated+c.unavailable!==6||
    c.qualified!==r.matches.length||c.evaluated!==c.qualified+c.conditionMiss+c.belowScore||
    !r.condition&&c.qualified!==c.evaluated||r.status!==(c.evaluated===0?'unavailable':c.unavailable?'partial':'complete')||
    new Set(r.matches.map(m=>m.symbolId)).size!==r.matches.length)return false;
  return r.matches.every((h,i)=>{
    const m=r.members[h.symbolId-first],e=h.ruleEvidence;
    if(!m||m.reason!=='fresh'||m.ticker!==h.ticker||h.bars!==r.window||h.through!==r.expectedThrough||
       h.start!==start||h.score<Number(r.minScore??0)||round(h.score,1)!==h.score||
       i>0&&h.score>r.matches[i-1].score)return false;
    if(!r.condition)return !e;
    if(!e||e.checksum!==m.historyChecksum||e.historyBars!==n)return false;
    const rule=r.condition;
    if(rule.indicator==='RSI'?e.value<0||e.value>100:e.value<=0)return false;
    const [a,b]=rule.indicator==='RSI'?[e.value,rule.threshold]:[e.close,e.value];
    return rule.direction==='above'?a>b:a<b;
  });
}
export const SessionReceipt=receipt.refine(consistent);
// Queries and candidate traces are transmitted to six decimal places and
// scores to one. Check presentation within that rounding envelope.
const normalized=(v:number[])=>Math.min(...v)===0&&Math.max(...v)===1;
export const validSessionShapes=(r:Pick<SessionReport,'trace'|'matches'>)=>normalized(r.trace)&&r.matches.every(h=>
  normalized(h.trace)&&Math.abs(compare(r.trace,h.trace).score-h.score)<=0.052);
export const SessionResponse=full.refine(consistent).refine(validSessionShapes);
export function sessionResult(raw:unknown,query:SessionRequest){
  const r=SessionResponse.parse(raw);
  checkSessionEcho(r,SessionQuery.parse(query));
  return r;
}
type QueryEcho=Omit<SessionRequest,'session'|'universe'>&{session:string;universe:string};
export function checkSessionEcho(r:QueryEcho&Pick<SessionReport,'matches'>,q:QueryEcho){
  if(r.universe!==q.universe||r.session!==q.session||r.asOf!==utc(q.asOf)||r.asKnownAt!==utc(q.asKnownAt)||q.interval!==r.interval||q.window!==r.window||
    q.displayZone!==r.displayZone||q.minScore!==r.minScore||JSON.stringify(q.condition)!==JSON.stringify(r.condition)||
    finalTrace(minmax(resample(q.trace))!).some((v,i)=>v!==r.trace[i])||
    r.matches.some(h=>Math.abs(compare(minmax(resample(q.trace))!,h.trace).score-h.score)>0.051))throw new Error('Unexpected session');
}
export function sessionReceipt({trace:_,matches,...rest}:SessionReport){
  return SessionReceipt.parse({...rest,matches:matches.map(({trace:__,...row})=>row)});
}
export function sessionLines(a:Receipt){
  const time=(iso:string|null)=>iso?clock(iso,a.displayZone):'none';
  return [
    a.session+' · price cutoff '+time(a.asOf)+' · known through '+time(a.asKnownAt)+' · '+a.displayZone,
    'Regular session '+time(a.open)+' to '+time(a.close)+' · '+a.sessionState+' · '+a.expectedBars+' completed '+a.interval+' bars · expected through '+time(a.expectedThrough),
    ...(a.condition?[conditionLabel(a.condition)+' · shape ≥ '+a.minScore+'/100 · '+a.coverage.qualified+' qualified']:[]),
    ...a.matches.map(h=>h.ticker+' · '+h.score.toFixed(1)+'/100 · '+time(h.start)+' to '+time(h.through)+' · window '+h.provenance.checksum.slice(0,12)),
    ...a.members.map(m=>m.ticker+' · ID '+m.symbolId+' · '+m.reason+' · last 5m '+time(m.sourceThrough)+
      (m.missingEnds.length?' · missing '+m.missingEnds.length+' from '+time(m.missingEnds[0]):'')+' · receipt '+m.checksum.slice(0,12)),
  ];
}

// Read-only schema fragments for a second, strictly separated fixture.
// Its dates, IDs, maximum history and schedule are not allowed by SessionQuery.
export const sessionFields={common,where,member,hit,base,instant,points,queryTrace:SessionQuery.shape.trace};
