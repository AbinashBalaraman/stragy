import {parseChartSemantics,type ChartSemantics} from './chartSemantics';

type Line={text:string;confidence:number;x:number;y:number};
export type Axis={side:'left'|'right';high:number;low:number;ticks:number;top:number;bottom:number;x:number};
export type Reading=ChartSemantics & {axis?:Axis};

// Parse only the word rows produced by the local OCR worker. Preserve word
// boundaries and line identity. Do not stitch labels from different panels.
function readLines(tsv:string,width:number,height:number):Line[] {
  if(!tsv||tsv.length>256_000||!(width>0&&height>0))throw Error('No readable chart');
  const rows=tsv.split(/\r?\n/);
  if(rows.length>4000)throw Error('Too many labels');
  const lines=new Map<string,{words:string[];c:number;l:number;t:number;r:number;b:number}>();
  for(const row of rows){
    const fields=row.split('\t');
    if(fields[0]!=='5')continue;
    if(fields.length!==12||!fields[11].trim())throw Error('Invalid word');
    const [x,y,w,h,confidence]=fields.slice(6,11).map(Number);
    if(![x,y,w,h,confidence].every(Number.isFinite)||x<0||y<0||w<=0||h<=0||x+w>width||y+h>height||confidence<0||confidence>100)throw Error('Invalid word box');
    const key=fields.slice(1,5).join(':');
    const line=lines.get(key)??{words:[] as string[],c:100,l:x,t:y,r:x+w,b:y+h};
    // Retain wide gaps as delimiters, not new lines; the full row must
    // still pass prompt/control filtering before its pieces are interpreted.
    if(line.words.length&&x-line.r>2.4*Math.max(h,line.b-line.t))line.words.push('|');
    line.words.push(fields[11]);
    line.c=Math.min(line.c,confidence);
    line.l=Math.min(line.l,x);line.t=Math.min(line.t,y);line.r=Math.max(line.r,x+w);line.b=Math.max(line.b,y+h);
    lines.set(key,line);
  }
  return [...lines.values()].map(l=>({text:l.words.join(' '),confidence:l.c,x:(l.l+l.r)/2/width,y:(l.t+l.b)/2/height}));
}

// A contrast pass may only veto an interval already identified on the
// original. It cannot recover names, studies, intervals or other inputs.
export function vetoConflictingInterval(reading:Reading,contrast:Reading):Reading{
  if(!reading.timeframe||contrast.timeframeStatus!=='conflict'&&(!contrast.timeframe||contrast.timeframe===reading.timeframe))return reading;
  return {...reading,timeframe:undefined,timeframeStatus:'conflict',warnings:[...reading.warnings,
    'Conflicting intervals appeared when checking faint labels. Use an image with just one bar interval.']};
}

// A possible visual scale, not an executable price. Require a single column
// of at least four aligned numbers in descending order with uniform slope.
// Mixed panels, reversed/log scales, and ambiguous dual axes are not fitted.
function readAxis(lines:Line[]):Axis|undefined{
  // A labelled oscillator/volume panel has its own, unrelated y-axis.
  // Do not discard arbitrary inconvenient values or fit a best subset.
  const floor=Math.min(1,...lines.filter(l=>l.x<.48&&l.y>.42&&l.confidence>=75&&
    /^(?:RSI|MACD|ATR|VOLUME|OBV)\b/i.test(l.text)).map(l=>l.y));
  const numbers=lines.filter(l=>l.y<floor&&l.confidence>=70&&/^(?:[1-9]\d{0,8}|0)(?:\.\d{1,5})?$/.test(l.text)).sort((a,b)=>a.y-b.y);
  const candidates:Axis[]=[];
  for(const side of ['left','right'] as const){
    const ticks=numbers.filter(l=>side==='left'?l.x<0.16:l.x>0.84);
    if(ticks.length<4||ticks.length>30)continue;
    const a=ticks[0],b=ticks.at(-1)!,high=Number(a.text),low=Number(b.text),span=b.y-a.y;
    if(low<=0||high<=low||span<0.24)continue;
    if(ticks.every((p,i)=>Math.abs(p.x-a.x)<0.032&&(!i||Number(p.text)<Number(ticks[i-1].text))
      &&Math.abs((high-Number(p.text))/(high-low)-(p.y-a.y)/span)<0.018))
      candidates.push({side,high,low,ticks:ticks.length,top:a.y,bottom:b.y,x:a.x});
  }
  return candidates.length===1?candidates[0]:undefined;
}

export function readChartTsv(tsv:string,width:number,height:number,symbols?:readonly {ticker:string;exchange:string}[],header?:{tsv:string;width:number;height:number}):Reading{
  const lines=readLines(tsv,width,height);
  const headerLines=header?readLines(header.tsv,header.width,header.height):[];
  return {...parseChartSemantics([...lines,...headerLines],symbols),axis:readAxis(lines)};
}

/** A second pass on separated margins prevents a plot annotation merging
 * with an axis label. Never feed these numeric-only results to the parser. */
export function readChartMargins(tsv:string,width:number,height:number,fraction:number):Axis|undefined{
  if(!(fraction>=0.08&&fraction<=0.2))throw Error('Invalid chart margins');
  const lines=readLines(tsv,width,height).map(line=>({...line,
    x:line.x<0.45?line.x/0.45*fraction:line.x>0.55?1-(1-line.x)/0.45*fraction:0.5}));
  return readAxis(lines);
}
