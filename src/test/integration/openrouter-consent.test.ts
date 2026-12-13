import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../server/app';
import { parseConfig } from '../../server/config';
import { TOKENROUTER_PRICING_URL, VERIFIED_FREE_MODEL } from '../../server/ai/freeModel';
import { OPENROUTER_CATALOG, OPENROUTER_FREE_MODEL } from '../../server/ai/openRouterFree';
import { strategy } from '../fixtures/research';

const pass = 'synthetic-for-unit-tests-only-0000000';
const key = 'fixture-private-key';
const message = 'Explain drawdown in plain English.';
const yes = { 'X-Stragy-AI-Access': pass, 'X-Stragy-AI-Consent': 'yes' };
const path = '/api/v2/research-chat';

async function setup(token = pass) {
  vi.stubEnv('OPENROUTER_API_KEY', key);
  vi.stubEnv('AI_MODEL', OPENROUTER_FREE_MODEL);
  vi.stubEnv('STRAGY_AI_ACCESS_TOKEN', token);
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url === OPENROUTER_CATALOG) return Response.json({data:[{id:OPENROUTER_FREE_MODEL,expiration_date:null,
      pricing:{prompt:'0',completion:'0'},endpoints:['/api/v1/chat/completions'],supported_parameters:['temperature','response_format','max_tokens']}]});
    if (JSON.stringify(init).includes(pass) || String(init.body).includes(key)) throw new Error('credential leak');
    return Response.json({choices:[{message:{content:'Offline mock drawdown explanation.'}}]});
  });
  vi.stubGlobal('fetch', fetch);
  const app = await createApp({config:parseConfig({NODE_ENV:'production',DATA_MODE:'real',MARKET_PROVIDER:'yahoo',
    EXPOSURE_MODE:'public-research', AI_PROVIDER:'openrouter', AI_COST_POLICY:'free-only'})});
  return {app,fetch};
}
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});

describe('OpenRouter conversation gate',()=>{
  it('blocks missing/incorrect passphrases and no consent on every public AI path',async()=>{
    const {app,fetch}=await setup();
    for (const headers of [{}, {'X-Stragy-AI-Access':pass}, {'X-Stragy-AI-Consent':'yes'}, {...yes,'X-Stragy-AI-Access':'wrong'}]) {
      const res=await request(app).post(path).set(headers).send({message});
      expect([200,403]).toContain(res.status);
      expect(res.text).not.toContain(pass); expect(res.text).not.toContain(key);
    }
    for (const route of ['/api/ai/chat','/api/ai/parse-strategy','/api/v2/ai/proposals']) {
      await request(app).post(route).set(yes).send(route.endsWith('/chat')?{message}:{prompt:message});
    }
    const local=await request(app).post(path).send({message:'Find Nifty 50 RSI 14 oversold after previously overbought',currentStrategy:strategy()});
    expect(local.body.method).toBe('rule_parser');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('refuses stale OpenRouter tabs before any TokenRouter request while unmarked clients still work',async()=>{
    vi.stubEnv('TOKENROUTER_API_KEY', 'mock-key');
    vi.stubEnv('AI_MODEL', VERIFIED_FREE_MODEL);
    const fetch = vi.fn(async (url:string) => url === TOKENROUTER_PRICING_URL
      ? Response.json({success:true,data:[{model_name:VERIFIED_FREE_MODEL,quota_type:0,model_ratio:0,model_price:0,completion_ratio:1,supported_endpoint_types:['openai']}]})
      : Response.json({choices:[{message:{content:'Synthetic TokenRouter answer.'}}]}));
    vi.stubGlobal('fetch', fetch);
    const app = await createApp({config:parseConfig({NODE_ENV:'production',DATA_MODE:'real',MARKET_PROVIDER:'yahoo',
      EXPOSURE_MODE:'public-research', AI_PROVIDER:'tokenrouter', AI_COST_POLICY:'free-only'})});
    for (const headers of [yes, {'X-Stragy-AI-Access':pass}, {'X-Stragy-AI-Provider':'openrouter'}, {...yes,'X-Stragy-AI-Provider':'openrouter'}]) {
      const stale = await request(app).post(path).set(headers).send({message}).expect(409);
      expect(stale.body.error.code).toBe('AI_PROVIDER_CHANGED');
      expect(stale.text).not.toContain(pass);
    }
    expect(fetch).not.toHaveBeenCalled();
    const normal=await request(app).post(path).send({message}).expect(200);
    expect(normal.body.message).toBe('Synthetic TokenRouter answer.');
    expect(fetch.mock.calls.map(([url])=>url)).toEqual([TOKENROUTER_PRICING_URL,'https://api.tokenrouter.com/v1/chat/completions']);
  });
  it('requires a separate configured passphrase, not just a provider key',async()=>{
    const {app,fetch}=await setup('');
    await request(app).post(path).set(yes).send({message}).expect(403);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('isolates concurrent requests and keeps both credentials out of responses and provider payloads',async()=>{
    const {app,fetch}=await setup();
    const status=await request(app).get('/api/ai/status');
    expect(status.body.privateChatAvailable).toBe(true);
    const [allowed,guest]=await Promise.all([request(app).post(path).set(yes).send({message}),request(app).post(path).send({message})]);
    expect(allowed.body).toMatchObject({method:'external_ai',message:'Offline mock drawdown explanation.'});
    expect(guest.body.method).toBe('unavailable');
    expect(guest.body.message).toContain('Open Request options');
    expect(guest.text).not.toContain('AI_PROVIDER=none');
    for (const res of [status,guest,allowed]) { expect(res.text).not.toContain(key);expect(res.text).not.toContain(pass); }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
