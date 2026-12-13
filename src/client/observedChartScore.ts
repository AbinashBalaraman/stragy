import {z} from 'zod';
import {BacktestResponseSchema} from '../shared/contracts/research';
import {getSymbolById} from '../shared/data/symbols';
import {compare,finalTrace,minmax,resample,round,MIN_USER_RANGE,MIN_RELATIVE_CLOSE_RANGE} from '../shared/chartScore';
import type {BacktestResponse} from '../shared/strategy/types';

const day=z.iso.date();
const range=z.object({start:day,end:day});
const metadata=z.object({
  mode:z.literal('real'), source:z.enum(['ANGEL_SMARTAPI','FYERS_API','YAHOO_PUBLIC_CHART']),
  calendarVersion:z.literal('provider-observed-sessions'), symbolId:z.number().int().positive(),
  adjustment:z.string().trim().min(1), asOf:day, checksum:z.string().regex(/^[a-f0-9]{64}$/),
  actualRange:range, evaluationRange:range, warmupBars:z.number().int().nonnegative(),
});
const identity=z.object({schemaVersion:z.literal(2),data:metadata});
const unknown='Run data could not be verified. Use completed observed runs with matching source, instrument and session dates.';
interface Snapshot {
  id:string; ticker:string; exchange:string; source:string;
  bars:BacktestResponse['bars'];
}
export type LoadedCharts={ok:true; rows:Snapshot[]}|{ok:false; reason:string};

// Checks consistency of an already accepted result. A snapshot checksum can
// include pre-start warmup bars not returned to the browser: it identifies the
// dataset, not a signature on the evaluated slice or an independent data audit.
export function inspectObservedCharts(runs:readonly BacktestResponse[]):LoadedCharts {
  if (!runs.length) return {ok:false,reason:'Complete an observed backtest first. No prices are fetched here.'};
  if (runs.length>2) return {ok:false,reason:'Choose one or two completed observed runs.'};
  const rows:Snapshot[]=[];
  try {
    for (const input of runs) {
      const run=BacktestResponseSchema.parse(input);
      const info=metadata.parse(run.provenance);
      const manifest=identity.parse(run.manifest);
      const {symbol,bars,strategy,equityCurve}=run;
      const catalog=getSymbolById(symbol.id);
      if (JSON.stringify(info)!==JSON.stringify(manifest.data) || info.symbolId!==symbol.id ||
          catalog.ticker!==symbol.ticker || catalog.exchange!==symbol.exchange ||
          strategy.universe.timeframe!=='1D' || (strategy.universe.ticker && strategy.universe.ticker!==symbol.ticker) ||
          info.evaluationRange.start!==bars[0].date || info.evaluationRange.end!==bars.at(-1)!.date ||
          info.asOf!==info.evaluationRange.end || info.actualRange.end!==info.asOf ||
          (info.warmupBars ? info.actualRange.start>=bars[0].date : info.actualRange.start!==bars[0].date) ||
          rows.some(previous=>previous.id===run.backtestId)) return {ok:false,reason:unknown};
      for (const [i,b] of bars.entries()) {
        if (!day.safeParse(b.date).success || new Date(b.timestamp+19800000).toISOString().slice(0,10)!==b.date || (i && (b.date<=bars[i-1].date || b.timestamp<=bars[i-1].timestamp)) ||
            b.low>Math.min(b.open,b.close) || b.high<Math.max(b.open,b.close) ||
            b.date!==equityCurve[i].date || b.timestamp!==equityCurve[i].timestamp) return {ok:false,reason:unknown};
      }
      rows.push({id:run.backtestId,ticker:symbol.ticker,exchange:symbol.exchange,source:info.source,bars});
    }
  } catch {return {ok:false,reason:unknown};}
  return {ok:true,rows};
}

export function compareObservedCharts(loaded:LoadedCharts, shape:number[], sessions:number) {
  if(!loaded.ok)return {error:loaded.reason};
  if(![20,40,60,120].includes(sessions) || shape.length!==48 || shape.some(x=>!Number.isFinite(x)||x<0||x>1)
    || Math.max(...shape)-Math.min(...shape)<MIN_USER_RANGE) return {error:'Choose a clear trace and a supported daily window.'};
  const query=minmax(resample(shape));
  if(!query)return {error:'Choose a trace with enough movement.'};
  const rows:Array<Omit<Snapshot,"bars"> & {start:string;through:string;score:number;trace:number[]}>=[];
  for(const row of loaded.rows){
    const bars=row.bars.slice(-sessions);
    if(bars.length!==sessions)return {error:row.ticker+' has only '+bars.length+' evaluated sessions. Select a shorter window or a longer run.'};
    const values=bars.map(bar=>bar.close);
    const max=Math.max(...values);
    const candidate=minmax(resample(values));
    if(!candidate || (max-Math.min(...values))/max<MIN_RELATIVE_CLOSE_RANGE)return {error:row.ticker+' has too little movement to compare in this window.'};
    rows.push({id:row.id,ticker:row.ticker,exchange:row.exchange,source:row.source,
      start:bars[0].date,through:bars.at(-1)!.date,score:round(compare(query,candidate).score,1),trace:finalTrace(candidate)});
  }
  return {query:finalTrace(query),rows};
}
