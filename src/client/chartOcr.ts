import type {Worker as OcrWorker} from 'tesseract.js';
import {readChartTsv,readChartMargins,vetoConflictingInterval,type Reading} from './chartGeometry';

// Input is an already validated and metadata-stripped bitmap. The browser
// worker receives a bounded copy. No original bytes, names or output leave
// the browser. Never use recognized text as a prompt or tool argument.
export async function readChartLabels(source:ImageBitmap,signal:AbortSignal,symbols?:readonly {ticker:string;exchange:string}[]):Promise<Reading> {
  const image=document.createElement('canvas');
  const scale=Math.min(2,1800/source.width,1200/source.height);
  image.width=Math.floor(source.width*scale);image.height=Math.floor(source.height*scale);
  const ctx=image.getContext('2d',{willReadFrequently:true});
  if(!ctx||image.width<160||image.height<100)throw Error('Chart is too small');
  ctx.fillStyle='white';ctx.fillRect(0,0,image.width,image.height);
  ctx.drawImage(source,0,0,image.width,image.height);
  // Normalize dark layouts once without changing the displayed image.
  const pixels=ctx.getImageData(0,0,image.width,image.height);
  const a=pixels.data;
  let sum=0;
  for(let i=0;i<a.length;i+=4)sum+=a[i+1];
  if(sum*4/a.length<125){
    for(let i=0;i<a.length;i+=4){a[i]=255-a[i];a[i+1]=255-a[i+1];a[i+2]=255-a[i+2];}
    ctx.putImageData(pixels,0,0);
  }
  const root=location.origin+'/chart-ocr';
  let worker:OcrWorker|undefined,closed=false;
  const stop=AbortSignal.any([signal,AbortSignal.timeout(45_000)]);
  stop.throwIfAborted();
  let cancel:()=>void;
  const cancelled=new Promise<never>((_,reject)=>{
    cancel=()=>reject(Error('Chart reader unavailable'));
    stop.addEventListener('abort',cancel,{once:true});
  });
  const read=async()=>{
    const {createWorker,OEM,PSM}=await import('tesseract.js');
    stop.throwIfAborted();
    worker=await createWorker('eng',OEM.LSTM_ONLY,{
      workerPath:root+'/worker.min.js',corePath:root,langPath:root,workerBlobURL:false,
      cacheMethod:'none',errorHandler:()=>cancel(),
    });
    if(closed){void worker.terminate();throw Error('Chart reader closed');}
    await worker.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT});
    stop.throwIfAborted();
    const {data}=await worker.recognize(image,{},{text:false,tsv:true});
    stop.throwIfAborted();
    let reading=readChartTsv(data.tsv??'',image.width,image.height,symbols);
    // Retry a cropped header at a different scale only for ambiguous symbol
    // recognition. Preserve the full reading so a second interval conflicts
    // rather than silently overriding what was seen across the whole image.
    if(!reading.ticker&&reading.timeframeStatus!=='conflict'){
      const head=document.createElement('canvas');
      head.width=Math.round(image.width*.75);head.height=Math.round(image.height*.15);
      const header=head.getContext('2d');
      if(header)try{
        header.drawImage(image,0,0,image.width,image.height*.20,0,0,head.width,head.height);
        const extra=await worker.recognize(head,{},{text:false,tsv:true});
        stop.throwIfAborted();
        reading=readChartTsv(data.tsv??'',image.width,image.height,symbols,{tsv:extra.data.tsv??'',width:head.width,height:head.height});
      }finally{head.width=0;head.height=0;}
    }
    // Faint secondary captions can disappear in a high-contrast plot.
    // A second, bounded header pass may veto, never supply, an interval.
    if(reading.timeframe){
      const header=document.createElement('canvas');
      header.width=image.width;header.height=Math.ceil(image.height*.40);
      const top=header.getContext('2d');
      if(top)try{
        const crop=ctx.getImageData(0,0,header.width,header.height);
        for(let i=0;i<crop.data.length;i+=4){
          for(let channel=i;channel<i+3;channel++)crop.data[channel]=255-6*(255-crop.data[channel]);
        }
        top.putImageData(crop,0,0);
        const check=await worker.recognize(header,{},{text:false,tsv:true});
        stop.throwIfAborted();
        const contrast=readChartTsv(check.data.tsv??'',header.width,header.height,symbols);
        reading=vetoConflictingInterval(reading,contrast);
      }finally{header.width=0;header.height=0;}
    }
    if(reading.axis)return reading;
    const strip=document.createElement('canvas');
    const width=Math.round(image.width*0.16),slice=Math.round(width*1.4);
    strip.width=Math.round(slice/0.45);strip.height=Math.round(image.height*1.4);
    const margins=strip.getContext('2d');
    if(!margins)return reading;
    margins.fillStyle='white';margins.fillRect(0,0,strip.width,strip.height);
    for(const right of [false,true]){
      margins.drawImage(image,right?image.width-width:0,0,width,image.height,
        right?strip.width-slice:0,0,slice,strip.height);
    }
    try{
      const side=await worker.recognize(strip,{},{text:false,tsv:true});
      stop.throwIfAborted();
      const axis=readChartMargins(side.data.tsv??'',strip.width,strip.height,width/image.width);
      if(axis)reading.axis=axis;
    }finally{strip.width=0;strip.height=0;}
    return reading;
  };
  try{return await Promise.race([read(),cancelled]);}
  finally{
    closed=true;stop.removeEventListener('abort',cancel!);
    if(worker)void worker.terminate();
    image.width=0;image.height=0;
  }
}
