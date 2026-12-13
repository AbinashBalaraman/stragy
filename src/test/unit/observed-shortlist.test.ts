import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {compareObservedShortlist,resolveObservedShortlist} from '../../client/observedShortlist';
import type {SymbolMeta} from '../../shared/strategy/types';

const catalog:SymbolMeta[]=['TCS','INFY','RELIANCE'].map((ticker,i)=>({
  id:i+1,ticker,exchange:'NSE',name:'Synthetic',sector:'Fixture',currentPrice:999,changePercent:123,
}));
const trace=Array.from({length:48},(_,i)=>i/47);
const date='2026-06-26';
function sample(id:number,end?:string) {
  const bars=Array.from({length:20},(_,i)=>{
    const tm=Date.parse('2026-06-01T10:00:00Z')+(i+Math.floor(i/5)*2)*86400000;
    const value=id===2?200-i:100+i;
    return {open:value,high:value+1,low:value-1,close:value,volume:10,timestamp:tm,date:new Date(tm).toISOString().slice(0,10)};
  });
  return {success:true,symbol:{...catalog[id-1]},count:20,bars,provenance:{
    symbolId:id,mode:'real',source:'ANGEL_SMARTAPI',asOf:date,adjustment:'mock-only',
    exchangeTimezone:'Asia/Kolkata',calendarVersion:'provider-observed-sessions',freshness:'last-completed-session',
    requestedRange:{end},actualRange:{start:bars[0].date,end:date},
  }};
}
const fake=vi.fn();
const run=(names=['TCS'],when?:string,signal=new AbortController().signal)=>
  compareObservedShortlist(catalog,names,trace,20,when,signal);
beforeEach(()=>{
  fake.mockReset();vi.stubGlobal('fetch',fake);
  vi.spyOn(Date,'now').mockReturnValue(Date.parse('2026-06-27T12:00:00Z'));
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe('approved observed shortlist with mock same-origin series',()=>{
  it('uses the same preview and sequentially fetches only chosen identities and date',async()=>{
    const input=['NSE:INFY','tcs','RELIANCE'];
    expect(resolveObservedShortlist(catalog,input)?.map(s=>s.id)).toEqual([2,1,3]);
    let pending=0,peak=0;
    fake.mockImplementation(async(url:string)=>{
      pending++;peak=Math.max(peak,pending);await Promise.resolve();pending--;
      return Response.json(sample(Number(url.split('/')[3]),date));
    });
    const result=await run(input,date);
    expect(peak).toBe(1);
    expect(result).toMatchObject({status:'complete',coverage:{requested:3,attempted:3,evaluated:3}});
    expect(result.rows.map(r=>r.ticker)).toEqual(['TCS','RELIANCE','INFY']);
    expect(result.rows[0]).toMatchObject({id:1,score:100,through:date,start:'2026-06-01',source:'ANGEL_SMARTAPI'});
    expect(result.rows[0]).not.toHaveProperty('currentPrice');
    expect(fake.mock.calls.map(([u])=>u)).toEqual([2,1,3].map(id=>'/api/symbols/'+id+'/bars?date='+date));
    for(const [,opts] of fake.mock.calls)expect(opts).toEqual({method:'GET',mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',signal:expect.any(AbortSignal),headers:{Accept:'application/json'}});
  });
  it('rejects ambiguous, duplicate, invalid or overbroad requests before any HTTP',async()=>{
    expect(resolveObservedShortlist([...catalog,{...catalog[0],exchange:'BSE',id:99}],['TCS'])).toBeUndefined();
    expect(resolveObservedShortlist([...catalog,{...catalog[0],ticker:'OTHER'}],['TCS'])).toBeUndefined();
    for(const names of [[],['TCS','NSE:TCS'],['TCS','INFY','RELIANCE','TCS'],['TCS','UNKNOWN'],['/url'],['^NIFTY']]){
      expect((await run(names)).status).toBe('unavailable');
    }
    expect((await run(['TCS'],'2026-07-10')).status).toBe('unavailable');
    expect((await run(['TCS'],'2026-02-30')).status).toBe('unavailable');
    for (const points of [trace.slice(1),trace.map(()=>.3),[NaN,...trace.slice(1)]]){
      expect((await compareObservedShortlist(catalog,['TCS'],points,20,undefined,new AbortController().signal)).status).toBe('unavailable');
    }
    expect(fake).not.toHaveBeenCalled();
  });
  it.each([429,503,408,403])('stops immediately on HTTP %i without retries',async status=>{
    fake.mockResolvedValueOnce(Response.json(sample(1))).mockResolvedValueOnce(new Response('private body',{status}));
    const out=await run(['TCS','INFY','RELIANCE']);
    expect(out).toMatchObject({status:'partial',coverage:{requested:3,attempted:2,evaluated:1}});
    expect(JSON.stringify(out)).not.toContain('private body');
    expect(fake).toHaveBeenCalledTimes(2);
  });
  it.each(['mode','provider','symbol','count','calendar','date','range','negative','unsorted','short','flat','timestamp'])('holds back mismatched %s',async field=>{
    const data=sample(1);
    switch(field){
      case 'mode':data.provenance.mode='demo';break;
      case 'provider':data.provenance.source='CACHED_REAL';break;
      case 'symbol':data.symbol.ticker='INFY';break;
      case 'count':data.count++;break;
      case 'calendar':data.provenance.calendarVersion='demo';break;
      case 'date':data.provenance.asOf='2026-06-20';break;
      case 'range':data.provenance.requestedRange.end='2026-06-22';break;
      case 'negative':data.bars[0].close=-1;break;
      case 'unsorted':data.bars.reverse();break;
      case 'short':data.bars.shift();data.count--;data.provenance.actualRange.start=data.bars[0].date;break;
      case 'flat':data.bars.forEach(b=>Object.assign(b,{close:100,open:100,high:101,low:99}));break;
      case 'timestamp':data.bars[3].timestamp+=86400000;break;
    }
    fake.mockResolvedValue(Response.json(data));
    expect(await run()).toMatchObject({status:'unavailable',rows:[]});
  });
  it('does not mix providers or calendars with a common final date',async()=>{
    const b=sample(2),c=sample(3);
    b.provenance.source='FYERS_API';
    c.bars[0].date=c.provenance.actualRange.start='2026-05-29';c.bars[0].timestamp-=3*86400000;
    for(const item of [sample(1),b,c])fake.mockResolvedValueOnce(Response.json(item));
    const out=await run(['TCS','INFY','RELIANCE']);
    expect(out).toMatchObject({status:'partial',coverage:{requested:3,evaluated:1,attempted:3}});
    expect(out.rows.map(r=>r.ticker)).toEqual(['TCS']);
  });
  it('honors cancellation even with a stalled fetch',async()=>{
    const controller=new AbortController();fake.mockImplementation(()=>new Promise(()=>{}));
    const pending=run(['TCS','INFY'],undefined,controller.signal);controller.abort();
    await expect(pending).rejects.toMatchObject({name:'AbortError'});
    expect(fake).toHaveBeenCalledTimes(1);
  });
  it('halts when a request times out',async()=>{
    fake.mockRejectedValue(new DOMException('Synthetic timeout','TimeoutError'));
    const result=await run(['TCS','INFY']);
    expect(result.status).toBe('unavailable');expect(fake).toHaveBeenCalledTimes(1);
  });
  it('refuses both advertised and streamed oversize data',async()=>{
    fake.mockResolvedValueOnce(Response.json(sample(1),{headers:{'content-length':'1500001'}}));
    expect((await run()).rows).toEqual([]);
    fake.mockResolvedValueOnce(Response.json({...sample(1),extra:'x'.repeat(1500001)}));
    expect((await run()).rows).toEqual([]);
  });
});
