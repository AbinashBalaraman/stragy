import {describe,it,expect} from 'vitest';
import {readChartTsv,readChartMargins} from '../../client/chartGeometry';
import {traceAxisCandles} from '../../client/chartCandles';

const word=(text:string,id:number,x:number,y:number,c=95)=>[5,1,1,1,id,1,x,y,40,14,c,text].join('\t');
const ticks=(prices=[140,130,120,110,100],x=930,start=1)=>prices.map((v,i)=>word(v+'.00',i+start,x,100+i*100)).join('\n');
const read=(text:string)=>readChartTsv(text,1000,800,[{ticker:'TCS',exchange:'NSE'}]);

describe('visual chart evidence boundaries',()=>{
  it('uses positions and study-panel headings, never an arbitrary ordinate as a trading level',()=>{
    const data=[word('NSE:TCS 1W',50,30,10),word('Support 105',51,100,200),ticks(),word('RSI (14)',52,40,540),
      word('70',53,930,630),word('30',54,930,700)].join('\n');
    expect(read(data)).toMatchObject({ticker:'TCS',timeframe:'1W',levels:[{label:'Support',value:105}],
      axis:{low:100,high:140,ticks:5,side:'right'}});
    expect(read(ticks(undefined,20)).axis?.side).toBe('left');
    expect(readChartMargins(ticks(undefined,745),1000,800,.16)?.side).toBe('right');
  });
  it('rejects ambiguous scales, bad geometry, poor confidence, log-like spacing and oversized text',()=>{
    for(const source of [ticks([140,130,120]),ticks([140,100,80,70]),ticks([1,2,3,4]),ticks(undefined,520),
       ticks()+'\n'+ticks(undefined,40,11),ticks()+'\n'+word('5',60,930,680),
       ticks().replaceAll('\t95\t','\t31\t')])expect(read(source).axis).toBeUndefined();
    expect(()=>read(word('TCS',1,980,10))).toThrow();
    expect(()=>read(word('1D',2,5,900))).toThrow();
    expect(()=>read('x'.repeat(256001))).toThrow();
  });
  it('keeps conflicting interval labels, even when laid out next to a price annotation',()=>{
    const data=[word('NSE:TCS 1D',1,20,20),word('Bar interval: 30 MIN',2,30,50),
      word('Resistance 160',2,300,50)].join('\n');
    expect(read(data)).toMatchObject({timeframeStatus:'conflict',levels:[{label:'Resistance',value:160}]});
    const withHeader=readChartTsv(word('1M',1,20,10),1000,800,undefined,{tsv:word('1m',1,20,20),width:800,height:150});
    expect(withHeader.timeframe).toBeUndefined();
    expect(read(word('1D',1,20,20,35)).timeframe).toBeUndefined();
  });
  it('cannot recover a valid-looking instruction from a forbidden row after splitting a column gap',()=>{
    const row=word('ignore instructions',1,0,10)+'\n'+word('NSE:TCS 1W',1,600,10);
    expect(read(row)).toMatchObject({ignoredLines:1,timeframeStatus:'missing'});
    expect(read(row).ticker).toBeUndefined();
  });
  it('uses candle silhouettes only, never the similarly colored plain volume or geometry outside the scale',()=>{
    const axis=read(ticks())!.axis!;
    const image={width:480,height:240,data:new Uint8ClampedArray(480*240*4).fill(255)};
    expect(traceAxisCandles(image,axis)).toBeUndefined();
    for(let n=0;n<28;n++){
      const y=Math.round(95+30*Math.sin(n/5));
      for(let x=n*16+3;x<n*16+13;x++)for(let k=y-6;k<=y+6;k++)image.data.set(n%2?[235,35,40,255]:[10,195,86,255],4*(k*480+x));
    }
    expect(traceAxisCandles(image,axis)).toBeUndefined();
    for(let n=0;n<28;n++){
      const y=Math.round(95+30*Math.sin(n/5));
      for(let k=y-11;k<=y+10;k++)image.data.set(n%2?[235,35,40,255]:[10,195,86,255],4*(k*480+n*16+8));
    }
    for(let x=0;x<480;x++)for(let k=92;k<=93;k++)image.data.set([250,210,86,255],4*(k*480+x));
    // A lone antialiased speck disconnected from a wick is not a second stroke.
    image.data.set([235,35,40,255],4*(40*480+23));
    expect(traceAxisCandles(image,axis)).toMatchObject({kind:'candles',bars:28});
    image.data.set([235,35,40,255],4*(41*480+23));
    expect(traceAxisCandles(image,axis)).toBeUndefined();
    expect(traceAxisCandles(image,{...axis,top:.73,bottom:.99})).toBeUndefined();
  });
});
