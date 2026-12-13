import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { describe,it,expect,vi,afterEach,beforeEach } from 'vitest';
import { createApp } from '../../server/app';
import { parseConfig } from '../../server/config';
import { matchesMarketIntent } from '../../server/ai/marketIntent';
import { parseMarketToolCall } from '../../shared/contracts/market-tools';
import { examples } from '../../client/marketTools';

const backtest = {template:'rsi_mean_reversion',ticker:'INFY',start:'2026-06-01',end:'2026-07-15',simulations:10};
const screen = {universe:'NIFTY_50',symbolIds:[9,11,12],query:'RSI(14) above 60',date:'2026-07-15'};
const run = 'Backtest the rsi_mean_reversion template on INFY from 2026-06-01 through 2026-07-15 with 10 simulations.';
const scan = 'Scan NIFTY_50 symbol IDs 9,11,12 for RSI(14) above 60 on 2026-07-15.';
function bound(text:string,name:string,args:unknown) {
  const parsed = parseMarketToolCall(name,args);
  return parsed.success && matchesMarketIntent(text,parsed.data);
}

describe('native jobs require an exact independently parsed request',()=>{
  it('accepts complete user intent for scoped scans and single-instrument simulations',()=>{
    expect(bound(run,'market_backtest',backtest)).toBe(true);
    expect(bound(scan,'market_scan',screen)).toBe(true);
  });
  it.each([
    ['Can I get a live quote for INFY?', 'market_backtest',backtest],
    [run,'market_backtest',{...backtest,ticker:'TCS'}],
    [run,'market_backtest',{...backtest,end:undefined}],
    [run,'market_backtest',{...backtest,simulations:100}],
    [run,'market_backtest',{...backtest,template:'reliance_supertrend_ema_volume'}],
    [run,'market_backtest',{...backtest,includeLedger:true}],
    [run+' But wait until I confirm.','market_backtest',backtest],
    [scan,'market_scan',{...screen,symbolIds:undefined}],
    [scan,'market_scan',{...screen,symbolIds:[9,11]}],
    [scan,'market_scan',{...screen,universe:'ALL'}],
    [scan,'market_scan',{...screen,query:'RSI(14) below 60'}],
    [scan,'market_scan',{...screen,date:'2026-07-17'}],
    [scan,'market_status',{}],
  ] as const)('refuses an altered task: %s / %s',(text,name,args)=>{
    expect(bound(text,name,args)).toBe(false);
  });
});

describe('loopback market tool boundary',()=>{
  let server:Server, origin:string;
  const path='/api/v2/market-tools';
  const send=(text:string,key=randomUUID(),trusted=false)=>request(server).post(path).set('Origin',origin).set('Idempotency-Key',key).send({request:text,trusted});
  const outbound = vi.fn(()=>{throw new Error('Unexpected external request.');});
  beforeEach(async()=>{
    vi.stubGlobal('fetch',outbound);
    vi.stubEnv('STRAGY_LOCAL_TOOLS','1');
    const app = await createApp({config:parseConfig({HOST:'127.0.0.1',EXPOSURE_MODE:'demo-public',NODE_ENV:'test',DATA_MODE:'demo'})});
    server=app.listen(0,'127.0.0.1');
    await once(server,'listening');
    origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
  });
  afterEach(async()=>{
    await new Promise<void>(done=>server.close(()=>done()));
    vi.unstubAllEnvs(); vi.unstubAllGlobals();
    expect(outbound).not.toHaveBeenCalled();
  });
  it('checks demo flags, rejects duplicate and cross-origin calls',async()=>{
    const key=randomUUID();
    const accepted=await send('market_status {}',key).expect(200);
    expect(accepted.body).toMatchObject({status:'ok',method:'direct',result:{tool:'market_status',evidence:{mode:'demo'}}});
    await send('market_status {}',key).expect(409);
    await send('market_status {}').set('Origin','https://example.invalid').expect(403);
    vi.stubEnv('RENDER','true');
    await send('market_status {}').expect(403);
    vi.stubEnv('RENDER',undefined);vi.stubEnv('STRAGY_LOCAL_TOOLS',undefined);
    await send('market_status {}').expect(403);
  });
  it('verifies menu commands, jobs gated, quote unavailable, and no spontaneous AI',async()=>{
    for (const [name,[,args]] of Object.entries(examples)) {
      const res = await send(name+' '+JSON.stringify(args)).expect(200);
      if (name==='market_backtest'||name==='market_scan') {
        expect(res.body.message).toContain('No job was started');continue;
      }
      expect(res.body.result.tool).toBe(name);
      expect(res.body.status).toBe(name==='market_quote'?'unavailable':'ok');
      expect(res.body.message).not.toMatch(/undefined|NaN|\[object Object\]/);
    }
    const locked = await send(run).expect(200);expect(locked.body.status).toBe('error');
    expect((await send('market_unknown {}')).body.status).toBe('error');
    expect((await send('market_status {"other":1}')).body.status).toBe('error');
  });
});
