import {createHash} from 'node:crypto';
import {EventEvidence,EVENT_METHOD,EventQuery,type EventReport} from '../../shared/chartEvents';
import {evaluateChartCondition} from '../../shared/chartConditions';
import {compare,finalTrace,minmax,resample,round,MIN_RELATIVE_CLOSE_RANGE} from '../../shared/chartScore';
import {demoEventUniverse} from './datedUniverse';
import {demoEventPrices} from './datedPrices';

const hash=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

// This six-member exercise keeps dated price settings explicit; it must never
// masquerade as the fixed, unadjusted 2,051-ID generation or observed history.
export function scanChartEvents(raw:unknown){
  const {basis,asOf,asKnownOn,interval,window,trace,condition,minScore}=EventQuery.parse(raw);
  const cohort=demoEventUniverse(asOf,asKnownOn);
  const query=minmax(resample(trace))!;
  const members:EventReport['members']=[];
  const matches:Array<ReturnType<typeof compare>&{
    symbolId:number;ticker:string;start:string;through:string;bars:number;trace:number[];
    ruleEvidence?:{value:number;close:number;historyBars:number;checksum:string};
    provenance:{mode:'demo';source:'DETERMINISTIC_DEMO_V1';checksum:string};
  }>=[];
  let conditionMiss=0,belowScore=0,evaluated=0;
  const mode='demo',source='DETERMINISTIC_DEMO_V1';
  for(const {symbolId,ticker} of cohort.members){
    const history=demoEventPrices(symbolId,asOf,asKnownOn,basis);
    if(history.symbolId!==symbolId||history.asOf!==asOf||history.asKnownOn!==asKnownOn||history.basis!==basis||
      history.interval!==interval||history.mode!==mode||history.source!==source)throw new Error('Mismatched history scope');
    const {status,historyChecksum,checksum}=history;
    const startTicker=cohort.tickerOn(symbolId,history.historyStart);
    members.push({symbolId,ticker,startTicker,status,historyChecksum,checksum,missingDates:[...history.missingDates],
      actions:history.actions.map(a=>({
        eventId:a.eventId,kind:a.kind,knownAt:a.knownAt,exDate:a.exDate,factor:a.factor,
        ...(a.kind==='cash'?{cash:a.cash,priorDate:a.priorDate,priorClose:a.priorClose,priorKnownAt:a.priorKnownAt}
          :{oldShares:a.oldShares,newShares:a.newShares}),
      })),delayedPrices:history.delayedPrices.map(({date,knownAt})=>({date,knownAt}))});
    if(status==='unavailable')continue;
    const all=history.bars;
    if(all.length!==320||all.at(-1)?.date!==asOf||historyChecksum!==hash(all))throw new Error('Invalid history');
    // Validate the complete identity lineage. No ticker-keyed data lookup.
    for(const b of all)cohort.tickerOn(symbolId,b.date);
    const bars=all.slice(-window);
    const closes=bars.map(r=>r.close);
    const candidate=minmax(resample(closes)),high=Math.max(...closes);
    if(!candidate||(high-Math.min(...closes))/high<MIN_RELATIVE_CLOSE_RANGE)throw new Error('Unreadable generated series');
    const rule=condition?evaluateChartCondition(condition,all.map(r=>r.close)):undefined;
    if(rule&&rule.status!=='match'&&rule.status!=='miss')throw new Error('Invalid generated history for this rule');
    evaluated++;
    if(rule?.status==='miss'){conditionMiss++;continue;}
    const metrics=compare(query,candidate);
    if(minScore!==undefined&&round(metrics.score,1)<minScore){belowScore++;continue;}
    matches.push({symbolId,ticker,...metrics,start:bars[0].date,through:asOf,bars:window,trace:finalTrace(candidate),
      ...(rule?.status==='match'?{ruleEvidence:{value:rule.value,close:rule.close,historyBars:rule.historyBars,checksum:historyChecksum}}:{}),
      provenance:{mode,source,checksum:hash(bars)}});
  }
  matches.sort((a,b)=>b.score-a.score||b.shapeCorrelation-a.shapeCorrelation||a.symbolId-b.symbolId);
  const {universe,expected:requested,version,knownAt,effectiveFrom,effectiveUntil,releaseChecksum,checksum:rosterChecksum}=cohort;
  const details={basis,asKnownOn,version,knownAt,effectiveFrom,effectiveUntil,releaseChecksum,rosterChecksum,members};
  const events=EventEvidence.parse({...details,checksum:hash([EVENT_METHOD,universe,asOf,interval,details])});
  const unavailable=requested-evaluated;
  return {
    mode,source,method:EVENT_METHOD,universe,interval,window,requestedAsOf:asOf,events,
    status:evaluated===0?'unavailable':unavailable?'partial':'complete',...(evaluated?{latestThrough:asOf}:{}),
    trace:finalTrace(query),...(condition?{condition,minScore}:{}),
    coverage:{requested,attempted:requested,evaluated,unavailable,skippedBudget:0,stale:0,
      ...(condition?{qualified:matches.length,conditionMiss,belowScore,filteredOut:conditionMiss+belowScore}:{})},
    matches:matches.map(m=>({...m,score:round(m.score,1),normalizedFit:round(m.normalizedFit,4),
      slopeCorrelation:round(m.slopeCorrelation,4),shapeCorrelation:round(m.shapeCorrelation,4)})),
    warnings:[
      'Six simulated members out of eight invented identities. No real exchange listings, live quotes or intraday data.',
      'Stable IDs span ticker changes. Only actions effective by the price date and known by the selected knowledge date can apply.',
      'Illustrative backward factors on dates before each event: old shares / new shares, or (prior close − cash) / prior close. Not an official index or return series.',
    ],
  };
}
