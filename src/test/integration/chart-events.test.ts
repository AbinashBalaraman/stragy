import {once} from 'node:events';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import request from 'supertest';
import {describe,it,expect,vi,afterEach,beforeEach} from 'vitest';
import {createApp} from '../../server/app';
import {parseConfig} from '../../server/config';
import {scanChartEvents} from '../../server/backtest/chartEvents';
import {EVENT_SCOPE,EventQuery,validEvents,eventDays,eventKnowledge,eventBases} from '../../shared/chartEvents';
import {journalItem} from '../../client/researchJournal';

const url='/api/v2/chart-events';
const sample={interval:'1D',window:40,universe:EVENT_SCOPE,asOf:'2026-08-05',asKnownOn:'2026-08-12',basis:'split-and-cash',
  trace:Array.from({length:48},(_,i)=>(1+Math.cos(i/6))/2)};
describe('dated-event visitor contract',()=>{
  let server:Server,origin:string;
  const post=()=>request(server).post(url).set('Origin',origin);
  const blocked=vi.fn(()=>{throw new Error('No external data');});
  beforeEach(async()=>{
    vi.stubGlobal('fetch',blocked);
    vi.stubEnv('STRAGY_LOCAL_TOOLS','1');
    vi.stubEnv('STRAGY_SIMULATION_LAB','1');
    vi.stubEnv('STRAGY_SIMULATION_EVENTS','1');
    const app=await createApp({config:parseConfig({HOST:'127.0.0.1',NODE_ENV:'production',EXPOSURE_MODE:'demo-public',DATA_MODE:'demo'})});
    server=app.listen(0,'127.0.0.1');await once(server,'listening');
    origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  });
  afterEach(async()=>{
    await new Promise<void>(accept=>server.close(()=>accept()));
    vi.unstubAllGlobals();vi.unstubAllEnvs();
    expect(blocked).not.toHaveBeenCalled();
  });
  it.each([['STRAGY_LOCAL_TOOLS','0'],['STRAGY_SIMULATION_LAB','0'],['STRAGY_SIMULATION_EVENTS','0'],['RENDER','true'],['TRUST_PROXY','1']])('requires a local opt-in; denied for %s=%s',async(key,value)=>{
    vi.stubEnv(key,value);
    expect((await request(server).get('/api/ai/status')).body.chartEventsAvailable).not.toBe(true);
    await post().send(sample).expect(403);
  });
  it('isolates local requests from other endpoints and never accepts an implicit basis',async()=>{
    const r=await post().send(sample).expect(200).expect('Cache-Control','no-store');
    expect(r.body.events.members.map((m:{ticker:string})=>m.ticker)).toEqual(['EV01','EVNEW','EV03','EV04','EV02','EV08']);
    await post().set('Origin','https://example.invalid').send(sample).expect(403);
    await request(server).post(url).send(sample).expect(403);
    await post().send({...sample,basis:undefined}).expect(422);
    await request(server).post('/api/v2/chart-simulation').set('Origin',origin).send(sample).expect(422);
    await request(server).post('/api/v2/chart-similarity').set('Origin',origin).send(sample).expect(422);
  });
});
describe('separate roster and price provenance',()=>{
  it.each([{asOf:'2026-08-01'},{asKnownOn:'2026-07-31'},{basis:'total-return'},{basis:undefined},{asKnownOn:undefined},
    {interval:'5m'},{universe:'ALL'},{shares:10},{roster:[]},{prices:[]},{image:'invented'},{trace:[1,2]},
    {asKnownOn:'2026-08-07'},{minScore:10}])('rejects invalid scope %o',change=>{
    expect(EventQuery.safeParse({...sample,...change}).success).toBe(false);
  });
  it('checks all 18 dated bases, every shape window and a complete-history study; no lookahead',()=>{
    const unique=new Set<string>();
    for(const asOf of eventDays)for(const asKnownOn of eventKnowledge(asOf))for(const basis of eventBases){
      for(const window of [20,40,60,120]){
        const result=scanChartEvents({...sample,asOf,asKnownOn,basis,window,condition:{indicator:'EMA',period:252,direction:'above'},minScore:0});
        const {coverage,events,matches}=result;
        expect(coverage.requested).toBe(6);
        expect(validEvents(events,asOf,asKnownOn,basis,window,coverage.unavailable,matches)).toBe(true);
        expect(coverage.evaluated).toBe(asOf==='2026-08-05'&&asKnownOn===asOf?5:6);
        expect(matches.every(m=>m.ruleEvidence?.historyBars===320&&m.through===asOf)).toBe(true);
        expect(journalItem('chart',result,[])?.lines[0]).toContain(asKnownOn);
        unique.add(events.checksum);
      }
    }
    expect(unique.size).toBe(18);
  },15000);
  it('does not borrow a reused ticker history, retain a missing row or rewrite a prior receipt',()=>{
    const early=scanChartEvents({...sample,asOf:'2026-07-31',asKnownOn:'2026-07-31'});
    const saved=journalItem('chart',early,[]);
    expect(early.events.members.find(m=>m.ticker==='EV02')?.symbolId).toBe(910002);
    const partial=scanChartEvents({...sample,asKnownOn:sample.asOf});
    const current=scanChartEvents(sample);
    expect(partial.matches.some(m=>m.symbolId===910003)).toBe(false);
    expect(current.matches.some(m=>m.symbolId===910003)).toBe(true);
    expect(current.events.members.find(m=>m.ticker==='EV02')?.symbolId).toBe(910007);
    expect(current.events.members.find(m=>m.ticker==='EVNEW')?.symbolId).toBe(910002);
    expect(JSON.stringify(saved)).not.toMatch(/trace|EVNEW|910007/);
    expect(journalItem('chart',early,[])).toEqual(saved);
  });
  it('rejects substitutions of a same-count ID, effective date or price basis at the UI boundary',()=>{
    const {events,matches}=scanChartEvents(sample);
    const valid=(e:typeof events)=>validEvents(e,sample.asOf,sample.asKnownOn,sample.basis,40,0,matches);
    expect(valid(events)).toBe(true);
    expect(valid({...events,version:2})).toBe(false);
    expect(valid({...events,effectiveFrom:'2026-08-06'})).toBe(false);
    expect(valid({...events,basis:'raw'})).toBe(false);
    const swap=structuredClone(events);swap.members[4].symbolId=910002;
    expect(valid(swap)).toBe(false);
    const future=structuredClone(events);future.members[1].actions[0].priorKnownAt='2026-08-13';
    expect(valid(future)).toBe(false);
  });
});
