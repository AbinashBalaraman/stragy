/** Shared deterministic shape math. No I/O or dependency on market data providers. */
const SAMPLE_POINTS = 48;
export const MIN_USER_RANGE = 0.015;
export const MIN_RELATIVE_CLOSE_RANGE = 0.0001;
const clamp = (value:number,low:number,high:number)=>Math.max(low,Math.min(high,value));
export const round = (value:number,digits:number)=>Number(value.toFixed(digits));
export const finalTrace = (values:number[])=>values.map(x=>round(x,6));

export function resample(values:readonly number[]):number[] {
  const end=values.length-1;
  return Array.from({length:SAMPLE_POINTS},(_,i)=>{
    const offset=i*end/(SAMPLE_POINTS-1);
    const index=Math.floor(offset);
    const weight=offset-index;
    return values[index]*(1-weight)+values[Math.min(index+1,end)]*weight;
  });
}

export function minmax(values:readonly number[]):number[]|undefined {
  const low=Math.min(...values), high=Math.max(...values);
  const range=high-low;
  if(!Number.isFinite(range)||range<1e-10)return undefined;
  return values.map(point=>clamp((point-low)/range,0,1));
}

function cosine(a:readonly number[],b:readonly number[]):number {
  let ab=0,aa=0,bb=0;
  for(let i=0;i<a.length;i++){ab+=a[i]*b[i];aa+=a[i]*a[i];bb+=b[i]*b[i];}
  if(aa<1e-12||bb<1e-12)return 0;
  return clamp(ab/Math.sqrt(aa*bb),-1,1);
}
const average = (points:readonly number[])=>points.reduce((sum,n)=>sum+n,0)/points.length;
const slopes = (points:readonly number[])=>points.slice(1).map((v,i)=>v-points[i]);

export function compare(query:number[],candidate:number[]) {
  const expectedMean=average(query), actualMean=average(candidate);
  const shapeCorrelation=cosine(query.map(x=>x-expectedMean),candidate.map(x=>x-actualMean));
  // Cosine of signed step changes. Unlike centered correlation it preserves
  // direction for two constant slopes, so a straight rising line and a falling
  // line are not deemed similar.
  const slopeCorrelation=cosine(slopes(query),slopes(candidate));
  const error=Math.sqrt(average(query.map((y,i)=>(y-candidate[i])**2)));
  const normalizedFit=clamp(1-error,0,1);
  const score=100*(0.50*normalizedFit+0.30*Math.max(0,shapeCorrelation)+0.20*Math.max(0,slopeCorrelation));
  return {score,normalizedFit,shapeCorrelation,slopeCorrelation};
}
