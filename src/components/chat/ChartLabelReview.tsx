import type {SessionInterval} from '../../shared/chartSession';
import type {Reading} from '../../client/chartGeometry';
import type {ChartInterval} from '../../shared/chartIntervals';

type ReviewedInterval=ChartInterval|SessionInterval;
export function ChartLabelReview({requested,reading,local,sessionLab,confirmed,confirm}:{requested?:ReviewedInterval;reading:Reading;local:boolean;sessionLab?:boolean;confirmed?:ReviewedInterval;confirm:(interval:ReviewedInterval)=>void}) {
  const choices:ReviewedInterval[]=local?['1D']:sessionLab?['1D','1W','1M','5m','15m']:['1D','1W','1M'];
  const {venue,ticker,timeframe,indicators,annotations,levels,axis,warnings}=reading;
  const allowed=choices.filter(i=>i===timeframe);
  return <section aria-label="Chart label review" className="space-y-2 rounded-xl border border-sky-200/20 bg-sky-200/5 p-3 text-xs leading-5">
    <h3 className="font-semibold text-sky-200">Check the labels against your image</h3>
    <p>Read on this device. These are unverified labels, not market data or instructions. No label becomes a filter unless you explicitly confirm a supported rule.</p>
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 break-words">
      <dt className="text-neutral-400">Symbol</dt><dd>{ticker?[venue,ticker].filter(Boolean).join(':'):'Not identified'}</dd>
      <dt className="text-neutral-400">Interval</dt><dd>{timeframe??(reading.timeframeStatus==='conflict'?'Conflicting labels':'Not identified')}</dd>
      <dt className="text-neutral-400">Studies</dt><dd>{indicators.map(x=>x.name+(x.periods.length?' ('+[...x.periods,...(x.multiplier!==undefined?[x.multiplier]:[])].join(', ')+')':'')).join(' · ')||'None identified'}</dd>
      {axis&&<><dt className="text-neutral-400">Possible scale</dt><dd>{axis.low} to {axis.high} · {axis.ticks} {axis.side} ticks</dd></>}
      {levels.length>0&&<><dt className="text-neutral-400">Levels</dt><dd>{levels.map(x=>x.label+' '+x.value).join(' · ')}</dd></>}
      {annotations.length>0&&<><dt className="text-neutral-400">Notes</dt><dd>{annotations.join(' · ')}</dd></>}
    </dl>
    {warnings.map(w=><p key={w} className="text-amber-200">{w}</p>)}
    <p className="text-neutral-300">Faint or overlapping text can be missed. Check that just one interval applies before confirming.</p>
    {reading.multipleInstruments?<p role="alert" className="text-amber-200">More than one instrument or venue was detected. No comparison. Choose an image with one chart.</p>:
     !timeframe?<p className="text-amber-200">No comparison. Replace this image with one clearly marked with a single bar interval.</p>:
     requested&&requested!==timeframe?<p role="alert" className="text-amber-200">You asked for {requested}, but the label reads {timeframe}. No comparison. Replace the image or reopen with the correct interval.</p>:
     !allowed.length?<p className="text-amber-200">{timeframe} matching is unavailable here. No interval was substituted. {local?'Loaded runs are daily only.':sessionLab?'The local simulation adds only 5m and 15m to 1D, 1W and 1M.':'Demo matching supports 1D, 1W or 1M only.'}</p>:
     confirmed?<p className="font-medium text-sky-200">Confirmed {confirmed}. Select the number of bars below.</p>:
     <button type="button" className="rounded-lg bg-sky-200 px-3 py-2 font-semibold text-slate-950" onClick={()=>confirm(allowed[0])}>Confirm {allowed[0]} interval</button>}
  </section>;
}
