import type {Axis} from './chartGeometry';
import {traceChart,type ChartPixels} from './chartTrace';

// Use an independently corroborated numeric scale as a possible plot boundary,
// not a way to reconstruct prices. A restricted red/green mask can discard
// annotations or neighbouring indicators. Require the existing silhouette,
// spacing, wick and coverage checks; never silently substitute a line.
export function traceAxisCandles(image:ChartPixels,axis:Axis) {
  const {width:w,height:h,data}=image;
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<144||h<72||w>1600||h>1000||
     data.length!==w*h*4||!(axis.top>=0&&axis.top<axis.bottom&&axis.bottom<=1&&axis.x>0&&axis.x<1))return;
  const left=axis.side==='left'?Math.round(w*axis.x):0;
  const width=(axis.side==='right'?Math.round(w*axis.x):w)-left;
  const top=Math.floor(axis.top*h),height=Math.ceil(axis.bottom*h)-top;
  if(width<144||height<72)return;
  const pixels=new Uint8ClampedArray(4*width*height).fill(255);
  const ink=new Int8Array(width*height);
  let red=0,green=0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=((y+top)*w+x+left)*4;
    if(data[i+3]<200)continue;
    const r=data[i],g=data[i+1],b=data[i+2];
    if(r-g>55&&r-b>50&&g-b<25&&g-b<0.25*(r-g)){red++;ink[y*width+x]=-1;}
    else if(g-r>52&&g-b>-12){green++;ink[y*width+x]=1;}
  }
  if(Math.min(red,green)<15)return;
  // Bridge an overprinted thin horizontal grid or annotation only within a
  // single vertical run of the same colour. Never bridge adjacent bars.
  for(let x=0;x<width;x++){
    let last=-1,count=0;
    for(let y=0;y<height;y++)if(ink[y*width+x]){
      if(last>=0&&y-last<=5&&ink[last*width+x]===ink[y*width+x]){
        for(let k=last+1;k<y;k++)ink[k*width+x]=ink[y*width+x];
      }
      last=y;count++;
    }
    if(count<3)continue; // ignore isolated edge pixels
    for(let y=0;y<height;y++)if(ink[y*width+x]){
      // Ignore a lone raster speck disconnected vertically from both
      // body and wick. Longer separate strokes still invalidate the trace.
      const index=y*width+x;
      if(ink[index-width]!==ink[index]&&ink[index+width]!==ink[index])continue;
      const j=index*4;
      pixels[j]=pixels[j+1]=pixels[j+2]=0;
    }
  }
  const found=traceChart({width,height,data:pixels});
  if(found.ok&&found.kind==='candles'&&found.bars)return {kind:found.kind,values:found.values,bars:found.bars};
}
