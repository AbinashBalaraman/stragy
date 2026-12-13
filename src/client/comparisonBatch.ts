import type { BacktestResponse, StrategyAST } from '../shared/strategy/types';
import { STRATEGY_TEMPLATES } from '../shared/strategy/templates';
import { compareCompatibility, comparisonContext, consolidateComparisonRuns } from './comparisonCompatibility';
import { snapshotStrategy } from './workspace';

export type ComparisonBatch = 'stoploss'|'trailing'|'templates'|'rerun';
export const batchTitles = {
  stoploss: 'Stop-loss sweep', trailing: 'Trailing-stop sweep',
  templates: 'First four templates', rerun: 'Rerun the comparison',
} as const;

type Candidate = {strategy:StrategyAST; sourceId:string; seed:number};
export type BatchPlan = {
  ok:true; kind:ComparisonBatch; candidates:Candidate[]; signature:string;
  baseline:BacktestResponse; options:{start:string;end:string;asOf:string;initialCapital:number;requireDemo:true};
};
const reject = (message:string) => ({ok:false as const,message:message+' No jobs were started.'});
const object = (x:unknown):Record<string,unknown> => x && typeof x==='object' && !Array.isArray(x) ? x as Record<string,unknown> : {};
export const observedBaseline = (run:BacktestResponse) => object(run.provenance).mode==='real' &&
  object(run.provenance).source!=='DETERMINISTIC_DEMO_V1' && !comparisonContext(run).missing.length;
const generatedBaseline = (run:BacktestResponse) => object(run.provenance).mode==='demo';

function verifiedWindow(run:BacktestResponse){
  const provenance=object(run.provenance), window=object(provenance.evaluationRange);
  const manifest=object(run.manifest), seed=manifest.seed;
  const start=run.bars[0]?.date,end=run.bars.at(-1)?.date;
  if(!run.backtestId || !start || !end || !generatedBaseline(run) || provenance.source!=='DETERMINISTIC_DEMO_V1' ||
    provenance.symbolId!==run.symbol.id || typeof provenance.checksum!=='string' || !/^[0-9a-f]{64}$/.test(provenance.checksum) ||
    provenance.asOf!==end || window.start!==start || window.end!==end || run.equityCurve[0]?.date!==start ||
    run.equityCurve.at(-1)?.date!==end || run.equityCurve.length!==run.bars.length ||
    run.bars.some((b,i)=>b.date!==run.equityCurve[i]?.date || b.timestamp!==run.equityCurve[i]?.timestamp ||
      i>0 && b.date<=run.bars[i-1].date) || comparisonContext(run).missing.length ||
    typeof seed!=='number'|| !Number.isInteger(seed)||seed<0||seed>0xffffffff) return;
  return {start,end,seed,checksum:provenance.checksum};
}

/** Read-only. Never accept variants, scope, IDs or authority from a model. */
export function planGeneratedBatch(kind:ComparisonBatch, baseline:BacktestResponse, comparisons:readonly BacktestResponse[]):BatchPlan|ReturnType<typeof reject>{
  try {
    const window=verifiedWindow(baseline);
    if(!window || !Object.hasOwn(batchTitles,kind)) return reject('Use a verified, completed generated backtest as the baseline.');
    const {start,end,seed}=window;
    const options={start,end,asOf:end,initialCapital:baseline.metrics.initialCapital,requireDemo:true as const};
    const runs=consolidateComparisonRuns(baseline,[...comparisons]);
    if(comparisons.some((r,i)=>!r?.backtestId || !r.strategy || comparisons.findIndex(x=>x.backtestId===r.backtestId)!==i ||
      r.backtestId===baseline.backtestId && r!==baseline)) return reject('A comparison run ID is ambiguous.');
    const base=snapshotStrategy(baseline.strategy);
    let candidates:Candidate[];
    if(kind==='rerun'){
      if(runs.length<2 || runs.length>4) return reject('Rerun requires two to four loaded runs. I cannot select a subset for you.');
      candidates=[];
      for(const r of runs){
        const proof=verifiedWindow(r);
        if(!proof || !compareCompatibility(baseline,r).compatible) return reject('Use only compatible generated runs. No row was silently excluded.');
        candidates.push({sourceId:r.backtestId,seed:proof.seed,strategy:snapshotStrategy(r.strategy)});
      }
    } else if(kind==='templates'){
      candidates=STRATEGY_TEMPLATES.slice(0,4).map(t=>({sourceId:t.id,seed,strategy:snapshotStrategy(t.strategy,base.universe.symbolId)}));
    } else {
      const field=kind==='stoploss'?'stopLoss':'trailingStop';
      const stop=base.risk[field];
      if(!stop) return reject('There is no existing '+(field==='stopLoss'?'stop loss':'trailing stop')+' to vary. No control was invented.');
      candidates=[0.8,1,1.2].map(scale=>({
        sourceId:baseline.backtestId,seed,
        strategy:snapshotStrategy({...base,name:base.name+(field==='stopLoss'?' SL x':' Trail x')+scale,
          risk:{...base.risk,[field]:{...stop,value:stop.value*scale}}}),
      }));
    }
    if(runs.length+candidates.length>12) return reject('This batch would displace a loaded comparison. Make room in the matrix first.');
    // Capture the immutable inputs, not display order, ranking or UI preferences.
    const signature=JSON.stringify([kind,options,candidates,window,runs.map(r=>[r.backtestId,r.strategy,object(r.provenance).checksum])]);
    return {ok:true,kind,candidates,signature,baseline,options};
  }catch{return reject('The generated comparison or a proposed variation failed validation.');}
}

/** The transport validates exact submitted strategy identity. Here verify
 * the generated source, evaluation window, seed and same price snapshot. */
export function verifiedBatchResult(plan:BatchPlan, index:number, result:BacktestResponse){
  const proof=verifiedWindow(result), expected=plan.candidates[index], original=plan.baseline;
  // A template can intentionally change execution and costs, but never
  // prices, instrument, currency, or the basis and boundaries of a run.
  const before=comparisonContext(original).values, after=comparisonContext(result).values;
  const sameBasis=['symbol','dataset','data assumptions','window','timeframe','currency','initial capital','engine']
    .every(k=>before[k]!==undefined && after[k]===before[k]);
  const unchangedPrices=result.bars.length===original.bars.length && result.bars.every((b,i)=>{
    const a=original.bars[i];
    return a.date===b.date && a.timestamp===b.timestamp && a.open===b.open && a.high===b.high &&
      a.low===b.low && a.close===b.close && a.volume===b.volume;
  });
  return !!(proof && expected && sameBasis && unchangedPrices && proof.checksum===object(original.provenance).checksum && proof.seed===expected.seed &&
    proof.start===plan.options.start && proof.end===plan.options.end && result.symbol.id===original.symbol.id &&
    result.metrics.initialCapital===plan.options.initialCapital &&
    (plan.kind==='templates' || compareCompatibility(original,result).compatible));
}
