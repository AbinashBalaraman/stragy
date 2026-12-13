import {once} from 'node:events';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import request from 'supertest';
import {describe,it,expect,vi,afterEach,beforeEach} from 'vitest';
import {createApp} from '../../server/app';
import {parseConfig} from '../../server/config';
import {scanChartSession} from '../../server/backtest/chartSession';
import {SESSION_SCOPE,SessionQuery,sessionReceipt,sessionResult,priceTimes,knownTimes,stamp,sessionWindows,sessionIntervals,sessionZones} from '../../shared/chartSession';
import {journalItem} from '../../client/researchJournal';
import {demoIntradaySession} from '../../server/backtest/intradaySession';
import {minmax,resample} from '../../shared/chartScore';

const url='/api/v2/chart-session';
const sample=SessionQuery.parse({interval:'5m',window:20,universe:SESSION_SCOPE,session:'2026-08-05',displayZone:'Asia/Kolkata',
  asOf:stamp('15:30:00','Asia/Kolkata'),asKnownAt:stamp('15:41:00','Asia/Kolkata'),trace:Array.from({length:48},(_,i)=>(1+Math.cos(i/6))/2)});
describe('intraday visitor contract',()=>{
  let server:Server,origin:string;
  const post=()=>request(server).post(url).set('Origin',origin);
  const blocked=vi.fn(()=>{throw new Error('No external data');});
  beforeEach(async()=>{
    vi.stubGlobal('fetch',blocked);
    vi.stubEnv('STRAGY_LOCAL_TOOLS','1');
    vi.stubEnv('STRAGY_SIMULATION_LAB','1');
    vi.stubEnv('STRAGY_SIMULATION_SESSIONS','1');
    const app=await createApp({config:parseConfig({HOST:'127.0.0.1',NODE_ENV:'production',EXPOSURE_MODE:'demo-public',DATA_MODE:'demo'})});
    server=app.listen(0,'127.0.0.1');await once(server,'listening');
    origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  });
  afterEach(async()=>{
    await new Promise<void>(accept=>server.close(()=>accept()));
    vi.unstubAllGlobals();vi.unstubAllEnvs();
    expect(blocked).not.toHaveBeenCalled();
  });
  it.each([['STRAGY_LOCAL_TOOLS','0'],['STRAGY_SIMULATION_LAB','0'],['STRAGY_SIMULATION_SESSIONS','0'],['RENDER','true'],['TRUST_PROXY','1']])('requires a local opt-in; denied for %s=%s',async(key,value)=>{
    vi.stubEnv(key,value);
    expect((await request(server).get('/api/ai/status')).body.chartSessionAvailable).not.toBe(true);
    await post().send(sample).expect(403);
  });
  it('serves only an explicit synthetic same-origin request and never silently switches routes',async()=>{
    expect((await request(server).get('/api/ai/status')).body.chartSessionAvailable).toBe(true);
    const r=await post().send(sample).expect(200).expect('Cache-Control','no-store');
    expect(sessionResult(r.body,sample).coverage.evaluated).toBe(6);
    await post().set('Origin','https://example.invalid').send(sample).expect(403);
    await request(server).post(url).send(sample).expect(403);
    for(const path of ['chart-simulation','chart-similarity','chart-events']){
      vi.stubEnv('STRAGY_SIMULATION_EVENTS','1');
      await request(server).post('/api/v2/'+path).set('Origin',origin).send(sample).expect(422);
    }
    for(const change of [{interval:'30m'},{asKnownAt:undefined},{session:undefined},{zone:'UTC'},{image:'png'}]){
      await post().send({...sample,...change}).expect(422);
    }
  });
});

describe('single-session replay, separate market and publication times',()=>{
  it.each([{interval:'1m'},{interval:'5M'},{interval:'1D'},{interval:'15m',window:40},{window:75},{window:0},{session:'2026-08-06'},
    {universe:'NSE'},{universe:'NIFTY_50'},{displayZone:'America/New_York'},{displayZone:'UTC'},
    {asOf:'2026-08-05T15:30:00'},{asKnownAt:'2026-08-05T14:18:00+05:30'},{asKnownAt:'2026-08-05T15:32:00+05:30'},
    {asOf:'2026-08-05T10:00:00Z'},{asOf:'2026-08-05T15:29:60+05:30'},{asOf:'2026-08-05T15:30:00+05:00'},
    {condition:{indicator:'RSI',period:2,direction:'above',threshold:40.82559981156073},minScore:0},
    {minScore:0},{condition:{indicator:'EMA',period:20,direction:'above'}},{trace:Array(48).fill(0.25)},
    {trace:Array.from({length:128},(_,i)=>i===1?1:0.5+i*1e-8)},{trace:[0.1,0.9]},{prices:[]},{symbols:[]},{source:'observed'}])
    ('rejects missing, unsupported or ambiguous inputs %#',change=>{
      expect(SessionQuery.safeParse({...sample,...change}).success).toBe(false);
    });
  it('walks the exact menu in both clocks and preserves each publication and price cutoff',()=>{
    const counts:Record<string,number[]>={
      '09:10:00':[0,0,0,0,0,0,0],'09:20:00':[0,0,0,0,0,0,0],
      '10:57:30':[6,6,6,6,6,6,6],'14:16:00':[3,4,5,5,6,6],'15:30:00':[0,4,5,6,6],'16:00:00':[6],
    };
    for(const interval of sessionIntervals)for(const window of sessionWindows(interval))for(const p of priceTimes){
      for(const [j,k] of knownTimes(p).entries()){
        const results=sessionZones.map(zone=>{
          const q={...sample,interval,window,displayZone:zone,asOf:stamp(p,zone),asKnownAt:stamp(k,zone)};
          const r=sessionResult(scanChartSession(q),q);
          const n5=[0,1,20,60,75,75][priceTimes.indexOf(p)],n=interval==='5m'?n5:Math.floor(n5/3);
          expect(r.expectedBars).toBe(n);
          expect(r.coverage.evaluated).toBe(n>=window?counts[p][j]:0);
          expect(r.matches.every(h=>h.through===r.expectedThrough&&h.through<=r.asOf)).toBe(true);
          const receipt=sessionReceipt(r);
          const item=journalItem('chart',receipt,[]);
          expect(Boolean(item)).toBe(r.coverage.evaluated>0);
          expect(JSON.stringify(receipt)).not.toMatch(/trace|png|base64/i);
          return {...r,displayZone:null};
        });
        expect(results[0]).toEqual(results[1]);
      }
    }
  },20000);
  it('does not admit a delayed interior constituent or any still-in-progress candle',()=>{
    const r=scanChartSession({...sample,interval:'15m',asOf:stamp('14:16:00','Asia/Kolkata'),asKnownAt:stamp('14:16:00','Asia/Kolkata')});
    expect(r.expectedThrough).toBe('2026-08-05T08:45:00.000Z');
    expect(r.members.map(m=>m.reason)).toEqual(['fresh','fresh','stale','gap','gap','fresh']);
    expect(r.members[4].missingEnds).toEqual(['2026-08-05T08:40:00.000Z']);
    expect(r.matches.every(h=>h.bars===20&&h.start==='2026-08-05T04:00:00.000Z')).toBe(true);
  });
  it('compares full-session corrected values only when published, never fills rule history from overnight',()=>{
    const q={...sample,interval:'15m',minScore:0,condition:{indicator:'SMA',period:10,direction:'above'}};
    const before={...q,asKnownAt:stamp('15:31:00','Asia/Kolkata')};
    const earlier=scanChartSession(before),saved=sessionReceipt(earlier);
    expect(earlier.matches.some(h=>h.ticker==='IN06')).toBe(false);
    const after=scanChartSession({...q,asKnownAt:stamp('15:35:00','Asia/Kolkata')});
    expect(after.matches.find(h=>h.ticker==='IN06')?.ruleEvidence).toMatchObject({close:176.26,historyBars:25});
    expect(earlier.members[5].historyChecksum).not.toEqual(after.members[5].historyChecksum);
    expect(earlier.members[0].historyChecksum).toEqual(after.members[0].historyChecksum);
    expect(sessionReceipt(scanChartSession(before))).toEqual(saved);
    const insufficient=scanChartSession({...q,condition:{indicator:'RSI',period:25,threshold:50,direction:'above'}});
    expect(insufficient.coverage).toMatchObject({evaluated:0,unavailable:6,conditionMiss:0});
    expect(insufficient.members.every(m=>m.reason==='insufficient-history'&&m.historyBars===25)).toBe(true);
    const zero=scanChartSession({...q,condition:{indicator:'RSI',period:24,threshold:100,direction:'above'}});
    expect(zero.coverage).toMatchObject({evaluated:6,qualified:0,conditionMiss:6});
    expect(journalItem('chart',sessionReceipt(zero),[])?.lines[0]).toContain('15:41:00');
  });
  it('sorts on unrounded score, even if two qualifying shapes display the same value',()=>{
    const pattern=(id:number)=>minmax(resample(demoIntradaySession(id,sample.asOf,sample.asKnownAt,'5m').bars.slice(-20).map(b=>b.close)))!;
    const a=pattern(920001),b=pattern(920002);
    const trace=a.map((x,i)=>0.452*x+0.548*b[i]);
    const r=scanChartSession({...sample,trace});
    expect(r.matches.filter(h=>h.symbolId<=920002).map(h=>[h.ticker,h.score])).toEqual([['IN02',85.6],['IN01',85.6]]);
  });
  it('does not display mismatched settings, unearned scores or incoherent session evidence',()=>{
    const r=scanChartSession(sample);
    for(const mutate of [
      (x:typeof r)=>x.matches[0].score=100,(x:typeof r)=>x.matches[0].trace=Array(48).fill(0.2),
      (x:typeof r)=>x.matches[1].symbolId=x.matches[0].symbolId,(x:typeof r)=>x.members[0].through=null,
      (x:typeof r)=>x.asKnownAt=x.close,(x:typeof r)=>x.open=x.close,(x:typeof r)=>x.expectedThrough=null,
      (x:typeof r)=>x.coverage.evaluated--,(x:typeof r)=>x.members[1].missingEnds=[x.close],
      (x:typeof r)=>x.matches[0].start=x.matches[0].through,(x:typeof r)=>x.expectedBars--,
    ]){
      const fake=structuredClone(r);mutate(fake);
      expect(()=>sessionResult(fake,sample)).toThrow();
    }
    const receipt=sessionReceipt(r);
    expect(journalItem('chart',r,[])).toBeUndefined();
    expect(journalItem('chart',{...receipt,trace:[0,1]},[])).toBeUndefined();
    expect(journalItem('chart',{...receipt,method:'unknown'},[])).toBeUndefined();
    expect(journalItem('chart',{...receipt,mode:'real'},[])).toBeUndefined();
  });
});
