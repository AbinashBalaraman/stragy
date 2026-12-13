import {CalendarQuery,CalendarResponse,CALENDAR_METHOD,CALENDAR_SCOPE,type CalendarRequest,type CalendarReport} from '../../shared/chartCalendar';
import {demoCalendarSession} from './calendarSession';
import {createHash} from 'node:crypto';
import {SessionQuery,SessionResponse,SESSION_METHOD,historyNeeded,type SessionReport,type SessionRequest} from '../../shared/chartSession';
import {evaluateChartCondition} from '../../shared/chartConditions';
import {compare,finalTrace,minmax,resample,round,MIN_RELATIVE_CLOSE_RANGE} from '../../shared/chartScore';
import {demoIntradaySession} from './intradaySession';

const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');

export function scanChartSession(raw:unknown):SessionReport{
  return SessionResponse.parse(scan(SessionQuery.parse(raw)));
}
export function scanChartCalendar(raw:unknown):CalendarReport{
  return CalendarResponse.parse(scan(CalendarQuery.parse(raw)));
}
function scan(input:SessionRequest|CalendarRequest){
  const {asOf,asKnownAt,interval,window,trace,condition,minScore,displayZone,session,universe}=input;
  const calendar=universe===CALENDAR_SCOPE;
  const views=Array.from({length:6},(_,i)=>calendar?demoCalendarSession(930001+i,asOf,asKnownAt,interval):demoIntradaySession(920001+i,asOf,asKnownAt,interval));
  const {mode,source,sourceInterval,timezone,expectedBars,expectedThrough}=views[0];
  const first=views[0];
  const details='schedule' in first?{method:CALENDAR_METHOD,schedule:first.schedule}:
    {method:SESSION_METHOD,open:first.open,close:first.close,sessionState:first.sessionState};
  const query=minmax(resample(trace))!;
  const members:(SessionReport['members'][number]|CalendarReport['members'][number])[]=[];
  const candidates:{raw:number;corr:number;hit:SessionReport['matches'][number]}[]=[];
  let evaluated=0,conditionMiss=0,belowScore=0;
  for(const v of views){
    const {symbolId,sourceThrough,through,historyBars,historyChecksum,checksum}=v;
    if(v.asOf!==views[0].asOf||v.asKnownAt!==views[0].asKnownAt||v.expectedThrough!==expectedThrough||
      v.interval!==interval||v.historyChecksum!==hash(v.bars))throw new Error('Mismatched intraday history');
    if('schedule' in v&&(!('schedule' in first)||JSON.stringify(v.schedule)!==JSON.stringify(first.schedule)))throw new Error('Inconsistent calendar');
    const ticker=calendar?'CA0'+(symbolId-930000):'IN0'+(symbolId-920000);
    const reason=v.reason==='fresh'&&historyBars<historyNeeded(window,condition)?'insufficient-history':v.reason;
    members.push({symbolId,ticker,reason,sourceThrough,through,historyBars,historyChecksum,checksum,missingEnds:[...v.missingEnds]});
    if(reason!=='fresh')continue;
    const series=v.bars;
    if(!through||series.length!==expectedBars||series.at(-1)?.end!==through)throw new Error('Incomplete data');
    const bars=series.slice(-window);
    const closes=bars.map(b=>b.close);
    const high=Math.max(...closes),candidate=minmax(resample(closes));
    if(!candidate||(high-Math.min(...closes))/high<MIN_RELATIVE_CLOSE_RANGE)throw new Error('Indeterminate shape');
    const rule=condition?evaluateChartCondition(condition,series.map(b=>b.close)):undefined;
    evaluated++;
    if(rule?.status==='miss'){conditionMiss++;continue;}
    if(rule&&rule.status!=='match')throw new Error('Invalid study');
    const metrics=compare(query,candidate),score=round(metrics.score,1);
    if(minScore!==undefined&&score<minScore){belowScore++;continue;}
    candidates.push({raw:metrics.score,corr:metrics.shapeCorrelation,hit:{ticker,symbolId,score,start:bars[0].end,through,bars:window,trace:finalTrace(candidate),
      provenance:{mode,source,checksum:hash(bars)},
      ...(rule?.status==='match'?{ruleEvidence:{value:rule.value,close:rule.close,historyBars,checksum:historyChecksum}}:{})}});
  }
  const matches=candidates.sort((a,b)=>b.raw-a.raw||b.corr-a.corr||a.hit.symbolId-b.hit.symbolId).map(c=>c.hit);
  return {mode,source,...details,session,universe,interval,window,displayZone,
    timezone,sourceInterval,expectedBars,expectedThrough,asOf:views[0].asOf,asKnownAt:views[0].asKnownAt,
    status:!evaluated?'unavailable':evaluated===6?'complete':'partial',trace:finalTrace(query),...(condition?{condition,minScore}:{}),
    coverage:{requested:6,evaluated,unavailable:6-evaluated,qualified:matches.length,conditionMiss,belowScore},matches,members};
}
