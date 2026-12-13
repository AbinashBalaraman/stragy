import {z} from 'zod';
import {conditionLabel} from './chartConditions';
import {
  sessionFields,checkSessionEcho,validSessionShapes,validSessionHits,filtersValid,historyNeeded,clock,
  type SessionZone,
} from './chartSession';

export const CALENDAR_SCOPE='CALENDAR_DEMO';
export const CALENDAR_METHOD='generated-calendar-chart-v1';
export const calendarDays=['2026-08-06','2026-08-07','2026-08-10'] as const;
export const calendarLabels=['Closed','Short session','Regular session'];
export const calendarCutoff=(date:string)=>date===calendarDays[1]?'10:55:00':'15:30:00';
const publications=[
  '2026-08-06T15:30:00',
  '2026-08-07T10:55:00','2026-08-07T10:56:00','2026-08-07T11:00:00',
  '2026-08-10T15:30:00','2026-08-10T15:31:00','2026-08-10T15:35:00','2026-08-10T15:41:00',
];
export const calendarKnown=(date:string)=>publications.filter(t=>t>=date+'T'+calendarCutoff(date));
const iso=(ms:number|string)=>new Date(ms).toISOString();
export const calendarStamp=(local:string,zone:SessionZone)=>zone==='UTC'?iso(local+'+05:30').replace('.000Z','Z'):local+'+05:30';
// All displayed instants are between 09:15 and 15:41 Kolkata on these
// specific dates; their UTC date is the same as their exchange-local date.
export const calendarTime=(t:string,zone:SessionZone)=>t.slice(0,10)+' '+clock(t,zone);

const {common,where,member,hit,base,instant,points,queryTrace}=sessionFields;
const input={...common,session:z.enum(calendarDays),universe:z.literal(CALENDAR_SCOPE)};
export const CalendarQuery=z.strictObject({...input,asOf:z.string(),asKnownAt:z.string(),trace:queryTrace})
  .refine(q=>filtersValid(q)&&q.asOf===calendarStamp(q.session+'T'+calendarCutoff(q.session),q.displayZone)&&
    calendarKnown(q.session).some(t=>calendarStamp(t,q.displayZone)===q.asKnownAt));
export type CalendarRequest=z.infer<typeof CalendarQuery>;
const bars=z.number().int().min(0).max(170);
const identity={symbolId:z.number().int().min(930001).max(930006),ticker:z.string().regex(/^CA0[1-6]$/)};
const day=z.strictObject({date:z.iso.date(),kind:z.enum(['regular','short','closed']),open:instant.nullable(),close:instant.nullable(),
  expectedThrough:instant.nullable(),expectedBars:bars,discardedSourceBars:z.number().int().min(0).max(2)});
const row=member.extend({...identity,historyBars:bars,missingEnds:z.array(instant).max(170),
  reason:z.enum(['closed-session','no-complete-bar','gap','stale','insufficient-history','fresh'])});
const match=hit.extend({...identity,ruleEvidence:hit.shape.ruleEvidence.unwrap().extend({historyBars:bars}).optional()});
const evidence={...input,...where,timezone:base.timezone,sourceInterval:base.sourceInterval,asOf:instant,asKnownAt:instant,
  method:z.literal(CALENDAR_METHOD),status:base.status,expectedThrough:instant.nullable(),expectedBars:bars,
  schedule:z.array(day).min(2).max(6),members:z.array(row).length(6),coverage:base.coverage};
const receipt=z.strictObject({...evidence,matches:z.array(match).max(6)});
type Receipt=z.infer<typeof receipt>;
const full=z.strictObject({...evidence,trace:points,matches:z.array(match.extend({trace:points})).max(6)});
export type CalendarReport=z.infer<typeof full>;

// Independently rebuild the small declared schedule. Do not borrow a regular
// calendar, round across a closure, or trust a count alone.
function consistent(r:Receipt){
  if(!filtersValid(r)||r.asOf!==iso(r.session+'T'+calendarCutoff(r.session)+'+05:30')||
    !calendarKnown(r.session).some(t=>r.asKnownAt===iso(t+'+05:30')))return false;
  const dates=['2026-08-05','2026-08-06','2026-08-07','2026-08-08','2026-08-09','2026-08-10'].filter(d=>d<=r.session);
  if(r.schedule.length!==dates.length)return false;
  const stride=r.interval==='5m'?1:3;
  const ends:string[]=[],output:string[]=[];
  for(const [i,date] of dates.entries()){
    const s=r.schedule[i];
    const kind=i===0||i===5?'regular':i===2?'short':'closed';
    const total=kind==='regular'?75:kind==='short'?20:0;
    const n=Math.floor(total/stride);
    const open=Date.parse(date+'T09:15:00+05:30');
    const end=(j:number)=>iso(open+j*300000);
    if(s.date!==date||s.kind!==kind||s.open!==(total?end(0):null)||s.close!==(total?end(total):null)||
      s.expectedThrough!==(n?end(n*stride):null)||s.expectedBars!==n||s.discardedSourceBars!==total%stride)return false;
    for(let j=1;j<=n*stride;j++){
      ends.push(end(j));
      if(j%stride===0)output.push(end(j));
    }
  }
  const last=r.schedule.at(-1)!,closed=last.kind==='closed';
  if(last.expectedThrough!==r.expectedThrough||output.length!==r.expectedBars)return false;
  for(const [i,m] of r.members.entries()){
    if(m.symbolId!==930001+i||m.ticker!=='CA0'+(i+1)||
      m.missingEnds.some((t,j)=>!ends.includes(t)||j>0&&t<=m.missingEnds[j-1]))return false;
    if(closed&&m.missingEnds.length)return false;
    const latest=closed?null:ends.filter(t=>!m.missingEnds.includes(t)).at(-1)??null;
    const complete=!closed&&m.missingEnds.length===0;
    const reason=closed?'closed-session':latest!==r.expectedThrough?'stale':!complete?'gap':
      output.length<historyNeeded(r.window,r.condition)?'insufficient-history':'fresh';
    if(m.reason!==reason||m.sourceThrough!==latest||m.through!==(complete?r.expectedThrough:null)||
      m.historyBars!==(complete?output.length:0))return false;
  }
  return validSessionHits(r,930001,output.at(-r.window));
}
export const CalendarReceipt=receipt.refine(consistent);
export const CalendarResponse=full.refine(consistent).refine(validSessionShapes);
export function calendarResult(raw:unknown,query:CalendarRequest){
  const r=CalendarResponse.parse(raw);
  checkSessionEcho(r,CalendarQuery.parse(query));
  return r;
}
export function calendarReceipt({trace:_,matches,...rest}:CalendarReport){
  return CalendarReceipt.parse({...rest,matches:matches.map(({trace:__,...row})=>row)});
}
export function scheduleLines(a:Receipt){
  const time=(t:string)=>clock(t,a.displayZone);
  return a.schedule.map(s=>s.date+' · '+s.kind+(s.open&&s.close&&s.expectedThrough?
    ' · '+time(s.open)+' to '+time(s.close)+' · '+s.expectedBars+' × '+a.interval+' through '+time(s.expectedThrough)+
    (s.discardedSourceBars?' · '+s.discardedSourceBars+' tail 5m bars excluded':''):' · no bars expected'));
}
export function calendarLines(a:Receipt){
  const time=(t:string)=>calendarTime(t,a.displayZone);
  const today=a.schedule.at(-1)!;
  return [
    'Price cutoff '+time(a.asOf)+' · known through '+time(a.asKnownAt)+' · '+a.displayZone,
    today.kind==='closed'?'Closed session. No comparison or carry from an earlier date.':
      a.expectedBars+' completed '+a.interval+' bars · '+(a.expectedBars-today.expectedBars)+' prior + '+today.expectedBars+
      ' today · expected through '+time(a.expectedThrough!),
    ...scheduleLines(a),
    ...(a.condition?[conditionLabel(a.condition)+' · shape ≥ '+a.minScore+'/100 · '+a.coverage.qualified+' qualified']:[]),
    ...a.matches.map(h=>h.ticker+' · '+h.score.toFixed(1)+'/100 · '+time(h.start)+' to '+time(h.through)+' · window '+h.provenance.checksum.slice(0,12)+
      (h.ruleEvidence?' · study '+h.ruleEvidence.value.toFixed(4)+' over '+h.ruleEvidence.historyBars+' closes':'')),
    ...a.members.map(m=>m.ticker+' · ID '+m.symbolId+' · '+m.reason+' · last 5m '+(m.sourceThrough?time(m.sourceThrough):'none')+
      (m.missingEnds.length?' · missing '+m.missingEnds.length+' from '+time(m.missingEnds[0]):'')+' · receipt '+m.checksum.slice(0,12)),
  ];
}
