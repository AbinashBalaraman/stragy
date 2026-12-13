import {once} from 'node:events';
import type {Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import request from 'supertest';
import {describe,it,expect,vi,afterEach,beforeEach} from 'vitest';
import {createApp} from '../../server/app';
import {parseConfig} from '../../server/config';
import {SimulationQuery,SIM_SCOPE,verifySimulation} from '../../shared/chartSimulation';

const url='/api/v2/chart-simulation';
const valid={interval:'1D',window:120,universe:SIM_SCOPE,asOf:'2026-08-06',
  trace:Array.from({length:48},(_,i)=>i/47)};
describe('simulation is a deliberately separate opt-in local workspace',()=>{
  let server:Server, origin:string;
  const post=()=>request(server).post(url).set('Origin',origin);
  const flags=()=>request(server).get('/api/ai/status');
  const blocked=vi.fn(()=>{throw new Error('No external data');});
  beforeEach(async()=>{
    vi.stubGlobal('fetch',blocked);
    vi.stubEnv('STRAGY_LOCAL_TOOLS','1');
    vi.stubEnv('STRAGY_SIMULATION_LAB','1');
    const app=await createApp({config:parseConfig({HOST:'127.0.0.1',NODE_ENV:'production',EXPOSURE_MODE:'demo-public',DATA_MODE:'demo'})});
    server=app.listen(0,'127.0.0.1');await once(server,'listening');
    origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  });
  afterEach(async()=>{
    await new Promise<void>(accept=>server.close(()=>accept()));
    vi.unstubAllGlobals();vi.unstubAllEnvs();
    expect(blocked).not.toHaveBeenCalled();
  });
  it.each([['STRAGY_LOCAL_TOOLS','0'],['STRAGY_SIMULATION_LAB','0'],['RENDER','true'],['TRUST_PROXY','1']])('is absent with %s=%s',async(key,value)=>{
    vi.stubEnv(key,value);
    expect((await flags()).body.chartSimulationAvailable).toBeUndefined();
    await post().send(valid).expect(403);
  });
  it('does not accept cross-origin, missing-origin or unregistered dates',async()=>{
    expect((await flags()).body.chartSimulationAvailable).toBe(true);
    await post().set('Origin','https://test.invalid').send(valid).expect(403);
    await request(server).post(url).send(valid).expect(403);
    await post().send({...valid,asOf:'2026-08-08'}).expect(422);
    await post().send({...valid,interval:'5m'}).expect(422);
    await post().send({...valid,universe:'NSE'}).expect(422);
    await request(server).post('/api/v2/chart-similarity').set('Origin',origin).send(valid).expect(422);
  });
});
describe('only a structured daily trace is admitted',()=>{
  it('admits confirmed daily filters and shape-only controls',()=>{
    expect(SimulationQuery.safeParse(valid).success).toBe(true);
    expect(SimulationQuery.safeParse({...valid,minScore:70,condition:{indicator:'RSI',period:14,direction:'above',threshold:50}}).success).toBe(true);
  });
  it.each([{asOf:undefined},{minScore:1},{condition:{indicator:'SMA',period:200,direction:'below'}},
    {interval:'1M'},{trace:Array(48).fill(1)},{trace:[0,1]},{trace:[...valid.trace,Infinity]},
    {approved:true},{symbolId:900001},{memberships:[]},{image:'synthetic'},{imageName:'private.png'},
    {method:'live'},{historyBars:20},{series:[]},{window:320},{limit:30}])('rejects %o',change=>{
    expect(SimulationQuery.safeParse({...valid,...change}).success).toBe(false);
  });
  it('rejects inconsistent counts, excluded IDs, stale dates or swapped names',()=>{
    const days:string[]=[];
    for(let d=Date.UTC(2026,7,6);days.length<320;d-=86400000){
      if(new Date(d).getUTCDay()%6)days.push(new Date(d).toISOString().slice(0,10));
    }
    const evidence={historyBars:320 as const,historyStart:days[319],checksum:'a'.repeat(64),projectionChecksum:'b'.repeat(64),
      reasons:{missing:1,interval:1,stale:1}};
    const row={symbolId:900488,ticker:'SIM0488',start:days[119]};
    expect(verifySimulation(evidence,valid.asOf,120,3,[row])).toBe(true);
    expect(verifySimulation(evidence,valid.asOf,120,0,[row])).toBe(false);
    expect(verifySimulation(evidence,'2026-08-05',120,3,[row])).toBe(false);
    for(const wrong of [{symbolId:900503,ticker:'SIM0503'},{symbolId:900106,ticker:'SIM0106'},
      {symbolId:901012,ticker:'SIM1012'},{symbolId:11,ticker:'TCS'},{ticker:'SIM0489'},{start:days[120]},{ruleEvidence:{historyBars:319}}]){
      expect(verifySimulation(evidence,valid.asOf,120,3,[{...row,...wrong}])).toBe(false);
    }
  });
});
