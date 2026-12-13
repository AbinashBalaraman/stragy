import {describe,it,expect} from 'vitest';
import {traceChart} from '../../client/chartTrace';

function plot(width=480,height=200,bg=252) {
  const data=new Uint8ClampedArray(width*height*4);
  const point=(x:number,y:number,c:number[])=>{
    if(x<0||y<0||x>=width||y>=height)return;
    data.set([...c,255],4*(width*y+x));
  };
  for(let i=0;i<width*height;i++)data.set([bg,bg,bg,255],i*4);
  const line=(fn:(t:number)=>number,color=[32,120,228],omit?:(x:number)=>boolean)=>{
    for(let x=0;x<width;x++) {
      if(omit?.(x))continue;
      const y=Math.round(fn(x/(width-1))*height);
      for(let j=-1;j<=1;j++)point(x,y+j,color);
    }
  };
  return {width,height,data,point,line};
}
const shape=(t:number)=>.57-.18*Math.sin(2*Math.PI*t*1.3)-.2*t;
const expected=Array.from({length:48},(_,i)=>shape(i/47));
const highs=Math.max(...expected),lows=Math.min(...expected);
const distance=(values:number[])=>values.reduce((e,v,i)=>e+Math.abs(v-(highs-expected[i])/(highs-lows)),0)/48;
function candles(wicks=true,n=30) {
  const p=plot(n*16,200,14);
  for(let i=0;i<n;i++){
    const x=i*16+8,y=Math.round(shape(i/(n-1))*200);
    const c=i%2?[222,64,65]:[0,190,105];
    for(let dx=-4;dx<=4;dx++)for(let dy=-5;dy<=5;dy++)p.point(x+dx,y+dy,c);
    if(wicks)for(let dy=-10;dy<=13;dy++)p.point(x,y+dy,c);
  }
  return p;
}

describe('on-device raster trace',()=>{
  it.each([14,252])('recovers line orientation on background %i and ignores subdued grids',bg=>{
    const image=plot(480,200,bg);
    for(let x=0;x<480;x++)for(let y=0;y<200;y+=25)image.point(x,y,bg===14?[46,46,46]:[222,222,222]);
    image.line(shape);
    const original=image.data.slice();
    const result=traceChart(image);
    expect(result).toMatchObject({ok:true,kind:'line'});
    if(!result.ok) throw Error(result.reason);
    expect(result.values).toHaveLength(48);
    expect(distance(result.values)).toBeLessThan(.02);
    expect(result.confidence).toBeGreaterThan(.85);
    expect(result.values.every(n=>Number.isFinite(n)&&n>=0&&n<=1)).toBe(true);
    expect(original.every((n,i)=>n===image.data[i])).toBe(true);
  });
  it('allows tiny missing segments but does not invent a large gap',()=>{
    const p=plot();p.line(shape,undefined,x=>x===102||x===103);
    expect(traceChart(p).ok).toBe(true);
    const q=plot();q.line(shape,undefined,x=>x>170&&x<205);
    expect(traceChart(q).ok).toBe(false);
  });
  it('uses body centers, not candle direction, wick size or claimed prices',()=>{
    const result=traceChart(candles());
    expect(result).toMatchObject({ok:true,kind:'candles'});
    if(result.ok)expect(distance(result.values)).toBeLessThan(.025);
    expect(traceChart(candles(false)).ok).toBe(false);
    expect(traceChart(candles(true,12)).ok).toBe(true);
  });
  it('rejects blank, flat, very faint, filled and competing lines',()=>{
    const p=plot();expect(traceChart(p).ok).toBe(false);
    p.line(()=>.5);expect(traceChart(p).ok).toBe(false);
    const q=plot();q.line(shape,[230,230,230]);expect(traceChart(q).ok).toBe(false);
    const r=plot();r.line(shape);r.line(t=>1-shape(t));expect(traceChart(r).ok).toBe(false);
    const s=plot();for(let x=0;x<480;x++)for(let y=Math.round(shape(x/479)*200);y<200;y++)s.point(x,y,[255,0,0]);
    expect(traceChart(s).ok).toBe(false);
  });
  it('refuses unsafe dimensions or malformed frames before extraction',()=>{
    for(const [width,height] of [[0,0],[11,7],[1601,72],[144,1001],[220.5,110],[300,150],[NaN,99]]){
      expect(traceChart({width,height,data:new Uint8ClampedArray(4)}).ok).toBe(false);
    }
  });
  it('accepts a bounded max-size high contrast raster and preserves direction',()=>{
    const p=plot(1600,1000);p.line(t=>.8-.6*t,[0,0,0]);
    const result=traceChart(p);
    expect(result.ok).toBe(true);
    if(result.ok){expect(result.values[0]).toBeCloseTo(0);expect(result.values.at(-1)).toBeCloseTo(1);}
  });
});

describe('trace fidelity at the requested sampling rate',()=>{
  it.each([3,5])('retains a coherent, steep 60-point polyline with %i pixel stroke',stroke=>{
    const p=plot(900,420,16);
    const ys=Array.from({length:60},(_,i)=>208+151*Math.sin(2*Math.PI*8*i/59));
    const at=(t:number)=>{
      const n=t*59, i=Math.floor(n), f=n-i;
      return ys[i]*(1-f)+ys[Math.min(59,i+1)]*f;
    };
    for(let x=14;x<=885;x++){
      const y=Math.round(at((x-14)/871)), prev=Math.round(at(Math.max(0,x-15)/871));
      for(let j=Math.min(prev,y);j<=Math.max(prev,y);j++)for(let dx=0;dx<stroke;dx++)p.point(x+dx,j,[22,215,164]);
    }
    const result=traceChart(p);
    expect(result).toMatchObject({ok:true,kind:'line'});
    if(!result.ok)throw Error(result.reason);
    const distance=result.values.reduce((sum,v,i)=>sum+Math.abs(v-(359-at(i/47))/302),0)/48;
    expect(distance).toBeLessThan(.05);
  });
  it('rejects an apparently smooth line created by undersampling unresolved oscillations',()=>{
    const image=plot(900,420,16);
    image.line(t=>.50+.20*Math.sin(2*Math.PI*2*t)+.07*Math.sin(2*Math.PI*94*t));
    expect(traceChart(image).ok).toBe(false);
  });
});
