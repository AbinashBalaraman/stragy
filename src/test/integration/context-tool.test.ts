import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from '../../server/app';
import { parseConfig } from '../../server/config';
import { OPENROUTER_CATALOG, OPENROUTER_MUSE_FREE } from '../../server/ai/openRouterFree';
import { isContextCall } from '../../server/ai/contextTool';
import { strategy } from '../fixtures/research';

const model = OPENROUTER_MUSE_FREE;
const row = {id:model,canonical_slug:'meta/muse-ember-1.1-20261208',expiration_date:null,
  pricing:{prompt:'0',completion:'0'},endpoints:['/api/v1/chat/completions'],
  reasoning:{mandatory:true,supported_efforts:['minimal']},
  supported_parameters:['max_tokens','temperature','response_format','reasoning','tools','tool_choice']};
const token='offline-only-context-fixture-000000';
const headers={'X-Stragy-AI-Consent':'yes','X-Stragy-AI-Access':token,'X-Stragy-AI-Provider':'openrouter'};
const tool={id:'call_123',type:'function',function:{name:'get_research_context',arguments:'{}'}};
const reply=(calls:unknown[])=>({choices:[{finish_reason:'tool_calls',message:{role:'assistant',content:null,tool_calls:calls}}]});
const endpoint='/api/v2/research-chat';
const input={message:'/context',currentStrategy:strategy(),history:[{role:'user',text:'not for provider'}]};

async function setup(catalog=row, response=reply([tool])) {
  vi.stubEnv('OPENROUTER_API_KEY','mock-only');
  vi.stubEnv('AI_MODEL',model);
  vi.stubEnv('STRAGY_AI_ACCESS_TOKEN',token);
  const fetch=vi.fn(async (url:string, _init:RequestInit)=>Response.json(url===OPENROUTER_CATALOG?{data:[catalog]}:response));
  vi.stubGlobal('fetch',fetch);
  const app=await createApp({config:parseConfig({NODE_ENV:'production',DATA_MODE:'real',MARKET_PROVIDER:'yahoo',
    EXPOSURE_MODE:'public-research',AI_PROVIDER:'openrouter',AI_COST_POLICY:'free-only'})});
  return {app,fetch};
}
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

it('requires consent and requests exactly one bounded tool without sharing workspace or chat',async()=>{
  const {app,fetch}=await setup();
  const guest=await request(app).post(endpoint).send(input);
  expect(guest.body.method).toBe('unavailable');
  expect(fetch).not.toHaveBeenCalled();
  const res=await request(app).post(endpoint).set(headers).send(input);
  expect(res.body).toMatchObject({kind:'conversation',method:'external_ai',provider:{name:'get_research_context',aiGenerated:false}});
  expect(res.body.message).toContain('instrument #1');
  expect(res.body.message).toContain('No active screen was shared.');
  expect(fetch).toHaveBeenCalledTimes(2);
  const body=String(fetch.mock.calls[1][1].body);
  for(const text of [token,'Offline fixture','not for provider'])expect(body).not.toContain(text);
  const payload=JSON.parse(body);
  expect(payload.tools).toHaveLength(1);
  expect(payload.tool_choice).toEqual({type:'function',function:{name:'get_research_context'}});
  expect(payload.provider.allow_fallbacks).toBe(false);
  expect(payload.response_format).toBeUndefined();
});

it('does not send a completion for missing tool capability',async()=>{
  const {app,fetch}=await setup({...row,supported_parameters:row.supported_parameters.filter(k=>k!=='tool_choice')});
  const res=await request(app).post(endpoint).set(headers).send(input);
  expect(res.body.method).toBe('unavailable');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('never dispatches unknown, repeated, malformed or argument-bearing actions',async()=>{
  for(const calls of [[],[tool,tool],[{...tool,function:{...tool.function,name:'run_backtest'}}],
    [{...tool,function:{...tool.function,arguments:'{"symbol":1}'}}],[{...tool,function:{...tool.function,arguments:'null'}}]]) {
    expect(isContextCall(reply(calls))).toBe(false);
  }
  const {app,fetch}=await setup(row,reply([tool,tool]));
  const res=await request(app).post(endpoint).set(headers).send(input);
  expect(res.body.method).toBe('unavailable');
  expect(fetch).toHaveBeenCalledTimes(2);
});
