import {once} from 'node:events';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import request from 'supertest';
import {describe,it,expect,vi,afterEach,beforeEach} from 'vitest';
import {createApp} from '../../server/app';
import {parseConfig} from '../../server/config';
import {scanChartCalendar} from '../../server/backtest/chartSession';
import {sessionZones,sessionWindows,sessionIntervals} from '../../shared/chartSession';
import {CALENDAR_SCOPE,CalendarQuery,calendarReceipt,calendarResult,calendarDays,calendarStamp,calendarKnown,calendarCutoff} from '../../shared/chartCalendar';
import {journalItem} from '../../client/researchJournal';

const url='/api/v2/chart-calendar';
const [closed,short,regular]=calendarDays;
const sample=CalendarQuery.parse({interval:'15m',window:20,universe:CALENDAR_SCOPE,session:regular,displayZone:'Asia/Kolkata',
  asOf:'2026-08-10T15:30:00+05:30',asKnownAt:'2026-08-10T15:41:00+05:30',trace:Array.from({length:48},(_,i)=>(1+Math.cos(i/6))/2)});
describe('multi-session visitor contract',()=>{
  let server:Server,origin:string;
  const post=()=>request(server).post(url).set('Origin',origin);
  const blocked=vi.fn(()=>{throw new Error('No external data');});
  beforeEach(async()=>{
    vi.stubGlobal('fetch',blocked);
    vi.stubEnv('STRAGY_LOCAL_TOOLS','1');
    vi.stubEnv('STRAGY_SIMULATION_LAB','1');
    vi.stubEnv('STRAGY_SIMULATION_SESSIONS','1');
    vi.stubEnv('STRAGY_SIMULATION_CALENDAR','1');
    const app=await createApp({config:parseConfig({HOST:'127.0.0.1',NODE_ENV:'production',EXPOSURE_MODE:'demo-public',DATA_MODE:'demo'})});
    server=app.listen(0,'127.0.0.1');await once(server,'listening');
    origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  });
  afterEach(async()=>{
    await new Promise<void>(accept=>server.close(()=>accept()));
    vi.unstubAllGlobals();vi.unstubAllEnvs();
    expect(blocked).not.toHaveBeenCalled();
  });
  it.each([['STRAGY_LOCAL_TOOLS','0'],['STRAGY_SIMULATION_LAB','0'],['STRAGY_SIMULATION_SESSIONS','0'],['STRAGY_SIMULATION_CALENDAR','0'],['RENDER','true'],['TRUST_PROXY','1']])('requires a local opt-in; denied for %s=%s',async(key,value)=>{
    vi.stubEnv(key,value);
    expect((await request(server).get('/api/ai/status')).body.chartCalendarAvailable).not.toBe(true);
    await post().send(sample).expect(403);
  });
  it('strictly isolates the opt-in and request type',async()=>{
    expect((await request(server).get('/api/ai/status')).body.chartCalendarAvailable).toBe(true);
    const r=await post().send(sample).expect(200).expect('Cache-Control','no-store');
    expect(calendarResult(r.body,sample).coverage.evaluated).toBe(6);
    await post().set('Origin','https://example.invalid').send(sample).expect(403);
    await request(server).post(url).send(sample).expect(403);
    for(const path of ['chart-simulation','chart-similarity','chart-session']){
      await request(server).post('/api/v2/'+path).set('Origin',origin).send(sample).expect(422);
    }
    for(const change of [{interval:'30m'},{asKnownAt:undefined},{session:undefined},{source:'observed'},{image:'png'}]){
      await post().send({...sample,...change}).expect(422);
    }
    vi.stubEnv('STRAGY_SIMULATION_CALENDAR','0');
    const disabled=(await request(server).get('/api/ai/status')).body;
    expect(disabled.chartSessionAvailable).toBe(true);
    expect(disabled.chartCalendarAvailable).toBe(false);
  });
});
describe('synthetic calendar shape and study safety',()=>{
  it.each([{interval:'1D'},{interval:'1m'},{window:40},{session:'2026-08-05'},{session:closed},{universe:'NSE'},
    {displayZone:'UTC'},{asKnownAt:'2026-08-10T15:32:00+05:30'},{asOf:'2026-08-10T15:30:00Z'},
    {asKnownAt:'2026-08-07T11:00:00+05:30'},{asKnownAt:'2026-08-11T15:41:00+05:30'},
    {condition:{indicator:'RSI',period:30,direction:'above',threshold:53}},{minScore:55},
    {calendar:[]},{trace:new Array(48).fill(0.5)},{session:'2026-08-09'},{universe:'SESSION_DEMO'}])
    ('refuses unsupported or contradictory selections %#',change=>{
      expect(CalendarQuery.safeParse({...sample,...change}).success).toBe(false);
    });
  it('checks every explicit session / knowledge / cadence / window / clock combination and both session endpoints',()=>{
    let count=0;
    for(const interval of sessionIntervals)for(const window of sessionWindows(interval))for(const session of calendarDays){
      for(const [index,k] of calendarKnown(session).entries()){
        const reports=sessionZones.map(displayZone=>{
          count++;
          const q={...sample,session,interval,window,displayZone,asOf:calendarStamp(session+'T'+calendarCutoff(session),displayZone),asKnownAt:calendarStamp(k,displayZone)};
          const r=calendarResult(scanChartCalendar(q),q);
          const expected=interval==='5m'?{[closed]:75,[short]:95,[regular]:170}:{[closed]:25,[short]:31,[regular]:56};
          const opens=interval==='5m'?{[short]:[0,3,4,4,4,4,6],[regular]:[0,3,4,6]}:{[short]:[5,5,5,5,5,5,6],[regular]:[0,4,5,6]};
          expect(r.expectedBars).toBe(expected[session]);
          expect(r.coverage.evaluated).toBe(session===closed?0:opens[session][index]);
          expect(r.matches.every(h=>h.through===r.expectedThrough&&h.through<=r.asOf)).toBe(true);
          const receipt=calendarReceipt(r),record=journalItem('chart',receipt,[]);
          expect(Boolean(record)).toBe(r.coverage.evaluated>0);
          expect(JSON.stringify(receipt)).not.toMatch(/trace|image|png|base64/i);
          if(record)expect(record.lines.join(' ')).toContain('2026-08-06 · closed · no bars expected');
          if(session===closed){
            expect(r.expectedThrough).toBeNull();
            expect(r.members.every(m=>!m.through&&!m.sourceThrough&&!m.historyBars&&!m.missingEnds.length&&m.reason==='closed-session')).toBe(true);
          }
          if(session===short&&interval==='15m'){
            expect(r.schedule[2]).toMatchObject({expectedBars:6,discardedSourceBars:2,expectedThrough:'2026-08-07T05:15:00.000Z',close:'2026-08-07T05:25:00.000Z'});
            expect(r.matches[0].start).toBe('2026-08-05T06:45:00.000Z');
          }
          return {...r,displayZone:null};
        });
        expect(reports[0]).toEqual(reports[1]);
      }
    }
    expect(count).toBe(152);
  },20000);
  it('uses a correction outside the shape and the current session only in the longer study history',()=>{
    const early={...sample,asKnownAt:'2026-08-10T15:31:00+05:30'};
    const late={...sample,asKnownAt:'2026-08-10T15:35:00+05:30'};
    const above={condition:{indicator:'RSI',period:30,direction:'above',threshold:53},minScore:0};
    const before=scanChartCalendar({...early,...above});
    const after=scanChartCalendar({...late,...above});
    const lower=scanChartCalendar({...late,...above,condition:{...above.condition,direction:'below'}});
    const a=before.matches.find(m=>m.ticker==='CA06')!,b=lower.matches.find(m=>m.ticker==='CA06')!;
    expect(a.ruleEvidence?.historyBars).toBe(56);
    expect(a.ruleEvidence?.value).toBeCloseTo(53.1413339354,7);
    expect(b.ruleEvidence?.value).toBeCloseTo(52.7861160836,7);
    expect(a.provenance.checksum).toBe(b.provenance.checksum);
    expect(a.ruleEvidence?.checksum).not.toBe(b.ruleEvidence?.checksum);
    expect(after.matches.some(m=>m.ticker==='CA06')).toBe(false);
    expect(scanChartCalendar({...early,...above})).toEqual(before);
    const insufficient=scanChartCalendar({...sample,...above,condition:{...above.condition,period:56}});
    expect(insufficient.members.every(m=>m.reason==='insufficient-history')).toBe(true);
    expect(journalItem('chart',calendarReceipt(insufficient),[])).toBeUndefined();
  });
  it('interprets a missing publication differently from a scheduled closure and a discarded five-minute tail',()=>{
    const q={...sample,asKnownAt:'2026-08-10T15:35:00+05:30'};
    const five=scanChartCalendar({...q,interval:'5m'}),fifteen=scanChartCalendar(q);
    expect(five.members[1].missingEnds).toEqual(['2026-08-07T05:25:00.000Z']);
    expect(fifteen.members[1].reason).toBe('fresh');
    for(const r of [five,fifteen]){
      expect(r.members[3].missingEnds).toEqual(['2026-08-07T04:40:00.000Z']);
      expect(r.members[3].reason).toBe('gap');
      expect(r.schedule.filter(d=>d.kind==='closed').map(d=>d.date)).toEqual(['2026-08-06','2026-08-08','2026-08-09']);
      expect(r.matches.some(m=>m.ticker==='CA04')).toBe(false);
    }
  });
  it('rejects substituted calendars, rows, dates and traces before a receipt is emitted',()=>{
    const r=scanChartCalendar(sample);
    for(const mutate of [
      (x:typeof r)=>x.schedule[1].kind='regular',(x:typeof r)=>x.schedule.splice(3,1),
      (x:typeof r)=>x.schedule[2].discardedSourceBars=0,(x:typeof r)=>x.schedule[2].expectedBars++,
      (x:typeof r)=>x.members[0].missingEnds=['2026-08-06T06:30:00.000Z'],
      (x:typeof r)=>x.members[1].ticker='CA01',(x:typeof r)=>x.matches[0].start=x.asOf,
      (x:typeof r)=>x.asKnownAt=x.asOf,(x:typeof r)=>x.matches[0].trace.fill(.2),
    ]){
      const fake=structuredClone(r);mutate(fake);
      expect(()=>calendarResult(fake,sample)).toThrow();
    }
    const receipt=calendarReceipt(r);
    expect(journalItem('chart',r,[])).toBeUndefined();
    expect(journalItem('chart',{...receipt,universe:'SESSION_DEMO'},[])).toBeUndefined();
    expect(journalItem('chart',{...receipt,schedule:[]},[])).toBeUndefined();
  });
});
