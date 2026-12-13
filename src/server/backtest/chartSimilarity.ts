import {agreedFamily,type FamilyEvidence} from '../../shared/patternFamily';
import {ChartConditionSchema,evaluateChartCondition,type ChartCondition} from '../../shared/chartConditions';
import { lastCompletedDemoDay, chartIntervals, chartWindows, completeDemoCloses, type ChartInterval } from '../../shared/chartIntervals';
import { compare, finalTrace, minmax, resample, round, MIN_USER_RANGE, MIN_RELATIVE_CLOSE_RANGE } from '../../shared/chartScore';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { UNIVERSE_OPTIONS } from '../../shared/data/symbols';
import { CHART_50, chartMembers, type ChartBasket } from '../../shared/chartBaskets';
import { getMarketSeries, MarketDataError } from '../data/marketSeries';

const DEMO_SOURCE = 'DETERMINISTIC_DEMO_V1';
const SCORE_METHOD = 'generated-close-shape-v1';
const MAX_SYMBOLS = 200;
const MAX_MATCHES = 8;
const UNIVERSES: [ChartBasket,...ChartBasket[]] = [CHART_50,...UNIVERSE_OPTIONS.map(u=>u.id)];

export const ChartSimilarityInput = z.strictObject({
  trace:z.array(z.number().finite().min(0).max(1)).min(16).max(128),
  universe:z.enum(UNIVERSES),
  interval:z.enum(chartIntervals).default('1D'),
  window:z.union([z.literal(20),z.literal(40),z.literal(60),z.literal(120)]).default(60),
  asOf:z.iso.date().optional(),
  sameFamily:z.literal(true).optional(),
  condition:ChartConditionSchema.optional(),
  minScore:z.number().int().min(0).max(100).optional(),
  limit:z.number().int().min(1).max(MAX_MATCHES).default(MAX_MATCHES),
}).refine(r=>!r.sameFamily||!r.condition).refine(r=>Boolean(r.condition)===(r.minScore!==undefined),{message:'Confirm both the rule and shape minimum.'})
  .refine(r => chartWindows(r.interval).includes(r.window), {message:'Choose a supported window for the interval.'});
export type ChartSimilarityRequest = z.input<typeof ChartSimilarityInput>;

export class ChartSimilarityError extends Error {
  constructor(public code:'INVALID_CHART_TRACE'|'FLAT_CHART_TRACE', message:string) {
    super(message);
    this.name='ChartSimilarityError';
  }
}

export interface ChartSimilarityMatch {
  symbolId:number;
  ticker:string;
  name:string;
  exchange:'NSE'|'BSE';
  score:number;
  normalizedFit:number;
  shapeCorrelation:number;
  slopeCorrelation:number;
  start:string;
  through:string;
  bars:number;
  trace:number[];
  ruleEvidence?:{value:number;close:number;historyBars:number;checksum:string};
  provenance:{
    mode:'demo';
    source:typeof DEMO_SOURCE;
    calendar:string;
    adjustment:string;
    checksum:string;
  };
}

export interface ChartSimilarityResult {
  status:'complete'|'partial'|'unavailable';
  mode:'demo';
  source:typeof DEMO_SOURCE;
  method:typeof SCORE_METHOD;
  universe:ChartBasket;
  interval:ChartInterval;
  window:20|40|60|120;
  requestedAsOf?:string;
  family?:FamilyEvidence;
  condition?:ChartCondition;
  minScore?:number;
  earliestThrough?:string;
  latestThrough?:string;
  trace:number[];
  matches:ChartSimilarityMatch[];
  coverage:{
    requested:number;
    attempted:number;
    evaluated:number;
    unavailable:number;
    skippedBudget:number;
    stale:number;
    maxEvaluated:number;
    qualified?:number;filteredOut?:number;conditionMiss?:number;belowScore?:number;
    errors:{insufficientHistory:number; flatGeneratedSeries:number; invalidFixture:number};
  };
  warnings:string[];
}

/** Only bundled generated closes. No image import, I/O, hidden price fetch,
 * provider configuration, financial action, or predictions. Uses one fixed
 * trailing window per instrument, never a best historical-window search. */
export function scanGeneratedChartSimilarity(raw:unknown):ChartSimilarityResult {
  const parsed=ChartSimilarityInput.safeParse(raw);
  if(!parsed.success)throw new ChartSimilarityError('INVALID_CHART_TRACE','Provide 16–128 normalized finite numbers, a listed universe, and a supported chart interval and window.');
  const request=parsed.data;
  const trend=resample(request.trace);
  const query=minmax(trend);
  if(Math.max(...request.trace)-Math.min(...request.trace)<MIN_USER_RANGE || !query ||
      Math.max(...trend)-Math.min(...trend)<MIN_USER_RANGE)
    throw new ChartSimilarityError('FLAT_CHART_TRACE','The selected line is too flat after resampling. Choose a clearer chart trace.');
  // Keep indices out of equity scopes. Explicit index-only selection compares
  // benchmarks, not stocks. Stable instrument-ID order makes coverage exact
  // and reproducible when the requested universe exceeds the budget.
  const all=chartMembers(request.universe);
  if(request.universe===CHART_50 && all.length!==50)
    throw new ChartSimilarityError('INVALID_CHART_TRACE','The fixed 50-stock demo basket could not be verified. No other stocks were used.');
  const symbols=[...new Map(all.map(s=>[s.id,s])).values()].sort((a,b)=>a.id-b.id);
  const picked=symbols.slice(0,MAX_SYMBOLS);
  const counters={insufficientHistory:0,flatGeneratedSeries:0,invalidFixture:0};
  const matches:ChartSimilarityMatch[]=[];
  let conditionMiss=0,belowScore=0,evaluated=0;
  const {condition,minScore}=request;
  const family=request.sameFamily?agreedFamily(query):undefined;
  if(request.sameFamily&&!family)throw new ChartSimilarityError('INVALID_CHART_TRACE','The model and outline do not agree on one pattern.');
  let earliestThrough:string|undefined,latestThrough:string|undefined,stale=0;
  for (const symbol of picked) {
    try {
      const series=getMarketSeries(symbol.id,{mode:'demo',asOf:request.asOf});
      if(series.provenance.mode!=='demo'||series.provenance.source!==DEMO_SOURCE||series.provenance.symbolId!==symbol.id||
        series.provenance.calendarVersion!=='weekday-demo-v1'||series.bars.at(-1)?.date!==series.provenance.asOf){
        counters.invalidFixture++;continue;
      }
      const history=completeDemoCloses(series.bars,request.interval);
      const bars=history.slice(-request.window);
      if(bars.length!==request.window){counters.insufficientHistory++;continue;}
      const start=bars[0].date, through=bars.at(-1)!.date;
      if(through>series.provenance.asOf||(request.asOf && through>request.asOf)){
        counters.invalidFixture++;continue;
      }
      const closes=bars.map(row=>row.close);
      const max=Math.max(...closes),min=Math.min(...closes);
      if(!Number.isFinite(max)||min<=0){counters.invalidFixture++;continue;}
      const candidate=minmax(resample(closes));
      if(!candidate||(max-min)/max<MIN_RELATIVE_CLOSE_RANGE){counters.flatGeneratedSeries++;continue;}
      // A predicate is evaluated on the entire complete history at this
      // cutoff, not 48 normalized points or just the trailing shape window.
      // Do not replace an unavailable latest interval with an older signal.
      if(condition&&through!==lastCompletedDemoDay(request.asOf??series.provenance.asOf,request.interval)){
        counters.insufficientHistory++;continue;
      }
      const rule=condition?evaluateChartCondition(condition,history.map(row=>row.close)):undefined;
      if(rule&&rule.status!=='match'&&rule.status!=='miss'){
        if(rule.status==='insufficient-history')counters.insufficientHistory++;
        else counters.invalidFixture++;
        continue;
      }
      const score=compare(query,candidate);
      evaluated++;
      if(!earliestThrough||through<earliestThrough)earliestThrough=through;
      if(!latestThrough||through>latestThrough)latestThrough=through;
      if(!condition&&request.asOf && through<request.asOf)stale++;
      if(family&&agreedFamily(candidate)!==family)continue;
      if(rule?.status==='miss'){conditionMiss++;continue;}
      if(minScore!==undefined&&round(score.score,1)<minScore){belowScore++;continue;}
      matches.push({
        symbolId:symbol.id,ticker:symbol.ticker,name:symbol.name,exchange:symbol.exchange,
        ...(rule?.status==='match'?{ruleEvidence:{value:rule.value,close:rule.close,historyBars:rule.historyBars,
          checksum:createHash('sha256').update(JSON.stringify(history.map(({date,close})=>({date,close})))).digest('hex')}}:{}),
        ...score,start,through,bars:bars.length,trace:finalTrace(candidate),
        provenance:{mode:'demo',source:DEMO_SOURCE,calendar:series.provenance.calendarVersion,
          adjustment:series.provenance.adjustment,checksum:createHash('sha256').update(JSON.stringify(bars)).digest('hex')},
      });
    } catch(error) {
      if(error instanceof MarketDataError&&error.code==='OUT_OF_COVERAGE')counters.insufficientHistory++;
      else counters.invalidFixture++;
    }
  }
  const skippedBudget=symbols.length-picked.length;
  const unavailable=picked.length-evaluated;
  const warnings=[
    'Generated daily data only; not observed NSE/BSE prices or verified exchange membership.',
    'For each instrument only the last complete generated window at or before the cutoff is compared.',
    'Score is descriptive similarity (50% normalized fit, 30% positive level correlation, 20% positive signed slope alignment); not a probability or prediction.',
    'Price level and scale are discarded; rankings are not investment signals.',
  ];
  if(request.universe===CHART_50)warnings.push('Fixed 50-stock demo cohort. Not current or historical index membership. The roster reference postdates the generated prices.');
  if(request.interval!=='1D')warnings.push('Only the last weekday close in each complete '+(request.interval==='1W'?'Monday–Friday week':'calendar month')+' is compared. Partial periods are omitted. These are generated weekday samples, not an exchange calendar.');
  if(skippedBudget)warnings.push('Only the first 200 eligible bundled instruments in ID order were evaluated or checked. This is not a whole-universe ranking.');
  if(stale)warnings.push('Some compared series ended before the requested cutoff, including non-session dates.');
  if(unavailable)warnings.push('Ineligible or insufficient windows were not shortened or scored.');
  if(condition)warnings.push('One confirmed study on complete generated closes, followed by the minimum shape score. Other image labels are not filters.');
  if(!evaluated)warnings.push('No score was computed. This does not establish that no instrument matches the pattern.');
  matches.sort((a,b)=>b.score-a.score||b.shapeCorrelation-a.shapeCorrelation||a.symbolId-b.symbolId);
  return {
    ...(condition?{condition,minScore}:{}),
    ...(family?{family:{name:family,matching:matches.length,excluded:evaluated-matches.length}}:{}),
    status:!evaluated?'unavailable':skippedBudget||unavailable?'partial':'complete',
    mode:'demo',source:DEMO_SOURCE,method:SCORE_METHOD,universe:request.universe,window:request.window,interval:request.interval,
    ...(request.asOf?{requestedAsOf:request.asOf}:{}),earliestThrough,latestThrough,
    trace:finalTrace(query),
    coverage:{requested:symbols.length,attempted:picked.length,evaluated,
      ...(condition?{qualified:matches.length,filteredOut:conditionMiss+belowScore,conditionMiss,belowScore}:{}),unavailable,skippedBudget,stale,maxEvaluated:MAX_SYMBOLS,errors:counters},
    matches:matches.slice(0,request.limit).map(m=>({...m,score:round(m.score,1),normalizedFit:round(m.normalizedFit,4),
      shapeCorrelation:round(m.shapeCorrelation,4),slopeCorrelation:round(m.slopeCorrelation,4)})),
    warnings,
  };
}
