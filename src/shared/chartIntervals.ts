/** These periods apply only to generated weekday-demo-v1 closes. Never infer
 * holidays, complete sessions or intraday prices for observed data from them. */
export const chartIntervals = ['1D','1W','1M'] as const;
export type ChartInterval = typeof chartIntervals[number];
export const chartPeriod = {'1D':'daily','1W':'weekly','1M':'monthly'} as const;
export const chartWindows = (interval: ChartInterval) => interval === '1M' ? [20] : [20,40,60,120];

const DAY = 86400000;
const iso = (millis:number) => new Date(millis).toISOString().slice(0,10);

/** Only the last *close* per complete period. Returns the original dated
 * sample, not a synthesized OHLCV candle. A gap invalidates a weekday fixture. */
export function completeDemoCloses<T extends {date:string}>(rows:readonly T[], interval:ChartInterval):readonly T[] {
  let expected:string|undefined;
  let whole=false;
  const output:T[]=[];
  for(const row of rows){
    const day=Date.parse(row.date+'T00:00:00Z');
    const weekday=new Date(day).getUTCDay();
    if(!Number.isFinite(day)||iso(day)!==row.date||weekday===0||weekday===6||(expected!==undefined&&row.date!==expected))
      throw new Error('Invalid weekday-demo-v1 history');
    expected=iso(day+(weekday===5?3:1)*DAY);
    if(interval==='1D'){output.push(row);continue;}
    const month=row.date.slice(0,7);
    if(interval==='1W'?weekday===1:iso(day-(weekday===1?3:1)*DAY).slice(0,7)!==month)whole=true;
    if(interval==='1W'?weekday===5:expected.slice(0,7)!==month){
      if(whole)output.push(row);
      whole=false;
    }
  }
  return output;
}

/** End date of the latest complete generated period. Generated fixtures are
 * Monday to Friday only; this is not an observed exchange calendar. */
export function lastCompletedDemoDay(asOf:string,interval:ChartInterval):string {
  let t=Date.parse(asOf+'T00:00:00Z');
  if(!Number.isFinite(t)||iso(t)!==asOf)throw new Error('Invalid generated date');
  for(let i=0;i<36;i++,t-=DAY){
    const weekday=new Date(t).getUTCDay();
    if(weekday===0||weekday===6)continue;
    if(interval==='1D'||interval==='1W'&&weekday===5||
        interval==='1M'&&iso(t+(weekday===5?3:1)*DAY).slice(0,7)!==iso(t).slice(0,7))return iso(t);
  }
  throw new Error('Incomplete generated calendar');
}
