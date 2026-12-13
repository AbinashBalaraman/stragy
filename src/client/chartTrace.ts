/**
 * Local geometry only. Accept a tightly cropped plot, not the source file.
 * High y on the chart means a larger value. Samples are NOT prices, dates
 * or recovered OHLC. Confidence is a trace-quality heuristic, not a match
 * probability. No browser globals, network, persistence, or OCR.
 */
export type ChartPixels = Pick<ImageData, 'width' | 'height' | 'data'>;
export type ChartTrace =
  | {ok:true; kind:'line'|'candles'; values:number[]; coverage:number; confidence:number;bars?:number}
  | {ok:false; reason:string};

const invalid = (reason:string): ChartTrace => ({ok:false, reason});
const unclear = () => invalid('Crop to one clear line or separated solid candlesticks. Remove labels, volume bars and other traces.');
const median = (numbers:number[]) => {
  const ordered = [...numbers].sort((a,b)=>a-b);
  return (ordered[Math.floor((ordered.length-1)/2)] + ordered[Math.floor(ordered.length/2)])/2;
};
const clamp = (n:number) => Math.min(1,Math.max(0,n));
const SAMPLE_COUNT = 48;

interface Column {x:number; top:number; bottom:number; center:number; height:number; segments:number}

function sample(points:number[], height:number, kind:'line'|'candles', coverage:number, clarity:number):ChartTrace {
  const lo = Math.min(...points), hi = Math.max(...points), span = hi-lo;
  if (span < Math.max(10,height*.12)) return invalid('Not enough vertical movement. Zoom in on the price pattern and try again.');
  // Reject a single isolated spike or noise accounting for most of the scale.
  const sorted = [...points].sort((a,b)=>a-b);
  const trim = Math.max(1,Math.floor(points.length*.04));
  if (sorted[sorted.length-1-trim]-sorted[trim] < span*.42) return unclear();
  const values = Array.from({length:SAMPLE_COUNT}, (_,i)=>{
    const pos = i*(points.length-1)/(SAMPLE_COUNT-1);
    const a = Math.floor(pos), b = Math.min(points.length-1,a+1);
    const y = points[a]+(points[b]-points[a])*(pos-a);
    return clamp((hi-y)/span);
  });
  // Reject aliasing rather than assuming that every oscillatory line is
  // noise. A coherent path retains most of its movement at 48 samples;
  // fine raster jitter or dozens of unresolved peaks lose that movement.
  const deltas = values.slice(1).map((v,i)=>v-values[i]);
  const variation = deltas.reduce((sum,d)=>sum+Math.abs(d),0);
  if (deltas.some(d=>Math.abs(d)>.64) || variation>18) return unclear();
  if (kind==='line') {
    let nativeVariation=0;
    for(let i=1;i<points.length;i++)nativeVariation+=Math.abs(points[i]-points[i-1])/span;
    if (nativeVariation>Math.max(3,variation*1.55)) return unclear();
    const meaningful = deltas.filter(d=>Math.abs(d)>.02);
    const reversals = meaningful.filter((d,i)=>i>0 && d*meaningful[i-1]<0).length;
    if (reversals>Math.floor(SAMPLE_COUNT/2)) return unclear();
  } else if (variation>12) return unclear();
  const confidence = clamp(.45*coverage+.4*clarity+.15*Math.min(1,span/(height*.35)));
  if (confidence < .75) return unclear();
  return {ok:true,kind,values,coverage,confidence};
}

function traceCandles(groups:Column[][], width:number, height:number):ChartTrace {
  if (groups.length<8 || groups.length>240) return unclear();
  const xs = groups.map(g=>(g[0].x+g[g.length-1].x)/2);
  const pitch = xs.slice(1).map((x,i)=>x-xs[i]);
  const spacing = median(pitch), bodyWidth = median(groups.map(g=>g.length));
  if (bodyWidth<3 || spacing<4 || bodyWidth>spacing*.95) return unclear();
  const coverage = (groups.at(-1)!.at(-1)!.x-groups[0][0].x+1)/width;
  if (coverage<.72 || pitch.some(p=>Math.abs(p-spacing)>Math.max(1.5,.26*spacing))) return unclear();
  let wicks = 0;
  const centers:number[] = [];
  for (const g of groups) {
    if (g.length<3 || Math.abs(g.length-bodyWidth)>Math.max(1.5,bodyWidth*.35) || g.some(c=>c.segments!==1)) return unclear();
    const top = median(g.map(c=>c.top)), bottom = median(g.map(c=>c.bottom));
    const mid = (top+bottom)/2;
    const taller = g.filter(c=>c.top<top-1 || c.bottom>bottom+1);
    if (bottom-top>height*.35 || g.some(c=>c.height>height*.58 || c.top>mid+1 || c.bottom<mid-1)) return unclear();
    if (taller.length && taller.length<g.length*.5 && taller.every(c=>Math.abs(c.x-(g[0].x+g.at(-1)!.x)/2)<=Math.max(1,g.length*.22))) wicks++;
    centers.push(mid);
  }
  // Plain bars, text and dotted lines cannot establish a candle silhouette.
  const wickFraction=wicks/groups.length;
  if (wickFraction<.55) return unclear();
  const result=sample(centers,height,'candles',coverage,wickFraction);
  return result.ok?{...result,bars:centers.length}:result;
}

export function traceChart(image:ChartPixels):ChartTrace {
  const {width:w,height:h,data} = image;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w<144 || h<72 || w>1600 || h>1000 ||
      !(data instanceof Uint8ClampedArray) || data.length!==4*w*h) {
    return invalid('Use a chart crop from 144 × 72 up to 1600 × 1000 pixels.');
  }
  // Quantized dominant surface using the center of the most common RGB bin. Flat transparent
  // canvases are composited against white only for this in-memory trace.
  const bins = new Uint32Array(4096);
  const rgb = new Uint8Array(w*h*3);
  let dominant=0;
  for(let i=0;i<w*h;i++) {
    const a=data[i*4+3]/255, j=i*3;
    for(let c=0;c<3;c++) rgb[j+c]=255-(255-data[i*4+c])*a;
    const bin=(rgb[j]>>4)*256+(rgb[j+1]>>4)*16+(rgb[j+2]>>4);
    bins[bin]++;
    if (bins[bin]>bins[dominant]) dominant=bin;
  }
  if (bins[dominant]<w*h*.38) return invalid('Use a plain chart background with a single high-contrast pattern.');
  const base = [(dominant>>8)*16+8,((dominant>>4)&15)*16+8,(dominant&15)*16+8];
  const ink = new Uint8Array(w*h), rows = new Uint16Array(h), cols = new Uint16Array(w);
  let count=0;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
    const i=y*w+x,j=i*3;
    if(Math.max(Math.abs(rgb[j]-base[0]),Math.abs(rgb[j+1]-base[1]),Math.abs(rgb[j+2]-base[2]))<64) continue;
    ink[i]=1; rows[y]++; cols[x]++; count++;
  }
  if(count<w*.65 || count>w*h*.25) return unclear();
  const groups:Column[][]=[];
  let prev=-2, multiple=0;
  for(let x=0;x<w;x++) {
    if (cols[x]>h*.88) continue; // nearly full grid column
    let top=h, bottom=-4, segments=0;
    for(let y=0;y<h;y++) {
      if(!ink[y*w+x] || rows[y]>w*.88) continue;
      if(y>bottom+2) segments++;
      top=Math.min(top,y); bottom=y;
    }
    if(top===h) continue;
    if(segments>1) multiple++;
    if(prev!==x-1) groups.push([]);
    groups.at(-1)!.push({x,top,bottom,center:(top+bottom)/2,height:bottom-top+1,segments});
    prev=x;
  }
  if(!groups.length || multiple>w*.035) return unclear();
  if(groups.length>=8 && median(groups.map(g=>g.length))>=3 && groups.length<=240) {
    const candle = traceCandles(groups,w,h);
    if(candle.ok) return candle;
  }
  const line=groups.flat().filter(c=>c.segments===1 && c.height<=Math.max(7,h*.12));
  if(line.length<w*.8 || line.length<groups.flat().length*.95) return unclear();
  const points=[line[0].center];
  for(let i=1;i<line.length;i++) {
    const dx=line[i].x-line[i-1].x, dy=line[i].center-line[i-1].center;
    if(dx>Math.max(3,w*.015) || Math.abs(dy)>Math.max(5,h*.1)*dx) return unclear();
    for(let j=1;j<=dx;j++) points.push(line[i-1].center+dy*j/dx);
  }
  const smooth=points.map((p,i)=>i===0 || i===points.length-1?p:median([points[i-1],p,points[i+1]]));
  return sample(smooth,h,'line',line.length/w,1-multiple/w);
}
