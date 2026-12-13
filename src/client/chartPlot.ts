import { type ChartPixels, traceChart } from './chartTrace';

/** A second, visibly labelled attempt for chart screenshots with neutral
 * axes or text. Only remove achromatic pixels. Two colored traces, poor
 * coverage, noisy geometry, etc. still fail the original trace checks. */
export function isolateColorPlot(image:ChartPixels) {
  const {width,height,data}=image;
  if(width<144||height<72||width>1600||height>1000||width*height*4!==data.length)return;
  const pixels=new Uint8ClampedArray(data.length).fill(255);
  for (let i=0;i<data.length;i+=4) {
    const r=data[i],g=data[i+1],b=data[i+2];
    if(data[i+3]<175 || Math.max(r,g,b)-Math.min(r,g,b)<78)continue;
    pixels[i]=pixels[i+1]=pixels[i+2]=0;
  }
  const trial=traceChart({width,height,data:pixels});
  return trial.ok ? trial : undefined;
}
