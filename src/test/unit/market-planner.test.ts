import { afterEach, describe, expect, it, vi } from 'vitest';
import { marketToolDefinitions, type MarketToolCall } from '../../shared/contracts/market-tools';
import { openRouterConsent } from '../../server/ai/consent';
import { OPENROUTER_CATALOG, OPENROUTER_MUSE_FREE } from '../../server/ai/openRouterFree';
import { planMarketTool } from '../../server/ai/planMarketTool';
import * as provider from '../../server/ai/provider';

const cases: MarketToolCall[] = [
  {name:'market_status',args:{}}, {name:'market_universes',args:{}},
  {name:'market_symbols',args:{query:'TCS'}}, {name:'market_strategy',args:{}},
  {name:'market_parse',args:{rule:'RSI 14 below 30'}}, {name:'market_calendar',args:{date:'2026-07-10'}},
  {name:'market_movers',args:{rows:2}}, {name:'market_trends',args:{rows:2}},
  {name:'market_quote',args:{tickers:['TCS']}}, {name:'market_series',args:{ticker:'TCS'}},
  {name:'market_scan',args:{query:'RSI 14 below 30'}}, {name:'market_backtest',args:{template:'rsi',ticker:'TCS'}},
];
const row = {
  id:OPENROUTER_MUSE_FREE,canonical_slug:'meta/muse-ember-1.1-20261208',expiration_date:null,
  pricing:{prompt:'0',completion:'0'},endpoints:['/api/v1/chat/completions'],
  reasoning:{mandatory:true,supported_efforts:['minimal']},
  supported_parameters:['max_tokens','temperature','response_format','reasoning','tools','tool_choice'],
};
const call = (name:string,args:unknown)=>({type:'function',id:'fixture',function:{name,arguments:JSON.stringify(args)}});
const reply = (...calls:unknown[])=>({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:calls}}]});
const run = (text:string)=>openRouterConsent.run('allowed',()=>planMarketTool(text));

function setup(response:unknown, record=row) {
  // Synthetic config, no process environment or external network.
  const config = provider.resolveAIConfig({
    AI_PROVIDER:'openrouter',AI_MODEL:row.id,AI_COST_POLICY:'free-only',
    OPENROUTER_API_KEY:'synthetic-only',AI_MAX_REQUESTS_PER_HOUR:'100',
  });
  vi.spyOn(provider,'resolveAIConfig').mockReturnValue(config);
  const fetch=vi.fn(async (url:string,_init:RequestInit)=>Response.json(url===OPENROUTER_CATALOG?{data:[record]}:response));
  vi.stubGlobal('fetch',fetch);
  return fetch;
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('isolated local market planning',()=>{
  it.each(cases)('plans $name without execution or a second completion',async({name,args})=>{
    const fetch=setup(reply(call(name,args)));
    const request='Synthetic task for '+name;
    expect(await run(request)).toEqual({ok:true,method:'native',call:{name,arguments:args}});
    expect(fetch.mock.calls.map(([url])=>url)).toEqual([OPENROUTER_CATALOG,'https://openrouter.ai/api/v1/chat/completions']);
    const body=JSON.parse(String(fetch.mock.calls[1][1].body));
    expect(body.tools).toEqual(JSON.parse(JSON.stringify(marketToolDefinitions())));
    expect(body.tool_choice).toBe('auto');
    expect(body.messages).toEqual([{role:'system',content:expect.any(String)},{role:'user',content:JSON.stringify({request})}]);
    expect(body.provider).toMatchObject({allow_fallbacks:false,require_parameters:true,max_price:{prompt:0,completion:0,request:0}});
    expect(body.models).toBeUndefined();
  });
  it('refuses locked, blank, oversized and credential-like prompts before any fetch',async()=>{
    const fetch=setup(reply());
    expect((await planMarketTool('Find TCS')).ok).toBe(false);
    for(const text of ['','x'.repeat(4001),'API key=synthetic'])expect((await run(text)).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([
    reply(),reply(call('unknown',{})),reply(call('market_status',{extra:true})),
    reply(call('market_symbols',{})),reply(call('market_status',{}),call('market_status',{})),
    {choices:[{finish_reason:'stop',message:{content:'Not a call'}}]},
  ])('refuses unsafe or malformed selections without retrying',async(response)=>{
    const fetch=setup(response);
    expect(await run('Check market status')).toMatchObject({ok:false,error:expect.any(String)});
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('requires verified native tool support as well as zero pricing',async()=>{
    const fetch=setup(reply(),{...row,supported_parameters:row.supported_parameters.filter(k=>k!=='tool_choice')});
    expect((await run('Check market status')).ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe('compact tool contracts',()=>{
  it.each([
    ['Show price history for TCS as of 2026-07-15 last 3 bars.','market_series',{ticker:'TCS',asOf:'2026-07-15',limit:3}],
    ['Show movers for NIFTY_IT.','market_movers',{universe:'NIFTY_IT'}],
    ['Scan NIFTY_50 for close above SMA(20) on 2026-07-15 limit 3','market_scan',{query:'close above SMA(20)',universe:'NIFTY_50',date:'2026-07-15',limit:3}],
    ['Backtest reliance_supertrend_ema_volume on TCS from 2026-06-01 to 2026-07-15','market_backtest',{template:'reliance_supertrend_ema_volume',ticker:'TCS',start:'2026-06-01',end:'2026-07-15'}],
  ] as const)('removes unrequested options but leaves multiple real tool choices for %s',async(text,name,args)=>{
    const fetch=setup(reply(call(name,args)));
    expect((await run(text)).ok).toBe(true);
    const body=JSON.parse(String(fetch.mock.calls[1][1].body));
    expect(body.tools.length).toBeGreaterThan(1);
    expect(body.tools.length).toBeLessThanOrEqual(3);
    expect(body.tool_choice).toBe('auto');
    expect(JSON.parse(body.messages[1].content).verifiedFields).toEqual(args);
    const schema=body.tools.find((t:{function:{name:string}})=>t.function.name===name).function.parameters;
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(args).sort());
    expect(schema.required.sort()).toEqual(Object.keys(args).sort());
    expect(schema.additionalProperties).toBe(false);
    expect(JSON.stringify(schema)).not.toContain('const');
  });
});
